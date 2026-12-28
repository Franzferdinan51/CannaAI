import { z } from 'zod';
import { getLogger } from './logger';
import { isRecord, parseAnalysisPayload } from './analysis-json-extraction';
import {
  clampScore,
  normalizeMeaningfulStringArray,
  normalizeSeverity,
  normalizeUrgency,
  uniqStrings
} from './plant-analysis-report-utils';
import { EnvironmentRiskAssessmentSchema, normalizeEnvironmentRiskAssessment } from './plant-analysis-report-env-risk';
import { HealthScoreBreakdownEntrySchema, normalizeHealthScoreBreakdown } from './plant-analysis-report-health';
import { normalizeLegacyRecommendations, normalizePrioritizedActionPlan, PrioritizedActionPlanSchema } from './plant-analysis-report-actions';
import { deriveMeaningfulDiagnosis, deriveReportedSymptoms } from './plant-analysis-report-derive';
import { DetectedIssueSchema, normalizeDetectedIssues, normalizeEvidenceObservations, normalizeLikelyCauses, normalizeUncertainties, normalizeUrgencyReasons, validateExplainabilityContent } from './plant-analysis-report-normalize';
import type {
  DetectedIssue,
  EnvironmentRiskAssessment,
  HealthScoreBreakdownEntry,
  LegacyPlantAnalysisRecommendations,
  PlantAnalysisApiResult,
  PlantAnalysisLikelyCause,
  PlantAnalysisSeverity,
  PrioritizedActionItem,
  PrioritizedActionPlan
} from '@/types/plant-analysis';

export { EnvironmentRiskAssessmentSchema, EnvironmentRiskFactorSchema } from './plant-analysis-report-env-risk';
export { HealthScoreBreakdownEntrySchema } from './plant-analysis-report-health';
export { PrioritizedActionItemSchema, PrioritizedActionPlanSchema } from './plant-analysis-report-actions';
export { DetectedIssueSchema } from './plant-analysis-report-normalize';

type AnalysisRecord = Record<string, any>;

const log = getLogger().child({ tag: '[PLANT-ANALYSIS-REPORT]' });

const REPORT_SCHEMA_VERSION = '2.0.0';
const ANALYSIS_VERSION = '4.1.0-Explainable-ReportV2';
export interface AnalysisEnhancementMetadata {
  inputParameters?: Record<string, unknown>;
  imageAnalysis?: boolean;
  processingTime?: number;
  provider: string;
}

export const PlantAnalysisExplainabilitySchema = z.object({
  urgencyReasons: z.array(z.string()),
  healthScoreBreakdown: z.array(HealthScoreBreakdownEntrySchema),
  detectedIssues: z.array(DetectedIssueSchema),
  environmentRiskAssessment: EnvironmentRiskAssessmentSchema,
  prioritizedActionPlan: PrioritizedActionPlanSchema,
  likelyCauses: z.array(
    z.object({
      cause: z.string().min(1),
      confidence: z.number().min(0).max(100),
      evidence: z.string().min(1)
    })
  ),
  evidenceObservations: z.array(z.string()),
  uncertainties: z.array(z.string()),
  rawResponseText: z.string().optional(),
  rawFallbackText: z.string().optional(),
  reportVersion: z.literal('report-v2'),
  reportSchemaVersion: z.string().min(1)
});

