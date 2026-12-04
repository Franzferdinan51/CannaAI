/**
 * Export History API Endpoint
 * GET /api/export/history - List export history
 */

import { NextRequest, NextResponse } from 'next/server';
import { exportManager } from '@/lib/export-import-utils';
import { getLogger } from '@/lib/logger';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    // NaN guard: a non-numeric limit/offset falls back to the defaults
    // instead of poisoning the pagination math (NaN serialized as null).
    const rawLimit = parseInt(searchParams.get('limit') || '50');
    const rawOffset = parseInt(searchParams.get('offset') || '0');
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;

    const jobs = exportManager.listJobs();
    const paginatedJobs = jobs.slice(offset, offset + limit);

    return NextResponse.json({
      success: true,
      jobs: paginatedJobs,
      total: jobs.length,
      pagination: {
        limit,
        offset,
        hasMore: offset + limit < jobs.length
      }
    });
  } catch (error) {
    getLogger().error('export_history_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({
      success: false,
      error: 'Failed to retrieve export history',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}
