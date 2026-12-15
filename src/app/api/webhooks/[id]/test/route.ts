import { NextRequest, NextResponse } from 'next/server';
import { getWebhookSubscription, sendWebhookTest, publicWebhook } from '@/lib/webhooks';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[API-WEBHOOK-TEST]' });

type Params = { params: Promise<{ id: string }> };

/**
 * POST /api/webhooks/[id]/test
 * Sends a signed test delivery ("system_alert" / test event) to the
 * subscription URL and reports the result. Marks the webhook verified when
 * the receiver answers 2xx.
 */
export async function POST(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  try {
    // Fail fast with a clear 404 before creating a delivery row.
    await getWebhookSubscription(id);

    const result = await sendWebhookTest(id);
    const webhook = await getWebhookSubscription(id);

    return NextResponse.json({
      success: result.success,
      status: result.status,
      delivery: result.response,
      webhook: publicWebhook(webhook),
      meta: { timestamp: new Date().toISOString() }
    }, { status: result.success ? 200 : 502 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Webhook test failed';
    log.error('webhooks.test_failed', { error: message });
    return NextResponse.json(
      { success: false, error: message, timestamp: new Date().toISOString() },
      { status: message === 'Webhook subscription not found' ? 404 : 500 }
    );
  }
}
