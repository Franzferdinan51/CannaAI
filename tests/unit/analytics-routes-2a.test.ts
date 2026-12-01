/** @jest-environment node */

// Route tests for the analytics cluster slice 2a (wave 29):
//   GET /api/analytics/metrics      — raw metrics + aggregations + summary
//   GET /api/analytics/performance  — API performance metrics + trends
//   GET /api/analytics/plant-health — plant health analytics + trends
//   GET /api/analytics/thresholds   — alert thresholds list
// Pattern follows analytics-routes.test.ts (wave 28): prisma is fully
// mocked, the logger is a plain function (jest.clearAllMocks strips
// jest.fn factory-mock implementations — wave 14 lesson).

const mockPrisma = {
  metric: { findMany: jest.fn() },
  dataAggregation: { findMany: jest.fn() },
  aPIPerformanceMetrics: { findMany: jest.fn() },
  plantHealthAnalytics: { findMany: jest.fn() },
  plant: { findMany: jest.fn(), findUnique: jest.fn() },
  alertThreshold: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

jest.mock('@/lib/logger', () => ({
  getLogger: () => {
    const logger: any = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    // route-thresholds.ts calls getLogger().child({ tag }) at module scope.
    logger.child = () => logger;
    return logger;
  },
}));

// performance + plant-health build conditional raw fragments with
// Prisma.sql / Prisma.empty; the handler only interpolates them into
// the $queryRaw template, so inert stand-ins are enough.
jest.mock('@prisma/client', () => ({
  Prisma: {
    sql: (...args: any[]) => ({ sqlArgs: args }),
    empty: { __prismaEmpty: true },
  },
}));

import { GET as getMetrics } from '@/app/api/analytics/metrics/route';
import { GET as getPerformance } from '@/app/api/analytics/performance/route';
import { GET as getPlantHealth } from '@/app/api/analytics/plant-health/route';
import { GET as getThresholds } from '@/app/api/analytics/thresholds/route';

const DAY_MS = 24 * 60 * 60 * 1000;

// Asserts a [start, end] window spans startOfDay(end - N days): the gap
// is between N and N+1 days because start is truncated to midnight.
function expectStartOfDayWindow(startIso: string, endIso: string, days: number) {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  expect(end - start).toBeGreaterThanOrEqual(days * DAY_MS);
  expect(end - start).toBeLessThan((days + 1) * DAY_MS);
}

const METRIC_ROWS = [
  { name: 'temperature', category: 'env', value: 10, timestamp: new Date('2026-11-29T12:00:00.000Z') },
  { name: 'temperature', category: 'env', value: 20, timestamp: new Date('2026-11-29T11:00:00.000Z') },
  { name: 'humidity', category: 'env', value: 30, timestamp: new Date('2026-11-29T10:00:00.000Z') },
];

const PERF_ROWS = [
  { endpoint: '/api/plants', method: 'GET', statusCode: 200, responseTime: 100, success: true, errorMessage: null, timestamp: new Date('2026-11-29T12:00:00.000Z') },
  { endpoint: '/api/plants', method: 'GET', statusCode: 500, responseTime: 300, success: false, errorMessage: 'boom', timestamp: new Date('2026-11-29T11:00:00.000Z') },
  { endpoint: '/api/sensors', method: 'POST', statusCode: 404, responseTime: 200, success: false, errorMessage: null, timestamp: new Date('2026-11-29T10:00:00.000Z') },
];

const HEALTH_ROWS = [
  { id: 'h1', plantId: 'p1', healthScore: 90, healthStatus: 'healthy', issues: [{ type: 'nutrient' }, { type: 'pest' }], recommendations: [], timestamp: new Date('2026-11-29T12:00:00.000Z') },
  { id: 'h2', plantId: 'p1', healthScore: 80, healthStatus: 'healthy', issues: { type: 'nutrient' }, recommendations: [], timestamp: new Date('2026-11-28T12:00:00.000Z') },
  { id: 'h3', plantId: 'p2', healthScore: 70, healthStatus: 'warning', issues: null, recommendations: [], timestamp: new Date('2026-11-27T12:00:00.000Z') },
];

function seedDefaults() {
  mockPrisma.metric.findMany.mockResolvedValue(METRIC_ROWS);
  mockPrisma.dataAggregation.findMany.mockResolvedValue([{ period: 'hourly', avg: 20 }]);
  mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue(PERF_ROWS);
  mockPrisma.$queryRaw.mockResolvedValue([]);
  mockPrisma.plantHealthAnalytics.findMany.mockResolvedValue(HEALTH_ROWS);
  mockPrisma.plant.findMany.mockResolvedValue([
    { id: 'p1', name: 'Plant One', stage: 'veg' },
    { id: 'p2', name: 'Plant Two', stage: 'flower' },
  ]);
  mockPrisma.plant.findUnique.mockResolvedValue(null);
  mockPrisma.alertThreshold.findMany.mockResolvedValue([
    { id: 't1', name: 'High temp', metric: 'temperature', enabled: true },
    { id: 't2', name: 'Low humidity', metric: 'humidity', enabled: false },
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  seedDefaults();
});

describe('GET /api/analytics/metrics', () => {
  it('returns metrics, aggregations and summary math for the default 24h window', async () => {
    const response = await getMetrics(new Request('http://localhost/api/analytics/metrics'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('24h');
    expect(body.data.metrics).toHaveLength(3);
    expect(body.data.aggregated).toEqual([{ period: 'hourly', avg: 20 }]);
    expect(body.data.summary).toEqual({
      totalMetrics: 3,
      avgValue: 20,
      minValue: 10,
      maxValue: 30,
      uniqueMetrics: 2,
    });
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 1);

    // raw metrics: newest-first, capped at 1000, windowed by timestamp
    const metricArg = mockPrisma.metric.findMany.mock.calls[0][0];
    expect(metricArg.orderBy).toEqual({ timestamp: 'desc' });
    expect(metricArg.take).toBe(1000);
    expect(metricArg.where.timestamp.gte).toBeInstanceOf(Date);
    expect(metricArg.where.timestamp.lte).toBeInstanceOf(Date);
    expect(metricArg.where.name).toBeUndefined();
    expect(metricArg.where.category).toBeUndefined();
    // the 24h timeframe is the only one that reads hourly aggregations
    const aggArg = mockPrisma.dataAggregation.findMany.mock.calls[0][0];
    expect(aggArg.where.period).toBe('hourly');
    expect(aggArg.orderBy).toEqual({ timestamp: 'asc' });
  });

  it('reports honest zeros when there are no metrics', async () => {
    mockPrisma.metric.findMany.mockResolvedValue([]);
    mockPrisma.dataAggregation.findMany.mockResolvedValue([]);

    const response = await getMetrics(new Request('http://localhost/api/analytics/metrics'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.metrics).toEqual([]);
    expect(body.data.aggregated).toEqual([]);
    expect(body.data.summary).toEqual({
      totalMetrics: 0,
      avgValue: 0,
      minValue: 0,
      maxValue: 0,
      uniqueMetrics: 0,
    });
  });

  it('filters by metric and category params and windows 7d aggregations daily', async () => {
    const response = await getMetrics(
      new Request('http://localhost/api/analytics/metrics?timeframe=7d&metric=temperature&category=env'),
    );
    const body = await response.json();

    expect(body.data.timeframe).toBe('7d');
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 7);
    const metricArg = mockPrisma.metric.findMany.mock.calls[0][0];
    expect(metricArg.where.name).toBe('temperature');
    expect(metricArg.where.category).toBe('env');
    expect(mockPrisma.dataAggregation.findMany.mock.calls[0][0].where.period).toBe('daily');
  });

  it('falls back to the 1-day window for an unknown timeframe but echoes it back', async () => {
    const response = await getMetrics(
      new Request('http://localhost/api/analytics/metrics?timeframe=bogus'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.timeframe).toBe('bogus');
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 1);
    // unknown timeframes still read daily aggregations
    expect(mockPrisma.dataAggregation.findMany.mock.calls[0][0].where.period).toBe('daily');
  });

  it("windows '1h' to exactly one hour ago (wave 30 fix)", async () => {
    const response = await getMetrics(
      new Request('http://localhost/api/analytics/metrics?timeframe=1h'),
    );
    const body = await response.json();

    const start = new Date(body.data.dateRange.start);
    const end = new Date(body.data.dateRange.end);
    // wave 29 pinned startOfHour(subDays(end, 1)) — a ~24h window
    // wearing a 1h label; the window is now a true hour, matching
    // the performance route
    expect(end.getTime() - start.getTime()).toBe(60 * 60 * 1000);
  });

  it('slices the returned metrics to 100 but summarises the full result set', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      name: 'temperature',
      category: 'env',
      value: i + 1,
      timestamp: new Date('2026-11-29T12:00:00.000Z'),
    }));
    mockPrisma.metric.findMany.mockResolvedValue(many);

    const response = await getMetrics(new Request('http://localhost/api/analytics/metrics'));
    const body = await response.json();

    expect(body.data.metrics).toHaveLength(100);
    expect(body.data.metrics[0].value).toBe(1);
    expect(body.data.summary.totalMetrics).toBe(150);
    expect(body.data.summary.avgValue).toBeCloseTo(75.5);
    expect(body.data.summary.minValue).toBe(1);
    expect(body.data.summary.maxValue).toBe(150);
    expect(body.data.summary.uniqueMetrics).toBe(1);
  });

  it('returns 500 JSON when the metrics query fails', async () => {
    mockPrisma.metric.findMany.mockRejectedValue(new Error('db down'));

    const response = await getMetrics(new Request('http://localhost/api/analytics/metrics'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to fetch metrics');
    expect(body.message).toBe('db down');
  });

  it('returns 500 with Unknown error when the aggregation query throws a non-Error', async () => {
    mockPrisma.dataAggregation.findMany.mockRejectedValue('agg boom');

    const response = await getMetrics(new Request('http://localhost/api/analytics/metrics'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe('Failed to fetch metrics');
    expect(body.message).toBe('Unknown error');
  });
});

describe('GET /api/analytics/performance', () => {
  it('computes summary, distributions, endpoint stats, slowest and top errors', async () => {
    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('24h');
    expect(body.data.summary).toEqual({
      totalRequests: 3,
      successfulRequests: 1,
      failedRequests: 2,
      successRate: 33.33,
      avgResponseTime: 200,
      minResponseTime: 100,
      maxResponseTime: 300,
      // sorted times [100, 200, 300]; index floor(3 * 0.95) = 2
      p95ResponseTime: 300,
      statusCodeDistribution: { 200: 1, 404: 1, 500: 1 },
    });

    const plants = body.data.endpointStats.find((s: any) => s.endpoint === '/api/plants');
    expect(plants.count).toBe(2);
    expect(plants.method).toBe('GET');
    expect(plants.totalResponseTime).toBe(400);
    expect(plants.avgResponseTime).toBe(200);
    expect(plants.successCount).toBe(1);
    expect(plants.errorCount).toBe(1);
    expect(plants.successRate).toBe(50);
    const sensors = body.data.endpointStats.find((s: any) => s.endpoint === '/api/sensors');
    expect(sensors.count).toBe(1);
    expect(sensors.successRate).toBe(0);

    // slowest first; the in-place sort also reorders the returned metrics
    expect(body.data.slowestRequests.map((m: any) => m.responseTime)).toEqual([300, 200, 100]);
    expect(body.data.metrics.map((m: any) => m.responseTime)).toEqual([300, 200, 100]);

    // a missing errorMessage falls back to `Status <code>`; ties keep both
    expect(body.data.topErrors).toHaveLength(2);
    expect(body.data.topErrors).toContainEqual({ error: 'boom', count: 1 });
    expect(body.data.topErrors).toContainEqual({ error: 'Status 404', count: 1 });

    expect(body.data.trends).toEqual([]);
    const findArg = mockPrisma.aPIPerformanceMetrics.findMany.mock.calls[0][0];
    expect(findArg.orderBy).toEqual({ timestamp: 'desc' });
    expect(findArg.take).toBe(1000);
    expect(findArg.where.endpoint).toBeUndefined();
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 1);
  });

  it('reports honest zeros when there are no performance rows', async () => {
    mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue([]);

    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.summary).toEqual({
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      successRate: 0,
      avgResponseTime: 0,
      minResponseTime: 0,
      maxResponseTime: 0,
      p95ResponseTime: 0,
      statusCodeDistribution: {},
    });
    expect(body.data.endpointStats).toEqual([]);
    expect(body.data.slowestRequests).toEqual([]);
    expect(body.data.topErrors).toEqual([]);
    expect(body.data.metrics).toEqual([]);
  });

  it('filters by the endpoint param', async () => {
    await getPerformance(
      new Request('http://localhost/api/analytics/performance?endpoint=/api/plants'),
    );

    const findArg = mockPrisma.aPIPerformanceMetrics.findMany.mock.calls[0][0];
    expect(findArg.where.endpoint).toBe('/api/plants');
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
  });

  it("windows '1h' to exactly one hour ago (unlike the metrics route)", async () => {
    const response = await getPerformance(
      new Request('http://localhost/api/analytics/performance?timeframe=1h'),
    );
    const body = await response.json();

    const start = new Date(body.data.dateRange.start).getTime();
    const end = new Date(body.data.dateRange.end).getTime();
    expect(end - start).toBe(60 * 60 * 1000);
  });

  it('falls back to the 1-day window for an unknown timeframe but echoes it back', async () => {
    const response = await getPerformance(
      new Request('http://localhost/api/analytics/performance?timeframe=bogus'),
    );
    const body = await response.json();

    expect(body.data.timeframe).toBe('bogus');
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 1);
  });

  it('converts BigInt trend counts to numbers, defaulting a null successCount to 0', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { hour: '2026-11-29 12:00:00', endpoint: '/api/plants', avgResponseTime: 123.5, requestCount: BigInt(5), successCount: BigInt(4) },
      { hour: '2026-11-29 13:00:00', endpoint: '/api/plants', avgResponseTime: 99, requestCount: BigInt(2), successCount: null },
    ]);

    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.trends[0].requestCount).toBe(5);
    expect(body.data.trends[0].successCount).toBe(4);
    expect(body.data.trends[1].requestCount).toBe(2);
    expect(body.data.trends[1].successCount).toBe(0);
  });

  it('picks the max as p95 for a 20-row set (index floor(20 * 0.95) = 19)', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      endpoint: '/api/plants',
      method: 'GET',
      statusCode: 200,
      responseTime: (i + 1) * 10,
      success: true,
      errorMessage: null,
      timestamp: new Date('2026-11-29T12:00:00.000Z'),
    }));
    mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue(rows);

    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(body.data.summary.p95ResponseTime).toBe(200);
    expect(body.data.slowestRequests).toHaveLength(10);
    expect(body.data.slowestRequests[0].responseTime).toBe(200);
  });

  it('returns 500 JSON when the metrics query fails', async () => {
    mockPrisma.aPIPerformanceMetrics.findMany.mockRejectedValue(new Error('perf db down'));

    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to fetch performance metrics');
    expect(body.message).toBe('perf db down');
  });

  it('returns 500 JSON when the trends raw query fails', async () => {
    mockPrisma.$queryRaw.mockRejectedValue(new Error('raw boom'));

    const response = await getPerformance(new Request('http://localhost/api/analytics/performance'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe('Failed to fetch performance metrics');
    expect(body.message).toBe('raw boom');
  });
});

