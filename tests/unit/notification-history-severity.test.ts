/** @jest-environment node */

// Lib-level tests for the REAL getNotificationHistory / sendNotification
// in src/lib/notifications.ts (wave 31): the severity filter must reach
// the prisma where clause, and sendNotification must persist severity
// on the Notification row. Prisma is fully mocked, following the
// pattern in tests/unit/notification-statistics.test.ts; the logger
// mock is a plain function (jest.clearAllMocks strips jest.fn
// factory-mock implementations — wave 14 lesson).

const mockPrisma = {
  notification: {
    findMany: jest.fn(),
    create: jest.fn(),
  },
  notificationDelivery: {
    create: jest.fn(),
  },
  notificationPreference: {
    findFirst: jest.fn(),
  },
  webhookSubscription: {
    findMany: jest.fn(),
  },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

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

jest.mock('@/lib/webhooks', () => ({
  scheduleWebhookDelivery: jest.fn(),
}));

import { getNotificationHistory, sendNotification } from '@/lib/notifications';

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.notification.findMany.mockResolvedValue([]);
  mockPrisma.notification.create.mockResolvedValue({ id: 'n-1' });
  mockPrisma.notificationDelivery.create.mockResolvedValue({});
});

describe('getNotificationHistory severity filter', () => {
  it('passes severity through to the prisma where clause', async () => {
    await getNotificationHistory({ severity: 'critical' });

    expect(mockPrisma.notification.findMany).toHaveBeenCalledWith({
      where: { severity: 'critical' },
      include: { deliveries: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  });

  it('omits severity from the where clause when no severity filter is given', async () => {
    await getNotificationHistory({});

    const arg = mockPrisma.notification.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({});
    expect(arg.where).not.toHaveProperty('severity');
  });

  it('combines type and severity in the where clause', async () => {
    await getNotificationHistory({ type: 'plant_health', severity: 'warning' });

    const arg = mockPrisma.notification.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ type: 'plant_health', severity: 'warning' });
  });
});

describe('sendNotification severity persistence', () => {
  it('stores severity on the created notification', async () => {
    await sendNotification({
      type: 'plant_health',
      title: 'Check plant',
      message: 'Leaves are curling',
      severity: 'critical',
      channels: ['in_app'],
    });

    expect(mockPrisma.notification.create).toHaveBeenCalledWith({
      data: {
        type: 'plant_health',
        severity: 'critical',
        title: 'Check plant',
        message: 'Leaves are curling',
        metadata: {},
      },
    });
  });
});
