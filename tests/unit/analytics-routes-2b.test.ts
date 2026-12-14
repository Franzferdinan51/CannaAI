/** @jest-environment node */

// Route tests for the analytics cluster slice 2b (wave 29):
//   GET/DELETE /api/analytics/reports
//   GET        /api/analytics/reports-optimized
//   GET/POST   /api/analytics/sensors
//   GET/POST   /api/analytics/sensors-optimized
//   GET        /api/analytics/export
// Pattern follows wave29/analytics-routes.test.ts: prisma is fully
// mocked, the logger is a plain function (jest.clearAllMocks strips
// jest.fn factory-mock implementations — wave 14 lesson), and the
// db-monitoring / db-optimization helpers that must keep working
// across clearAllMocks are plain functions, not jest.fn.

const mockPrisma = {
  dailyReport: { findUnique: jest.fn(), upsert: jest.fn(), create: jest.fn(), delete: jest.fn() },
  alert: { count: jest.fn(), findMany: jest.fn() },
  action: { count: jest.fn() },
  plantAnalysis: { count: jest.fn() },
  sensorReading: { count: jest.fn() },
  sensor: { count: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
  plantHealthAnalytics: { aggregate: jest.fn(), groupBy: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  aPIPerformanceMetrics: { aggregate: jest.fn(), groupBy: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  sensorAnalytics: { findMany: jest.fn(), create: jest.fn(), count: jest.fn() },
  metric: { findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

jest.mock('@/lib/logger', () => ({
  getLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

// trackPrismaQuery must actually invoke the callback; a plain async
// function survives jest.clearAllMocks.
jest.mock('@/lib/db-monitoring', () => ({
  trackPrismaQuery: async (_name: string, fn: () => unknown) => fn(),
}));

const mockPaginate = jest.fn();

jest.mock('@/lib/db-optimization', () => ({
  QueryBuilder: {
    timeRange: (field: string, start: Date, end: Date) => ({
      [field]: { gte: start, lte: end },
    }),
  },
  paginate: mockPaginate,
  optimizeInclude: (include: unknown) => include,
}));

jest.mock('@prisma/client', () => ({
  Prisma: {
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    empty: {},
    join: (values: unknown[]) => ({ values }),
  },
}));

import { GET as getReports, DELETE as deleteReport } from '@/app/api/analytics/reports/route';
import { GET as getReportsOpt } from '@/app/api/analytics/reports-optimized/route';
import { GET as getSensors, POST as postSensor } from '@/app/api/analytics/sensors/route';
import { GET as getSensorsOpt, POST as postSensorOpt } from '@/app/api/analytics/sensors-optimized/route';
import { GET as getExport } from '@/app/api/analytics/export/route';

// ---------------------------------------------------------------------------
// Shared seeds
// ---------------------------------------------------------------------------

const CACHED_REPORT = { id: 'rep-1', alertsCount: 9, summary: { alerts: 9 } };

function seedReportsFresh() {
  mockPrisma.dailyReport.findUnique.mockResolvedValue(null);
  mockPrisma.alert.count.mockResolvedValue(2);
  mockPrisma.action.count.mockResolvedValue(3);
  mockPrisma.plantAnalysis.count.mockResolvedValue(4);
  mockPrisma.sensorReading.count.mockResolvedValue(10);
  mockPrisma.sensor.count.mockResolvedValue(6);
  mockPrisma.plantHealthAnalytics.aggregate.mockResolvedValue({
    _count: 4,
    _avg: { healthScore: 85.123 },
  });
  mockPrisma.aPIPerformanceMetrics.aggregate.mockResolvedValue({
    _count: 10,
    _avg: { responseTime: 120.456 },
  });
  mockPrisma.plantHealthAnalytics.groupBy.mockResolvedValue([
    { healthStatus: 'healthy', _count: { healthStatus: 3 } },
    { healthStatus: 'stressed', _count: { healthStatus: 1 } },
  ]);
  mockPrisma.aPIPerformanceMetrics.groupBy.mockImplementation(async (args: any) => {
    const field = args.by[0];
    if (field === 'statusCode') {
      return [
        { statusCode: 200, _count: { statusCode: 8 } },
        { statusCode: 500, _count: { statusCode: 2 } },
      ];
    }
    if (field === 'endpoint') {
      return [
        { endpoint: '/api/plants', _count: { endpoint: 7 } },
        { endpoint: '/api/sensors', _count: { endpoint: 3 } },
      ];
    }
    // by: ['success']
    return [
      { success: true, _count: { success: 8 } },
      { success: false, _count: { success: 2 } },
    ];
  });
  mockPrisma.dailyReport.upsert.mockResolvedValue({ id: 'rep-new', alertsCount: 2 });
  mockPrisma.dailyReport.create.mockResolvedValue({ id: 'rep-opt', alertsCount: 1 });
  mockPrisma.dailyReport.delete.mockResolvedValue({ id: 'rep-1' });
}

function seedReportsOptFresh() {
  mockPrisma.dailyReport.findUnique.mockResolvedValue(null);
  mockPrisma.alert.count.mockResolvedValue(1);
  mockPrisma.action.count.mockResolvedValue(2);
  mockPrisma.plantAnalysis.count.mockResolvedValue(3);
  mockPrisma.sensorReading.count.mockResolvedValue(4);
  mockPrisma.plantHealthAnalytics.aggregate.mockResolvedValue({
    _count: 5,
    _avg: { healthScore: 90 },
    _min: { healthScore: 70 },
    _max: { healthScore: 99 },
  });
  mockPrisma.aPIPerformanceMetrics.aggregate.mockResolvedValue({
    _count: 20,
    _avg: { responseTime: 55 },
    _sum: { requestSize: 1000, responseSize: 2000 },
  });
  mockPrisma.dailyReport.create.mockResolvedValue({ id: 'rep-opt', alertsCount: 1 });
}

const SENSOR_ROWS = [
  {
    sensorId: 's1', reading: 20, anomalyScore: 0.5, status: 'normal',
    sensor: { name: 'Temp Sensor', type: 'temperature', room: { name: 'Room A' } },
  },
  {
    sensorId: 's1', reading: 22, anomalyScore: null, status: 'warning',
    sensor: { name: 'Temp Sensor', type: 'temperature', room: { name: 'Room A' } },
  },
  {
    sensorId: 's2', reading: 10, anomalyScore: 1, status: 'normal',
    sensor: { name: 'Humidity Sensor', type: 'humidity', room: null },
  },
];

function seedSensors() {
  mockPrisma.sensorAnalytics.findMany.mockResolvedValue(SENSOR_ROWS);
  mockPrisma.$queryRaw.mockResolvedValue([
    { hour: '2026-11-28 12:00:00', sensorId: 's1', avgReading: 21, minReading: 20, maxReading: 22, avgAnomaly: 0.25, count: BigInt(5) },
  ]);
  mockPrisma.alert.findMany.mockResolvedValue([{ id: 'al-1', sensorId: 's1' }]);
  mockPrisma.sensor.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
  mockPrisma.sensor.findUnique.mockResolvedValue({ id: 's1', name: 'Temp Sensor', type: 'temperature' });
  mockPrisma.sensorAnalytics.create.mockResolvedValue({ id: 'sa-new', sensorId: 's1', reading: 21.5 });
}

function seedSensorsOpt() {
  mockPaginate.mockImplementation(async (model: any, _opts: any, _where: any, _include: any) => {
    if (model === mockPrisma.alert) {
      return { data: [{ id: 'al-1' }], meta: { page: 1, limit: 50, total: 1, totalPages: 1 } };
    }
    return { data: SENSOR_ROWS, meta: { page: 1, limit: 100, total: 3, totalPages: 1 } };
  });
  mockPrisma.sensor.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
  mockPrisma.$queryRaw.mockResolvedValue([
    { hour: '2026-11-28 12:00:00', sensorId: 's1', avgReading: 21, count: BigInt(7) },
  ]);
  mockPrisma.sensor.findUnique.mockResolvedValue({ id: 's1', name: 'Temp Sensor', type: 'temperature' });
  mockPrisma.sensorAnalytics.create.mockResolvedValue({ id: 'sa-opt', sensorId: 's1' });
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// GET /api/analytics/reports
// ---------------------------------------------------------------------------

describe('GET /api/analytics/reports', () => {
  beforeEach(() => seedReportsFresh());

  it('returns the existing report as cached without gathering metrics', async () => {
    mockPrisma.dailyReport.findUnique.mockResolvedValue(CACHED_REPORT);

    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: CACHED_REPORT, cached: true });
    expect(mockPrisma.alert.count).not.toHaveBeenCalled();
    expect(mockPrisma.dailyReport.upsert).not.toHaveBeenCalled();
    // the lookup is keyed on the start-of-day of the requested date
    const where = mockPrisma.dailyReport.findUnique.mock.calls[0][0].where;
    expect(where.date).toBeInstanceOf(Date);
  });

  it('generates a fresh daily report with summary and metrics math', async () => {
    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?type=daily&date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.cached).toBe(false);
    expect(body.data).toEqual({ id: 'rep-new', alertsCount: 2 });

    const upsertArg = mockPrisma.dailyReport.upsert.mock.calls[0][0];
    expect(upsertArg.create.alertsCount).toBe(2);
    expect(upsertArg.create.actionsCount).toBe(3);
    expect(upsertArg.create.analysisCount).toBe(4);
    expect(upsertArg.create.sensorReadings).toBe(10);

    const summary = upsertArg.create.summary;
    expect(summary.alerts).toBe(2);
    expect(summary.actions).toBe(3);
    expect(summary.analyses).toBe(4);
    expect(summary.sensorReadings).toBe(10);
    expect(summary.plantHealth).toEqual({
      totalAnalyses: 4,
      averageHealthScore: 85.12,
      statusDistribution: { healthy: 3, stressed: 1 },
    });
    expect(summary.api).toEqual({
      totalRequests: 10,
      averageResponseTime: 120.46,
      successRate: 80,
      statusCodeDistribution: { 200: 8, 500: 2 },
    });

    const metrics = upsertArg.create.metrics;
    expect(metrics.sensors).toEqual({ totalReadings: 10, activeSensors: 6, alerts: 2 });
    expect(metrics.plants).toEqual({
      totalAnalyses: 4,
      averageHealthScore: 85.12,
      healthStatusDistribution: { healthy: 3, stressed: 1 },
    });
    expect(metrics.automation).toEqual({ actionsExecuted: 3 });
    expect(metrics.api.totalRequests).toBe(10);
    expect(metrics.api.successRate).toBe(80);
    expect(metrics.api.averageResponseTime).toBe(120.46);
    expect(metrics.api.topEndpoints).toEqual([
      { endpoint: '/api/plants', count: 7 },
      { endpoint: '/api/sensors', count: 3 },
    ]);
    // active sensors are counted with the enabled filter
    expect(mockPrisma.sensor.count).toHaveBeenCalledWith({ where: { enabled: true } });
  });

  it('treats type=monthly as a monthly report (cached path)', async () => {
    mockPrisma.dailyReport.findUnique.mockResolvedValue(CACHED_REPORT);

    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?type=monthly&date=2026-11-15'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.cached).toBe(true);
    expect(mockPrisma.dailyReport.findUnique).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown report type with 400 and queries nothing', async () => {
    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?type=weekly&date=2026-11-15'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'Invalid report type',
      message: "type must be 'daily' or 'monthly'",
    });
    expect(mockPrisma.dailyReport.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.dailyReport.upsert).not.toHaveBeenCalled();
  });

  it('rejects an invalid date with 400 and queries nothing', async () => {
    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?type=daily&date=not-a-date'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Invalid date parameter');
    expect(mockPrisma.dailyReport.findUnique).not.toHaveBeenCalled();
  });

  it('reports honest zeros when every source is empty', async () => {
    mockPrisma.alert.count.mockResolvedValue(0);
    mockPrisma.action.count.mockResolvedValue(0);
    mockPrisma.plantAnalysis.count.mockResolvedValue(0);
    mockPrisma.sensorReading.count.mockResolvedValue(0);
    mockPrisma.sensor.count.mockResolvedValue(0);
    mockPrisma.plantHealthAnalytics.aggregate.mockResolvedValue({
      _count: 0, _avg: { healthScore: null },
    });
    mockPrisma.aPIPerformanceMetrics.aggregate.mockResolvedValue({
      _count: 0, _avg: { responseTime: null },
    });
    mockPrisma.plantHealthAnalytics.groupBy.mockResolvedValue([]);
    mockPrisma.aPIPerformanceMetrics.groupBy.mockResolvedValue([]);

    const response = await getReports(
      new Request('http://localhost/api/analytics/reports?date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.cached).toBe(false);
    const summary = mockPrisma.dailyReport.upsert.mock.calls[0][0].create.summary;
    expect(summary.plantHealth).toEqual({
      totalAnalyses: 0, averageHealthScore: 0, statusDistribution: {},
    });
    expect(summary.api).toEqual({
      totalRequests: 0, averageResponseTime: 0, successRate: 0, statusCodeDistribution: {},
    });
  });

  it('returns 500 when the cached-report lookup fails', async () => {
    mockPrisma.dailyReport.findUnique.mockRejectedValue(new Error('db down'));

    const response = await getReports(new Request('http://localhost/api/analytics/reports'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to generate report', message: 'db down',
    });
  });
});

describe('DELETE /api/analytics/reports', () => {
  beforeEach(() => seedReportsFresh());

  it('rejects a missing date param with 400 and deletes nothing', async () => {
    const response = await deleteReport(new Request('http://localhost/api/analytics/reports'));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ success: false, error: 'Missing required parameter: date' });
    expect(mockPrisma.dailyReport.delete).not.toHaveBeenCalled();
  });

  it('rejects an invalid date with 400 and deletes nothing', async () => {
    const response = await deleteReport(
      new Request('http://localhost/api/analytics/reports?date=not-a-date'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Invalid date parameter');
    expect(mockPrisma.dailyReport.delete).not.toHaveBeenCalled();
  });

  it('deletes the report for the start of the requested day', async () => {
    const response = await deleteReport(
      new Request('http://localhost/api/analytics/reports?date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, message: 'Report deleted successfully' });
    const arg = mockPrisma.dailyReport.delete.mock.calls[0][0];
    expect(arg.where.date).toBeInstanceOf(Date);
  });

  it('returns 500 when the delete fails', async () => {
    mockPrisma.dailyReport.delete.mockRejectedValue(new Error('not found in db'));

    const response = await deleteReport(
      new Request('http://localhost/api/analytics/reports?date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Failed to delete report');
    expect(body.message).toBe('not found in db');
  });
});

// ---------------------------------------------------------------------------
// GET /api/analytics/reports-optimized
// ---------------------------------------------------------------------------

describe('GET /api/analytics/reports-optimized', () => {
  beforeEach(() => seedReportsOptFresh());

  it('returns the existing report as cached without creating one', async () => {
    mockPrisma.dailyReport.findUnique.mockResolvedValue(CACHED_REPORT);

    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized?date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, data: CACHED_REPORT, cached: true });
    expect(mockPrisma.dailyReport.create).not.toHaveBeenCalled();
    expect(mockPrisma.alert.count).not.toHaveBeenCalled();
  });

  it('creates a fresh report with the optimized summary/metrics shape', async () => {
    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized?type=daily&date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.cached).toBe(false);
    expect(body.data).toEqual({ id: 'rep-opt', alertsCount: 1 });

    const createArg = mockPrisma.dailyReport.create.mock.calls[0][0];
    expect(createArg.data.summary).toEqual({
      alerts: 1, actions: 2, analyses: 3, sensorReadings: 4,
    });
    expect(createArg.data.metrics).toEqual({
      plantHealth: { total: 5, avgScore: 90, minScore: 70, maxScore: 99 },
      api: {
        totalRequests: 20, avgResponseTime: 55,
        totalRequestSize: 1000, totalResponseSize: 2000,
      },
    });
    expect(createArg.data.alertsCount).toBe(1);
    expect(createArg.data.sensorReadings).toBe(4);
    expect(createArg.data.generatedAt).toBeInstanceOf(Date);
    // counts are windowed through QueryBuilder.timeRange
    const alertWhere = mockPrisma.alert.count.mock.calls[0][0].where;
    expect(alertWhere.createdAt.gte).toBeInstanceOf(Date);
    expect(alertWhere.createdAt.lte).toBeInstanceOf(Date);
  });

  it('coerces null aggregate fields to 0 in the metrics', async () => {
    mockPrisma.plantHealthAnalytics.aggregate.mockResolvedValue({
      _count: 0,
      _avg: { healthScore: null },
      _min: { healthScore: null },
      _max: { healthScore: null },
    });
    mockPrisma.aPIPerformanceMetrics.aggregate.mockResolvedValue({
      _count: 0,
      _avg: { responseTime: null },
      _sum: { requestSize: null, responseSize: null },
    });

    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized?date=2026-11-28'),
    );

    expect(response.status).toBe(200);
    const metrics = mockPrisma.dailyReport.create.mock.calls[0][0].data.metrics;
    expect(metrics.plantHealth).toEqual({ total: 0, avgScore: 0, minScore: 0, maxScore: 0 });
    expect(metrics.api).toEqual({
      totalRequests: 0, avgResponseTime: 0, totalRequestSize: 0, totalResponseSize: 0,
    });
  });

  it('rejects an unknown report type with 400 and queries nothing', async () => {
    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized?type=weekly&date=2026-11-28'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'Invalid report type',
      message: "type must be 'daily' or 'monthly'",
    });
    expect(mockPrisma.dailyReport.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.dailyReport.create).not.toHaveBeenCalled();
  });

  it('rejects an invalid date with 400 and queries nothing', async () => {
    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized?date=not-a-date'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Invalid date parameter');
    expect(mockPrisma.dailyReport.findUnique).not.toHaveBeenCalled();
  });

  it('returns 500 with its own error wording when a query fails', async () => {
    mockPrisma.dailyReport.findUnique.mockRejectedValue(new Error('opt boom'));

    const response = await getReportsOpt(
      new Request('http://localhost/api/analytics/reports-optimized'),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to generate analytics report', message: 'opt boom',
    });
  });
});