describe('GET /api/analytics/plant-health', () => {
  it('enriches rows with plant info and computes summary, distribution and top issues', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { date: '2026-11-29', avgScore: 85, minScore: 70, maxScore: 90, count: BigInt(3) },
    ]);

    const response = await getPlantHealth(new Request('http://localhost/api/analytics/plant-health'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('7d');
    expectStartOfDayWindow(body.data.dateRange.start, body.data.dateRange.end, 7);

    expect(body.data.healthData).toHaveLength(3);
    expect(body.data.healthData[0].plant).toEqual({ id: 'p1', name: 'Plant One', stage: 'veg' });
    expect(body.data.healthData[2].plant).toEqual({ id: 'p2', name: 'Plant Two', stage: 'flower' });

    expect(body.data.summary.avgHealthScore).toBe(80);
    expect(body.data.summary.totalAnalyses).toBe(3);
    expect(body.data.summary.statusDistribution).toEqual({ healthy: 2, warning: 1 });
    // BigInt trend counts are converted to plain numbers
    expect(body.data.summary.trendData).toEqual([
      { date: '2026-11-29', avgScore: 85, minScore: 70, maxScore: 90, count: 3 },
    ]);

    // issues may be an array or a single object; both are counted by type
    expect(body.data.topIssues).toEqual([
      { issue: 'nutrient', count: 2 },
      { issue: 'pest', count: 1 },
    ]);

    // no plantId param: no per-plant stats and no findUnique call
    expect(body.data.plantStats).toBeNull();
    expect(mockPrisma.plant.findUnique).not.toHaveBeenCalled();

    // health rows are fetched with the minimal select, newest-first, cap 200
    const healthArg = mockPrisma.plantHealthAnalytics.findMany.mock.calls[0][0];
    expect(healthArg.take).toBe(200);
    expect(healthArg.orderBy).toEqual({ timestamp: 'desc' });
    expect(healthArg.select).toEqual({
      id: true,
      plantId: true,
      healthScore: true,
      healthStatus: true,
      issues: true,
      recommendations: true,
      timestamp: true,
    });
    expect(healthArg.where.plantId).toBeUndefined();
    // plants are batch-fetched once for the distinct plant ids present
    expect(mockPrisma.plant.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['p1', 'p2'] } },
      select: { id: true, name: true, stage: true },
    });
  });

  it('reports honest zeros when there is no health data', async () => {
    mockPrisma.plantHealthAnalytics.findMany.mockResolvedValue([]);
    mockPrisma.plant.findMany.mockResolvedValue([]);

    const response = await getPlantHealth(new Request('http://localhost/api/analytics/plant-health'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.healthData).toEqual([]);
    expect(body.data.summary).toEqual({
      avgHealthScore: 0,
      totalAnalyses: 0,
      statusDistribution: {},
      trendData: [],
    });
    expect(body.data.topIssues).toEqual([]);
    expect(body.data.plantStats).toBeNull();
    // the batch plant fetch still runs, with an empty id list
    expect(mockPrisma.plant.findMany).toHaveBeenCalledWith({
      where: { id: { in: [] } },
      select: { id: true, name: true, stage: true },
    });
  });

  it('filters by plantId and builds plantStats when the plant exists', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Plant One',
      stage: 'veg',
      strain: { id: 's1', name: 'Strain A' },
      health: { score: 88 },
      analyses: [{ id: 'a1' }, { id: 'a2' }],
    });

    const response = await getPlantHealth(
      new Request('http://localhost/api/analytics/plant-health?plantId=p1'),
    );
    const body = await response.json();

    const healthArg = mockPrisma.plantHealthAnalytics.findMany.mock.calls[0][0];
    expect(healthArg.where.plantId).toBe('p1');
    expect(mockPrisma.plant.findUnique).toHaveBeenCalledWith({
      where: { id: 'p1' },
      include: {
        strain: true,
        analyses: { orderBy: { createdAt: 'desc' }, take: 10 },
      },
    });
    expect(body.data.plantStats).toEqual({
      plant: { id: 'p1', name: 'Plant One', stage: 'veg', strain: { id: 's1', name: 'Strain A' } },
      totalAnalyses: 2,
      currentHealth: { score: 88 },
    });
  });

  it('leaves plantStats null when plantId names a missing plant', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue(null);

    const response = await getPlantHealth(
      new Request('http://localhost/api/analytics/plant-health?plantId=ghost'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.plantStats).toBeNull();
  });

  it('ignores issues without a type and null issues when counting top issues', async () => {
    mockPrisma.plantHealthAnalytics.findMany.mockResolvedValue([
      { id: 'h1', plantId: 'p1', healthScore: 50, healthStatus: 'critical', issues: [{ note: 'no type' }, { type: 'pest' }], recommendations: [], timestamp: new Date('2026-11-29T12:00:00.000Z') },
      { id: 'h2', plantId: 'p1', healthScore: 60, healthStatus: 'warning', issues: null, recommendations: [], timestamp: new Date('2026-11-28T12:00:00.000Z') },
    ]);

    const response = await getPlantHealth(new Request('http://localhost/api/analytics/plant-health'));
    const body = await response.json();

    expect(body.data.topIssues).toEqual([{ issue: 'pest', count: 1 }]);
  });

  it('leaves plant undefined on rows whose plant was not batch-fetched', async () => {
    mockPrisma.plantHealthAnalytics.findMany.mockResolvedValue([
      { id: 'h9', plantId: 'p-unknown', healthScore: 42, healthStatus: 'warning', issues: [], recommendations: [], timestamp: new Date('2026-11-29T12:00:00.000Z') },
    ]);
    mockPrisma.plant.findMany.mockResolvedValue([]);

    const response = await getPlantHealth(new Request('http://localhost/api/analytics/plant-health'));
    const body = await response.json();

    // plantMap.get() misses return undefined (dropped by JSON), not null
    expect(body.data.healthData[0].plant).toBeUndefined();
  });

  it('windows 30d on request and falls back to 7d for an unknown timeframe', async () => {
    const res30 = await getPlantHealth(
      new Request('http://localhost/api/analytics/plant-health?timeframe=30d'),
    );
    const body30 = await res30.json();
    expect(body30.data.timeframe).toBe('30d');
    expectStartOfDayWindow(body30.data.dateRange.start, body30.data.dateRange.end, 30);

    const resBogus = await getPlantHealth(
      new Request('http://localhost/api/analytics/plant-health?timeframe=bogus'),
    );
    const bodyBogus = await resBogus.json();
    expect(bodyBogus.data.timeframe).toBe('bogus');
    expectStartOfDayWindow(bodyBogus.data.dateRange.start, bodyBogus.data.dateRange.end, 7);
  });

  it('returns 500 JSON when the health query fails', async () => {
    mockPrisma.plantHealthAnalytics.findMany.mockRejectedValue(new Error('health db down'));

    const response = await getPlantHealth(new Request('http://localhost/api/analytics/plant-health'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to fetch plant health analytics');
    expect(body.message).toBe('health db down');
  });
});

