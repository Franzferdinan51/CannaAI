/** @jest-environment node */

// Route tests for the notifications cluster (wave 30):
//   GET/POST   /api/notifications/history
//   GET/POST   /api/notifications/preferences
//   GET/PUT/DELETE /api/notifications/preferences/[id]
//   GET        /api/notifications/templates
//   GET        /api/notifications/templates/[id]
// Pattern follows tests/unit/analytics-routes-2b.test.ts and
// tests/unit/sensors-config-route.test.ts: prisma is fully mocked,
// the logger mock is a plain function (jest.clearAllMocks strips
// jest.fn factory-mock implementations — wave 14 lesson), and any
// helper mock that must keep working across clearAllMocks is
// re-seeded in beforeEach.
//
// Honest-behavior notes pinned below:
// - history GET collects `severity` into meta.filters and forwards
//   it to getNotificationHistory (the lib call gets type / severity /
//   startDate / endDate / limit).
// - templates routes return the {success:false} 500 JSON envelope on
//   prisma or seed failure (wave 53; previously the handler rejected).
// - preferences/[id] PUT/DELETE map Prisma's P2025 code (never the
//   error message text) to 404 (wave 53).

const mockPrisma = {
  notificationPreference: {
    findMany: jest.fn(),
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  notificationTemplate: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

// getLogger must return a logger with a .child() method: the
// preferences/[id] route calls getLogger().child(...) at module load.
jest.mock('@/lib/logger', () => ({
  getLogger: () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: () => logger,
    };
    return logger;
  },
}));

const mockGetHistory = jest.fn();
const mockAcknowledge = jest.fn();

jest.mock('@/lib/notifications', () => ({
  getNotificationHistory: mockGetHistory,
  acknowledgeNotification: mockAcknowledge,
}));

const mockEnsureSeedData = jest.fn();

jest.mock('@/lib/seed-data', () => ({
  ensureSeedData: mockEnsureSeedData,
}));

import { GET as getHistory, POST as postHistory } from '@/app/api/notifications/history/route';
import { GET as getPreferences, POST as postPreference } from '@/app/api/notifications/preferences/route';
import {
  GET as getPreferenceById,
  PUT as putPreference,
  DELETE as deletePreference,
} from '@/app/api/notifications/preferences/[id]/route';
import { GET as getTemplates } from '@/app/api/notifications/templates/route';
import { GET as getTemplateById } from '@/app/api/notifications/templates/[id]/route';

// ---------------------------------------------------------------------------
// Shared seeds / helpers
// ---------------------------------------------------------------------------

const HISTORY_ROWS = [
  { id: 'n-1', type: 'plant_health', severity: 'warning', title: 'Check plant' },
  { id: 'n-2', type: 'system_alert', severity: 'info', title: 'Backup done' },
];

const PREF_ROW = {
  id: 'pref-1',
  userId: 'user-1',
  type: 'plant_health',
  emailEnabled: true,
  smsEnabled: false,
  pushEnabled: true,
  webhookEnabled: false,
  discordEnabled: false,
  slackEnabled: false,
  inAppEnabled: true,
  minSeverity: 'info',
  quietHoursStart: null,
  quietHoursEnd: null,
  throttleRate: 0,
};

const TEMPLATE_ROWS = [
  { id: 'tpl-1', name: 'Harvest ready' },
  { id: 'tpl-2', name: 'Sensor threshold' },
];

function seedDefaults() {
  mockGetHistory.mockResolvedValue(HISTORY_ROWS);
  mockAcknowledge.mockImplementation(async (id: string) => ({ id, acknowledged: true }));
  mockEnsureSeedData.mockResolvedValue(undefined);
  mockPrisma.notificationPreference.findMany.mockResolvedValue([PREF_ROW]);
  mockPrisma.notificationPreference.create.mockImplementation(async ({ data }: any) => ({ id: 'pref-new', ...data }));
  mockPrisma.notificationPreference.findUnique.mockResolvedValue(PREF_ROW);
  mockPrisma.notificationPreference.update.mockImplementation(async ({ where, data }: any) => ({ id: where.id, ...data }));
  mockPrisma.notificationPreference.delete.mockResolvedValue(PREF_ROW);
  mockPrisma.notificationTemplate.findMany.mockResolvedValue(TEMPLATE_ROWS);
  mockPrisma.notificationTemplate.findUnique.mockResolvedValue(TEMPLATE_ROWS[0]);
}

