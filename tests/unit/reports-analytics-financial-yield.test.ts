/** @jest-environment node */

const mockPrisma = {
  costRecord: { findMany: jest.fn() },
  harvest: { findMany: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

import { buildFinancial, buildYield } from '@/lib/reports-analytics';

const RANGE = {
  start: new Date('2026-12-01T00:00:00.000Z'),
  end: new Date('2026-12-31T23:59:59.999Z'),
};

beforeEach(() => jest.clearAllMocks());

describe('buildFinancial', () => {
  it('reports available:false when no cost or revenue records exist', async () => {
    mockPrisma.costRecord.findMany.mockResolvedValue([]);
    const result = await buildFinancial(RANGE);
    expect(result.available).toBe(false);
    expect(result.message).toMatch(/no cost or revenue records/i);
    expect(mockPrisma.harvest.findMany).not.toHaveBeenCalled();
  });

  it('aggregates revenue, cost buckets, profit and unit economics from records', async () => {
    const records = [
      { occurredAt: new Date('2026-12-02'), category: 'revenue', amount: 1000, roomId: null },
      { occurredAt: new Date('2026-12-03'), category: 'nutrients', amount: 300, roomId: null },
      { occurredAt: new Date('2026-12-04'), category: 'energy', amount: 200, roomId: null },
      { occurredAt: new Date('2026-12-05'), category: 'supplies', amount: -50, roomId: null },
    ];
    const previous = [{ occurredAt: new Date('2026-11-10'), category: 'nutrients', amount: 400, roomId: null }];
    mockPrisma.costRecord.findMany
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(previous);
    mockPrisma.harvest.findMany.mockResolvedValue([{ dryWeightGrams: 500 }]);

    const result = await buildFinancial(RANGE, { periodType: 'monthly' });

    expect(result.available).toBe(true);
    expect(result.revenue.total).toBe(1000);
    expect(result.costs.total).toBe(450);
    expect(result.profit.net).toBe(550);
    expect(result.profit.margin).toBe(55);
    expect(result.costs.breakdown).toEqual({
      energy: 200, water: 0, nutrients: 300, labor: 0, equipment: 0, supplies: -50, other: 0,
    });
    // previous window: revenue 0 → growth baseline unknown; costs 400 → +12.5%
    expect(result.revenue.growth).toBe(0);
    expect(result.costs.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'nutrients', amount: 300 }),
      expect.objectContaining({ category: 'supplies', amount: -50 }),
    ]));
    // previous revenue 0, cost 400 → net -400; current 550 → 237.5%
    expect(result.profit.growth).toBe(237.5);
    expect(result.metrics.costPerUnit).toBe(0.9);
    expect(result.metrics.revenuePerUnit).toBe(2);
    expect(result.metrics.roi).toBe(122.22);
    expect(result.forecasts).toEqual([]);
    expect(result.unitEconomics.hasHarvestWeight).toBe(true);
  });

  it('filters by room when roomIds are provided', async () => {
    mockPrisma.costRecord.findMany
      .mockResolvedValueOnce([{ occurredAt: new Date('2026-12-02'), category: 'water', amount: 20 }])
      .mockResolvedValueOnce([]);
    mockPrisma.harvest.findMany.mockResolvedValue([]);
    await buildFinancial(RANGE, { roomIds: ['room-1'] });
    expect(mockPrisma.costRecord.findMany.mock.calls[0][0].where).toEqual({
      occurredAt: { gte: RANGE.start, lte: RANGE.end },
      roomId: { in: ['room-1'] },
    });
  });
});

describe('buildYield', () => {
  it('reports available:false when no harvests exist in the range', async () => {
    mockPrisma.harvest.findMany.mockResolvedValue([]);
    const result = await buildYield(RANGE);
    expect(result.available).toBe(false);
    expect(result.message).toMatch(/no harvests/i);
  });

  it('computes dry-weight totals in kg, averages over recorded weights and growth', async () => {
    const harvestedAt = new Date('2026-12-20T12:00:00.000Z');
    const plantedDate = new Date('2026-10-11T12:00:00.000Z'); // 70 days
    mockPrisma.harvest.findMany
      .mockResolvedValueOnce([
        {
          id: 'h1', harvestedAt, wetWeightGrams: 2000, dryWeightGrams: 500,
          plant: { name: 'Plant A', stage: 'flowering', plantedDate, strain: { name: 'Blue Dream' }, room: { name: 'Tent 1' } },
        },
        {
          id: 'h2', harvestedAt, wetWeightGrams: 1000, dryWeightGrams: null,
          plant: { name: 'Plant B', stage: 'flowering', plantedDate, strain: null, room: null },
        },
      ])
      .mockResolvedValueOnce([{ dryWeightGrams: 400 }]);

    const result = await buildYield(RANGE);

    expect(result.available).toBe(true);
    expect(result.units).toBe('kg');
    expect(result.harvests).toHaveLength(2);
    expect(result.harvests[0]).toEqual(expect.objectContaining({
      id: 'h1', strain: 'Blue Dream', room: 'Tent 1', wetWeight: 2, dryWeight: 0.5, cycleTime: 70,
    }));
    expect(result.harvests[0]).not.toHaveProperty('hasDryWeight');
    expect(result.harvests[1]).toEqual(expect.objectContaining({
      id: 'h2', strain: 'Unknown strain', room: 'Unassigned', wetWeight: 1, dryWeight: 0,
    }));
    expect(result.harvests[1].grade).toMatch(/dry weight pending/i);
    expect(result.yields).toEqual(expect.objectContaining({
      total: 0.5, average: 0.5, best: 0.5, worst: 0.5, efficiency: 25, growth: 25,
    }));
    expect(result.harvestCount).toBe(2);
    expect(result.harvestsWithDryWeight).toBe(1);
    expect(result.predictions.confidence).toBe(0);
    expect(result.quality.thc.grade).toBe('not recorded');
  });
});
