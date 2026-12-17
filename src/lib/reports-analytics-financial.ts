import { prisma } from '@/lib/prisma';
import type { DateRange } from './reports-analytics-shared';
import { round2 } from './reports-analytics-shared';

// Financial + yield builders for the Reports analytics tabs, extracted
// from reports-analytics.ts in wave 61. reports-analytics.ts re-exports
// buildFinancial / buildYield / FinancialRangeType, so existing callers
// are unchanged and the dependency stays one-directional
// (reports-analytics -> reports-analytics-financial -> reports-analytics-shared).

// ---------------------------------------------------------------------------
// Financial (CostRecord-backed)
// ---------------------------------------------------------------------------
//
// CostRecord rows are signed amounts in the grow's currency. Categories that
// name revenue (revenue, sale, sales, income) are revenue entries; everything
// else is a cost, where a negative amount is a refund/credit that reduces the
// category total. When the range has no records the builder answers with the
// explicit `available: false` marker the Reports UI understands.

export type FinancialRangeType = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';

const REVENUE_CATEGORIES = new Set(['revenue', 'sale', 'sales', 'income']);

function isRevenueCategory(category: string): boolean {
  return REVENUE_CATEGORIES.has(category.trim().toLowerCase());
}

function costBucket(category: string): 'energy' | 'water' | 'nutrients' | 'labor' | 'equipment' | 'supplies' | 'other' {
  const c = category.trim().toLowerCase();
  if (/energy|electric|power/.test(c)) return 'energy';
  if (/water/.test(c)) return 'water';
  if (/nutrient|fertiliz|feed/.test(c)) return 'nutrients';
  if (/labor|labour|wage/.test(c)) return 'labor';
  if (/equipment|hardware|light|gear|tent/.test(c)) return 'equipment';
  if (/supplies|supply|media|soil|pot|seed|clone|packag|tool/.test(c)) return 'supplies';
  return 'other';
}

function growthPercent(current: number, previous: number): number {
  // No previous-period baseline means growth cannot be computed honestly.
  if (previous === 0) return 0;
  return round2(((current - previous) / Math.abs(previous)) * 100);
}