beforeEach(() => {
  jest.clearAllMocks();
  seedDefaults();
});

const get = (url: string, handler: any, headers?: Record<string, string>) =>
  handler(new Request(url, { headers }) as any);

const jsonRequest = (url: string, method: string, payload: unknown) =>
  new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }) as any;

const params = (id: string) => ({ params: Promise.resolve({ id }) });

// ---------------------------------------------------------------------------
// GET / POST /api/notifications/history
// ---------------------------------------------------------------------------

describe('GET /api/notifications/history', () => {
  it('returns the history with total, empty filters and a timestamp by default', async () => {
    const response = await get('http://localhost/api/notifications/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual(HISTORY_ROWS);
    expect(body.meta.total).toBe(2);
    expect(body.meta.filters).toEqual({});
    expect(typeof body.meta.timestamp).toBe('string');
    // default limit is 100 and no filters are forwarded
    expect(mockGetHistory).toHaveBeenCalledWith({
      type: undefined,
      startDate: undefined,
      endDate: undefined,
      limit: 100,
    });
  });

  it('forwards type and a parsed limit, and echoes them in meta.filters', async () => {
    const response = await get(
      'http://localhost/api/notifications/history?type=plant_health&limit=5',
      getHistory,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.meta.filters).toEqual({ type: 'plant_health' });
    expect(mockGetHistory).toHaveBeenCalledWith({
      type: 'plant_health',
      startDate: undefined,
      endDate: undefined,
      limit: 5,
    });
  });

  it('converts startDate/endDate to Dates for the lib call and meta.filters', async () => {
    const response = await get(
      'http://localhost/api/notifications/history?startDate=2026-11-01T00:00:00.000Z&endDate=2026-11-20T00:00:00.000Z',
      getHistory,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    const arg = mockGetHistory.mock.calls[0][0];
    expect(arg.startDate).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(arg.endDate).toEqual(new Date('2026-11-20T00:00:00.000Z'));
    expect(body.meta.filters.createdAt.gte).toBe('2026-11-01T00:00:00.000Z');
    expect(body.meta.filters.createdAt.lte).toBe('2026-11-20T00:00:00.000Z');
  });

  it('applies only the date bound that was given', async () => {
    await get('http://localhost/api/notifications/history?startDate=2026-11-01T00:00:00.000Z', getHistory);

    const arg = mockGetHistory.mock.calls[0][0];
    expect(arg.startDate).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(arg.endDate).toBeUndefined();
  });

  it('echoes severity in meta.filters and forwards it to the lib call', async () => {
    const response = await get(
      'http://localhost/api/notifications/history?severity=critical',
      getHistory,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.meta.filters).toEqual({ severity: 'critical' });
    const arg = mockGetHistory.mock.calls[0][0];
    expect(arg).toHaveProperty('severity', 'critical');
  });

  it('reports total 0 for an empty history', async () => {
    mockGetHistory.mockResolvedValue([]);

    const response = await get('http://localhost/api/notifications/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([]);
    expect(body.meta.total).toBe(0);
  });

  it('returns 500 JSON carrying the thrown message when the lib call fails', async () => {
    mockGetHistory.mockRejectedValue(new Error('history db down'));

    const response = await get('http://localhost/api/notifications/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('history db down');
    expect(typeof body.timestamp).toBe('string');
  });

  it('returns 500 with Unknown error when a non-Error is thrown', async () => {
    mockGetHistory.mockRejectedValue('boom-string');

    const response = await get('http://localhost/api/notifications/history', getHistory);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe('Unknown error');
  });
});

describe('POST /api/notifications/history', () => {
  const post = (payload: unknown) =>
    postHistory(jsonRequest('http://localhost/api/notifications/history', 'POST', payload));

  it('acknowledges the notification and returns it with a timestamp meta', async () => {
    const response = await post({ notificationId: 'n-1' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ id: 'n-1', acknowledged: true });
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockAcknowledge).toHaveBeenCalledWith('n-1');
  });

  it('rejects a missing notificationId with 400 and acknowledges nothing', async () => {
    for (const payload of [{}, { notificationId: '' }, { other: 'n-1' }]) {
      const response = await post(payload);
      const body = await response.json();
      expect(response.status).toBe(400);
      expect(body).toEqual({ success: false, error: 'notificationId is required' });
    }
    expect(mockAcknowledge).not.toHaveBeenCalled();
  });

  it('returns 500 JSON when acknowledging fails', async () => {
    mockAcknowledge.mockRejectedValue(new Error('ack db down'));

    const response = await post({ notificationId: 'n-1' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('ack db down');
    expect(typeof body.timestamp).toBe('string');
  });

  // Kept last in the history block: it exhausts the allowance for one
  // dedicated IP, which must not be the shared 'unknown' bucket.
  it('returns 429 with Retry-After after 100 requests from one IP', async () => {
    const headers = { 'x-forwarded-for': '203.0.113.99' };
    for (let i = 0; i < 100; i++) {
      const res = await get('http://localhost/api/notifications/history', getHistory, headers);
      expect(res.status).toBe(200);
    }
    const callsBefore = mockGetHistory.mock.calls.length;

    const response = await get('http://localhost/api/notifications/history', getHistory, headers);
    const body = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(body).toEqual({ success: false, error: 'Rate limit exceeded' });
    expect(mockGetHistory.mock.calls.length).toBe(callsBefore);
  });
});

// ---------------------------------------------------------------------------
// GET / POST /api/notifications/preferences
// ---------------------------------------------------------------------------

describe('GET /api/notifications/preferences', () => {
  it('lists all preferences newest-first when no userId is given', async () => {
    const response = await get('http://localhost/api/notifications/preferences', getPreferences);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual([PREF_ROW]);
    expect(body.meta.total).toBe(1);
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockPrisma.notificationPreference.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: 'desc' },
    });
  });

  it('filters by userId when one is given', async () => {
    await get('http://localhost/api/notifications/preferences?userId=user-9', getPreferences);

    expect(mockPrisma.notificationPreference.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-9' },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('returns 500 JSON when the list query fails', async () => {
    mockPrisma.notificationPreference.findMany.mockRejectedValue(new Error('pref db down'));

    const response = await get('http://localhost/api/notifications/preferences', getPreferences);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('pref db down');
    expect(typeof body.timestamp).toBe('string');
  });
});

describe('POST /api/notifications/preferences', () => {
  const post = (payload: unknown) =>
    postPreference(jsonRequest('http://localhost/api/notifications/preferences', 'POST', payload));

  it('creates a preference applying every documented default', async () => {
    const response = await post({ type: 'plant_health' });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.message).toBe('Notification preference created successfully');
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockPrisma.notificationPreference.create).toHaveBeenCalledWith({
      data: {
        userId: null,
        type: 'plant_health',
        emailEnabled: true,
        smsEnabled: false,
        pushEnabled: true,
        webhookEnabled: false,
        discordEnabled: false,
        slackEnabled: false,
        inAppEnabled: true,
        minSeverity: 'info',
        quietHoursStart: null,
        quietHoursEnd: null,
        throttleRate: 0,
      },
    });
    expect(body.data.id).toBe('pref-new');
    expect(body.data.type).toBe('plant_health');
  });

  it('keeps explicitly supplied values, including false channel flags', async () => {
    await post({
      userId: 'user-2',
      type: 'sensor_threshold',
      emailEnabled: false,
      smsEnabled: true,
      pushEnabled: false,
      webhookEnabled: true,
      discordEnabled: true,
      slackEnabled: true,
      inAppEnabled: false,
      minSeverity: 'warning',
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      throttleRate: 3,
    });

    expect(mockPrisma.notificationPreference.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-2',
        type: 'sensor_threshold',
        emailEnabled: false,
        smsEnabled: true,
        pushEnabled: false,
        webhookEnabled: true,
        discordEnabled: true,
        slackEnabled: true,
        inAppEnabled: false,
        minSeverity: 'warning',
        quietHoursStart: '22:00',
        quietHoursEnd: '07:00',
        throttleRate: 3,
      },
    });
  });

  it('falls back to defaults for empty minSeverity / quiet hours (|| semantics)', async () => {
    await post({ type: 'system_alert', minSeverity: '', quietHoursStart: '', quietHoursEnd: '' });

    const data = mockPrisma.notificationPreference.create.mock.calls[0][0].data;
    expect(data.minSeverity).toBe('info');
    expect(data.quietHoursStart).toBeNull();
    expect(data.quietHoursEnd).toBeNull();
  });

  it('rejects a missing or empty type with 400 and writes nothing', async () => {
    for (const payload of [{}, { type: '' }, { userId: 'user-1' }]) {
      const response = await post(payload);
      const body = await response.json();
      expect(response.status).toBe(400);
      expect(body).toEqual({ success: false, error: 'type is required' });
    }
    expect(mockPrisma.notificationPreference.create).not.toHaveBeenCalled();
  });

  it('returns 500 JSON when the create fails', async () => {
    mockPrisma.notificationPreference.create.mockRejectedValue(new Error('create db down'));

    const response = await post({ type: 'plant_health' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('create db down');
  });
});

// ---------------------------------------------------------------------------
// GET / PUT / DELETE /api/notifications/preferences/[id]
// ---------------------------------------------------------------------------

describe('GET /api/notifications/preferences/[id]', () => {
  it('returns the preference by id', async () => {
    const response = await getPreferenceById(
      new Request('http://localhost/api/notifications/preferences/pref-1') as any,
      params('pref-1'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual(PREF_ROW);
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockPrisma.notificationPreference.findUnique).toHaveBeenCalledWith({
      where: { id: 'pref-1' },
    });
  });

  it('returns 404 when the preference does not exist', async () => {
    mockPrisma.notificationPreference.findUnique.mockResolvedValue(null);

    const response = await getPreferenceById(
      new Request('http://localhost/api/notifications/preferences/ghost') as any,
      params('ghost'),
    );
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Notification preference not found' });
  });

  it('returns 500 JSON when the lookup fails', async () => {
    mockPrisma.notificationPreference.findUnique.mockRejectedValue(new Error('lookup db down'));

    const response = await getPreferenceById(
      new Request('http://localhost/api/notifications/preferences/pref-1') as any,
      params('pref-1'),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('lookup db down');
    expect(typeof body.timestamp).toBe('string');
  });
});

describe('PUT /api/notifications/preferences/[id]', () => {
  const put = (payload: unknown, id = 'pref-1') =>
    putPreference(
      jsonRequest(`http://localhost/api/notifications/preferences/${id}`, 'PUT', payload),
      params(id),
    );

  it('updates only the fields that were supplied', async () => {
    const response = await put({ emailEnabled: false, minSeverity: 'critical' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBe('Notification preference updated successfully');
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockPrisma.notificationPreference.update).toHaveBeenCalledWith({
      where: { id: 'pref-1' },
      data: { emailEnabled: false, minSeverity: 'critical' },
    });
    expect(body.data).toEqual({ id: 'pref-1', emailEnabled: false, minSeverity: 'critical' });
  });

  it('passes an explicit null / false through instead of dropping it', async () => {
    await put({ quietHoursStart: null, pushEnabled: false, throttleRate: 0 });

    expect(mockPrisma.notificationPreference.update).toHaveBeenCalledWith({
      where: { id: 'pref-1' },
      data: { quietHoursStart: null, pushEnabled: false, throttleRate: 0 },
    });
  });

  it('sends an empty data object when the body is empty', async () => {
    const response = await put({});

    expect(response.status).toBe(200);
    expect(mockPrisma.notificationPreference.update).toHaveBeenCalledWith({
      where: { id: 'pref-1' },
      data: {},
    });
  });

  it('rejects a malformed quietHoursStart with 400 and writes nothing', async () => {
    const response = await put({ quietHoursStart: '10pm' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'quietHoursStart must be in HH:MM format',
    });
    expect(mockPrisma.notificationPreference.update).not.toHaveBeenCalled();
  });

  it('rejects a malformed quietHoursEnd with 400 and writes nothing', async () => {
    const response = await put({ quietHoursStart: '22:00', quietHoursEnd: '7:00' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'quietHoursEnd must be in HH:MM format',
    });
    expect(mockPrisma.notificationPreference.update).not.toHaveBeenCalled();
  });

  it('accepts well-formed HH:MM quiet hours', async () => {
    const response = await put({ quietHoursStart: '22:30', quietHoursEnd: '06:45' });

    expect(response.status).toBe(200);
    const data = mockPrisma.notificationPreference.update.mock.calls[0][0].data;
    expect(data).toEqual({ quietHoursStart: '22:30', quietHoursEnd: '06:45' });
  });

  it('maps a P2025-coded update error to 404', async () => {
    mockPrisma.notificationPreference.update.mockRejectedValue(
      Object.assign(new Error('Record to update not found.'), { code: 'P2025' }),
    );

    const response = await put({ emailEnabled: true }, 'ghost');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Record to update not found.');
  });

  it('does NOT map a message-only not-found error to 404 (no substring matching)', async () => {
    mockPrisma.notificationPreference.update.mockRejectedValue(
      new Error('Record to update not found.'),
    );

    const response = await put({ emailEnabled: true }, 'ghost');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
  });

  it('returns 500 JSON for other update failures', async () => {
    mockPrisma.notificationPreference.update.mockRejectedValue(new Error('update db down'));

    const response = await put({ emailEnabled: true });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('update db down');
    expect(typeof body.timestamp).toBe('string');
  });
});

describe('DELETE /api/notifications/preferences/[id]', () => {
  const del = (id = 'pref-1') =>
    deletePreference(
      new Request(`http://localhost/api/notifications/preferences/${id}`, { method: 'DELETE' }) as any,
      params(id),
    );

  it('deletes the preference and returns the success message with no data', async () => {
    const response = await del();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.message).toBe('Notification preference deleted successfully');
    expect(body).not.toHaveProperty('data');
    expect(typeof body.meta.timestamp).toBe('string');
    expect(mockPrisma.notificationPreference.delete).toHaveBeenCalledWith({
      where: { id: 'pref-1' },
    });
  });

  it('maps a P2025-coded delete error to 404', async () => {
    mockPrisma.notificationPreference.delete.mockRejectedValue(
      Object.assign(new Error('Record to delete not found.'), { code: 'P2025' }),
    );

    const response = await del('ghost');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Record to delete not found.');
  });

  it('does NOT map a message-only not-found error to 404 (no substring matching)', async () => {
    mockPrisma.notificationPreference.delete.mockRejectedValue(
      new Error('Record to delete not found.'),
    );

    const response = await del('ghost');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
  });

  it('returns 500 JSON for other delete failures', async () => {
    mockPrisma.notificationPreference.delete.mockRejectedValue(new Error('delete db down'));

    const response = await del();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('delete db down');
    expect(typeof body.timestamp).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// GET /api/notifications/templates and /api/notifications/templates/[id]
// ---------------------------------------------------------------------------

describe('GET /api/notifications/templates', () => {
  it('seeds, then lists templates ordered by name with no meta envelope', async () => {
    const response = await getTemplates();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: TEMPLATE_ROWS });
    expect(mockEnsureSeedData).toHaveBeenCalledTimes(1);
    expect(mockPrisma.notificationTemplate.findMany).toHaveBeenCalledWith({
      orderBy: { name: 'asc' },
    });
  });

  it('returns an empty list honestly', async () => {
    mockPrisma.notificationTemplate.findMany.mockResolvedValue([]);

    const response = await getTemplates();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: [] });
  });

  it('returns 500 JSON when the prisma query fails', async () => {
    mockPrisma.notificationTemplate.findMany.mockRejectedValue(new Error('tpl db down'));

    const response = await getTemplates();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'tpl db down' });
  });

  it('returns 500 JSON on a seed failure and never queries templates', async () => {
    mockEnsureSeedData.mockRejectedValue(new Error('seed down'));

    const response = await getTemplates();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'seed down' });
    expect(mockPrisma.notificationTemplate.findMany).not.toHaveBeenCalled();
  });
});

describe('GET /api/notifications/templates/[id]', () => {
  it('returns the template by id', async () => {
    const response = await getTemplateById(
      new Request('http://localhost/api/notifications/templates/tpl-1') as any,
      params('tpl-1'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: TEMPLATE_ROWS[0] });
    expect(mockEnsureSeedData).toHaveBeenCalledTimes(1);
    expect(mockPrisma.notificationTemplate.findUnique).toHaveBeenCalledWith({
      where: { id: 'tpl-1' },
    });
  });

  it('returns 404 naming the resource when missing', async () => {
    mockPrisma.notificationTemplate.findUnique.mockResolvedValue(null);

    const response = await getTemplateById(
      new Request('http://localhost/api/notifications/templates/ghost') as any,
      params('ghost'),
    );
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Notification template not found' });
  });

  it('returns 500 JSON when the prisma lookup fails', async () => {
    mockPrisma.notificationTemplate.findUnique.mockRejectedValue(new Error('tpl lookup down'));

    const response = await getTemplateById(
      new Request('http://localhost/api/notifications/templates/tpl-1') as any,
      params('tpl-1'),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'tpl lookup down' });
  });
});
