/**
 * environment-cap — deterministic environment scoring for plant analyses.
 *
 * Why this exists (2026-12-15): the vision pipeline returned healthScore 92
 * with the diagnosis "Healthy — no deficiency, pest, or disease detected" on
 * 25 of 30 consecutive grow-check analyses, including runs where the tent
 * climate was measurably out of band (43.5% RH, VPD 1.67 against the
 * early-flower band). The model's structured breakdown claimed the readings
 * "did not indicate an acute issue" and its likely-causes text claimed the
 * climate was "within optimal range" — neither was true. A language model
 * must never be the authority on whether numbers sit inside a numeric band;
 * that is arithmetic, so it lives here, in code, not in a prompt.
 *
 * The rule (deliberately simple, and documented so it can be argued with):
 *
 *   For each metric with a reading (temperature, humidity, VPD), measure
 *   how far the value sits OUTSIDE the stage band and convert to penalty
 *   points:
 *     temperature: 2.0 points per °F outside the band, capped at 20
 *     humidity:    1.5 points per %RH outside the band, capped at 30
 *     VPD:         60 points per kPa outside the band, capped at 40
 *   Total penalty is capped at 60 points.
 *
 *   environmentScore = 100 − penalty
 *   overall healthScore cap = 100 − penalty
 *
 * When the penalty is 0 (or no readings were supplied) nothing is capped;
 * the assessment is still recorded on the result so the numbers behind a
 * score are always auditable.
 *
 * Stage bands (°F / %RH / kPa) follow the grow knowledge base
 * (~/plants/knowledge-base/02-environment.md §2/§3/§7) and the tent
 * program's early-flower targets:
 *   seedling/clone: 72–80 °F, 65–80% RH, VPD 0.40–0.80
 *   vegetative:     72–82 °F, 55–70% RH, VPD 0.80–1.20
 *   early flower:   70–80 °F, 55–65% RH, VPD 0.80–1.30
 *   flower (later): 68–80 °F, 40–55% RH, VPD 1.00–1.60
 *
 * VPD is taken from the request when the caller provides it; otherwise it
 * is computed from temperature + humidity with the Tetens formula (air
 * VPD, not leaf VPD). At 75.0 °F / 43.5% RH this yields 1.66 kPa, matching
 * the AC Infinity probe's 1.67 reading on 2026-12-15.
 *
 * The cap never rewrites the model's prose. It adjusts the headline
 * healthScore, the environmentOptimal breakdown entry, and the structured
 * risk factors, and records the full computation under `environmentCap`
 * on the result (including the model's original score as `modelScore`).
 */

export interface EnvBand {
  temperatureF: [number, number];
  humidity: [number, number];
  vpd: [number, number];
}

export interface EnvironmentReadings {
  temperatureF?: number;
  humidity?: number;
  /** Caller-provided VPD (kPa). Computed from temp+RH when absent. */
  vpd?: number;
}

export interface MetricAssessment {
  metric: 'temperature' | 'humidity' | 'vpd';
  value: number;
  band: [number, number];
  /** Amount outside the band, in the metric's own units. 0 when in band. */
  distance: number;
  penalty: number;
}

export interface EnvironmentAssessment {
  /** Stage label the band was resolved for (e.g. "early-flower"). */
  stage: string;
  band: EnvBand;
  readings: {
    temperatureF?: number;
    humidity?: number;
    vpd?: number;
    vpdSource?: 'provided' | 'computed' | 'unavailable';
  };
  perMetric: MetricAssessment[];
  outOfBand: boolean;
  /** Total penalty points, 0–60. */
  penalty: number;
  /** Deterministic environment subscore, 0–100. */
  environmentScore: number;
  /** Overall healthScore ceiling implied by the environment: 100 − penalty. */
  scoreCap: number;
  /** Human-readable one-liner naming every out-of-band metric. */
  summary: string;
}

const PENALTY_RULES = {
  temperature: { perUnit: 2.0, cap: 20 },
  humidity: { perUnit: 1.5, cap: 30 },
  vpd: { perUnit: 60, cap: 40 },
} as const;
const TOTAL_PENALTY_CAP = 60;

