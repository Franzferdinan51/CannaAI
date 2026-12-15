/**
 * Import Upload API Endpoint
 * POST /api/import/upload - Upload import file
 */

import { NextRequest, NextResponse } from 'next/server';
import { writeFileSync, existsSync, mkdirSync } from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { basename, join } from 'path';
import { MAX_IMPORT_FILE_SIZE, resolveImportFilePath } from '@/lib/export-import-utils';
import { getLogger } from '@/lib/logger';

export async function POST(request: NextRequest) {
  try {
    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_FILE_SIZE + 1024 * 1024) {
      return NextResponse.json({
        success: false,
        error: 'File exceeds the maximum upload size'
      }, { status: 413 });
    }

    const formData = await request.formData();
    const file = formData.get('file');
    // Avoid relying on a global File constructor: Node versions and test
    // runtimes may provide FormData file parts without exposing File globally.
    const isFileLike = (value: FormDataEntryValue | null): value is File => (
      value !== null &&
      typeof value === 'object' &&
      typeof (value as File).arrayBuffer === 'function' &&
      typeof (value as File).size === 'number'
    );

    if (!isFileLike(file)) {
      return NextResponse.json({
        success: false,
        error: 'No file uploaded'
      }, { status: 400 });
    }

    if (file.size > MAX_IMPORT_FILE_SIZE) {
      return NextResponse.json({
        success: false,
        error: 'File exceeds the maximum upload size'
      }, { status: 413 });
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    if (fileBuffer.length > MAX_IMPORT_FILE_SIZE) {
      return NextResponse.json({
        success: false,
        error: 'File exceeds the maximum upload size'
      }, { status: 413 });
    }

    // The validator and importer parse JSON only. Browsers frequently send
    // `.json` as text/plain or with an empty MIME type, so accept that when
    // the content actually looks like JSON instead of rejecting by MIME alone.
    const jsonTypes = ['application/json', 'text/json', 'text/plain', 'application/octet-stream', ''];
    const looksLikeJson = () => {
      const head = fileBuffer.subarray(0, 64).toString('utf8').trimStart();
      return head.startsWith('{') || head.startsWith('[');
    };
    if (!jsonTypes.includes(file.type) && !file.name.toLowerCase().endsWith('.json')) {
      return NextResponse.json({
        success: false,
        error: 'Unsupported file type. Import files must be JSON.',
        supportedTypes: ['application/json']
      }, { status: 400 });
    }
    if (!looksLikeJson()) {
      return NextResponse.json({
        success: false,
        error: 'File does not contain JSON data. Import files must be JSON.',
        supportedTypes: ['application/json']
      }, { status: 400 });
    }

    // Create uploads directory if not exists
    const uploadsDir = join(process.cwd(), 'uploads', 'imports');
    if (!existsSync(uploadsDir)) {
      mkdirSync(uploadsDir, { recursive: true });
    }

    // Save file with unique name
    const importId = uuidv4();
    const filename = importId;
    const filepath = resolveImportFilePath(importId);

    writeFileSync(filepath, fileBuffer, { flag: 'wx', mode: 0o600 });

    return NextResponse.json({
      success: true,
      importId,
      filename,
      originalName: basename(file.name),
      size: fileBuffer.length,
      type: file.type,
      uploadedAt: new Date().toISOString(),
      message: 'File uploaded successfully'
    });
  } catch (error) {
    getLogger().error('import_upload_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({
      success: false,
      error: 'Failed to upload file',
    }, { status: 500 });
  }
}
