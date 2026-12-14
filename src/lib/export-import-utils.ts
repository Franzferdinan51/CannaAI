/**
 * Comprehensive Export/Import Utilities for Photo Analysis Data
 * Supports multiple formats: JSON, CSV, PDF, ZIP, XML, Excel
 *
 * The export/import core (types, path helpers, ExportManager,
 * ImportManager) lives in ./export-import-core; this module keeps the
 * image, backup and migration managers and re-exports the core so
 * existing imports from '@/lib/export-import-utils' are unchanged.
 */

import { prisma } from './prisma';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { v4 as uuidv4 } from 'uuid';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import {
  ExportManager,
  ImportManager,
  exportManager,
  importManager,
  resolveBackupArtifactPath,
} from './export-import-core';

export {
  MAX_IMPORT_FILE_SIZE,
  isOpaqueId,
  resolveImportFilePath,
  resolveBackupArtifactPath,
  ExportManager,
  ImportManager,
  exportManager,
  importManager,
} from './export-import-core';
export type {
  ExportFilter,
  ExportOptions,
  ImportOptions,
  ExportJob,
  AnalysisRecord,
} from './export-import-core';

export class ImageHandler {
  /**
   * Compress and resize image for export
   */
  async compressImage(imageBuffer: Buffer, options: {
    quality?: 'high' | 'medium' | 'low';
    format?: 'jpeg' | 'png' | 'webp';
    maxWidth?: number;
    maxHeight?: number;
  }): Promise<Buffer> {
    const qualityMap = {
      high: 90,
      medium: 70,
      low: 50
    };

    const quality = qualityMap[options.quality || 'medium'];
    let image = sharp(imageBuffer);

    // Resize if dimensions specified
    if (options.maxWidth || options.maxHeight) {
      image = image.resize(options.maxWidth, options.maxHeight, {
        fit: 'inside',
        withoutEnlargement: true
      });
    }

    // Compress
    if (options.format === 'png') {
      return image.png({ quality }).toBuffer();
    } else if (options.format === 'webp') {
      return image.webp({ quality }).toBuffer();
    } else {
      return image.jpeg({ quality }).toBuffer();
    }
  }

  /**
   * Generate thumbnail
   */
  async generateThumbnail(imageBuffer: Buffer, size: number = 200): Promise<Buffer> {
    return sharp(imageBuffer)
      .resize(size, size, {
        fit: 'cover',
        position: 'center'
      })
      .jpeg({ quality: 60 })
      .toBuffer();
  }

  /**
   * Extract image metadata
   */
  async getImageMetadata(imageBuffer: Buffer): Promise<any> {
    return sharp(imageBuffer).metadata();
  }
}

// ==================== BACKUP/RESTORE UTILITIES ====================

export class BackupManager {
  /**
   * Create full database backup
   */
  async createFullBackup(): Promise<string> {
    const backupId = uuidv4();
    const backupDir = join(process.cwd(), 'backups', backupId);

    if (!existsSync(backupDir)) {
      mkdirSync(backupDir, { recursive: true });
    }

    const exportManager = new ExportManager();
    const data = await exportManager.gatherData({});
    const exportPayload = JSON.parse(exportManager.formatAsJSON(data, {
      format: 'json',
      includeMetadata: true,
      customFields: ['plants', 'strains', 'rooms']
    }));
    const unsignedArtifact = {
      format: 'cannaai-backup',
      version: 1,
      backupId,
      createdAt: new Date().toISOString(),
      data: exportPayload.data
    };
    const checksum = createHash('sha256')
      .update(JSON.stringify(unsignedArtifact))
      .digest('hex');
    writeFileSync(join(backupDir, 'backup.json'), JSON.stringify({
      ...unsignedArtifact,
      checksum
    }), { flag: 'wx', mode: 0o600 });

    return backupId;
  }

  /**
   * Restore from backup
   */
  async verifyBackup(backupId: string): Promise<boolean> {
    const artifactPath = resolveBackupArtifactPath(backupId);
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf-8'));
    if (
      artifact?.format !== 'cannaai-backup' ||
      artifact?.version !== 1 ||
      artifact?.backupId !== backupId ||
      !artifact?.data ||
      typeof artifact.checksum !== 'string'
    ) {
      throw new Error('Invalid backup artifact');
    }

    const { checksum, ...unsignedArtifact } = artifact;
    const expectedChecksum = createHash('sha256')
      .update(JSON.stringify(unsignedArtifact))
      .digest('hex');
    if (checksum !== expectedChecksum) throw new Error('Invalid backup artifact');
    return true;
  }

