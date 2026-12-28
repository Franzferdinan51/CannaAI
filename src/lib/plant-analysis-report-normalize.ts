/**
 * Core normalizers for plant-analysis report v2.
 *
 * Extracted from plant-analysis-report-v2.ts (wave 73): the likely-cause,
 * evidence-observation, uncertainty, detected-issue and urgency-reason
 * normalizers, the explainability content validator, and the
 * DetectedIssueSchema they share. plant-analysis-report-v2 imports the
 * entry points and re-exports the schema, so callers are unchanged and
 * the dependency is one-directional (report-v2 -> normalize -> report-utils /
 * analysis-json-extraction / report-derive).
 */
import { z } from 'zod';
import { isRecord, summarizeNarrative } from './analysis-json-extraction';
import {
  clampScore,
  collectStringValues,
  filterMeaningfulStrings,
  isMeaningfulText,
  normalizeMeaningfulString,
  normalizeMeaningfulStringArray,
  normalizeSeverity,
  normalizeStringArray,
  normalizeUrgency,
  uniqStrings
} from './plant-analysis-report-utils';
import { deriveInputDrivenCauses, deriveInputObservations, deriveMeaningfulDiagnosis } from './plant-analysis-report-derive';
import type { DetectedIssue, PlantAnalysisLikelyCause } from '@/types/plant-analysis';

type AnalysisRecord = Record<string, any>;

export const DetectedIssueSchema = z.object({
  type: z.string().min(1),
  name: z.string().min(1),
  severity: z.string().min(1),
  confidence: z.number().min(0).max(100),
  evidence: z.array(z.string())
});


export function normalizeLikelyCauses(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  rawNarrative?: string
): PlantAnalysisLikelyCause[] {
  const directCauses = Array.isArray(result.likelyCauses) ? result.likelyCauses : [];
  const normalizedDirect = directCauses
    .map(item => {
      if (!isRecord(item)) {
        return null;
      }

      const cause = normalizeMeaningfulString(item.cause || item.name, '');
      if (!cause) {
        return null;
      }

      return {
        cause,
        confidence: clampScore(item.confidence, clampScore(result.confidence, 75)),
        evidence: normalizeMeaningfulString(
          item.evidence,
          normalizeEvidenceObservations(result, inputParameters, rawNarrative)[0] ||
            'Derived from model diagnosis.'
        )
      };
    })
    .filter(Boolean) as PlantAnalysisLikelyCause[];

  if (normalizedDirect.length > 0) {
    return normalizedDirect;
  }

  const causes = normalizeMeaningfulStringArray(result.causes, []);
  const evidence = normalizeEvidenceObservations(result, inputParameters, rawNarrative);
  if (causes.length === 0) {
    const narrativeSummary = summarizeNarrative(rawNarrative);
    if (narrativeSummary) {
      return [
        {
          cause: narrativeSummary,
          confidence: clampScore(result.confidence, 70),
          evidence:
            evidence[0] || 'Derived from the unstructured provider narrative when JSON parsing failed.'
        }
      ];
    }

    const inputDerivedCauses = deriveInputDrivenCauses(inputParameters);
    if (inputDerivedCauses.length > 0) {
      return inputDerivedCauses.map((cause, index) => ({
        cause,
        confidence: clampScore(result.confidence, 70) - Math.min(index * 5, 10),
        evidence:
          evidence[index] ||
          evidence[0] ||
          'Derived from the reported symptoms and environmental readings.'
      }));
    }

    return [
      {
        cause: 'Plant condition requires follow-up review',
        confidence: clampScore(result.confidence, 70),
        evidence:
          evidence[0] || 'The model returned a diagnosis without a structured likelyCauses array.'
      }
    ];
  }

  return causes.slice(0, 3).map((cause, index) => ({
    cause,
    confidence: clampScore(result.confidence, 75) - Math.min(index * 5, 15),
    evidence: evidence[index] || evidence[0] || 'Derived from the returned diagnosis and symptoms.'
  }));
}

export function normalizeEvidenceObservations(
  result: AnalysisRecord,
  inputParameters?: Record<string, unknown>,
  rawNarrative?: string
): string[] {
  const observations = filterMeaningfulStrings(
    uniqStrings([
      ...normalizeMeaningfulStringArray(result.evidenceObservations, []),
      ...normalizeMeaningfulStringArray(result.symptomsMatched, []),
      ...normalizeMeaningfulStringArray(result.imageAnalysis?.visualFindings, []),
      ...filterMeaningfulStrings(collectStringValues(result.reasoning).slice(0, 6)),
      ...deriveInputObservations(inputParameters)
    ])
  );

  if (observations.length > 0) {
    return observations;
  }

  const narrativeSummary = summarizeNarrative(rawNarrative);
  if (narrativeSummary) {
    return [narrativeSummary];
  }

  return ['No structured evidence was returned, so the assessment relies on reported symptoms and conservative fallbacks.'];
}