export async function buildFinancial(
  range: DateRange,
  options: { roomIds?: string[]; periodType?: FinancialRangeType } = {},
) {
  const roomIds = options.roomIds ?? [];
  const periodType: FinancialRangeType = options.periodType ?? 'monthly';
  const where = {
    occurredAt: { gte: range.start, lte: range.end },
    ...(roomIds.length ? { roomId: { in: roomIds } } : {}),
  };
  const records = await prisma.costRecord.findMany({
    where,
    orderBy: { occurredAt: 'asc' },
  });

  if (records.length === 0) {
    return {
      available: false,
      message: 'Financial analytics are unavailable: no cost or revenue records exist in the selected range.',
    };
  }

  // Previous window of the same length powers the growth fields honestly.
  const spanMs = Math.max(1, range.end.getTime() - range.start.getTime());
  const prevEnd = new Date(range.start.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - spanMs);
  const previous = await prisma.costRecord.findMany({
    where: {
      occurredAt: { gte: prevStart, lte: prevEnd },
      ...(roomIds.length ? { roomId: { in: roomIds } } : {}),
    },
  });

  const sumRevenue = (rows: Array<{ category: string; amount: number }>) =>
    rows.filter((r) => isRevenueCategory(r.category)).reduce((sum, r) => sum + r.amount, 0);
  const sumCosts = (rows: Array<{ category: string; amount: number }>) =>
    rows.filter((r) => !isRevenueCategory(r.category)).reduce((sum, r) => sum + r.amount, 0);

  const revenueTotal = sumRevenue(records);
  const costTotal = sumCosts(records);
  const prevRevenue = sumRevenue(previous);
  const prevCost = sumCosts(previous);

  const revenueBySource = new Map<string, number>();
  const costByCategory = new Map<string, number>();
  const breakdown = { energy: 0, water: 0, nutrients: 0, labor: 0, equipment: 0, supplies: 0, other: 0 };
  for (const row of records) {
    if (isRevenueCategory(row.category)) {
      revenueBySource.set(row.category, (revenueBySource.get(row.category) ?? 0) + row.amount);
    } else {
      costByCategory.set(row.category, (costByCategory.get(row.category) ?? 0) + row.amount);
      breakdown[costBucket(row.category)] += row.amount;
    }
  }

  const net = revenueTotal - costTotal;
  const margin = revenueTotal !== 0 ? round2((net / Math.abs(revenueTotal)) * 100) : 0;
  const prevNet = prevRevenue - prevCost;

  // Dry harvest weight in the range turns totals into per-gram unit economics.
  const harvests = await prisma.harvest.findMany({
    where: {
      harvestedAt: { gte: range.start, lte: range.end },
      ...(roomIds.length ? { plant: { locationId: { in: roomIds } } } : {}),
    },
    select: { dryWeightGrams: true },
  });
  const dryGrams = harvests.reduce((sum, h) => sum + (h.dryWeightGrams ?? 0), 0);

  const revenueGrowth = growthPercent(revenueTotal, prevRevenue);
  const costGrowth = growthPercent(costTotal, prevCost);
  const profitGrowth = growthPercent(net, prevNet);

  const trend = (pct: number) => ({
    direction: (pct > 1 ? 'up' : pct < -1 ? 'down' : 'stable') as 'up' | 'down' | 'stable',
    percentage: round2(pct),
    significance: (Math.abs(pct) >= 10 ? 'high' : Math.abs(pct) >= 3 ? 'medium' : 'low') as 'high' | 'medium' | 'low',
  });

  const kpiStatus = (value: number, good: number, warning: number): 'good' | 'warning' | 'critical' =>
    value >= good ? 'good' : value >= warning ? 'warning' : 'critical';

  return {
    available: true,
    period: {
      start: range.start.toISOString(),
      end: range.end.toISOString(),
      type: periodType,
    },
    revenue: {
      total: round2(revenueTotal),
      sources: Array.from(revenueBySource.entries()).map(([source, amount]) => ({
        source,
        amount: round2(amount),
        percentage: revenueTotal !== 0 ? round2((amount / revenueTotal) * 100) : 0,
        growth: 0,
      })),
      growth: revenueGrowth,
      forecast: 0,
    },
    costs: {
      total: round2(costTotal),
      categories: Array.from(costByCategory.entries()).map(([category, amount]) => ({
        category,
        amount: round2(amount),
        percentage: costTotal !== 0 ? round2((amount / costTotal) * 100) : 0,
        trend: 'stable' as const,
      })),
      breakdown: Object.fromEntries(
        Object.entries(breakdown).map(([key, value]) => [key, round2(value)]),
      ),
      savings: 0,
    },
    profit: {
      gross: round2(net),
      net: round2(net),
      margin,
      growth: profitGrowth,
    },
    metrics: {
      roi: costTotal !== 0 ? round2((net / Math.abs(costTotal)) * 100) : 0,
      breakEvenPoint: net >= 0 ? range.end.toISOString() : null,
      costPerUnit: dryGrams > 0 ? round2(costTotal / dryGrams) : 0,
      revenuePerUnit: dryGrams > 0 ? round2(revenueTotal / dryGrams) : 0,
      operatingMargin: margin,
      grossMargin: margin,
    },
    // No forecasting model is configured: an empty list lets the UI show its
    // empty state instead of invented projections.
    forecasts: [],
    kpis: [
      { name: 'Net Profit', value: round2(net), unit: '$', trend: trend(profitGrowth), target: 0, status: kpiStatus(net, 0, -Infinity) },
      { name: 'Revenue Growth', value: round2(revenueGrowth), unit: '%', trend: trend(revenueGrowth), target: 0, status: kpiStatus(revenueGrowth, 0, -10) },
      { name: 'Cost Growth', value: round2(costGrowth), unit: '%', trend: trend(costGrowth), target: 0, status: costGrowth <= 0 ? 'good' : costGrowth <= 10 ? 'warning' : 'critical' },
      { name: 'Gross Margin', value: margin, unit: '%', trend: trend(profitGrowth), target: 0, status: kpiStatus(margin, 20, 0) },
    ],
    recordCount: records.length,
    unitEconomics: { dryGrams: round2(dryGrams), hasHarvestWeight: dryGrams > 0 },
  };
}

// ---------------------------------------------------------------------------
// Yield (Harvest-backed)
// ---------------------------------------------------------------------------
//
// Harvest rows store grams; the Reports UI charts weights in kilograms, so the
// response converts grams to kg and says so via `units: 'kg'`. Quality lab
// data (THC/CBD/terpenes) is not recorded on Harvest rows, so those metrics
// report zero with an explicit "not recorded" grade rather than invented
// lab values.