  async restoreFromBackup(backupId: string): Promise<void> {
    await this.verifyBackup(backupId);
    const data = JSON.parse(readFileSync(resolveBackupArtifactPath(backupId), 'utf-8'));
    const importManager = new ImportManager();
    const result = await importManager.processImport(data, {
      mergeMode: 'replace',
      skipErrors: false
    });
    if (result.errors > 0) throw new Error('Backup restore failed');
  }

  /**
   * Schedule regular backup
   */
  async scheduleBackup(frequency: 'daily' | 'weekly' | 'monthly', config: Record<string, any> = {}): Promise<string> {
    const nextRun = new Date();
    if (frequency === 'daily') nextRun.setDate(nextRun.getDate() + 1);
    if (frequency === 'weekly') nextRun.setDate(nextRun.getDate() + 7);
    if (frequency === 'monthly') nextRun.setMonth(nextRun.getMonth() + 1);

    const schedule = await prisma.schedule.create({
      data: {
        name: config.name || `Scheduled ${config.format || 'zip'} export`,
        description: 'Durable export schedule',
        cronExpression: `@${frequency}`,
        timezone: config.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        type: 'export',
        interval: frequency,
        enabled: config.enabled !== false,
        nextRun,
        config
      }
    });
    return schedule.id;
  }

  async listScheduledBackups() {
    return prisma.schedule.findMany({
      where: { type: 'export' },
      orderBy: { createdAt: 'desc' }
    });
  }

  async deleteScheduledBackup(scheduleId: string): Promise<boolean> {
    const deleted = await prisma.schedule.delete({ where: { id: scheduleId } }).catch(() => null);
    return Boolean(deleted);
  }

  /**
   * Wait for export job to complete
   */
  private async waitForJobCompletion(jobId: string, timeout: number = 60000): Promise<void> {
    const exportManager = new ExportManager();
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const job = exportManager.getJobStatus(jobId);
      if (job?.status === 'completed' || job?.status === 'failed') {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error('Job timeout');
  }
}

// ==================== MIGRATION UTILITIES ====================

export class MigrationManager {
  /**
   * Export data for migration
   */
  async exportForMigration(sourceVersion: string, targetVersion: string): Promise<any> {
    // Get current schema version
    const currentVersion = await this.getCurrentVersion();

    // Gather data with version compatibility
    const jobId = await exportManager.createExportJob({
      format: 'json',
      includeMetadata: true,
      customFields: ['plants', 'strains', 'rooms', 'sensors']
    });

    // Wait and retrieve
    await this.waitForJobCompletion(jobId);
    const job = exportManager.getJobStatus(jobId);
    if (!job || job.status !== 'completed') {
      throw new Error(job?.error || 'Migration export failed');
    }

    return {
      sourceVersion,
      targetVersion,
      migrationId: uuidv4(),
      exportJobId: jobId,
      timestamp: new Date().toISOString(),
      // Add migration metadata
    };
  }

  /**
   * Import migrated data
   */
  async importMigratedData(data: any): Promise<{ imported: number; skipped: number; errors: number; details: any[] }> {
    // Validate migration compatibility
    await this.validateMigrationCompatibility(data);

    // Apply transformations if needed
    const transformedData = await this.transformForVersion(data);

    // Import data
    const importManager = new ImportManager();
    return importManager.processImport(transformedData, {
      mergeMode: 'replace'
    });
  }

  /**
   * Get current schema version
   */
  private async getCurrentVersion(): Promise<string> {
    return '1.0.0';
  }

  /**
   * Validate migration compatibility
   */
  private async validateMigrationCompatibility(data: any): Promise<void> {
    if (!data.sourceVersion || !data.targetVersion) {
      throw new Error('Invalid migration data: missing version information');
    }
  }

  /**
   * Transform data for target version
   */
  private async transformForVersion(data: any): Promise<any> {
    // Apply version-specific transformations
    return data;
  }

  /**
   * Wait for export job to complete
   */
  private async waitForJobCompletion(jobId: string, timeout: number = 60000): Promise<void> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const job = exportManager.getJobStatus(jobId);
      if (job?.status === 'completed' || job?.status === 'failed') {
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error('Job timeout');
  }
}

// Export singleton instances

// Export singleton instances
export const imageHandler = new ImageHandler();
export const backupManager = new BackupManager();
export const migrationManager = new MigrationManager();
