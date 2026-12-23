/**
 * Environment-risk normalization for plant-analysis report v2.
 *
 * Extracted from plant-analysis-report-v2.ts (wave 69): the risk
 * schemas plus the normalize/derive helpers for the environment
 * risk assessment. plant-analysis-report-v2 imports the entry
 * point and re-exports the schemas, so callers are unchanged and
 * the dependency is one-directional (report-v2 -> env-risk ->
 * report-utils / analysis-json-extraction).
 */
import { z } from 'zod';
import { isRecord } from './analysis-json-extraction';
import {
  filterMeaningfulStrings,
  normalizeMeaningfulString,
  normalizeMeaningfulStringArray,
  normalizeOptionalString,
  normalizeUrgency,
  parseNumber,
  parseTemperatureCelsius,
  uniqStrings,
  urgencyRank
} from './plant-analysis-report-utils';
import type {
  DetectedIssue,
  EnvironmentRiskAssessment,
  EnvironmentRiskFactor,
  PlantAnalysisUrgency
} from '@/types/plant-analysis';

type AnalysisRecord = Record<string, any>;

export const EnvironmentRiskFactorSchema = z.object({
  factor: z.string().min(1),
  currentValue: z.string().optional(),
  optimalRange: z.string().optional(),
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']),
  reason: z.string().min(1)
});

export const EnvironmentRiskAssessmentSchema = z.object({
  overallRisk: z.enum(['low', 'medium', 'high', 'critical']),
  summary: z.string().min(1),
  contributingFactors: z.array(EnvironmentRiskFactorSchema),
  monitoringPriorities: z.array(z.string())
});

export function normalizeEnvironmentRiskAssessment(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  detectedIssues: DetectedIssue[] = []
): EnvironmentRiskAssessment {
  if (isRecord(result.environmentRiskAssessment)) {
    const normalizedDirect = {
      overallRisk: normalizeUrgency(
        result.environmentRiskAssessment.overallRisk || result.environmentRiskAssessment.riskLevel,
        normalizeUrgency(result.urgency, 'medium')
      ),
      summary: normalizeMeaningfulString(
        result.environmentRiskAssessment.summary,
        'Environmental risk was assessed from the returned model output.'
      ),
      contributingFactors: normalizeEnvironmentRiskFactors(
        result.environmentRiskAssessment.contributingFactors ||
          result.environmentRiskAssessment.factors,
        result
      ),
      monitoringPriorities: normalizeMeaningfulStringArray(
        result.environmentRiskAssessment.monitoringPriorities ||
          result.environmentRiskAssessment.monitoringPriority,
        []
      )
    };

    if (normalizedDirect.contributingFactors.length === 0) {
      normalizedDirect.contributingFactors = deriveEnvironmentRiskFactors(result, inputParameters);
    }

    if (normalizedDirect.monitoringPriorities.length === 0) {
      normalizedDirect.monitoringPriorities = deriveEnvironmentMonitoringPriorities(
        normalizedDirect.contributingFactors,
        detectedIssues
      );
    }

    const parsed = EnvironmentRiskAssessmentSchema.safeParse(normalizedDirect);
    if (parsed.success) {
      return parsed.data;
    }
  }

  const contributingFactors = deriveEnvironmentRiskFactors(result, inputParameters);
  const overallRisk = contributingFactors.reduce<PlantAnalysisUrgency>((highest, factor) => {
    return urgencyRank(factor.riskLevel) > urgencyRank(highest) ? factor.riskLevel : highest;
  }, normalizeUrgency(result.urgency, 'medium'));

  return {
    overallRisk,
    summary:
      contributingFactors.length > 0
        ? `${contributingFactors.length} environmental factor(s) are contributing to plant risk.`
        : 'No acute environmental risk factors were explicitly identified.',
    contributingFactors,
    monitoringPriorities: deriveEnvironmentMonitoringPriorities(contributingFactors, detectedIssues)
  };
}