export function normalizeUncertainties(
  result: AnalysisRecord,
  parsedFromStructuredJson: boolean
): string[] {
  const uncertainties = normalizeStringArray(result.uncertainties, []);
  if (uncertainties.length > 0) {
    return uncertainties;
  }

  const derived: string[] = [];
  if (!parsedFromStructuredJson) {
    derived.push('The provider did not return valid JSON, so some fields were derived heuristically.');
  }
  if (clampScore(result.confidence, 75) < 80) {
    derived.push('Model confidence is below 80, so confirm the diagnosis with follow-up observations.');
  }
  if (!result.imageAnalysis?.hasImage) {
    derived.push('No structured image evidence was available, which limits visual certainty.');
  }

  return derived.length > 0
    ? uniqStrings(derived)
    : ['No major uncertainties were explicitly returned by the AI provider.'];
}

export function normalizeDetectedIssues(
  result: AnalysisRecord,
  rawNarrative?: string,
  inputParameters?: Record<string, unknown>
): DetectedIssue[] {
  const directIssues = Array.isArray(result.detectedIssues) ? result.detectedIssues : [];
  const fallbackEvidence = normalizeEvidenceObservations(result, inputParameters, rawNarrative);
  const normalizedDirect = directIssues
    .map(issue => normalizeIssue(issue, fallbackEvidence))
    .filter(Boolean) as DetectedIssue[];

  if (normalizedDirect.length > 0) {
    return dedupeIssues(normalizedDirect);
  }

  const derivedIssues: DetectedIssue[] = [];

  const pushIssue = (issue: DetectedIssue | null) => {
    if (issue) {
      derivedIssues.push(issue);
    }
  };

  (result.nutrientDeficiencies || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    pushIssue({
      type: 'nutrient_deficiency',
      name: normalizeMeaningfulString(item.nutrient, 'Unknown nutrient issue'),
      severity: normalizeSeverity(item.severity, result.severity || 'moderate'),
      confidence: clampScore(item.confidence, result.confidence || 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(item.deficiencyPattern, []),
          ...normalizeMeaningfulStringArray(item.affectedPlantParts, [])
        ],
        fallbackEvidence,
        'Structured nutrient deficiency details were limited.'
      )
    });
  });

  (result.nutrientToxicities || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    pushIssue({
      type: 'nutrient_toxicity',
      name: normalizeMeaningfulString(item.nutrient, 'Unknown nutrient toxicity'),
      severity: normalizeSeverity(item.severity, result.severity || 'moderate'),
      confidence: clampScore(item.confidence, result.confidence || 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(item.symptoms, []),
          ...normalizeMeaningfulStringArray(item.excessLevel, [])
        ],
        fallbackEvidence,
        'Structured nutrient toxicity details were limited.'
      )
    });
  });

  (result.pestsDetected || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    pushIssue({
      type: 'pest',
      name: normalizeMeaningfulString(item.name, 'Unknown pest'),
      severity: normalizeSeverity(item.severity, 'moderate'),
      confidence: clampScore(item.confidence, result.confidence || 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(item.damageType, []),
          ...filterMeaningfulStrings(collectStringValues(item.treatment).slice(0, 2))
        ],
        fallbackEvidence,
        'Structured pest evidence was limited.'
      )
    });
  });

  (result.diseasesDetected || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    pushIssue({
      type: 'disease',
      name: normalizeMeaningfulString(item.name, 'Unknown disease'),
      severity: normalizeSeverity(item.severity, 'moderate'),
      confidence: clampScore(item.confidence, result.confidence || 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(item.symptoms, []),
          ...normalizeMeaningfulStringArray(item.pathogen, [])
        ],
        fallbackEvidence,
        'Structured disease evidence was limited.'
      )
    });
  });

  (result.environmentalFactors || []).forEach((item: unknown) => {
    if (!isRecord(item)) {
      return;
    }

    pushIssue({
      type: 'environmental',
      name: normalizeMeaningfulString(item.factor, 'Environmental stress'),
      severity: normalizeSeverity(item.severity, 'moderate'),
      confidence: clampScore(item.confidence, result.confidence || 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(item.currentValue, []),
          ...normalizeMeaningfulStringArray(item.optimalRange, []),
          ...normalizeMeaningfulStringArray(item.correction, [])
        ],
        fallbackEvidence,
        'Environmental readings or corrections were limited.'
      )
    });
  });

  if (derivedIssues.length === 0) {
    pushIssue({
      type: rawNarrative ? 'analysis_response' : 'diagnosis',
      name: deriveMeaningfulDiagnosis(result, inputParameters, rawNarrative),
      severity: normalizeSeverity(result.severity, 'moderate'),
      confidence: clampScore(result.confidence, 75),
      evidence: buildIssueEvidence(
        [
          ...normalizeMeaningfulStringArray(result.symptomsMatched, []),
          ...normalizeMeaningfulStringArray(result.causes, []),
          summarizeNarrative(rawNarrative) || ''
        ],
        fallbackEvidence,
        'The diagnosis was derived from limited structured evidence.'
      )
    });
  }

  return dedupeIssues(derivedIssues);
}

