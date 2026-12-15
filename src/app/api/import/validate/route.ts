/**
 * Import Validate API Endpoint
 * POST /api/import/validate - Validate import data
 */

import { NextRequest, NextResponse } from 'next/server';
import { importManager, ImportOptions, resolveImportFilePath, MAX_IMPORT_FILE_SIZE } from '@/lib/export-import-utils';
import { readFileSync, existsSync, statSync } from 'fs';
import { getLogger } from '@/lib/logger';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { fileId, options } = body;

    if (!fileId) {
      return NextResponse.json({
        success: false,
        error: 'File ID required'
      }, { status: 400 });
    }

    let filepath: string;
    try {
      filepath = resolveImportFilePath(fileId);
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid file ID' }, { status: 400 });
    }

    if (!existsSync(filepath)) {
      return NextResponse.json({
        success: false,
        error: 'Uploaded file not found'
      }, { status: 404 });
    }

    if (statSync(filepath).size > MAX_IMPORT_FILE_SIZE) {
      return NextResponse.json({ success: false, error: 'Uploaded file is too large' }, { status: 413 });
    }

    // Read file
    const fileContent = readFileSync(filepath, 'utf-8');
    let data: any;

    // Parse based on file type
    try {
      if (fileContent.trim().startsWith('{') || fileContent.trim().startsWith('[')) {
        data = JSON.parse(fileContent);
      } else {
        return NextResponse.json({
          success: false,
          error: 'Invalid file format. Import files must be JSON.',
          supportedFormats: ['JSON']
        }, { status: 400 });
      }
    } catch (parseError) {
      return NextResponse.json({
        success: false,
        error: 'Failed to parse file',
        message: parseError instanceof Error ? parseError.message : 'Invalid JSON/XML'
      }, { status: 400 });
    }

    // Validate data
    const importOptions: ImportOptions = {
      mergeMode: options?.mergeMode || 'merge',
      validateOnly: true,
      skipErrors: options?.skipErrors || false,
      defaultValues: options?.defaultValues || {},
      conflictResolution: options?.conflictResolution || 'keep-existing'
    };

    const validation = importManager.validateImportData(data, importOptions);

    return NextResponse.json({
      success: true,
      valid: validation.valid,
      errors: validation.errors,
      warnings: validation.warnings,
      recordCount: validation.recordCount,
      summary: {
        totalRecords: validation.recordCount,
        hasErrors: validation.errors.length > 0,
        hasWarnings: validation.warnings.length > 0
      },
      recommendations: validation.valid ? [
        'Data validation passed',
        'Ready to import'
      ] : [
        'Fix validation errors before importing',
        'Review warnings and proceed with caution'
      ]
    });
  } catch (error) {
    getLogger().error('import_validate_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({
      success: false,
      error: 'Failed to validate import data',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}
