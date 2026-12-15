/** @jest-environment node */

const findMany = jest.fn();
const create = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    webhookSubscription: { findMany, create },
  },
}));

import {
  assertHttpWebhookUrl,
  publicWebhook,
  listWebhookSubscriptions,
  createWebhookSubscription,
} from '@/lib/webhooks';

describe('webhook security contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('accepts only http and https webhook URLs', () => {
    expect(assertHttpWebhookUrl('http://localhost:5678/webhook/x')).toBe('http://localhost:5678/webhook/x');
    expect(assertHttpWebhookUrl('https://example.com/hook')).toBe('https://example.com/hook');
    for (const bad of ['file:///etc/passwd', 'data:text/plain,hi', 'gopher://x', 'javascript:alert(1)', '', null]) {
      expect(() => assertHttpWebhookUrl(bad)).toThrow(/webhook URL/i);
    }
  });

  it('never exposes the signing secret from listWebhookSubscriptions', async () => {
    findMany.mockResolvedValue([
      { id: 'w1', name: 'n8n', url: 'http://localhost:5678/h', secret: 'super-secret-1', events: '[]' },
      { id: 'w2', name: 'other', url: 'https://example.com/h', secret: 'super-secret-2', events: '[]' },
    ]);

    const listed = await listWebhookSubscriptions();
    expect(listed).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain('super-secret');
    expect(listed[0]).toEqual({ id: 'w1', name: 'n8n', url: 'http://localhost:5678/h', events: '[]' });
  });

  it('publicWebhook strips the secret without mutating the input shape', () => {
    const row = { id: 'w', secret: 's', name: 'n' };
    expect(publicWebhook(row)).toEqual({ id: 'w', name: 'n' });
  });

  it('createWebhookSubscription refuses non-http schemes before touching the database', async () => {
    await expect(createWebhookSubscription({
      name: 'bad',
      url: 'file:///tmp/x',
      events: ['system_alert'],
    })).rejects.toThrow(/http/i);
    expect(create).not.toHaveBeenCalled();
  });
});
