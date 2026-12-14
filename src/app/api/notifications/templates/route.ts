import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ensureSeedData } from '@/lib/seed-data';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[NOTIFICATIONS-TEMPLATES]' });

// Read-only access to the seeded notification templates. Templates are
// created by notification-init; until now no route could read them back.
export async function GET() {
  try {
    await ensureSeedData();
    const data = await prisma.notificationTemplate.findMany({ orderBy: { name: 'asc' } });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    log.error('notification-templates.list_failed', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 },
    );
  }
}
