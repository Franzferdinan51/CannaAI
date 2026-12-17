// Shared leaf helpers for the reports-analytics modules.
//
// Extracted in wave 61 so reports-analytics-financial.ts can use the same
// DateRange type and rounding/coercion helpers without a circular import:
// both reports-analytics.ts and reports-analytics-financial.ts depend on
// this module, and it depends on neither.

export interface DateRange {
  start: Date;
  end: Date;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
