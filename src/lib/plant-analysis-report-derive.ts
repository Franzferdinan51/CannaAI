/**
 * Input-driven derivations for plant-analysis report v2.
 *
 * Extracted from plant-analysis-report-v2.ts (wave 72): the helpers
 * that derive reported symptoms, input observations, input-driven
 * causes and a meaningful diagnosis from the caller's input
 * parameters and the raw model result. plant-analysis-report-v2
 * imports them, so callers are unchanged and the dependency is
 * one-directional (report-v2 -> derive -> report-utils /
 * analysis-json-extraction).
 */
import { clipText, isRecord, summarizeNarrative } from './analysis-json-extraction';
import {
  filterMeaningfulStrings,
  normalizeMeaningfulString,
  normalizeMeaningfulStringArray,
  normalizeStringArray,
  parseNumber,
  parseTemperatureCelsius
} from './plant-analysis-report-utils';

type AnalysisRecord = Record<string, any>;

export function deriveReportedSymptoms(inputParameters?: Record<string, unknown>): string[] {
  const leafSymptoms = normalizeMeaningfulString(inputParameters?.leafSymptoms, '');
  if (!leafSymptoms) {
    return [];
  }

  return normalizeStringArray(leafSymptoms, []).slice(0, 4);
}

export function deriveInputObservations(inputParameters?: Record<string, unknown>): string[] {
  if (!inputParameters) {
    return [];
  }

  const observations = deriveReportedSymptoms(inputParameters).map(
    symptom => `Reported symptom: ${symptom}`
  );
  const phLevel = parseNumber(inputParameters.phLevel);
  const humidity = parseNumber(inputParameters.humidity);
  const temperatureCelsius = parseTemperatureCelsius(inputParameters);
  const growthStage = normalizeMeaningfulString(inputParameters.growthStage, '');
  const medium = normalizeMeaningfulString(inputParameters.medium, '');

  if (phLevel !== null) {
    observations.push(
      phLevel < 6 || phLevel > 7
        ? `Reported pH ${phLevel} is outside the 6.0-7.0 target range.`
        : `Reported pH ${phLevel} is within the 6.0-7.0 target range.`
    );
  }

  if (humidity !== null) {
    observations.push(
      humidity < 40 || humidity > 60
        ? `Reported humidity ${humidity}% is outside the 40-60% target range.`
        : `Reported humidity ${humidity}% is within the 40-60% target range.`
    );
  }

  if (temperatureCelsius !== null) {
    observations.push(
      temperatureCelsius < 20 || temperatureCelsius > 26
        ? `Reported temperature ${temperatureCelsius}C is outside the 20-26C target range.`
        : `Reported temperature ${temperatureCelsius}C is within the 20-26C target range.`
    );
  }

  if (growthStage) {
    observations.push(`Growth stage context: ${growthStage}.`);
  }

  if (medium) {
    observations.push(`Growing medium context: ${medium}.`);
  }

  return filterMeaningfulStrings(observations).slice(0, 6);
}

export function deriveInputDrivenCauses(inputParameters?: Record<string, unknown>): string[] {
  if (!inputParameters) {
    return [];
  }

  const causes: string[] = [];
  const phLevel = parseNumber(inputParameters.phLevel);
  const humidity = parseNumber(inputParameters.humidity);
  const temperatureCelsius = parseTemperatureCelsius(inputParameters);

  if (phLevel !== null && (phLevel < 6 || phLevel > 7)) {
    causes.push(`pH imbalance at ${phLevel} is likely affecting nutrient uptake`);
  }

  if (humidity !== null && (humidity < 40 || humidity > 60)) {
    causes.push(`Humidity at ${humidity}% is adding environmental stress`);
  }

  if (temperatureCelsius !== null && (temperatureCelsius < 20 || temperatureCelsius > 26)) {
    causes.push(`Temperature at ${temperatureCelsius}C is outside the preferred growth range`);
  }

  return filterMeaningfulStrings(causes);
}

export function deriveMeaningfulDiagnosis(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  rawNarrative?: string
): string {
  const directDiagnosis = normalizeMeaningfulString(result.diagnosis, '');
  if (directDiagnosis) {
    return directDiagnosis;
  }

  const likelyCause = Array.isArray(result.likelyCauses)
    ? result.likelyCauses
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.cause || item.name, '') : ''))
        .find(Boolean)
    : '';
  if (likelyCause) {
    return likelyCause;
  }

  const disease = Array.isArray(result.diseasesDetected)
    ? result.diseasesDetected
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.name, '') : ''))
        .find(Boolean)
    : '';
  if (disease) {
    return disease;
  }

  const pest = Array.isArray(result.pestsDetected)
    ? result.pestsDetected
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.name, '') : ''))
        .find(Boolean)
    : '';
  if (pest) {
    return `${pest} pressure`;
  }

  const nutrientDeficiency = Array.isArray(result.nutrientDeficiencies)
    ? result.nutrientDeficiencies
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.nutrient, '') : ''))
        .find(Boolean)
    : '';
  if (nutrientDeficiency) {
    return `${nutrientDeficiency} deficiency`;
  }

  const nutrientToxicity = Array.isArray(result.nutrientToxicities)
    ? result.nutrientToxicities
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.nutrient, '') : ''))
        .find(Boolean)
    : '';
  if (nutrientToxicity) {
    return `${nutrientToxicity} toxicity`;
  }

  const environmentalFactor = Array.isArray(result.environmentalFactors)
    ? result.environmentalFactors
        .map(item => (isRecord(item) ? normalizeMeaningfulString(item.factor, '') : ''))
        .find(Boolean)
    : '';
  if (environmentalFactor) {
    return `${environmentalFactor} stress`;
  }

  const directCause = normalizeMeaningfulStringArray(result.causes, [])[0];
  if (directCause) {
    return directCause;
  }

  const narrativeSummary = summarizeNarrative(rawNarrative);
  if (narrativeSummary) {
    return narrativeSummary;
  }

  const reportedSymptom = deriveReportedSymptoms(inputParameters)[0];
  if (reportedSymptom) {
    return `Plant stress matching reported symptom: ${clipText(reportedSymptom, 110)}`;
  }

  const inputCause = deriveInputDrivenCauses(inputParameters)[0];
  if (inputCause) {
    return inputCause;
  }

  // DETERMINISTIC FALLBACK: Use input context for specific diagnosis
  const strain = normalizeMeaningfulString(inputParameters?.strain, '');
  const stage = normalizeMeaningfulString(inputParameters?.growthStage, '');
  const symptoms = normalizeMeaningfulString(inputParameters?.leafSymptoms, '');
  
  if (strain || stage || symptoms) {
    const parts = [];
    if (strain) parts.push(strain);
    if (stage) parts.push(`${stage} stage`);
    parts.push('requires assessment');
    return parts.join(' ');
  }
  
  return 'Plant condition requires follow-up review';
}
