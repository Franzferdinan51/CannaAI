/** @jest-environment node */

const mockPrisma = {
  alert: {
    findMany: jest.fn(),
    count: jest.fn(),
    deleteMany: jest.fn(),
  },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/seed-data', () => ({ ensureSeedData: async () => {} }));
jest.mock('@/lib/logger', () => ({
  getLogger: () => ({
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { GET as getAlerts, DELETE as deleteAlerts } from '@/app/api/alerts/route';

beforeEach(() => jest.clearAllMocks());

describe('GET /api/alerts', () => {
  it('returns recent alerts with an unacknowledged count', async () => {
    mockPrisma.alert.findMany.mockResolvedValue([{ id: 'a1', acknowledged: false }]);
    mockPrisma.alert.count.mockResolvedValue(3);

    const res = await getAlerts();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual(expect.objectContaining({ success: true, count: 1, unacknowledgedCount: 3 }));
  });
});

describe('DELETE /api/alerts', () => {
  it('clears every alert when no filter is given', async () => {
    mockPrisma.alert.deleteMany.mockResolvedValue({ count: 4 });
    const res = await deleteAlerts(new Request('http://localhost/api/alerts', { method: 'DELETE' }) as any);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual(expect.objectContaining({ success: true, deleted: 4 }));
    expect(mockPrisma.alert.deleteMany).toHaveBeenCalledWith({ where: undefined });
  });

  it('supports clearing only unacknowledged alerts', async () => {
    mockPrisma.alert.deleteMany.mockResolvedValue({ count: 2 });
    await deleteAlerts(new Request('http://localhost/api/alerts?acknowledged=false', { method: 'DELETE' }) as any);
    expect(mockPrisma.alert.deleteMany).toHaveBeenCalledWith({ where: { acknowledged: false } });
  });

  it('supports clearing specific ids and rejects empty ids', async () => {
    mockPrisma.alert.deleteMany.mockResolvedValue({ count: 1 });
    await deleteAlerts(new Request('http://localhost/api/alerts?ids=a1,a2', { method: 'DELETE' }) as any);
    expect(mockPrisma.alert.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['a1', 'a2'] } } });

    const bad = await deleteAlerts(new Request('http://localhost/api/alerts?ids=,,', { method: 'DELETE' }) as any);
    expect(bad.status).toBe(400);
  });

  it('returns 500 when the database fails', async () => {
    mockPrisma.alert.deleteMany.mockRejectedValue(new Error('boom'));
    const res = await deleteAlerts(new Request('http://localhost/api/alerts', { method: 'DELETE' }) as any);
    expect(res.status).toBe(500);
  });
});
