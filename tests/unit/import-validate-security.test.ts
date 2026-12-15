/** @jest-environment node */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

const validateImportData = jest.fn();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

jest.mock('@/lib/export-import-utils', () => ({
  MAX_IMPORT_FILE_SIZE: 1024 * 1024,
  isOpaqueId: (id: unknown) => typeof id === 'string' && UUID_RE.test(id),
  resolveImportFilePath: (id: string) => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('Invalid identifier');
    return `${process.cwd()}/uploads/imports/${id}`;
  },
  importManager: { validateImportData },
}));

import { POST as validateRoute } from '@/app/api/import/validate/route';
import { POST as uploadRoute } from '@/app/api/import/upload/route';

const validId = '550e8400-e29b-41d4-a716-446655440000';

function jsonRequest(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('import validate and upload boundaries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    validateImportData.mockReturnValue({ valid: true, errors: [], warnings: [], recordCount: 1 });
  });

  afterEach(() => {
    rmSync(`${process.cwd()}/uploads`, { recursive: true, force: true });
  });

  it('rejects a traversal fileId without reading outside the uploads directory', async () => {
    for (const fileId of ['../secrets.json', '../../etc/passwd', '/etc/passwd', 'nested/file']) {
      const response = await validateRoute(jsonRequest('http://localhost/api/import/validate', { fileId }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ success: false, error: 'Invalid file ID' });
    }
    expect(validateImportData).not.toHaveBeenCalled();
  });

  it('returns 404 when the opaque fileId does not exist', async () => {
    const response = await validateRoute(jsonRequest('http://localhost/api/import/validate', { fileId: validId }));
    expect(response.status).toBe(404);
    expect(validateImportData).not.toHaveBeenCalled();
  });

  it('validates a stored JSON upload', async () => {
    const dir = `${process.cwd()}/uploads/imports`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${validId}`, JSON.stringify({ data: { plants: [{ name: 'PK2-2' }] } }));

    const response = await validateRoute(jsonRequest('http://localhost/api/import/validate', { fileId: validId }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.valid).toBe(true);
    expect(validateImportData).toHaveBeenCalledTimes(1);
  });

  it('rejects non-JSON upload content with a clear message', async () => {
    const form = new FormData();
    form.append('file', new File(['name,stage\nPK2-2,flower'], 'plants.csv', { type: 'text/csv' }));
    const response = await uploadRoute(new NextRequest('http://localhost/api/import/upload', {
      method: 'POST',
      body: form,
    }));
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('JSON');
  });

  it('accepts a JSON upload whose browser MIME type is empty', async () => {
    const form = new FormData();
    form.append('file', new File(['{"data":{"plants":[]}}'], 'export.json', { type: '' }));
    const response = await uploadRoute(new NextRequest('http://localhost/api/import/upload', {
      method: 'POST',
      body: form,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(existsSync(`${process.cwd()}/uploads/imports/${body.importId}`)).toBe(true);
  });
});
