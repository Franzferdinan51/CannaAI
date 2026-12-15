import { prisma } from '@/lib/prisma';

/**
 * Migration status journal persisted on the Document store under
 * `migration:<migrationId>`. Replaces the former 501 "not persisted" stub so
 * GET /api/migration/import?migrationId=… can report the real lifecycle:
 * exported → imported / imported_with_errors.
 */
export type MigrationState = 'exported' | 'imported' | 'imported_with_errors';

export interface MigrationStatus {
  migrationId: string;
  exportJobId: string;
  sourceVersion: string;
  targetVersion: string;
  includeImages?: boolean;
  status: MigrationState;
  createdAt: string;
  completedAt?: string;
  imported?: number;
  skipped?: number;
  errors?: number;
}

export function migrationDocumentKey(migrationId: string): string {
  return `migration:${migrationId}`;
}

export async function saveMigrationStatus(input: {
  migrationId: string;
  exportJobId: string;
  sourceVersion: string;
  targetVersion: string;
  includeImages?: boolean;
}): Promise<MigrationStatus> {
  const status: MigrationStatus = {
    ...input,
    status: 'exported',
    createdAt: new Date().toISOString(),
  };
  await prisma.document.upsert({
    where: { key: migrationDocumentKey(input.migrationId) },
    create: { key: migrationDocumentKey(input.migrationId), title: 'Migration status', data: status as never },
    update: { data: status as never },
  });
  return status;
}

export async function getMigrationStatus(migrationId: string): Promise<MigrationStatus | null> {
  const doc = await prisma.document.findUnique({ where: { key: migrationDocumentKey(migrationId) } });
  if (!doc || !doc.data || typeof doc.data !== 'object') return null;
  const data = doc.data as unknown as MigrationStatus;
  if (!data.migrationId) return null;
  return data;
}

export async function markMigrationImported(
  migrationId: string,
  result: { imported: number; skipped: number; errors: number },
): Promise<MigrationStatus | null> {
  const existing = await getMigrationStatus(migrationId);
  if (!existing) return null;
  const next: MigrationStatus = {
    ...existing,
    status: result.errors === 0 ? 'imported' : 'imported_with_errors',
    completedAt: new Date().toISOString(),
    imported: result.imported,
    skipped: result.skipped,
    errors: result.errors,
  };
  await prisma.document.update({
    where: { key: migrationDocumentKey(migrationId) },
    data: { data: next as never },
  });
  return next;
}