export async function buildYield(
  range: DateRange,
  filters: { strainIds?: string[]; roomIds?: string[] } = {},
) {
  const strainIds = filters.strainIds ?? [];
  const roomIds = filters.roomIds ?? [];
  const harvests = await prisma.harvest.findMany({
    where: {
      harvestedAt: { gte: range.start, lte: range.end },
      ...(strainIds.length || roomIds.length
        ? {
            plant: {
              ...(strainIds.length ? { strainId: { in: strainIds } } : {}),
              ...(roomIds.length ? { locationId: { in: roomIds } } : {}),
            },
          }
        : {}),
    },
    include: {
      plant: {
        select: {
          id: true,
          name: true,
          stage: true,
          plantedDate: true,
          strain: { select: { name: true } },
          room: { select: { name: true } },
        },
      },
    },
    orderBy: { harvestedAt: 'asc' },
  });

  if (harvests.length === 0) {
    return {
      available: false,
      message: 'Yield analytics are unavailable: no harvests have been recorded in the selected range.',
    };
  }

  const GRAMS_PER_KG = 1000;
  const zeroQuality = (): Record<string, unknown> => ({
    thc: 0,
    cbd: 0,
    terpenes: [],
    appearance: 0,
    aroma: 0,
    moisture: 0,
    grade: 'not recorded',
  });

  const rows = harvests.map((harvest) => {
    const dryGrams = harvest.dryWeightGrams ?? 0;
    const wetGrams = harvest.wetWeightGrams ?? 0;
    const cycleDays = harvest.plant?.plantedDate
      ? Math.max(0, Math.round((harvest.harvestedAt.getTime() - harvest.plant.plantedDate.getTime()) / (24 * 60 * 60 * 1000)))
      : 0;
    return {
      id: harvest.id,
      date: harvest.harvestedAt.toISOString(),
      plantName: harvest.plant?.name ?? 'Unknown plant',
      strain: harvest.plant?.strain?.name ?? 'Unknown strain',
      room: harvest.plant?.room?.name ?? 'Unassigned',
      wetWeight: round2(wetGrams / GRAMS_PER_KG),
      dryWeight: round2(dryGrams / GRAMS_PER_KG),
      quality: zeroQuality(),
      cycleTime: cycleDays,
      grade: dryGrams > 0 ? 'recorded' : 'dry weight pending',
      hasDryWeight: harvest.dryWeightGrams !== null,
    };
  });

  const withDry = rows.filter((row) => row.hasDryWeight);
  const totalDryKg = rows.reduce((sum, row) => sum + row.dryWeight, 0);
  const dryValues = withDry.map((row) => row.dryWeight);
  const average = dryValues.length ? totalDryKg / dryValues.length : 0;
  const best = dryValues.length ? Math.max(...dryValues) : 0;
  const worst = dryValues.length ? Math.min(...dryValues) : 0;

  const ratios = harvests
    .filter((h) => (h.wetWeightGrams ?? 0) > 0 && h.dryWeightGrams !== null)
    .map((h) => (h.dryWeightGrams as number) / (h.wetWeightGrams as number));
  const efficiency = ratios.length ? round2((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 100) : 0;

  const spanMs = Math.max(1, range.end.getTime() - range.start.getTime());
  const prevStart = new Date(range.start.getTime() - spanMs);
  const previous = await prisma.harvest.findMany({
    where: {
      harvestedAt: { gte: prevStart, lt: range.start },
      ...(strainIds.length || roomIds.length
        ? {
            plant: {
              ...(strainIds.length ? { strainId: { in: strainIds } } : {}),
              ...(roomIds.length ? { locationId: { in: roomIds } } : {}),
            },
          }
        : {}),
    },
    select: { dryWeightGrams: true },
  });
  const prevTotalKg = previous.reduce((sum, h) => sum + (h.dryWeightGrams ?? 0), 0) / GRAMS_PER_KG;
  const growth = growthPercent(totalDryKg, prevTotalKg);

  return {
    available: true,
    units: 'kg',
    harvests: rows.map(({ hasDryWeight: _hasDryWeight, plantName: _plantName, ...rest }) => rest),
    yields: {
      total: round2(totalDryKg),
      average: round2(average),
      best: round2(best),
      worst: round2(worst),
      growth,
      efficiency,
    },
    quality: {
      thc: { value: 0, unit: '%', grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
      cbd: { value: 0, unit: '%', grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
      terpenes: { value: 0, unit: '%', grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
      appearance: { value: 0, grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
      aroma: { value: 0, grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
      overall: { value: 0, grade: 'not recorded', trend: { direction: 'stable', percentage: 0, significance: 'low' } },
    },
    // No yield forecasting model exists; keep the prediction empty of invented
    // numbers (zero confidence makes that explicit to any consumer).
    predictions: { estimated: 0, unit: 'kg', confidence: 0, factors: [], timeline: range.end.toISOString() },
    benchmarks: [],
    harvestCount: harvests.length,
    harvestsWithDryWeight: withDry.length,
  };
}

