import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ensureSeedData } from '@/lib/seed-data';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[ALERTS]' });

export async function GET() {
  await ensureSeedData();

  const alerts = await prisma.alert.findMany({
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  const unacknowledgedCount = await prisma.alert.count({ where: { acknowledged: false } });

  return NextResponse.json({
    success: true,
    data: alerts,
    count: alerts.length,
    unacknowledgedCount,
  });
}

/**
 * DELETE /api/alerts
 * Clears alerts. Optional filters:
 *   ?ids=id1,id2         delete only those alerts
 *   ?acknowledged=false  delete only unacknowledged (open) alerts
 * With no filters, clears every alert row.
 */
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const idsParam = searchParams.get('ids');
    const acknowledgedParam = searchParams.get('acknowledged');

    const where: Record<string, unknown> = {};
    if (idsParam) {
      const ids = idsParam.split(',').map((id) => id.trim()).filter(Boolean);
      if (ids.length === 0) {
        return NextResponse.json({ success: false, error: 'ids must contain at least one alert id' }, { status: 400 });
      }
      where.id = { in: ids };
    }
    if (acknowledgedParam === 'true' || acknowledgedParam === 'false') {
      where.acknowledged = acknowledgedParam === 'true';
    }

    const result = await prisma.alert.deleteMany({
      where: Object.keys(where).length ? where : undefined,
    });

    return NextResponse.json({ success: true, deleted: result.count, cleared: result.count });
  } catch (error) {
    log.error('alerts.clear_error', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({ success: false, error: 'Failed to clear alerts' }, { status: 500 });
  }
}
