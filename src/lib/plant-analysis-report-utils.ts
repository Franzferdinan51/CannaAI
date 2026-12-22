// Leaf normalization utilities for the plant-analysis report pipeline,
// extracted from plant-analysis-report-v2.ts (wave 68) so the pipeline
// module stays focused on the normalizer chain. Pure helpers only:
// generic-text filtering, string/number coercion, urgency/severity/score
// normalization, and input-parameter parsing. No state, no I/O.
import { isRecord, normalizeString } from './analysis-json-extraction';
import type { PlantAnalysisSeverity, PlantAnalysisUrgency } from '@/types/plant-analysis';

const GENERIC_TEXT_PATTERNS = [
  /^ai analysis complete$/,
  /^ai powered analysis completed$/,
  /^ai powered analysis$/,
  /^plant health analysis$/,
  /^analysis based on ai model evaluation$/,
  /^analysis provided by .* ai model$/,
  /^ai evaluation$/,
  /^follow ai recommendations(?: above)?$/,
  /^follow the detailed recommendations provided by the ai$/,
  /^review complete ai analysis$/,
  /^implement ai recommendations$/,
  /^fallback text review required$/,
  /^dependent on following ai recommendations$/,
  /^ai analysis required for detailed assessment$/,
  /^ai analysis required for detailed purple coloration assessment$/,
  /^positive outcome with proper care$/,
  /^varies by treatment type$/,
  /^prevention is more cost effective than treatment$/
] as const;
const GENERIC_ACTION_PATTERNS = [
  /^continue monitoring$/,
  /^monitor plant health$/,
  /^maintain optimal growing conditions$/,
  /^follow ai recommendations(?: above)?$/,
  /^review complete ai analysis$/,
  /^implement ai recommendations$/
] as const;

export function countPresentEnvironmentalInputs(inputParameters?: Record<string, unknown>): number {
  if (!inputParameters) {
    return 0;
  }

  return ['phLevel', 'humidity', 'temperature', 'temperatureCelsius']
    .map(key => inputParameters[key])
    .filter(value => value !== undefined && value !== null && `${value}`.trim() !== '').length;
}

export function parseTemperatureCelsius(inputParameters?: Record<string, unknown>): number | null {
  if (!inputParameters) {
    return null;
  }

  const directCelsius = parseNumber(inputParameters.temperatureCelsius);
  if (directCelsius !== null) {
    return directCelsius;
  }

  const temperature = parseNumber(inputParameters.temperature);
  if (temperature === null) {
    return null;
  }

  const unit = normalizeString(inputParameters.temperatureUnit, 'F').toUpperCase();
  if (unit === 'C') {
    return temperature;
  }

  return Math.round((((temperature - 32) * 5) / 9) * 10) / 10;
}

export function parseNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

export function normalizePriority(value: unknown, fallback: number): number {
  const numeric = parseNumber(value);
  if (numeric === null) {
    return fallback;
  }
  return Math.max(1, Math.round(numeric));
}

export function normalizeUrgency(
  value: unknown,
  fallback: PlantAnalysisUrgency = 'medium'
): PlantAnalysisUrgency {
  const normalized = normalizeString(value, fallback).toLowerCase();

  if (normalized === 'critical') return 'critical';
  if (normalized === 'high' || normalized === 'severe') return 'high';
  if (normalized === 'low' || normalized === 'mild') return 'low';
  return 'medium';
}

export function normalizeSeverity(
  value: unknown,
  fallback: PlantAnalysisSeverity = 'moderate'
): PlantAnalysisSeverity {
  const normalized = normalizeString(value, fallback).toLowerCase();

  if (normalized === 'none') return 'none';
  if (normalized === 'critical') return 'critical';
  if (normalized === 'severe' || normalized === 'high') return 'severe';
  if (normalized === 'mild' || normalized === 'low') return 'mild';
  if (normalized === 'medium') return 'moderate';
  if (normalized === 'moderate') return 'moderate';
  return fallback;
}

export function urgencyRank(value: PlantAnalysisUrgency): number {
  switch (value) {
    case 'critical':
      return 4;
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
    default:
      return 1;
  }
}

export function clampScore(value: unknown, fallback = 0): number {
  const parsed = parseNumber(value);
  if (parsed === null) {
    return Math.max(0, Math.min(100, Math.round(fallback)));
  }

  return Math.max(0, Math.min(100, Math.round(parsed)));
}


export function normalizeMeaningfulString(value: unknown, fallback = ''): string {
  const normalized = normalizeString(value, '');
  return isMeaningfulText(normalized) ? normalized : fallback;
}

export function normalizeMeaningfulAction(value: unknown): string {
  const normalized = normalizeMeaningfulString(value, '');
  if (!normalized) {
    return '';
  }

  const comparison = toComparisonKey(normalized);
  return GENERIC_ACTION_PATTERNS.some(pattern => pattern.test(comparison)) ? '' : normalized;
}

export function normalizeMeaningfulStringArray(value: unknown, fallback: string[] = []): string[] {
  const primary = filterMeaningfulStrings(normalizeStringArray(value, []));
  if (primary.length > 0) {
    return primary;
  }

  return filterMeaningfulStrings(fallback);
}

export function isMeaningfulText(value: unknown): boolean {
  const normalized = normalizeString(value, '');
  if (!normalized) {
    return false;
  }

  const comparison = toComparisonKey(normalized);
  if (!comparison) {
    return false;
  }

  return !GENERIC_TEXT_PATTERNS.some(pattern => pattern.test(comparison));
}

export function filterMeaningfulStrings(values: string[]): string[] {
  return uniqStrings(values.filter(value => isMeaningfulText(value)));
}


/**
 * A narrative sentence is usable as a fallback diagnosis only when it carries
 * actual findings — not a reasoning preamble ("Let me analyze..."), a section
 * lead-in ("What I'm seeing:"), or a flattened fragment of raw JSON.
 */


export function toComparisonKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeOptionalString(value: unknown): string | undefined {
  const normalized = normalizeMeaningfulString(value, '');
  return normalized || undefined;
}

export function normalizeStringArray(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value)) {
    return uniqStrings(value.flatMap(item => collectStringValues(item)));
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return uniqStrings(fallback);
    }

    const delimiter = trimmed.includes('\n') ? /\n+/ : /\s*(?:;|\|)\s*/;
    const splitValues = trimmed.split(delimiter).map(item => item.trim()).filter(Boolean);
    return uniqStrings(splitValues.length > 1 ? splitValues : [trimmed]);
  }

  return uniqStrings(fallback);
}

export function collectStringValues(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return [String(value)];
  }

  if (Array.isArray(value)) {
    return value.flatMap(item => collectStringValues(item));
  }

  if (isRecord(value)) {
    return Object.values(value).flatMap(item => collectStringValues(item));
  }

  return [];
}

export function uniqStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  values.forEach(value => {
    const normalized = value.trim();
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) {
      return;
    }
    seen.add(key);
    results.push(normalized);
  });

  return results;
}