function normalizeEnvironmentRiskFactors(
  value: unknown,
  result: AnalysisRecord
): EnvironmentRiskFactor[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map(item => {
      if (!isRecord(item)) {
        return null;
      }

      const factor: EnvironmentRiskFactor = {
        factor: normalizeMeaningfulString(item.factor || item.name, 'Environmental factor'),
        currentValue: normalizeOptionalString(item.currentValue),
        optimalRange: normalizeOptionalString(item.optimalRange),
        riskLevel: normalizeUrgency(item.riskLevel || item.severity, normalizeUrgency(result.urgency, 'medium')),
        reason: normalizeMeaningfulString(
          item.reason || item.correction || item.summary,
          'Environmental correction or monitoring is recommended.'
        )
      };

      const parsed = EnvironmentRiskFactorSchema.safeParse(factor);
      return parsed.success ? parsed.data : null;
    })
    .filter(Boolean) as EnvironmentRiskFactor[];
}

function deriveEnvironmentRiskFactors(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>
): EnvironmentRiskFactor[] {
  const factors: EnvironmentRiskFactor[] = [];

  (result.environmentalFactors || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    const factor: EnvironmentRiskFactor = {
      factor: normalizeMeaningfulString(item.factor, 'Environmental factor'),
      currentValue: normalizeOptionalString(item.currentValue),
      optimalRange: normalizeOptionalString(item.optimalRange),
      riskLevel: normalizeUrgency(item.severity, 'medium'),
      reason: normalizeMeaningfulString(
        item.correction || item.reason,
        'Corrective environmental action is recommended.'
      )
    };

    const parsed = EnvironmentRiskFactorSchema.safeParse(factor);
    if (parsed.success) {
      factors.push(parsed.data);
    }
  });

  const derivedInputs = deriveEnvironmentRiskFactorsFromInputs(inputParameters);
  factors.push(...derivedInputs);

  if (factors.length > 0) {
    return dedupeEnvironmentFactors(factors);
  }

  return [
    {
      factor: 'general_environment',
      riskLevel: normalizeUrgency(result.urgency, 'medium'),
      reason: 'The model did not return explicit environmental factors, so continue monitoring key readings.'
    }
  ];
}

function deriveEnvironmentRiskFactorsFromInputs(
  inputParameters?: Record<string, unknown>
): EnvironmentRiskFactor[] {
  if (!inputParameters) {
    return [];
  }

  const factors: EnvironmentRiskFactor[] = [];
  const phLevel = parseNumber(inputParameters.phLevel);
  const humidity = parseNumber(inputParameters.humidity);
  const temperatureCelsius = parseTemperatureCelsius(inputParameters);

  if (phLevel !== null && (phLevel < 6 || phLevel > 7)) {
    factors.push({
      factor: 'ph',
      currentValue: `${phLevel}`,
      optimalRange: '6.0-7.0',
      riskLevel: phLevel < 5.8 || phLevel > 7.2 ? 'high' : 'medium',
      reason: 'The reported pH is outside the preferred cannabis uptake range.'
    });
  }

  if (humidity !== null && (humidity < 40 || humidity > 60)) {
    factors.push({
      factor: 'humidity',
      currentValue: `${humidity}%`,
      optimalRange: '40-60%',
      riskLevel: humidity < 35 || humidity > 70 ? 'high' : 'medium',
      reason: 'The reported humidity is outside the target range and can amplify stress or disease pressure.'
    });
  }

  if (temperatureCelsius !== null && (temperatureCelsius < 20 || temperatureCelsius > 26)) {
    factors.push({
      factor: 'temperature',
      currentValue: `${temperatureCelsius}C`,
      optimalRange: '20-26C',
      riskLevel: temperatureCelsius < 18 || temperatureCelsius > 29 ? 'high' : 'medium',
      reason: 'The reported temperature is outside the preferred growth range.'
    });
  }

  return factors;
}

function deriveEnvironmentMonitoringPriorities(
  factors: EnvironmentRiskFactor[],
  detectedIssues: DetectedIssue[]
): string[] {
  const priorities = filterMeaningfulStrings(uniqStrings([
    ...factors.slice(0, 3).map(factor => `Recheck ${factor.factor} against ${factor.optimalRange || 'the target range'}.`),
    ...detectedIssues
      .filter(issue => issue.type === 'environmental')
      .slice(0, 2)
      .map(issue => `Watch for worsening signs linked to ${issue.name.toLowerCase()}.`)
  ]));

  return priorities.length > 0
    ? priorities
    : ['Continue monitoring temperature, humidity, and pH for change.'];
}

function dedupeEnvironmentFactors(factors: EnvironmentRiskFactor[]): EnvironmentRiskFactor[] {
  const seen = new Set<string>();
  return factors.filter(factor => {
    const key = factor.factor.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