export function normalizeUrgencyReasons(
  result: AnalysisRecord,
  detectedIssues: DetectedIssue[]
): string[] {
  const directReasons = normalizeMeaningfulStringArray(result.urgencyReasons, []);
  if (directReasons.length > 0) {
    return directReasons;
  }

  // Deduplicate and filter reasons
  const reasons = filterMeaningfulStrings(uniqStrings([
    ...detectedIssues.slice(0, 3).map(issue => {
      const evidence = issue.evidence[0];
      if (evidence) {
        return `${issue.name}: ${evidence}`;
      }
      return `${issue.name} is contributing to the ${result.urgency} urgency rating.`;
    }),
    ...normalizeMeaningfulStringArray(result.evidenceObservations, []).slice(0, 2),
    ...normalizeMeaningfulStringArray(result.causes, []).slice(0, 2)
  ]));

  if (reasons.length > 0) {
    return reasons;
  }

  // DETERMINISTIC FALLBACK: Guaranteed non-empty urgency reasons
  if (normalizeUrgency(result.urgency, 'medium') === 'low') {
    return ['No acute drivers were identified in the returned analysis.'];
  }

  // Always return at least one meaningful reason
  const diagnosis = normalizeMeaningfulString(result.diagnosis, 'Plant condition');
  return [`${diagnosis} requires active monitoring and follow-up assessment.`];
}

function buildIssueEvidence(
  directEvidence: string[],
  fallbackEvidence: string[],
  finalFallback: string
): string[] {
  const evidence = filterMeaningfulStrings(uniqStrings([...directEvidence, ...fallbackEvidence]));
  return evidence.length > 0 ? evidence : [finalFallback];
}

export function validateExplainabilityContent(result: AnalysisRecord): string[] {
  const errors: string[] = [];

  if (!isMeaningfulText(result.diagnosis)) {
    errors.push('diagnosis is still generic');
  }

  if (normalizeUrgency(result.urgency, 'medium') !== 'low' && normalizeMeaningfulStringArray(result.urgencyReasons, []).length === 0) {
    errors.push('urgencyReasons are missing');
  }

  if (!Array.isArray(result.healthScoreBreakdown) || result.healthScoreBreakdown.length === 0) {
    errors.push('healthScoreBreakdown is missing');
  } else if (
    result.healthScoreBreakdown.some(
      (item: unknown) => !isRecord(item) || !isMeaningfulText(item.reason)
    )
  ) {
    errors.push('healthScoreBreakdown contains non-explainable entries');
  }

  if (!Array.isArray(result.detectedIssues) || result.detectedIssues.length === 0) {
    errors.push('detectedIssues are missing');
  } else if (
    result.detectedIssues.some(
      (item: unknown) =>
        !isRecord(item) ||
        !isMeaningfulText(item.name) ||
        !Array.isArray(item.evidence) ||
        filterMeaningfulStrings(item.evidence).length === 0
    )
  ) {
    errors.push('detectedIssues contain empty evidence');
  }

  const actionPlan = isRecord(result.prioritizedActionPlan) ? result.prioritizedActionPlan : {};
  const actionGroups = [
    actionPlan.immediate,
    actionPlan.within24Hours,
    actionPlan.within7Days
  ];
  if (actionGroups.some(group => !Array.isArray(group) || group.length === 0)) {
    errors.push('prioritizedActionPlan groups are incomplete');
  }

  return errors;
}

function normalizeIssue(value: unknown, fallbackEvidence: string[] = []): DetectedIssue | null {
  if (!isRecord(value)) {
    return null;
  }

  const name = normalizeMeaningfulString(value.name || value.issue || value.title, '');
  if (!name) {
    return null;
  }

  const issue: DetectedIssue = {
    type: normalizeMeaningfulString(value.type, 'unknown'),
    name,
    severity: normalizeSeverity(value.severity, 'moderate'),
    confidence: clampScore(value.confidence, 0),
    evidence: buildIssueEvidence(
      filterMeaningfulStrings(collectStringValues(value.evidence)),
      fallbackEvidence,
      'Structured issue evidence was limited.'
    )
  };

  const parsed = DetectedIssueSchema.safeParse(issue);
  return parsed.success ? parsed.data : null;
}

function dedupeIssues(issues: DetectedIssue[]): DetectedIssue[] {
  const seen = new Set<string>();
  const deduped: DetectedIssue[] = [];

  issues.forEach(issue => {
    const key = `${issue.type}:${issue.name}`.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    deduped.push({
      ...issue,
      evidence: uniqStrings(issue.evidence)
    });
  });

  return deduped;
}