// ---------------------------------------------------------------------------
// GET / POST /api/analytics/sensors
// ---------------------------------------------------------------------------

describe('GET /api/analytics/sensors', () => {
  beforeEach(() => seedSensors());

  it('builds summary, per-sensor stats and converts BigInt counts', async () => {
    const response = await getSensors(new Request('http://localhost/api/analytics/sensors'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('24h');
    expect(body.data.analytics).toHaveLength(3);
    expect(body.data.dateRange.start).toBeDefined();
    expect(body.data.dateRange.end).toBeDefined();

    expect(body.data.summary.totalReadings).toBe(3);
    expect(body.data.summary.statusDistribution).toEqual({ normal: 2, warning: 1 });
    expect(body.data.summary.avgReading).toBeCloseTo(52 / 3);
    // the anomaly average divides by the non-null count only:
    // (0.5 + 1) / 2 = 0.75 (wave 30 fix — wave 29 divided by all rows)
    expect(body.data.summary.avgAnomalyScore).toBeCloseTo(0.75);

    // BigInt COUNT(*) from SQLite is converted to a plain number
    expect(body.data.timeSeriesData[0].count).toBe(5);
    expect(typeof body.data.timeSeriesData[0].count).toBe('number');

    const stats = body.data.sensorStats;
    expect(stats).toHaveLength(2);
    const s1 = stats.find((s: any) => s.sensorId === 's1');
    expect(s1.sensorName).toBe('Temp Sensor');
    expect(s1.sensorType).toBe('temperature');
    expect(s1.room).toBe('Room A');
    expect(s1.totalReadings).toBe(2);
    expect(s1.readings).toEqual([20, 22]);
    expect(s1.statuses).toEqual({ normal: 1, warning: 1 });
    expect(s1.avgReading).toBe(21);
    // per-sensor anomaly average divides by that sensor's scored
    // readings only: 0.5 / 1 = 0.5 (wave 30 fix)
    expect(s1.avgAnomaly).toBeCloseTo(0.5);
    const s2 = stats.find((s: any) => s.sensorId === 's2');
    // a sensor with no room reports 'Unknown'
    expect(s2.room).toBe('Unknown');
    expect(s2.avgReading).toBe(10);

    expect(body.data.alerts).toEqual([{ id: 'al-1', sensorId: 's1' }]);
    // analytics query is capped and newest-first
    const findArg = mockPrisma.sensorAnalytics.findMany.mock.calls[0][0];
    expect(findArg.take).toBe(1000);
    expect(findArg.orderBy).toEqual({ timestamp: 'desc' });
  });

  it('reports honest zeros when there are no analytics rows', async () => {
    mockPrisma.sensorAnalytics.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([]);
    mockPrisma.alert.findMany.mockResolvedValue([]);

    const response = await getSensors(
      new Request('http://localhost/api/analytics/sensors?timeframe=7d'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.timeframe).toBe('7d');
    expect(body.data.analytics).toEqual([]);
    expect(body.data.summary).toEqual({
      totalReadings: 0, statusDistribution: {}, avgReading: 0, avgAnomalyScore: 0,
    });
    expect(body.data.sensorStats).toEqual([]);
    expect(body.data.timeSeriesData).toEqual([]);
    expect(body.data.alerts).toEqual([]);
  });

  it('filters by sensorId when one is given', async () => {
    await getSensors(new Request('http://localhost/api/analytics/sensors?sensorId=s1'));

    const where = mockPrisma.sensorAnalytics.findMany.mock.calls[0][0].where;
    expect(where.sensorId).toBe('s1');
    // the room lookup is skipped when a sensorId is present
    expect(mockPrisma.sensor.findMany).not.toHaveBeenCalled();
    // alerts are filtered by the same sensor
    const alertWhere = mockPrisma.alert.findMany.mock.calls[0][0].where;
    expect(alertWhere.sensorId).toBe('s1');
  });

  it('expands roomId into an in-list of that room\'s sensors', async () => {
    await getSensors(new Request('http://localhost/api/analytics/sensors?roomId=room-1'));

    expect(mockPrisma.sensor.findMany).toHaveBeenCalledWith({
      where: { locationId: 'room-1' },
      select: { id: true },
    });
    const where = mockPrisma.sensorAnalytics.findMany.mock.calls[0][0].where;
    expect(where.sensorId).toEqual({ in: ['s1', 's2'] });
  });

  it('scopes the query to nothing when the room has no sensors', async () => {
    mockPrisma.sensor.findMany.mockResolvedValue([]);

    await getSensors(new Request('http://localhost/api/analytics/sensors?roomId=empty-room'));

    // wave 30 fix: an empty room used to leave the query unfiltered and
    // return every sensor's analytics; it now matches no sensors at all
    const where = mockPrisma.sensorAnalytics.findMany.mock.calls[0][0].where;
    expect(where.sensorId).toEqual({ in: [] });
    const alertWhere = mockPrisma.alert.findMany.mock.calls[0][0].where;
    expect(alertWhere.sensorId).toEqual({ in: [] });
  });

  it('returns 500 when the analytics query fails', async () => {
    mockPrisma.sensorAnalytics.findMany.mockRejectedValue(new Error('sensor db down'));

    const response = await getSensors(new Request('http://localhost/api/analytics/sensors'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to fetch sensor analytics', message: 'sensor db down',
    });
  });
});

describe('POST /api/analytics/sensors', () => {
  beforeEach(() => seedSensors());

  const post = (payload: unknown) =>
    postSensor(new Request('http://localhost/api/analytics/sensors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));

  it('rejects a body missing sensorId, reading or status with 400', async () => {
    const response = await post({ sensorId: 's1' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false, error: 'Missing required fields: sensorId, reading, status',
    });
    expect(mockPrisma.sensorAnalytics.create).not.toHaveBeenCalled();
  });

  it('accepts reading 0 (only undefined is rejected)', async () => {
    const response = await post({ sensorId: 's1', reading: 0, status: 'normal' });

    expect(response.status).toBe(200);
    expect(mockPrisma.sensorAnalytics.create.mock.calls[0][0].data.reading).toBe(0);
  });

  it('returns 404 when the sensor does not exist', async () => {
    mockPrisma.sensor.findUnique.mockResolvedValue(null);

    const response = await post({ sensorId: 'ghost', reading: 20, status: 'normal' });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Sensor not found' });
    expect(mockPrisma.sensorAnalytics.create).not.toHaveBeenCalled();
  });

  it('creates the record coercing numeric strings and defaulting optionals', async () => {
    const response = await post({
      sensorId: 's1', reading: '21.5', status: 'normal', threshold: '30',
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ id: 'sa-new', sensorId: 's1', reading: 21.5 });

    const data = mockPrisma.sensorAnalytics.create.mock.calls[0][0].data;
    expect(data.reading).toBe(21.5);
    expect(data.threshold).toBe(30);
    expect(data.value).toEqual({});
    expect(data.anomalyScore).toBeNull();
    expect(data.temperature).toBeNull();
    expect(data.humidity).toBeNull();
    expect(data.timestamp).toBeInstanceOf(Date);
  });

  it('returns 500 when the sensor lookup fails', async () => {
    mockPrisma.sensor.findUnique.mockRejectedValue(new Error('lookup boom'));

    const response = await post({ sensorId: 's1', reading: 20, status: 'normal' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to create sensor analytics', message: 'lookup boom',
    });
  });
});

// ---------------------------------------------------------------------------
// GET / POST /api/analytics/sensors-optimized
// ---------------------------------------------------------------------------

describe('GET /api/analytics/sensors-optimized', () => {
  beforeEach(() => seedSensorsOpt());

  it('returns paginated analytics with summary, pagination and alerts envelope', async () => {
    const response = await getSensorsOpt(
      new Request('http://localhost/api/analytics/sensors-optimized'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.timeframe).toBe('24h');
    expect(body.data.analytics).toHaveLength(3);
    // unlike the plain sensors route there is no sensorStats section
    expect(body.data.sensorStats).toBeUndefined();
    expect(body.data.pagination).toEqual({ page: 1, limit: 100, total: 3, totalPages: 1 });
    expect(body.data.alerts).toEqual({
      data: [{ id: 'al-1' }],
      meta: { page: 1, limit: 50, total: 1, totalPages: 1 },
    });

    expect(body.data.summary.totalReadings).toBe(3);
    expect(body.data.summary.page).toBe(1);
    expect(body.data.summary.limit).toBe(100);
    expect(body.data.summary.statusDistribution).toEqual({ normal: 2, warning: 1 });
    expect(body.data.summary.avgReading).toBeCloseTo(52 / 3);
    // non-null denominator, same wave 30 fix as the plain route:
    // (0.5 + 1) / 2 = 0.75
    expect(body.data.summary.avgAnomalyScore).toBeCloseTo(0.75);

    expect(body.data.timeSeriesData[0].count).toBe(7);
    expect(typeof body.data.timeSeriesData[0].count).toBe('number');
  });

  it('passes page, limit and orderBy query params through to paginate', async () => {
    await getSensorsOpt(new Request(
      'http://localhost/api/analytics/sensors-optimized?page=2&limit=5&orderBy=reading&status=warning&timeframe=7d',
    ));

    const [model, opts, where] = mockPaginate.mock.calls[0];
    expect(model).toBe(mockPrisma.sensorAnalytics);
    expect(opts).toEqual({ page: 2, limit: 5, orderBy: 'reading', orderDirection: 'desc' });
    expect(where.status).toBe('warning');
    expect(where.timestamp.gte).toBeInstanceOf(Date);
  });

  it('reports honest zeros when the page is empty', async () => {
    mockPaginate.mockImplementation(async (model: any) => {
      if (model === mockPrisma.alert) {
        return { data: [], meta: { page: 1, limit: 50, total: 0, totalPages: 0 } };
      }
      return { data: [], meta: { page: 1, limit: 100, total: 0, totalPages: 0 } };
    });
    mockPrisma.$queryRaw.mockResolvedValue([]);

    const response = await getSensorsOpt(
      new Request('http://localhost/api/analytics/sensors-optimized'),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.analytics).toEqual([]);
    expect(body.data.summary.totalReadings).toBe(0);
    expect(body.data.summary.avgReading).toBe(0);
    expect(body.data.summary.avgAnomalyScore).toBe(0);
    expect(body.data.summary.statusDistribution).toEqual({});
  });

  it('scopes the paginated query to nothing when the room has no sensors', async () => {
    mockPrisma.sensor.findMany.mockResolvedValue([]);

    await getSensorsOpt(new Request(
      'http://localhost/api/analytics/sensors-optimized?roomId=empty-room',
    ));

    // wave 30 fix: the paginated query used to stay unfiltered for an
    // empty room (only the raw time-series query guarded with AND 1=0)
    const where = mockPaginate.mock.calls[0][2];
    expect(where.sensorId).toEqual({ in: [] });
  });

  it('returns 500 when the paginated query fails', async () => {
    mockPaginate.mockRejectedValue(new Error('paginate boom'));

    const response = await getSensorsOpt(
      new Request('http://localhost/api/analytics/sensors-optimized'),
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to fetch sensor analytics', message: 'paginate boom',
    });
  });
});

describe('POST /api/analytics/sensors-optimized', () => {
  beforeEach(() => seedSensorsOpt());

  const post = (payload: unknown) =>
    postSensorOpt(new Request('http://localhost/api/analytics/sensors-optimized', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));

  it('rejects a body missing required fields with 400', async () => {
    const response = await post({ reading: 20 });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false, error: 'Missing required fields: sensorId, reading, status',
    });
    expect(mockPrisma.sensorAnalytics.create).not.toHaveBeenCalled();
  });

  it('returns 404 when the sensor does not exist', async () => {
    mockPrisma.sensor.findUnique.mockResolvedValue(null);

    const response = await post({ sensorId: 'ghost', reading: 20, status: 'normal' });
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Sensor not found' });
  });

  it('creates the record with the same coercions as the plain route', async () => {
    const response = await post({
      sensorId: 's1', reading: '18.25', status: 'warning',
      anomalyScore: '0.75', temperature: '71', humidity: '55',
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ id: 'sa-opt', sensorId: 's1' });

    const data = mockPrisma.sensorAnalytics.create.mock.calls[0][0].data;
    expect(data.reading).toBe(18.25);
    expect(data.anomalyScore).toBe(0.75);
    expect(data.temperature).toBe(71);
    expect(data.humidity).toBe(55);
    expect(data.threshold).toBeNull();
    expect(data.value).toEqual({});
  });

  it('returns 500 when creation fails', async () => {
    mockPrisma.sensorAnalytics.create.mockRejectedValue(new Error('create boom'));

    const response = await post({ sensorId: 's1', reading: 20, status: 'normal' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to create sensor analytics', message: 'create boom',
    });
  });
});

// ---------------------------------------------------------------------------
// GET /api/analytics/export
// ---------------------------------------------------------------------------

describe('GET /api/analytics/export', () => {
  const RANGE = 'startDate=2026-11-01T00:00:00.000Z&endDate=2026-11-20T00:00:00.000Z';

  beforeEach(() => {
    mockPrisma.metric.findMany.mockResolvedValue([
      { id: 1, name: 'temperature', value: 22 },
      { id: 2, name: 'humidity', value: 55 },
    ]);
    mockPrisma.sensorAnalytics.findMany.mockResolvedValue([
      { id: 1, reading: 21, sensor: { name: 'Temp Sensor', room: { name: 'Room A' } } },
    ]);
    mockPrisma.plantHealthAnalytics.findMany.mockResolvedValue([
      { id: 1, healthScore: 88, plant: { name: 'Plant 1', strain: { name: 'Strain A' } } },
    ]);
    mockPrisma.aPIPerformanceMetrics.findMany.mockResolvedValue([
      { id: 1, endpoint: '/api/plants', responseTime: 120 },
    ]);
    mockPrisma.metric.count.mockResolvedValue(10);
    mockPrisma.sensorAnalytics.count.mockResolvedValue(20);
    mockPrisma.plantHealthAnalytics.count.mockResolvedValue(30);
    mockPrisma.aPIPerformanceMetrics.count.mockResolvedValue(40);
  });

  it('rejects an unknown format with 400 before querying', async () => {
    const response = await getExport(
      new Request('http://localhost/api/analytics/export?format=xml'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false, error: 'Invalid export format. Use csv or json.',
    });
    expect(mockPrisma.metric.findMany).not.toHaveBeenCalled();
  });

  it('rejects an unknown export type with 400', async () => {
    const response = await getExport(
      new Request('http://localhost/api/analytics/export?type=bogus&format=json'),
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe(
      'Invalid export type. Use: metrics, sensors, plant-health, performance, or summary',
    );
  });

  it('rejects unparseable custom dates with 400', async () => {
    const response = await getExport(new Request(
      'http://localhost/api/analytics/export?startDate=nope&endDate=2026-11-20T00:00:00.000Z',
    ));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false, error: 'startDate and endDate must be valid dates.',
    });
  });

  it('rejects a custom range whose start is after its end with 400', async () => {
    const response = await getExport(new Request(
      'http://localhost/api/analytics/export?startDate=2026-11-20T00:00:00.000Z&endDate=2026-11-01T00:00:00.000Z',
    ));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      success: false, error: 'startDate must be earlier than or equal to endDate.',
    });
  });

  it('exports metrics as downloadable JSON for a custom range', async () => {
    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?type=metrics&format=json&${RANGE}`,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="analytics-metrics-2026-11-20.json"',
    );
    const text = await response.text();
    expect(JSON.parse(text)).toEqual([
      { id: 1, name: 'temperature', value: 22 },
      { id: 2, name: 'humidity', value: 55 },
    ]);
    // the custom range is applied verbatim to the query window
    const where = mockPrisma.metric.findMany.mock.calls[0][0].where;
    expect(where.timestamp.gte).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(where.timestamp.lte).toEqual(new Date('2026-11-20T00:00:00.000Z'));
    const arg = mockPrisma.metric.findMany.mock.calls[0][0];
    expect(arg.orderBy).toEqual({ timestamp: 'desc' });
    expect(arg.take).toBe(10000);
  });

  it('exports metrics as CSV by default, quoting values that contain commas', async () => {
    mockPrisma.metric.findMany.mockResolvedValue([
      { id: 1, name: 'air, temp', value: 22 },
      { id: 2, name: 'humidity', value: 55 },
    ]);

    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?${RANGE}`,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="analytics-metrics-2026-11-20.csv"',
    );
    const text = await response.text();
    expect(text).toBe('id,name,value\n1,"air, temp",22\n2,humidity,55');
  });

  it('escapes embedded double quotes in CSV string values', async () => {
    mockPrisma.metric.findMany.mockResolvedValue([
      { id: 1, name: 'say "hi", ok', value: 1 },
    ]);

    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?${RANGE}`,
    ));
    const text = await response.text();

    expect(text).toBe('id,name,value\n1,"say ""hi"", ok",1');
  });

  it('returns an empty CSV body when there is no data', async () => {
    mockPrisma.metric.findMany.mockResolvedValue([]);

    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?${RANGE}`,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(await response.text()).toBe('');
  });

  it('exports sensors with their own filename and nested data intact as JSON', async () => {
    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?type=sensors&format=json&${RANGE}`,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="sensor-analytics-2026-11-20.json"',
    );
    expect(JSON.parse(await response.text())).toEqual([
      { id: 1, reading: 21, sensor: { name: 'Temp Sensor', room: { name: 'Room A' } } },
    ]);
    const arg = mockPrisma.sensorAnalytics.findMany.mock.calls[0][0];
    expect(arg.include).toEqual({ sensor: { include: { room: true } } });
  });

  it('flattens nested objects to JSON strings and nulls to empty in CSV', async () => {
    mockPrisma.sensorAnalytics.findMany.mockResolvedValue([
      { id: 1, reading: 21, note: null, sensor: { name: 'Temp Sensor' } },
    ]);

    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?type=sensors&${RANGE}`,
    ));
    const text = await response.text();

    expect(text).toBe('id,reading,note,sensor\n1,21,,"{""name"":""Temp Sensor""}"');
  });

  it('exports plant-health and performance under their own filenames', async () => {
    const health = await getExport(new Request(
      `http://localhost/api/analytics/export?type=plant-health&format=json&${RANGE}`,
    ));
    expect(health.headers.get('content-disposition')).toBe(
      'attachment; filename="plant-health-analytics-2026-11-20.json"',
    );
    const healthArg = mockPrisma.plantHealthAnalytics.findMany.mock.calls[0][0];
    expect(healthArg.include).toEqual({ plant: { include: { strain: true } } });

    const perf = await getExport(new Request(
      `http://localhost/api/analytics/export?type=performance&format=json&${RANGE}`,
    ));
    expect(perf.headers.get('content-disposition')).toBe(
      'attachment; filename="api-performance-2026-11-20.json"',
    );
    expect(JSON.parse(await perf.text())).toEqual([
      { id: 1, endpoint: '/api/plants', responseTime: 120 },
    ]);
  });

  it('builds the summary export from the four counts', async () => {
    const response = await getExport(new Request(
      `http://localhost/api/analytics/export?type=summary&format=json&${RANGE}`,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="analytics-summary-2026-11-20.json"',
    );
    const rows = JSON.parse(await response.text());
    expect(rows).toHaveLength(1);
    expect(rows[0].reportType).toBe('Analytics Summary');
    expect(rows[0].totalMetrics).toBe(10);
    expect(rows[0].totalSensorReadings).toBe(20);
    expect(rows[0].totalPlantHealthAnalyses).toBe(30);
    expect(rows[0].totalAPICalls).toBe(40);
    expect(rows[0].dateRange).toBe(
      '2026-11-01T00:00:00.000Z to 2026-11-20T00:00:00.000Z',
    );
    expect(typeof rows[0].generatedAt).toBe('string');
  });

  it('returns 500 when the export query fails', async () => {
    mockPrisma.metric.findMany.mockRejectedValue(new Error('export boom'));

    const response = await getExport(new Request('http://localhost/api/analytics/export'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      success: false, error: 'Failed to export analytics data', message: 'export boom',
    });
  });
});
