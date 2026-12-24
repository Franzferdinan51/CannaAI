import { z } from 'zod';
import { isRecord, normalizeString } from './analysis-json-extraction';
import {
  clampScore,
  countPresentEnvironmentalInputs,
  normalizeMeaningfulString,
  normalizeMeaningfulStringArray
} from './plant-analysis-report-utils';
import type { DetectedIssue, HealthScoreBreakdownEntry } from '@/types/plant-analysis';

type AnalysisRecord = Record<string, any>;

const HEALTH_SCORE_CATEGORIES = [
  'vigor',
  'leafCondition',
  'pestFree',
  'environmentOptimal',
  'growthStageAppropriate',
  'rootHealth'
] as const;

export const HealthScoreBreakdownEntrySchema = z.object({
  category: z.string().min(1),
  score: z.number().min(0).max(100),
  reason: z.string().min(1)
});

export function normalizeHealthScoreBreakdown(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  detectedIssues: DetectedIssue[] = []
): HealthScoreBreakdownEntry[] {
  if (Array.isArray(result.healthScoreBreakdown)) {
    const normalizedArray = result.healthScoreBreakdown
      .map((item: unknown, index: number) =>
        normalizeHealthBreakdownItem(item, result, inputParameters, detectedIssues, index)
      )
      .filter(Boolean) as HealthScoreBreakdownEntry[];

    if (normalizedArray.length > 0) {
      return normalizedArray;
    }
  }

  if (isRecord(result.healthScoreBreakdown)) {
    const normalizedObject = HEALTH_SCORE_CATEGORIES
      .map((category, index) =>
        normalizeHealthBreakdownItem(
          {
            category,
            score: result.healthScoreBreakdown[category],
            reason: result.healthScoreBreakdownReasons?.[category]
          },
          result,
          inputParameters,
          detectedIssues,
          index
        )
      )
      .filter(Boolean) as HealthScoreBreakdownEntry[];

    if (normalizedObject.length > 0) {
      return normalizedObject;
    }
  }

  return HEALTH_SCORE_CATEGORIES.map((category, index) =>
    buildDerivedHealthBreakdownItem(category, result, inputParameters, detectedIssues, index)
  );
}

function normalizeHealthBreakdownItem(
  value: unknown,
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  detectedIssues: DetectedIssue[] = [],
  index = 0
): HealthScoreBreakdownEntry | null {
  if (!isRecord(value)) {
    return null;
  }

  const category = normalizeString(value.category, HEALTH_SCORE_CATEGORIES[index] || `factor_${index + 1}`);
  const fallback = buildDerivedHealthBreakdownItem(category, result, inputParameters, detectedIssues, index);
  const normalized: HealthScoreBreakdownEntry = {
    category,
    score: clampScore(value.score, fallback.score),
    reason: normalizeMeaningfulString(value.reason, fallback.reason)
  };

  const parsed = HealthScoreBreakdownEntrySchema.safeParse(normalized);
  return parsed.success ? parsed.data : fallback;
}

function buildDerivedHealthBreakdownItem(
  category: string,
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  detectedIssues: DetectedIssue[] = [],
  index = 0
): HealthScoreBreakdownEntry {
  const overallHealth = clampScore(result.healthScore, 75);
  const normalizedCategory = category.toLowerCase();
  const topIssue = detectedIssues[0];

  if (normalizedCategory === 'vigor') {
    return {
      category,
      score: clampScore(result.morphologicalAnalysis?.overallVigor, overallHealth),
      reason: topIssue
        ? `Overall vigor score reflects the impact of ${topIssue.name.toLowerCase()}.`
        : 'Overall vigor was estimated from the returned diagnosis and symptom set.'
    };
  }

  if (normalizedCategory === 'leafcondition') {
    const symptoms = normalizeMeaningfulStringArray(result.symptomsMatched, []);
    return {
      category,
      score: clampScore(overallHealth - (symptoms.length > 0 ? 5 : 0), overallHealth),
      reason: symptoms[0]
        ? `Leaf condition score reflects ${symptoms[0].toLowerCase()}.`
        : 'Leaf condition was estimated from the returned diagnosis.'
    };
  }

  if (normalizedCategory === 'pestfree') {
    const pests = Array.isArray(result.pestsDetected) ? result.pestsDetected.length : 0;
    return {
      category,
      score: pests > 0 ? Math.max(25, 90 - pests * 20) : 90,
      reason:
        pests > 0
          ? `${pests} pest finding(s) reduced the pest-free score.`
          : 'No explicit pest findings were returned by the model.'
    };
  }

  if (normalizedCategory === 'environmentoptimal') {
    const environmentalIssues = Array.isArray(result.environmentalFactors)
      ? result.environmentalFactors.length
      : 0;
    const inputSignals = countPresentEnvironmentalInputs(inputParameters);
    return {
      category,
      score:
        environmentalIssues > 0
          ? Math.max(30, overallHealth - environmentalIssues * 10)
          : inputSignals > 0
            ? overallHealth
            : 75,
      reason:
        environmentalIssues > 0
          ? 'Structured environmental findings reduced the environment score.'
          : inputSignals > 0
            ? 'Available environmental readings did not indicate an acute issue.'
            : 'Environmental inputs were limited, so the score is conservative.'
    };
  }

  if (normalizedCategory === 'growthstageappropriate') {
    const growthStage = normalizeString(inputParameters?.growthStage, '');
    return {
      category,
      score: growthStage ? clampScore(overallHealth + 5, overallHealth) : overallHealth,
      reason: growthStage
        ? `Assessment considered the ${growthStage.toLowerCase()} growth stage context.`
        : 'Growth-stage context was limited in the request.'
    };
  }

  if (normalizedCategory === 'roothealth') {
    const rootIssue = detectedIssues.find(issue => issue.name.toLowerCase().includes('root'));
    return {
      category,
      score: rootIssue ? Math.max(25, overallHealth - 20) : overallHealth,
      reason: rootIssue
        ? `Root health was reduced because ${rootIssue.name.toLowerCase()} was flagged.`
        : 'No direct root-zone issue was identified in the returned analysis.'
    };
  }

  return {
    category,
    score: clampScore(overallHealth - Math.min(index * 2, 10), overallHealth),
    reason: 'Score derived from the overall plant health assessment.'
  };
}

