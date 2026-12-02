import { NextRequest, NextResponse } from 'next/server';
import { getNotificationHistory, acknowledgeNotification } from '@/lib/notifications';
import { getLogger } from '@/lib/logger';

// Rate limiting map
const rateLimitMap = new Map<string, { count: number; resetTime: number }>();

function checkRateLimit(clientIP: string, limit: number = 100, windowMs: number = 60000): boolean {
  const now = Date.now();
  const clientData = rateLimitMap.get(clientIP);

  if (!clientData || now > clientData.resetTime) {
    rateLimitMap.set(clientIP, { count: 1, resetTime: now + windowMs });
    return true;
  }

  if (clientData.count >= limit) {
    return false;
  }

  clientData.count++;
  return true;
}

export async function GET(request: NextRequest) {
  try {
    const clientIP = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip') || 'unknown';

    // Check rate limit
    if (!checkRateLimit(clientIP)) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type');
    const severity = searchParams.get('severity');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');
    const limit = parseInt(searchParams.get('limit') || '100', 10);

    const filters: any = {};

    if (type) filters.type = type;
    if (severity) filters.severity = severity;

    if (startDate || endDate) {
      filters.createdAt = {};
      if (startDate) filters.createdAt.gte = new Date(startDate);
      if (endDate) filters.createdAt.lte = new Date(endDate);
    }

    const notifications = await getNotificationHistory({
      type: filters.type,
      severity: filters.severity,
      startDate: filters.createdAt?.gte,
      endDate: filters.createdAt?.lte,
      limit
    });

    return NextResponse.json({
      success: true,
      data: notifications,
      meta: {
        total: notifications.length,
        filters,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    getLogger().error('notifications_history_failed', { error: error instanceof Error ? error.message : 'unknown' });

    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const clientIP = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      || request.headers.get('x-real-ip') || 'unknown';

    // Check rate limit
    if (!checkRateLimit(clientIP)) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    const body = await request.json();

    if (!body.notificationId) {
      return NextResponse.json(
        { success: false, error: 'notificationId is required' },
        { status: 400 }
      );
    }

    const notification = await acknowledgeNotification(body.notificationId);

    return NextResponse.json({
      success: true,
      data: notification,
      meta: {
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    getLogger().error('notifications_acknowledge_failed', { error: error instanceof Error ? error.message : 'unknown' });

    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}
