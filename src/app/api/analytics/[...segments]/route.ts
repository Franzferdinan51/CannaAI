import { NextResponse } from 'next/server';
import {
  buildEnvironmental,
  buildFinancial,
  buildInsights,
  buildOverview,
  buildPlantGrowth,
  buildRealtime,
  buildYield,
  parseDateRange,
  parseIdList,
} from '@/lib/reports-analytics';
import { getLogger } from '@/lib/logger';

// Real aggregates for the Reports analytics tabs, computed from stored
// sensor readings, plant analyses and alerts (see lib/reports-analytics).
// Resources with no data source in this deployment (financial, yield) return
// an explicit `available: false` marker instead of fabricated numbers; the
// reports API client maps that marker to its empty state.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ segments: string[] }> },
) {
  const { segments } = await params;
  const resource = segments.join('/');
  const { searchParams } = new URL(request.url);

  try {
    switch (resource) {
      case 'overview': {
        const range = parseDateRange(searchParams);
        return NextResponse.json(await buildOverview(range, parseIdList(searchParams, 'rooms', 'roomIds')));
      }
      case 'plants/growth': {
        const range = parseDateRange(searchParams);
        return NextResponse.json(await buildPlantGrowth(range, {
          plantIds: parseIdList(searchParams, 'plantIds', 'plants'),
          strainIds: parseIdList(searchParams, 'strainIds', 'strains'),
          roomIds: parseIdList(searchParams, 'roomIds', 'rooms'),
          growthStages: parseIdList(searchParams, 'growthStages'),
        }));
      }
      case 'environmental': {
        const range = parseDateRange(searchParams);
        return NextResponse.json(await buildEnvironmental(range, parseIdList(searchParams, 'roomIds', 'rooms')));
      }
      case 'financial': {
        const range = parseDateRange(searchParams);
        const allowedPeriods = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;
        const rawPeriod = searchParams.get('type') || searchParams.get('period');
        const periodType = (allowedPeriods as readonly string[]).includes(rawPeriod || '')
          ? (rawPeriod as (typeof allowedPeriods)[number])
          : 'monthly';
        return NextResponse.json(await buildFinancial(range, {
          roomIds: parseIdList(searchParams, 'rooms', 'roomIds'),
          periodType,
        }));
      }
      case 'yield': {
        const range = parseDateRange(searchParams);
        return NextResponse.json(await buildYield(range, {
          strainIds: parseIdList(searchParams, 'strainIds', 'strains'),
          roomIds: parseIdList(searchParams, 'roomIds', 'rooms'),
        }));
      }
      case 'realtime':
        return NextResponse.json(await buildRealtime());
      case 'insights': {
        const range = parseDateRange(searchParams);
        return NextResponse.json(await buildInsights(range));
      }
      case 'predictions':
        // No forecasting model exists in this deployment; an empty list is
        // the honest answer (the UI renders it as "no predictions").
        return NextResponse.json([]);
      default:
        return NextResponse.json({ available: false, message: `Analytics resource '${resource}' is not configured.` });
    }
  } catch (error) {
    getLogger().error('analytics_resource_failed', { resource, error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      { success: false, error: `Analytics resource '${resource}' failed to load.` },
      { status: 500 },
    );
  }
}