export function stageBandFor(stage: string | null | undefined): { label: string; band: EnvBand } {
  const s = (stage || '').toLowerCase().trim();
  if (s.includes('seedling') || s.includes('germination') || s.includes('clone')) {
    return { label: 'seedling', band: { temperatureF: [72, 80], humidity: [65, 80], vpd: [0.4, 0.8] } };
  }
  if (s.includes('early') && s.includes('flower')) {
    return { label: 'early-flower', band: { temperatureF: [70, 80], humidity: [55, 65], vpd: [0.8, 1.3] } };
  }
  if (s.includes('flower') || s.includes('bloom') || s.includes('ripening')) {
    return { label: 'flower', band: { temperatureF: [68, 80], humidity: [40, 55], vpd: [1.0, 1.6] } };
  }
  return { label: 'vegetative', band: { temperatureF: [72, 82], humidity: [55, 70], vpd: [0.8, 1.2] } };
}

/** Air VPD (kPa) from temperature (°F) and relative humidity (%), Tetens. */
export function computeVpdKpa(temperatureF: number, humidityPct: number): number {
  const tempC = ((temperatureF - 32) * 5) / 9;
  const svp = 0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3));
  return svp * (1 - humidityPct / 100);
}

function finiteOrUndefined(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function assessMetric(
  metric: MetricAssessment['metric'],
  value: number | undefined,
  band: [number, number],
): MetricAssessment | null {
  if (value === undefined) return null;
  const distance = value < band[0] ? band[0] - value : value > band[1] ? value - band[1] : 0;
  const rule = PENALTY_RULES[metric];
  const penalty = Math.min(rule.cap, distance * rule.perUnit);
  return { metric, value, band, distance, penalty };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function assessEnvironment(
  readings: EnvironmentReadings,
  stage: string | null | undefined,
): EnvironmentAssessment {
  const { label, band } = stageBandFor(stage);
  const temperatureF = finiteOrUndefined(readings.temperatureF);
  const humidity = finiteOrUndefined(readings.humidity);
  let vpd = finiteOrUndefined(readings.vpd);
  let vpdSource: EnvironmentAssessment['readings']['vpdSource'] = vpd !== undefined ? 'provided' : 'unavailable';
  if (vpd === undefined && temperatureF !== undefined && humidity !== undefined) {
    vpd = Math.round(computeVpdKpa(temperatureF, humidity) * 100) / 100;
    vpdSource = 'computed';
  }

  const perMetric = [
    assessMetric('temperature', temperatureF, band.temperatureF),
    assessMetric('humidity', humidity, band.humidity),
    assessMetric('vpd', vpd, band.vpd),
  ].filter((m): m is MetricAssessment => m !== null);

  const penalty = Math.min(
    TOTAL_PENALTY_CAP,
    perMetric.reduce((sum, m) => sum + m.penalty, 0),
  );
  const out = perMetric.filter((m) => m.distance > 0);
  const names: Record<MetricAssessment['metric'], string> = {
    temperature: 'temperature',
    humidity: 'RH',
    vpd: 'VPD',
  };
  const units: Record<MetricAssessment['metric'], string> = {
    temperature: '°F',
    humidity: '%',
    vpd: ' kPa',
  };
  const summary = out.length === 0
    ? `Environment within the ${label} band.`
    : `Out of band for ${label}: ${out
        .map((m) => `${names[m.metric]} ${m.value}${units[m.metric]} (band ${m.band[0]}–${m.band[1]}${units[m.metric]})`)
        .join(', ')}.`;

  return {
    stage: label,
    band,
    readings: { temperatureF, humidity, vpd, vpdSource },
    perMetric: perMetric.map((m) => ({ ...m, distance: round1(m.distance * 100) / 100, penalty: round1(m.penalty) })),
    outOfBand: out.length > 0,
    penalty: round1(penalty),
    environmentScore: Math.max(0, Math.round(100 - penalty)),
    scoreCap: Math.max(0, Math.round(100 - penalty)),
    summary,
  };
}

/**
 * Apply the deterministic environment assessment to a normalized analysis
 * result. Mutates and returns the result. When the climate is in band (or
 * no readings exist), only the `environmentCap` audit block is attached —
 * scores are untouched. When out of band:
 *   - healthScore is capped at the assessment's scoreCap (model's original
 *     preserved as environmentCap.modelScore),
 *   - the environmentOptimal breakdown entry is replaced with the
 *     deterministic score and an honest reason naming the actual values,
 *   - out-of-band metrics are added to environmentRiskAssessment factors
 *     (and a derived "no acute risk" summary is corrected),
 *   - an uncertainty note records the correction next to the model text,
 *     which itself is never edited.
 */
export function applyEnvironmentCap<T extends Record<string, any>>(result: T, assessment: EnvironmentAssessment): T {
  const modelScore = typeof result.healthScore === 'number' ? result.healthScore : undefined;
  const capApplied = assessment.outOfBand && modelScore !== undefined && modelScore > assessment.scoreCap;

  (result as any).environmentCap = {
    ...assessment,
    modelScore,
    capApplied,
    finalScore: capApplied ? assessment.scoreCap : modelScore,
  };

  if (!assessment.outOfBand) return result;

  if (capApplied && modelScore !== undefined) {
    (result as any).healthScore = assessment.scoreCap;
    if (Array.isArray(result.plantAnalyses)) {
      for (const plant of result.plantAnalyses) {
        if (plant && plant.healthScore === modelScore) plant.healthScore = assessment.scoreCap;
      }
    }
  }

  if (Array.isArray(result.healthScoreBreakdown)) {
    const entry = result.healthScoreBreakdown.find(
      (item: any) => typeof item?.category === 'string' && item.category.toLowerCase() === 'environmentoptimal',
    );
    if (entry) {
      entry.score = Math.min(
        typeof entry.score === 'number' ? entry.score : assessment.environmentScore,
        assessment.environmentScore,
      );
      entry.reason = `${assessment.summary} Deterministic environment score ${assessment.environmentScore}/100 (distance-scaled penalty ${assessment.penalty} points); overall health score capped at ${assessment.scoreCap}.`;
    }
  }

  const risk = (result as any).environmentRiskAssessment;
  if (risk && typeof risk === 'object') {
    const factors = Array.isArray(risk.contributingFactors) ? risk.contributingFactors : [];
    for (const m of assessment.perMetric) {
      if (m.distance <= 0) continue;
      const label = m.metric === 'temperature' ? 'Temperature' : m.metric === 'humidity' ? 'Humidity (RH)' : 'VPD';
      const unit = m.metric === 'temperature' ? '°F' : m.metric === 'humidity' ? '%' : ' kPa';
      factors.push({
        factor: label,
        currentValue: `${m.value}${unit}`,
        optimalRange: `${m.band[0]}–${m.band[1]}${unit}`,
        riskLevel: m.penalty >= 20 ? 'high' : 'medium',
        reason: `Deterministic check: ${label} is outside the ${assessment.stage} band by ${m.distance}${unit}.`,
      });
    }
    risk.contributingFactors = factors;
    if (typeof risk.summary === 'string' && /no acute environmental/i.test(risk.summary)) {
      risk.summary = `${factors.length} environmental factor(s) are contributing to plant risk.`;
    }
    if (risk.overallRisk === 'low') risk.overallRisk = 'medium';
  }

  const note = `Environment correction (deterministic, not model output): ${assessment.summary} The model's climate claims were not used for scoring; environment subscore ${assessment.environmentScore}/100, overall score capped at ${assessment.scoreCap}.`;
  (result as any).uncertainties = Array.isArray(result.uncertainties) ? [...result.uncertainties, note] : [note];

  return result;
}

/**
 * Canned-result detection. The failure mode this guards against is a model
 * (or a stuck pipeline) emitting the same verdict repeatedly: identical
 * healthScore AND identical diagnosis across consecutive analyses. The
 * comparison uses each result's MODEL score — the pre-cap score when an
 * environment cap was applied — because "canned" describes what the model
 * said, not the deterministic post-processing on top of it.
 */
export function comparableModelScore(result: Record<string, any> | null | undefined): number | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const cappedFrom = (result as any).environmentCap?.modelScore;
  if (typeof cappedFrom === 'number') return cappedFrom;
  return typeof result.healthScore === 'number' ? result.healthScore : undefined;
}

/** Previous results may be stored double-encoded in older rows. */
export function coerceStoredResult(value: unknown): Record<string, any> | null {
  let current: unknown = value;
  for (let i = 0; i < 3 && typeof current === 'string'; i++) {
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  return current && typeof current === 'object' ? (current as Record<string, any>) : null;
}

export function detectCannedResult(
  current: Record<string, any>,
  previousResults: unknown[],
  streakRequired = 3,
): { cannedSuspected: boolean; identicalStreak: number; comparedAgainst: number } {
  const score = comparableModelScore(current);
  const diagnosis = typeof current.diagnosis === 'string' ? current.diagnosis : undefined;
  if (score === undefined || diagnosis === undefined) {
    return { cannedSuspected: false, identicalStreak: 0, comparedAgainst: 0 };
  }
  let streak = 0;
  for (const raw of previousResults) {
    const prev = coerceStoredResult(raw);
    if (!prev) break;
    if (comparableModelScore(prev) === score && prev.diagnosis === diagnosis) streak++;
    else break;
  }
  return {
    cannedSuspected: streak >= streakRequired,
    identicalStreak: streak,
    comparedAgainst: previousResults.length,
  };
}
