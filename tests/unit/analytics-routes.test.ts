/** @jest-environment node */

// Route tests for the analytics cluster slice 1 (wave 28):
//   GET /api/analytics          — aggregate dashboard numbers
//   GET /api/analytics/stats    — headline counts
//   GET /api/analytics/[...segments] — Reports-tab resource dispatch
// Pattern follows tests/unit/analytics-records-route.test.ts and
// tests/unit/grow-today-route.test.ts: prisma is fully mocked, the
// logger is a plain function (jest.clearAllMocks strips jest.fn
// factory-mock implementations — wave 14 lesson).

const mockPrisma = {
  plant: { count: jest.fn(), findMany: jest.fn() },
  sensor: { count: jest.fn(), create: jest.fn() },
  sensorReading: { count: jest.fn(), findMany: jest.fn() },
  alert: { count: jest.fn(), groupBy: jest.fn() },
  action: { count: jest.fn() },
  plantAnalysis: { count: jest.fn() },
  aPIPerformanceMetrics: { findMany: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

jest.mock('@/lib/seed-data', () => ({ ensureSeedData: async () => {} }));

jest.mock('@/lib/logger', () => ({
  getLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

const mockReports = {
  buildOverview: jest.fn(),
  buildPlantGrowth: jest.fn(),
  buildEnvironmental: jest.fn(),
  buildRealtime: jest.fn(),
  buildInsights: jest.fn(),
  buildFinancial: jest.fn(),
  buildYield: jest.fn(),
  parseDateRange: jest.fn(),
  parseIdList: jest.fn(),
};

jest.mock('@/lib/reports-analytics', () => mockReports);

import { GET as getAnalytics } from '@/app/api/analytics/route';
import { GET as getStats } from '@/app/api/analytics/stats/route';
import { GET as getSegments } from '@/app/api/analytics/[...segments]/route';

const READINGS = [
  { timestamp: new Date('2026-11-28T12:00:00.000Z'), value: 72 },
  { timestamp: new Date('2026-11-28T11:00:00.000Z'), value: 70 },
];

function seedAnalyticsDefaults() {
  mockPrisma.plant.findMany.mockResolvedValue([
    { health: { score: 80 } },
    { health: { score: 60 } },
    { health: null },
  ]);
  mockPrisma.alert.count.mockResolvedValue(3);
  mockPrisma.action.count.mockResolvedValue(5);
  mockPrisma.sensorReading.findMany.mockResolvedValue(READINGS);
  mockPrisma.plantAnalysis.count.mockResolvedValue(2);
  mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue([
    { success: true, responseTime: 100 },
    { success: false, responseTime: 300 },
  ]);
  mockPrisma.alert.groupBy.mockResolvedValue([
    { severity: 'warning', _count: 2 },
    { severity: 'critical', _count: 1 },
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  seedAnalyticsDefaults();
  mockReports.parseDateRange.mockReturnValue({ from: 'FROM', to: 'TO' });
  mockReports.parseIdList.mockReturnValue(['room-1']);
  mockReports.buildOverview.mockResolvedValue({ kind: 'overview' });
  mockReports.buildPlantGrowth.mockResolvedValue({ kind: 'growth' });
  mockReports.buildEnvironmental.mockResolvedValue({ kind: 'environmental' });
  mockReports.buildRealtime.mockResolvedValue({ kind: 'realtime' });
  mockReports.buildInsights.mockResolvedValue({ kind: 'insights' });
  mockReports.buildFinancial.mockResolvedValue({ kind: 'financial' });
  mockReports.buildYield.mockResolvedValue({ kind: 'yield' });
});

describe('GET /api/analytics/stats', () => {
  beforeEach(() => {
    mockPrisma.plant.count.mockResolvedValue(4);
    mockPrisma.sensor.count.mockResolvedValue(2);
    mockPrisma.sensorReading.count.mockResolvedValue(12345);
  });

  it('maps the three counts into the headline payload', async () => {
    const response = await getStats();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.activePlants).toBe(4);
    expect(body.data.activeSensors).toBe(2);
    expect(body.data.totalReadings).toBe(12345);
    expect(typeof body.data.timestamp).toBe('string');
  });

  it('counts only active plants and enabled sensors', async () => {
    await getStats();
    expect(mockPrisma.plant.count).toHaveBeenCalledWith({ where: { isActive: true } });
    expect(mockPrisma.sensor.count).toHaveBeenCalledWith({ where: { enabled: true } });
    expect(mockPrisma.sensorReading.count).toHaveBeenCalledWith();
  });
});

describe('GET /api/analytics', () => {
  it('aggregates plants, sensors, automation and api metrics', async () => {
    const response = await getAnalytics(new Request('http://localhost/api/analytics'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('24h');

    // health average counts a null health as 0: (80 + 60 + 0) / 3
    expect(body.data.plants.totalPlants).toBe(3);
    expect(body.data.plants.healthAvg).toBeCloseTo(140 / 3);
    expect(body.data.plants.issuesOpen).toBe(3);
    expect(body.data.plants.analysesCount).toBe(2);

    expect(body.data.sensors.totalReadings).toBe(2);
    expect(body.data.sensors.uptime).toBe(0.99);
    expect(body.data.sensors.anomalies).toBe(3);
    expect(body.data.sensors.alertsBySeverity).toEqual([
      { severity: 'warning', _count: 2 },
      { severity: 'critical', _count: 1 },
    ]);
    // chart data is re-ordered oldest-first for display
    expect(body.data.sensors.chartData.map((p: any) => p.value)).toEqual([70, 72]);

    expect(body.data.automation.actionsToday).toBe(5);

    expect(body.data.api.totalRequests).toBe(2);
    expect(body.data.api.successRate).toBe(50);
    expect(body.data.api.avgResponseTime).toBe(200);
  });

  it('reports honest zeros when there is no data at all', async () => {
    mockPrisma.plant.findMany.mockResolvedValue([]);
    mockPrisma.sensorReading.findMany.mockResolvedValue([]);
    mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue([]);

    const response = await getAnalytics(new Request('http://localhost/api/analytics'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.plants.healthAvg).toBe(0);
    expect(body.data.plants.totalPlants).toBe(0);
    expect(body.data.sensors.uptime).toBe(0);
    expect(body.data.sensors.chartData).toEqual([]);
    expect(body.data.api.successRate).toBe(0);
    expect(body.data.api.avgResponseTime).toBe(0);
  });

  it('windows every count by the requested timeframe', async () => {
    await getAnalytics(new Request('http://localhost/api/analytics?timeframe=7d'));

    const alertWhere = mockPrisma.alert.count.mock.calls[0][0].where;
    const expectedStart = new Date();
    expectedStart.setDate(expectedStart.getDate() - 7);
    expectedStart.setHours(0, 0, 0, 0);
    expect(alertWhere.createdAt.gte).toEqual(expectedStart);
    expect(alertWhere.createdAt.lte).toBeInstanceOf(Date);
    // readings are capped and newest-first
    const readingArg = mockPrisma.sensorReading.findMany.mock.calls[0][0];
    expect(readingArg.take).toBe(100);
    expect(readingArg.orderBy).toEqual({ timestamp: 'desc' });
  });

  it('falls back to the 24h window for an unknown timeframe', async () => {
    const response = await getAnalytics(
      new Request('http://localhost/api/analytics?timeframe=bogus'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.timeframe).toBe('bogus');
    const alertWhere = mockPrisma.alert.count.mock.calls[0][0].where;
    const expectedStart = new Date();
    expectedStart.setDate(expectedStart.getDate() - 1);
    expectedStart.setHours(0, 0, 0, 0);
    expect(alertWhere.createdAt.gte).toEqual(expectedStart);
  });

  it('returns 500 JSON when a query fails', async () => {
    mockPrisma.plant.findMany.mockRejectedValue(new Error('db down'));

    const response = await getAnalytics(new Request('http://localhost/api/analytics'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to fetch analytics data');
    expect(body.message).toBe('db down');
  });
});

describe('GET /api/analytics/[...segments]', () => {
  const call = (segments: string[], qs = '') =>
    getSegments(new Request(`http://localhost/api/analytics/${segments.join('/')}${qs}`), {
      params: Promise.resolve({ segments }),
    });

  it('dispatches overview with the parsed range and room ids', async () => {
    const response = await call(['overview']);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ kind: 'overview' });
    expect(mockReports.buildOverview).toHaveBeenCalledWith({ from: 'FROM', to: 'TO' }, ['room-1']);
    expect(mockReports.parseIdList).toHaveBeenCalledWith(expect.any(URLSearchParams), 'rooms', 'roomIds');
  });

  it('dispatches plants/growth with every parsed id list', async () => {
    const response = await call(['plants', 'growth']);
    const body = await response.json();

    expect(body).toEqual({ kind: 'growth' });
    expect(mockReports.buildPlantGrowth).toHaveBeenCalledWith(
      { from: 'FROM', to: 'TO' },
      { plantIds: ['room-1'], strainIds: ['room-1'], roomIds: ['room-1'], growthStages: ['room-1'] },
    );
  });

  it('dispatches environmental and insights and realtime', async () => {
    expect(await (await call(['environmental'])).json()).toEqual({ kind: 'environmental' });
    expect(await (await call(['insights'])).json()).toEqual({ kind: 'insights' });
    expect(await (await call(['realtime'])).json()).toEqual({ kind: 'realtime' });
    expect(mockReports.buildRealtime).toHaveBeenCalledWith();
  });

  it('dispatches financial and yield to their persisted builders', async () => {
    const financial = await call(['financial']);
    expect(await financial.json()).toEqual({ kind: 'financial' });
    expect(mockReports.buildFinancial).toHaveBeenCalledWith(
      { from: 'FROM', to: 'TO' },
      { roomIds: ['room-1'], periodType: 'monthly' },
    );

    const yieldRes = await call(['yield']);
    expect(await yieldRes.json()).toEqual({ kind: 'yield' });
    expect(mockReports.buildYield).toHaveBeenCalledWith(
      { from: 'FROM', to: 'TO' },
      { strainIds: ['room-1'], roomIds: ['room-1'] },
    );
  });

  it('answers predictions with an honest empty list', async () => {
    const response = await call(['predictions']);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it('answers an unknown resource with available:false naming the resource', async () => {
    const body = await (await call(['bogus', 'thing'])).json();
    expect(body.available).toBe(false);
    expect(body.message).toContain("bogus/thing");
  });

  it('returns 500 naming the resource when a builder fails', async () => {
    mockReports.buildOverview.mockRejectedValue(new Error('agg boom'));

    const response = await call(['overview']);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain('overview');
  });
});
