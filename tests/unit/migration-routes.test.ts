/** @jest-environment node */

const mockMigrationManager = {
  exportForMigration: jest.fn(),
  importMigratedData: jest.fn(),
};

jest.mock('@/lib/export-import-utils', () => ({ migrationManager: mockMigrationManager }));

const mockStatus = new Map<string, Record<string, unknown>>();
jest.mock('@/lib/migration-status', () => ({
  saveMigrationStatus: async (input: { migrationId: string }) => {
    const record = { ...input, status: 'exported', createdAt: '2026-12-15T00:00:00.000Z' };
    mockStatus.set(input.migrationId, record);
    return record;
  },
  getMigrationStatus: async (id: string) => mockStatus.get(id) ?? null,
  markMigrationImported: async (id: string, result: Record<string, number>) => {
    const existing = mockStatus.get(id);
    if (!existing) return null;
    const next = { ...existing, ...result, status: result.errors === 0 ? 'imported' : 'imported_with_errors' };
    mockStatus.set(id, next);
    return next;
  },
}));

import { POST as exportMigration } from '@/app/api/migration/export/route';
import { GET as migrationStatus, POST as importMigration } from '@/app/api/migration/import/route';

describe('migration API routes', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns a real export job handle for download', async () => {
    mockMigrationManager.exportForMigration.mockResolvedValue({
      migrationId: 'migration-1',
      exportJobId: 'job-1',
      timestamp: '2026-08-25T00:00:00.000Z',
    });

    const response = await exportMigration(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ sourceVersion: '1.0.0', targetVersion: '1.0.0' }),
      headers: { 'content-type': 'application/json' },
    }) as any);

    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      success: true,
      exportJobId: 'job-1',
      downloadUrl: '/api/export/job-1',
    }));
  });

  test('reports import counts and errors instead of unconditional success', async () => {
    mockMigrationManager.importMigratedData.mockResolvedValue({
      imported: 2,
      skipped: 1,
      errors: 1,
      details: [{ action: 'failed' }],
    });

    const response = await importMigration(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ data: { sourceVersion: '1.0.0', targetVersion: '1.0.0' } }),
      headers: { 'content-type': 'application/json' },
    }) as any);

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      success: false,
      imported: 2,
      skipped: 1,
      errors: 1,
    }));
  });

  test('persists migration lifecycle and reports status after import', async () => {
    mockStatus.clear();
    mockMigrationManager.exportForMigration.mockResolvedValue({
      migrationId: 'migration-9',
      exportJobId: 'job-9',
      timestamp: '2026-12-15T00:00:00.000Z',
    });
    mockMigrationManager.importMigratedData.mockResolvedValue({ imported: 3, skipped: 0, errors: 0, details: [] });

    await exportMigration(new Request('http://localhost/api/migration/export', {
      method: 'POST',
      body: JSON.stringify({ sourceVersion: '1.0.0', targetVersion: '1.0.0' }),
      headers: { 'content-type': 'application/json' },
    }) as any);

    let statusRes = await migrationStatus(new Request('http://localhost/api/migration/import?migrationId=migration-9') as any);
    expect(statusRes.status).toBe(200);
    await expect(statusRes.json()).resolves.toEqual(expect.objectContaining({
      success: true, migrationId: 'migration-9', status: 'exported', exportJobId: 'job-9',
    }));

    const importRes = await importMigration(new Request('http://localhost/api/migration/import', {
      method: 'POST',
      body: JSON.stringify({
        data: { sourceVersion: '1.0.0', targetVersion: '1.0.0' },
        migrationId: 'migration-9',
      }),
      headers: { 'content-type': 'application/json' },
    }) as any);
    expect(importRes.status).toBe(200);

    statusRes = await migrationStatus(new Request('http://localhost/api/migration/import?migrationId=migration-9') as any);
    await expect(statusRes.json()).resolves.toEqual(expect.objectContaining({
      success: true, status: 'imported', imported: 3, skipped: 0, errors: 0,
    }));

    const missing = await migrationStatus(new Request('http://localhost/api/migration/import?migrationId=nope') as any);
    expect(missing.status).toBe(404);
  });
});