export function normalizePlantAnalysisResult(
  rawResult: unknown,
  metadata: AnalysisEnhancementMetadata
): PlantAnalysisApiResult {
  const parsedResult = parseAnalysisPayload(rawResult, metadata.provider);
  const enhanced = isRecord(parsedResult.structuredResult)
    ? { ...parsedResult.structuredResult }
    : {};
  const rawNarrative = parsedResult.rawFallbackText;

  enhanced.confidence = clampScore(enhanced.confidence, parsedResult.parsedFromStructuredJson ? 75 : 0);
  enhanced.severity = normalizeSeverity(enhanced.severity, 'moderate');
  enhanced.healthScore = clampScore(enhanced.healthScore, enhanced.confidence);
  enhanced.urgency = normalizeUrgency(enhanced.urgency, 'medium');

  // Keep subject-level findings separate from the overall report. Vision
  // models often return only the legacy single-subject keys, so expose a
  // predictable empty list for multi-plant requests rather than pretending a
  // blended diagnosis belongs to every plant.
  const requestedScope = metadata.inputParameters?.observationScope;
  const observationScope = requestedScope === 'multiple-plants' || requestedScope === 'crop'
    ? requestedScope
    : 'single-plant';
  enhanced.observationScope = observationScope;
  if (!Array.isArray(enhanced.plantAnalyses) || (
    observationScope === 'single-plant' && enhanced.plantAnalyses.length === 0
  )) {
    enhanced.plantAnalyses = observationScope === 'single-plant'
      ? [{
          plantId: 'Plant 1',
          location: 'full frame',
          diagnosis: enhanced.diagnosis || 'See overall diagnosis',
          healthScore: enhanced.healthScore,
          confidence: enhanced.confidence,
          visibleEvidence: [],
          issues: [],
          actions: []
        }]
      : [];
  }
  // A single-subject request must never expose model-invented extra plants to
  // callers. Preserve the first subject-level finding and keep the overall
  // report as the source of truth for the selected plant.
  if (observationScope === 'single-plant' && enhanced.plantAnalyses.length > 1) {
    enhanced.plantAnalyses = enhanced.plantAnalyses.slice(0, 1);
  }
  if (!('cropAssessment' in enhanced)) enhanced.cropAssessment = null;
  if (observationScope !== 'single-plant' && enhanced.plantAnalyses.length === 0) {
    enhanced.uncertainties = [
      ...(Array.isArray(enhanced.uncertainties) ? enhanced.uncertainties : []),
      'The model did not return reliable plant-by-plant findings; capture one plant per frame or use a wider, well-separated crop image.'
    ];
  }

  enhanced.symptomsMatched = normalizeMeaningfulStringArray(
    enhanced.symptomsMatched,
    deriveReportedSymptoms(metadata.inputParameters)
  );
  enhanced.evidenceObservations = normalizeEvidenceObservations(
    enhanced,
    metadata.inputParameters,
    rawNarrative
  );
  enhanced.likelyCauses = normalizeLikelyCauses(enhanced, metadata.inputParameters, rawNarrative);
  enhanced.causes = normalizeMeaningfulStringArray(
    enhanced.causes,
    enhanced.likelyCauses.map(item => item.cause)
  );
  enhanced.diagnosis = deriveMeaningfulDiagnosis(enhanced, metadata.inputParameters, rawNarrative);
  if (observationScope === 'single-plant' && Array.isArray(enhanced.plantAnalyses) && enhanced.plantAnalyses[0]) {
    enhanced.plantAnalyses[0].diagnosis = enhanced.plantAnalyses[0].diagnosis === 'See overall diagnosis'
      ? enhanced.diagnosis
      : enhanced.plantAnalyses[0].diagnosis;
  }
  enhanced.treatment = normalizeMeaningfulStringArray(enhanced.treatment, []);
  enhanced.preventativeMeasures = normalizeMeaningfulStringArray(
    enhanced.preventativeMeasures,
    []
  );
  enhanced.uncertainties = normalizeUncertainties(enhanced, parsedResult.parsedFromStructuredJson);

  if (!enhanced.purpleAnalysis || !isRecord(enhanced.purpleAnalysis)) {
    enhanced.purpleAnalysis = {
      isGenetic: null,
      isDeficiency: null,
      analysis: enhanced.isPurpleStrain
        ? 'Genetic purple strain characteristics detected'
        : 'AI analysis required for detailed assessment',
      anthocyaninLevel: 'unknown',
      recommendedActions: []
    };
  }

  if (!Array.isArray(enhanced.pestsDetected)) enhanced.pestsDetected = [];
  if (!Array.isArray(enhanced.diseasesDetected)) enhanced.diseasesDetected = [];
  if (!Array.isArray(enhanced.nutrientDeficiencies)) enhanced.nutrientDeficiencies = [];
  if (!Array.isArray(enhanced.nutrientToxicities)) enhanced.nutrientToxicities = [];
  if (!Array.isArray(enhanced.environmentalFactors)) enhanced.environmentalFactors = [];

  const detectedIssues = normalizeDetectedIssues(
    enhanced,
    rawNarrative,
    metadata.inputParameters
  );
  const urgencyReasons = normalizeUrgencyReasons(enhanced, detectedIssues);
  const healthScoreBreakdown = normalizeHealthScoreBreakdown(
    enhanced,
    metadata.inputParameters,
    detectedIssues
  );
  const environmentRiskAssessment = normalizeEnvironmentRiskAssessment(
    enhanced,
    metadata.inputParameters,
    detectedIssues
  );
  const prioritizedActionPlan = normalizePrioritizedActionPlan(
    enhanced,
    urgencyReasons,
    detectedIssues
  );
  const recommendations = normalizeLegacyRecommendations(enhanced, prioritizedActionPlan);

  enhanced.urgencyReasons = urgencyReasons;
  enhanced.healthScoreBreakdown = healthScoreBreakdown;
  enhanced.detectedIssues = detectedIssues;
  enhanced.environmentRiskAssessment = environmentRiskAssessment;
  enhanced.prioritizedActionPlan = prioritizedActionPlan;
  enhanced.recommendations = recommendations;
  enhanced.treatment = normalizeMeaningfulStringArray(
    enhanced.treatment,
    uniqStrings([
      ...prioritizedActionPlan.immediate.map(item => item.action),
      ...prioritizedActionPlan.within24Hours.map(item => item.action)
    ])
  );
  enhanced.preventativeMeasures = normalizeMeaningfulStringArray(
    enhanced.preventativeMeasures,
    recommendations.longTerm
  );
  enhanced.priorityActions = normalizeMeaningfulStringArray(
    enhanced.priorityActions,
    prioritizedActionPlan.immediate.map(item => item.action)
  );
  if (enhanced.priorityActions.length === 0) {
    enhanced.priorityActions = prioritizedActionPlan.immediate.map(item => item.action);
  }

  if (!enhanced.trichomeAnalysis || !isRecord(enhanced.trichomeAnalysis)) {
    enhanced.trichomeAnalysis = {
      isVisible: null,
      density: 'unknown',
      maturity: {
        clear: 0,
        cloudy: 0,
        amber: 0
      },
      overallStage: 'unknown',
      health: {
        intact: null,
        degraded: null,
        collapsed: null
      },
      harvestReadiness: {
        ready: false,
        daysUntilOptimal: null,
        recommendation: 'Trichome maturity was not assessed by the model.',
        effects: 'Unknown until trichome maturity is assessed.'
      },
      confidence: 0
    };
  }

  if (!enhanced.morphologicalAnalysis || !isRecord(enhanced.morphologicalAnalysis)) {
    enhanced.morphologicalAnalysis = {
      overallVigor: null,
      growthPattern: 'unknown',
      symmetry: 'unknown',
      leafDevelopment: {
        size: 'unknown',
        color: 'unknown',
        shape: 'unknown',
        spots: null,
        lesions: null
      },
      stemHealth: {
        color: 'unknown',
        strength: 'unknown',
        signsOfStress: null,
        pestDamage: null
      }
    };
  }

  if (!enhanced.visualChanges || !isRecord(enhanced.visualChanges)) {
    enhanced.visualChanges = {
      hasPreviousData: false,
      changeDetected: false,
      changeType: 'unknown',
      progressionRate: 'unknown',
      changes: [],
      predictions: [],
      urgencyAdjustment: 'unknown'
    };
  }

  if (!enhanced.imageAnalysis || !isRecord(enhanced.imageAnalysis)) {
    enhanced.imageAnalysis = {
      hasImage: metadata.imageAnalysis || false,
      visualFindings: enhanced.evidenceObservations.slice(0, 3),
      overallConfidence: enhanced.confidence,
      imageQuality: {
        resolution: 'unknown',
        focus: 'unknown',
        lighting: 'unknown',
        magnification: 'unknown'
      },
      factorsAffectingAnalysis: [],
      recommendationsForFuture: []
    };
  }
  if (!isRecord(enhanced.imageAnalysis.imageQuality)) {
    enhanced.imageAnalysis.imageQuality = {
      resolution: 'unknown',
      focus: 'unknown',
      lighting: 'unknown',
      magnification: 'unknown'
    };
  }
  enhanced.imageAnalysis.visualFindings = normalizeMeaningfulStringArray(
    enhanced.imageAnalysis.visualFindings,
    metadata.imageAnalysis
      ? enhanced.evidenceObservations.slice(0, 3)
      : ['No image was provided, so the assessment relies on reported symptoms and environment data.']
  );
  enhanced.imageAnalysis.factorsAffectingAnalysis = normalizeMeaningfulStringArray(
    enhanced.imageAnalysis.factorsAffectingAnalysis,
    metadata.imageAnalysis ? [] : ['No image was provided for direct visual confirmation.']
  );

  if (!enhanced.followUpSchedule || !isRecord(enhanced.followUpSchedule)) {
    enhanced.followUpSchedule = {
      checkAfterDays: null,
      whatToMonitor: [],
      successIndicators: [],
      escalationTriggers: []
    };
  }

  if (!enhanced.prognosis || !isRecord(enhanced.prognosis)) {
    enhanced.prognosis = {
      expectedOutcome: 'Not available; the model did not provide a prognosis.',
      timeframe: 'Unknown',
      factorsAffectingOutcome: [],
      fullRecoveryExpected: null
    };
  }

  if (!enhanced.costEstimates || !isRecord(enhanced.costEstimates)) {
    enhanced.costEstimates = {
      treatmentCost: 'Not available; no treatment cost was provided by the model.',
      preventiveSavings: 'Not available; no prevention estimate was provided by the model.'
    };
  }

  enhanced.rawResponseText = parsedResult.rawResponseText;
  if (parsedResult.rawFallbackText) {
    enhanced.rawFallbackText = parsedResult.rawFallbackText;
  }
  if (parsedResult.rawResponseText && !enhanced.aiResponse) {
    enhanced.aiResponse = parsedResult.rawResponseText;
  }

  const existingMetadata = isRecord(enhanced.analysisMetadata) ? enhanced.analysisMetadata : {};
  enhanced.analysisMetadata = {
    ...existingMetadata,
    ...metadata,
    enhancedAt: new Date().toISOString(),
    version: ANALYSIS_VERSION,
    reportSchemaVersion: REPORT_SCHEMA_VERSION,
    parsedFromStructuredJson: parsedResult.parsedFromStructuredJson,
    rawResponsePreserved: Boolean(parsedResult.rawResponseText),
    rawFallbackTextPreserved: Boolean(parsedResult.rawFallbackText)
  };

  enhanced.reportVersion = 'report-v2';
  enhanced.reportSchemaVersion = REPORT_SCHEMA_VERSION;
  enhanced.contractId = existingMetadata.contractId || 'cannaai.analysis.agent.v1';
  enhanced.contractVersion = existingMetadata.contractVersion || '1.0.0';
  enhanced.enhancedMultiModalAnalysis = true;
  enhanced.requiresAIProvider = true;
  enhanced.comprehensiveAnalysis = true;

  const explainabilityValidation = PlantAnalysisExplainabilitySchema.safeParse({
    urgencyReasons: enhanced.urgencyReasons,
    healthScoreBreakdown: enhanced.healthScoreBreakdown,
    detectedIssues: enhanced.detectedIssues,
    environmentRiskAssessment: enhanced.environmentRiskAssessment,
    prioritizedActionPlan: enhanced.prioritizedActionPlan,
    likelyCauses: enhanced.likelyCauses,
    evidenceObservations: enhanced.evidenceObservations,
    uncertainties: enhanced.uncertainties,
    rawResponseText: enhanced.rawResponseText,
    rawFallbackText: enhanced.rawFallbackText,
    reportVersion: enhanced.reportVersion,
    reportSchemaVersion: enhanced.reportSchemaVersion
  });

  if (!explainabilityValidation.success) {
    throw new Error(
      `Normalized analysis failed report-v2 validation: ${explainabilityValidation.error.message}`
    );
  }

  const reportQualityErrors = validateExplainabilityContent(enhanced);
  if (reportQualityErrors.length > 0) {
    throw new Error(
      `Normalized analysis failed report-quality validation: ${reportQualityErrors.join('; ')}`
    );
  }

  return enhanced as PlantAnalysisApiResult;
}

