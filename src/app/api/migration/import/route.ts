/**
 * Migration Import API Endpoint
 * POST /api/migration/import - Import migrated data
 */

import { NextRequest, NextResponse } from 'next/server';
import { migrationManager } from '@/lib/export-import-utils';
import { getMigrationStatus, markMigrationImported } from '@/lib/migration-status';
import { getLogger } from '@/lib/logger';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { data, migrationId } = body;

    if (!data) {
      return NextResponse.json({
        success: false,
        error: 'Migration data required'
      }, { status: 400 });
    }

    // Import migrated data and preserve per-record outcome details.
    const result = await migrationManager.importMigratedData(data);

    // Update the persisted migration journal when the caller supplied the
    // migrationId returned by /api/migration/export.
    let statusRecord = null;
    if (typeof migrationId === 'string' && migrationId.trim()) {
      statusRecord = await markMigrationImported(migrationId.trim(), {
        imported: result.imported,
        skipped: result.skipped,
        errors: result.errors,
      });
    }

    return NextResponse.json({
      success: result.errors === 0,
      imported: result.imported,
      skipped: result.skipped,
      errors: result.errors,
      details: result.details,
      sourceVersion: data.sourceVersion,
      targetVersion: data.targetVersion,
      importedAt: new Date().toISOString(),
      ...(statusRecord ? { migrationStatus: statusRecord } : {}),
      message: 'Migration data imported successfully'
    }, { status: result.errors === 0 ? 200 : 422 });
  } catch (error) {
    getLogger().error('migration_import_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({
      success: false,
      error: 'Failed to import migration data',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const migrationId = searchParams.get('migrationId');

    if (!migrationId) {
      return NextResponse.json({
        success: false,
        error: 'Migration ID required'
      }, { status: 400 });
    }

    const status = await getMigrationStatus(migrationId);
    if (!status) {
      return NextResponse.json({
        success: false,
        error: 'Migration not found',
        migrationId,
      }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      ...status,
    });
  } catch (error) {
    return NextResponse.json({
      success: false,
      error: 'Failed to retrieve migration status'
    }, { status: 500 });
  }
}
