import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ensureSeedData } from '@/lib/seed-data';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[NOTIFICATIONS-TEMPLATES-ID]' });

type Params = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Params) {
  const { id } = await params;
  try {
    await ensureSeedData();
    const template = await prisma.notificationTemplate.findUnique({ where: { id } });
    if (!template) return NextResponse.json({ success: false, error: 'Notification template not found' }, { status: 404 });
    return NextResponse.json({ success: true, data: template });
  } catch (error) {
    log.error('notification-templates.get_failed', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 },
    );
  }
}