describe('GET /api/analytics/thresholds', () => {
  it('returns every threshold ordered by metric with no filters by default', async () => {
    const response = await getThresholds(new Request('http://localhost/api/analytics/thresholds'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual([
      { id: 't1', name: 'High temp', metric: 'temperature', enabled: true },
      { id: 't2', name: 'Low humidity', metric: 'humidity', enabled: false },
    ]);
    expect(mockPrisma.alertThreshold.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { metric: 'asc' },
    });
  });

  it('returns an empty list when no thresholds exist', async () => {
    mockPrisma.alertThreshold.findMany.mockResolvedValue([]);

    const response = await getThresholds(new Request('http://localhost/api/analytics/thresholds'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([]);
  });

  it('filters by the metric param', async () => {
    await getThresholds(new Request('http://localhost/api/analytics/thresholds?metric=temperature'));

    expect(mockPrisma.alertThreshold.findMany).toHaveBeenCalledWith({
      where: { metric: 'temperature' },
      orderBy: { metric: 'asc' },
    });
  });

  it("parses enabled=true as true and enabled=false as false", async () => {
    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=true'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[0][0].where).toEqual({ enabled: true });

    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=false'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[1][0].where).toEqual({ enabled: false });
  });

  it('accepts the common boolean spellings for enabled (wave 30 fix)', async () => {
    // wave 29 pinned enabled=yes parsing as false; yes/1 now parse as
    // true and no/0 as false
    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=yes'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[0][0].where).toEqual({ enabled: true });

    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=1'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[1][0].where).toEqual({ enabled: true });

    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=no'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[2][0].where).toEqual({ enabled: false });

    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=0'));
    expect(mockPrisma.alertThreshold.findMany.mock.calls[3][0].where).toEqual({ enabled: false });
  });

  it('ignores an unrecognized enabled value instead of filtering on false', async () => {
    await getThresholds(new Request('http://localhost/api/analytics/thresholds?enabled=banana'));

    expect(mockPrisma.alertThreshold.findMany.mock.calls[0][0].where).toEqual({});
  });

  it('combines metric and enabled filters', async () => {
    await getThresholds(
      new Request('http://localhost/api/analytics/thresholds?metric=humidity&enabled=false'),
    );

    expect(mockPrisma.alertThreshold.findMany).toHaveBeenCalledWith({
      where: { metric: 'humidity', enabled: false },
      orderBy: { metric: 'asc' },
    });
  });

  it('returns 500 JSON when the thresholds query fails', async () => {
    mockPrisma.alertThreshold.findMany.mockRejectedValue(new Error('threshold db down'));

    const response = await getThresholds(new Request('http://localhost/api/analytics/thresholds'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to fetch alert thresholds');
    expect(body.message).toBe('threshold db down');
  });

  it('returns 500 with Unknown error when the failure is not an Error', async () => {
    mockPrisma.alertThreshold.findMany.mockRejectedValue('plain string failure');

    const response = await getThresholds(new Request('http://localhost/api/analytics/thresholds'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).toBe('Failed to fetch alert thresholds');
    expect(body.message).toBe('Unknown error');
  });
});
