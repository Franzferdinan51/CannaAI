/** @jest-environment node */

const getWebhookSubscription = jest.fn();
const sendWebhookTest = jest.fn();

jest.mock('@/lib/webhooks', () => {
  const actual = jest.requireActual('@/lib/webhooks');
  return {
    ...actual,
    getWebhookSubscription,
    sendWebhookTest,
  };
});

import { POST as testWebhook } from '@/app/api/webhooks/[id]/test/route';

describe('POST /api/webhooks/[id]/test', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns the delivery result and strips the secret from the webhook', async () => {
    getWebhookSubscription.mockResolvedValue({
      id: 'w1', name: 'n8n', url: 'http://localhost:5678/h', secret: 's3cr3t', isVerified: true,
    });
    sendWebhookTest.mockResolvedValue({ success: true, status: 200, response: { status: 200, responseTime: 12 } });

    const res = await testWebhook(new Request('http://localhost/api/webhooks/w1/test', { method: 'POST' }) as any, {
      params: Promise.resolve({ id: 'w1' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.webhook).toEqual(expect.objectContaining({ id: 'w1', isVerified: true }));
    expect(JSON.stringify(body)).not.toContain('s3cr3t');
    expect(sendWebhookTest).toHaveBeenCalledWith('w1');
  });

  it('maps a failed delivery to 502', async () => {
    getWebhookSubscription.mockResolvedValue({ id: 'w1', secret: 'x' });
    sendWebhookTest.mockResolvedValue({ success: false, status: 0, response: { error: 'timeout' } });

    const res = await testWebhook(new Request('http://localhost/api/webhooks/w1/test', { method: 'POST' }) as any, {
      params: Promise.resolve({ id: 'w1' }),
    });
    expect(res.status).toBe(502);
  });

  it('returns 404 when the subscription does not exist', async () => {
    getWebhookSubscription.mockRejectedValue(new Error('Webhook subscription not found'));

    const res = await testWebhook(new Request('http://localhost/api/webhooks/missing/test', { method: 'POST' }) as any, {
      params: Promise.resolve({ id: 'missing' }),
    });
    expect(res.status).toBe(404);
    expect(sendWebhookTest).not.toHaveBeenCalled();
  });
});
