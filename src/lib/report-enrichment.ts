/**
 * Production-Quality Report Enrichment Pass
 *
 * Provides detailed explanation enrichment for medium/high urgency analyses,
 * ensuring users receive comprehensive explanations of health score causes,
 * confidence drivers, evidence observations, and uncertainties.
 *
 * This module acts as a post-processing layer that guarantees rich, actionable
 * explanations regardless of AI model output quality.
 */

import type {
  PlantAnalysisApiResult,
  PlantAnalysisUrgency,
  PlantAnalysisSeverity,
  DetectedIssue,
  EnvironmentRiskFactor,
  HealthScoreBreakdownEntry,
  ConfidenceAssessment,
  FollowUpSchedule,
  Prognosis
} from '@/types/plant-analysis';

import {
  formatCategoryName,
  generateRecommendationRationale,
  getCategoryInterpretation,
  getCategorySuggestions
} from './report-enrichment-details';
import type { RecommendationRationale } from './report-enrichment-details';

export type { RecommendationDetail, RecommendationRationale } from './report-enrichment-details';

/**
 * Context for report enrichment
 */
export interface EnrichmentContext {
  analysis: PlantAnalysisApiResult;
  inputParameters?: Record<string, unknown>;
  imageAnalysis: boolean;
  processingTime: number;
  provider: string;
}

/**
 * Enriched report sections
 */
export interface EnrichedReportSections {
  confidenceAssessment: ConfidenceAssessment;
  followUpSchedule: FollowUpSchedule;
  prognosis: Prognosis;
  urgencyDeepDive: UrgencyDeepDive;
  healthScoreAnalysis: HealthScoreAnalysis;
  evidenceNarrative: EvidenceNarrative;
  uncertaintyAnalysis: UncertaintyAnalysis;
  recommendationRationale: RecommendationRationale;
}

export interface UrgencyDeepDive {
  urgencyLevel: PlantAnalysisUrgency;
  primaryDrivers: string[];
  contributingFactors: string[];
  escalationRisk: string;
  timeSensitivity: string;
  comparisonToBaseline: string;
}

export interface HealthScoreAnalysis {
  overallScore: number;
  scoreInterpretation: string;
  categoryAnalysis: HealthCategoryDetail[];
  biggestStrengths: string[];
  areasNeedingAttention: string[];
  scoreDrivers: ScoreDriver[];
}

export interface HealthCategoryDetail {
  category: string;
  score: number;
  interpretation: string;
  contributingFactors: string[];
  improvementSuggestions: string[];
}

export interface ScoreDriver {
  factor: string;
  impactOnScore: 'positive' | 'negative' | 'neutral';
  magnitude: 'high' | 'medium' | 'low';
  explanation: string;
}

export interface EvidenceNarrative {
  keyFindings: string[];
  supportingObservations: string[];
  conflictingSignals: ConflictingSignal[];
  evidenceQuality: EvidenceQuality;
}

export interface ConflictingSignal {
  observation1: string;
  observation2: string;
  resolution: string;
}

export interface EvidenceQuality {
  overallQuality: 'high' | 'medium' | 'low';
  imageContribution: string;
  dataCompleteness: string;
  reliabilityFactors: string[];
}

export interface UncertaintyAnalysis {
  knownUnknowns: string[];
  dataGaps: string[];
  diagnosticLimitations: string[];
  confidenceReducingFactors: string[];
  additionalDataNeeded: string[];
}

/**
 * Urgency interpretation rules
 */
const URGENCY_INTERPRETATIONS: Record<PlantAnalysisUrgency, {
  label: string;
  responseTimeframe: string;
  riskDescription: string;
  escalationPotential: string;
}> = {
  low: {
    label: 'Routine Maintenance',
    responseTimeframe: 'Address at next scheduled maintenance',
    riskDescription: 'No acute threats detected; plant is within acceptable health parameters',
    escalationPotential: 'Low risk of rapid escalation; standard monitoring sufficient'
  },
  medium: {
    label: 'Scheduled Attention Needed',
    responseTimeframe: 'Address within 3-7 days',
    riskDescription: 'One or more issues detected that could worsen if left unaddressed',
    escalationPotential: 'Moderate risk - early intervention will prevent progression'
  },
  high: {
    label: 'Prompt Action Required',
    responseTimeframe: 'Act within 24-48 hours',
    riskDescription: 'Active issue(s) requiring intervention to prevent noticeable damage',
    escalationPotential: 'High risk of progression - delay may result in setbacks'
  },
  critical: {
    label: 'EMERGENCY INTERVENTION',
    responseTimeframe: 'ACT IMMEDIATELY - within hours',
    riskDescription: 'Plant health or survival at immediate risk',
    escalationPotential: 'Critical - rapid escalation likely without immediate action'
  }
};

/**
 * Health score interpretation
 */
function interpretHealthScore(score: number): {
  label: string;
  description: string;
  actionGuidance: string;
} {
  if (score >= 85) {
    return {
      label: 'Excellent Health',
      description: 'Plant is thriving with optimal vigor and no significant stressors',
      actionGuidance: 'Continue current cultivation practices; maintain monitoring routine'
    };
  }
  if (score >= 70) {
    return {
      label: 'Good Health',
      description: 'Plant is healthy with minor issues that do not significantly impact growth',
      actionGuidance: 'Address minor issues at next maintenance; overall approach is sound'
    };
  }
  if (score >= 55) {
    return {
      label: 'Fair Health - Attention Needed',
      description: 'Plant is experiencing moderate stress affecting performance',
      actionGuidance: 'Schedule targeted intervention within the week to address identified issues'
    };
  }
  if (score >= 40) {
    return {
      label: 'Poor Health - Action Required',
      description: 'Plant is under significant stress with multiple concerning indicators',
      actionGuidance: 'Implement corrective measures promptly to prevent further decline'
    };
  }
  return {
    label: 'Critical Health - Emergency',
    description: 'Plant is in severe distress requiring immediate intervention',
    actionGuidance: 'Execute emergency protocol immediately; plant survival may be at risk'
  };
}

/**
 * Main enrichment function - orchestrates all enrichment passes
 */
export function enrichReport(context: EnrichmentContext): EnrichedReportSections {
  const { analysis, inputParameters, imageAnalysis, provider } = context;

  return {
    confidenceAssessment: generateConfidenceAssessment(analysis, inputParameters, imageAnalysis, provider),
    followUpSchedule: generateFollowUpSchedule(analysis, inputParameters),
    prognosis: generatePrognosis(analysis, inputParameters),
    urgencyDeepDive: generateUrgencyDeepDive(analysis, inputParameters),
    healthScoreAnalysis: generateHealthScoreAnalysis(analysis, inputParameters),
    evidenceNarrative: generateEvidenceNarrative(analysis, inputParameters, imageAnalysis),
    uncertaintyAnalysis: generateUncertaintyAnalysis(analysis, inputParameters, imageAnalysis, provider),
    recommendationRationale: generateRecommendationRationale(analysis, inputParameters)
  };
}

/**
 * Generates comprehensive confidence assessment
 */
function generateConfidenceAssessment(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>,
  imageAnalysis: boolean = false,
  provider: string = 'unknown'
): ConfidenceAssessment {
  const drivers: string[] = [];
  const limitations: string[] = [];

  // Confidence drivers
  if (imageAnalysis) {
    drivers.push('Visual analysis performed on submitted image - direct symptom observation');
  }

  if (analysis.detectedIssues && analysis.detectedIssues.length > 0) {
    const highConfidenceIssues = analysis.detectedIssues.filter(i => (i.confidence || 0) >= 80);
    if (highConfidenceIssues.length > 0) {
      drivers.push(`${highConfidenceIssues.length} high-confidence finding(s) detected (>=80% confidence)`);
    }
  }

  if (analysis.confidence && analysis.confidence >= 85) {
    drivers.push('AI model expressed high confidence in primary diagnosis');
  }

  if (analysis.symptomsMatched && analysis.symptomsMatched.length >= 2) {
    drivers.push(`Multiple symptom patterns (${analysis.symptomsMatched.length}) corroborate diagnosis`);
  }

  // Check for specific diagnostic patterns
  const diagnosis = (analysis.diagnosis || '').toLowerCase();
  const classicPatterns = ['interveinal chlorosis', 'powdery mildew', 'nitrogen deficiency', 'magnesium deficiency'];
  if (classicPatterns.some(pattern => diagnosis.includes(pattern))) {
    drivers.push('Symptom pattern matches well-documented, classic presentation');
  }

  // Limitations
  if (!imageAnalysis) {
    limitations.push('No image provided - analysis based solely on text description');
  }

  if (!inputParameters?.phLevel) {
    limitations.push('pH level not provided - nutrient availability assessment is incomplete');
  }

  if (!inputParameters?.temperature && !inputParameters?.temperatureCelsius) {
    limitations.push('Temperature data missing - environmental stress evaluation limited');
  }

  if (!inputParameters?.humidity) {
    limitations.push('Humidity data missing - disease pressure assessment incomplete');
  }

  if (analysis.confidence && analysis.confidence < 75) {
    limitations.push(`Model confidence is moderate (${analysis.confidence}%) - some symptom overlap detected`);
  }

  if (analysis.uncertainties && analysis.uncertainties.length > 3) {
    limitations.push(`Multiple uncertainties noted (${analysis.uncertainties.length}) - diagnostic clarity reduced`);
  }

  // Calculate overall confidence
  let overallConfidence = analysis.confidence || 75;
  if (imageAnalysis) overallConfidence = Math.min(100, overallConfidence + 5);
  if (drivers.length >= 4) overallConfidence = Math.min(100, overallConfidence + 5);
  if (limitations.length >= 3) overallConfidence = Math.max(0, overallConfidence - 10);

  return {
    overall: Math.round(overallConfidence),
    drivers: drivers.length > 0 ? drivers : ['Analysis complete with standard diagnostic confidence'],
    limitations: limitations.length > 0 ? limitations : ['No significant limitations identified']
  };
}

/**
 * Generates detailed urgency deep dive
 */
function generateUrgencyDeepDive(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>
): UrgencyDeepDive {
  const urgency = analysis.urgency || 'medium';
  const interpretation = URGENCY_INTERPRETATIONS[urgency];

  const primaryDrivers: string[] = [];
  const contributingFactors: string[] = [];

  // Extract primary drivers from urgency reasons
  if (analysis.urgencyReasons && analysis.urgencyReasons.length > 0) {
    for (const reason of analysis.urgencyReasons.slice(0, 3)) {
      if (reason.length > 30) {
        primaryDrivers.push(reason);
      }
    }
  }

  // Add diagnosis-based drivers
  if (analysis.diagnosis) {
    const diagLower = analysis.diagnosis.toLowerCase();
    if (diagLower.includes('mildew') || diagLower.includes('rot') || diagLower.includes('blight')) {
      primaryDrivers.push(`Active pathogen detected: ${analysis.diagnosis}`);
    }
    if (diagLower.includes('pest') || diagLower.includes('mite') || diagLower.includes('aphid')) {
      primaryDrivers.push(`Active infestation: ${analysis.diagnosis}`);
    }
    if (diagLower.includes('deficiency') || diagLower.includes('toxicity')) {
      contributingFactors.push(`Nutrient imbalance affecting plant function`);
    }
  }

  // Add severity-based factors
  const severity = analysis.severity || 'moderate';
  if (['severe', 'critical'].includes(severity)) {
    contributingFactors.push(`Severity level (${severity}) indicates advanced condition`);
  }

  // Add detected issues as contributing factors
  if (analysis.detectedIssues && analysis.detectedIssues.length > 0) {
    for (const issue of analysis.detectedIssues.slice(0, 2)) {
      if (!primaryDrivers.some(d => d.includes(issue.name))) {
        contributingFactors.push(`${issue.name} (${issue.severity}) - ${issue.evidence?.[0] || 'detected in analysis'}`);
      }
    }
  }

  // Environmental factors
  if (analysis.environmentRiskAssessment?.contributingFactors) {
    for (const factor of analysis.environmentRiskAssessment.contributingFactors) {
      if (['high', 'critical'].includes(factor.riskLevel)) {
        contributingFactors.push(`${factor.factor}: ${factor.reason}`);
      }
    }
  }

  // Escalation risk
  const escalationRisk = severity === 'critical' || urgency === 'critical'
    ? 'IMMEDIATE action required - condition may cause irreversible damage within hours'
    : urgency === 'high'
      ? 'Prompt action needed - delay beyond 48 hours may cause significant setbacks'
      : urgency === 'medium'
        ? 'Early intervention recommended - condition may progress if unaddressed'
        : 'Stable condition - no acute escalation risk identified';

  return {
    urgencyLevel: urgency,
    primaryDrivers: primaryDrivers.length > 0 ? primaryDrivers : [interpretation.riskDescription],
    contributingFactors: contributingFactors.length > 0 ? contributingFactors : ['No additional contributing factors identified'],
    escalationRisk,
    timeSensitivity: interpretation.responseTimeframe,
    comparisonToBaseline: interpretation.escalationPotential
  };
}

/**
 * Generates comprehensive health score analysis
 */
function generateHealthScoreAnalysis(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>
): HealthScoreAnalysis {
  const overallScore = analysis.healthScore || 75;
  const interpretation = interpretHealthScore(overallScore);

  const categoryAnalysis: HealthCategoryDetail[] = [];
  const biggestStrengths: string[] = [];
  const areasNeedingAttention: string[] = [];
  const scoreDrivers: ScoreDriver[] = [];

  // Process health score breakdown
  const breakdown = analysis.healthScoreBreakdown || [];
  for (const entry of breakdown) {
    const category = typeof entry === 'object' && 'category' in entry
      ? (entry as HealthScoreBreakdownEntry).category
      : 'unknown';
    const score = typeof entry === 'object' && 'score' in entry
      ? (entry as HealthScoreBreakdownEntry).score
      : (typeof entry === 'number' ? entry : 75);
    const reason = typeof entry === 'object' && 'reason' in entry
      ? (entry as HealthScoreBreakdownEntry).reason
      : '';

    const categoryDetail: HealthCategoryDetail = {
      category,
      score,
      interpretation: getCategoryInterpretation(category, score),
      contributingFactors: reason ? [reason] : ['Estimated from overall assessment'],
      improvementSuggestions: getCategorySuggestions(category, score)
    };

    categoryAnalysis.push(categoryDetail);

    // Identify strengths and weaknesses
    if (score >= 80) {
      biggestStrengths.push(`${formatCategoryName(category)} is strong (${score}/100)`);
      scoreDrivers.push({
        factor: formatCategoryName(category),
        impactOnScore: 'positive',
        magnitude: score >= 90 ? 'high' : 'medium',
        explanation: `${category} score of ${score} positively impacts overall health`
      });
    } else if (score < 60) {
      areasNeedingAttention.push(`${formatCategoryName(category)} requires attention (${score}/100)`);
      scoreDrivers.push({
        factor: formatCategoryName(category),
        impactOnScore: 'negative',
        magnitude: score < 40 ? 'high' : 'medium',
        explanation: `${category} score of ${score} is reducing overall health assessment`
      });
    }
  }

  // Add diagnosis-based score drivers
  if (analysis.diagnosis) {
    scoreDrivers.push({
      factor: 'Primary Diagnosis',
      impactOnScore: 'negative',
      magnitude: analysis.urgency === 'critical' ? 'high' : 'medium',
      explanation: `Diagnosis of "${analysis.diagnosis}" indicates health challenges requiring attention`
    });
  }

  // Add issue-based score drivers
  if (analysis.detectedIssues && analysis.detectedIssues.length > 0) {
    const highSeverityIssues = analysis.detectedIssues.filter(i =>
      ['severe', 'critical'].includes(i.severity)
    );
    if (highSeverityIssues.length > 0) {
      scoreDrivers.push({
        factor: 'High-Severity Issues',
        impactOnScore: 'negative',
        magnitude: 'high',
        explanation: `${highSeverityIssues.length} high-severity issue(s) detected, significantly impacting health score`
      });
    }
  }

  return {
    overallScore,
    scoreInterpretation: interpretation.description,
    categoryAnalysis,
    biggestStrengths: biggestStrengths.length > 0 ? biggestStrengths : ['No exceptional strengths identified'],
    areasNeedingAttention: areasNeedingAttention.length > 0 ? areasNeedingAttention : ['No critical areas requiring immediate attention'],
    scoreDrivers
  };
}

/**
 * Generates evidence narrative
 */
function generateEvidenceNarrative(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>,
  imageAnalysis: boolean = false
): EvidenceNarrative {
  const keyFindings: string[] = [];
  const supportingObservations: string[] = [];
  const conflictingSignals: ConflictingSignal[] = [];

  // Key findings from diagnosis and issues
  if (analysis.diagnosis) {
    keyFindings.push(`Primary diagnosis: ${analysis.diagnosis}`);
  }

  if (analysis.detectedIssues && analysis.detectedIssues.length > 0) {
    for (const issue of analysis.detectedIssues.slice(0, 3)) {
      keyFindings.push(`${issue.name} (${issue.severity}) - ${issue.evidence?.[0] || 'detected'}`);
    }
  }

  // Supporting observations
  if (analysis.evidenceObservations) {
    supportingObservations.push(...analysis.evidenceObservations.slice(0, 4));
  }

  if (analysis.symptomsMatched) {
    for (const symptom of analysis.symptomsMatched.slice(0, 3)) {
      if (!supportingObservations.includes(symptom)) {
        supportingObservations.push(`Observed symptom: ${symptom}`);
      }
    }
  }

  // Check for conflicting signals
  const severity = analysis.severity || 'moderate';
  const urgency = analysis.urgency || 'medium';

  if (severity === 'mild' && urgency === 'high') {
    conflictingSignals.push({
      observation1: `Severity assessed as ${severity}`,
      observation2: `Urgency rated as ${urgency}`,
      resolution: 'Urgency driven by factors beyond severity (e.g., rapid progression risk, pathogen presence)'
    });
  }

  if (analysis.confidence && analysis.confidence < 60 && analysis.urgency === 'critical') {
    conflictingSignals.push({
      observation1: `Low confidence in diagnosis (${analysis.confidence}%)`,
      observation2: 'Critical urgency assessment',
      resolution: 'Critical urgency reflects worst-case scenario planning despite diagnostic uncertainty'
    });
  }

  // Evidence quality assessment
  let overallQuality: 'high' | 'medium' | 'low' = 'medium';
  const reliabilityFactors: string[] = [];

  if (imageAnalysis) {
    overallQuality = 'high';
    reliabilityFactors.push('Visual confirmation of symptoms via image analysis');
  } else {
    reliabilityFactors.push('Text-based analysis only - no visual confirmation');
  }

  if (analysis.confidence && analysis.confidence >= 85) {
    reliabilityFactors.push('High model confidence supports reliability');
  }

  if (inputParameters && Object.keys(inputParameters).length >= 4) {
    reliabilityFactors.push('Comprehensive input data provided');
  } else {
    reliabilityFactors.push('Limited input data reduces assessment completeness');
    if (overallQuality === 'high') overallQuality = 'medium';
  }

  return {
    keyFindings,
    supportingObservations,
    conflictingSignals,
    evidenceQuality: {
      overallQuality,
      imageContribution: imageAnalysis
        ? 'Image analysis enabled direct visual symptom verification'
        : 'No image provided - relied on text descriptions only',
      dataCompleteness: inputParameters && Object.keys(inputParameters).length >= 5
        ? 'Comprehensive environmental and plant data provided'
        : 'Some environmental parameters missing, assessment partially complete',
      reliabilityFactors
    }
  };
}

/**
 * Generates uncertainty analysis
 */
function generateUncertaintyAnalysis(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>,
  imageAnalysis: boolean = false,
  provider: string = 'unknown'
): UncertaintyAnalysis {
  const knownUnknowns: string[] = [];
  const dataGaps: string[] = [];
  const diagnosticLimitations: string[] = [];
  const confidenceReducingFactors: string[] = [];
  const additionalDataNeeded: string[] = [];

  // Data gaps from missing inputs
  if (!inputParameters?.phLevel) {
    dataGaps.push('pH level not measured - nutrient availability uncertain');
    additionalDataNeeded.push('pH of water input and runoff');
  }

  if (!inputParameters?.temperature && !inputParameters?.temperatureCelsius) {
    dataGaps.push('Temperature data not provided');
    additionalDataNeeded.push('Current ambient and root zone temperature');
  }

  if (!inputParameters?.humidity) {
    dataGaps.push('Humidity data not provided');
    additionalDataNeeded.push('Relative humidity measurement');
  }

  if (!imageAnalysis) {
    dataGaps.push('No image provided for visual verification');
    additionalDataNeeded.push('Clear, well-lit photographs of affected plant parts');
  }

  // Diagnostic limitations
  diagnosticLimitations.push('Remote analysis cannot assess root health directly');
  diagnosticLimitations.push('Cannot verify pest presence without visual inspection');
  diagnosticLimitations.push('Symptom progression timeline unknown without historical data');

  // Known unknowns from analysis
  if (analysis.uncertainties) {
    knownUnknowns.push(...analysis.uncertainties.slice(0, 3));
  }

  // Confidence reducing factors
  if (analysis.confidence && analysis.confidence < 75) {
    confidenceReducingFactors.push(`Model confidence is ${analysis.confidence}%`);
  }

  if (analysis.detectedIssues && analysis.detectedIssues.length > 1) {
    const confidences = analysis.detectedIssues.map(i => i.confidence || 0);
    const minConf = Math.min(...confidences);
    const maxConf = Math.max(...confidences);
    if (maxConf - minConf > 30) {
      confidenceReducingFactors.push(`Wide confidence range across findings (${minConf}%-${maxConf}%)`);
    }
  }

  return {
    knownUnknowns: knownUnknowns.length > 0 ? knownUnknowns : ['No specific uncertainties flagged by analysis'],
    dataGaps,
    diagnosticLimitations,
    confidenceReducingFactors: confidenceReducingFactors.length > 0 ? confidenceReducingFactors : ['No significant confidence-reducing factors'],
    additionalDataNeeded
  };
}

/**
 * Generates follow-up schedule
 */
function generateFollowUpSchedule(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>
): FollowUpSchedule {
  const urgency = analysis.urgency || 'medium';

  // Default schedules based on urgency
  const schedules: Record<PlantAnalysisUrgency, FollowUpSchedule> = {
    low: {
      checkAfterDays: 7,
      whatToMonitor: ['Overall plant vigor', 'New growth development', 'Environmental stability'],
      successIndicators: ['Continued healthy growth', 'No new symptoms'],
      escalationTriggers: ['New symptoms appear', 'Existing symptoms worsen noticeably']
    },
    medium: {
      checkAfterDays: 3,
      whatToMonitor: ['Symptom progression', 'Response to any interventions', 'New growth quality'],
      successIndicators: ['Symptoms stop spreading', 'New growth appears healthy'],
      escalationTriggers: ['Symptoms accelerate', 'Multiple new symptoms develop']
    },
    high: {
      checkAfterDays: 1,
      whatToMonitor: ['Treatment response', 'Symptom spread rate', 'Overall plant demeanor'],
      successIndicators: ['Treatment halts progression', 'Plant shows improved vigor'],
      escalationTriggers: ['Rapid symptom spread', 'Plant shows signs of systemic decline']
    },
    critical: {
      checkAfterDays: 0,
      whatToMonitor: ['Immediate treatment response', 'Signs of recovery or decline', 'Systemic symptoms'],
      successIndicators: ['Stabilization within 24 hours', 'Visible improvement after treatment'],
      escalationTriggers: ['No response to emergency treatment', 'Rapid decline continues']
    }
  };

  const baseSchedule = schedules[urgency];

  // Customize based on diagnosis
  const diagnosis = (analysis.diagnosis || '').toLowerCase();
  if (diagnosis.includes('mildew') || diagnosis.includes('rot') || diagnosis.includes('blight')) {
    baseSchedule.whatToMonitor.push('Pathogen spread indicators');
    baseSchedule.escalationTriggers.unshift('Visible pathogen spread');
  }

  if (diagnosis.includes('pest') || diagnosis.includes('mite')) {
    baseSchedule.whatToMonitor.push('Pest population levels', 'New damage patterns');
    baseSchedule.escalationTriggers.unshift('Pest population increases');
  }

  if (diagnosis.includes('deficiency')) {
    baseSchedule.whatToMonitor.push('New leaf coloration', 'Treatment uptake signs');
    baseSchedule.successIndicators.unshift('New growth shows normal coloration');
  }

  return baseSchedule;
}

/**
 * Generates prognosis
 */
function generatePrognosis(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>
): Prognosis {
  const healthScore = analysis.healthScore || 75;
  const urgency = analysis.urgency || 'medium';
  const diagnosis = analysis.diagnosis || 'Plant health concern';

  // Base prognosis on health score and urgency
  let expectedOutcome: string;
  let timeframe: string;
  let fullRecoveryExpected: boolean;

  if (healthScore >= 70 && urgency !== 'critical') {
    expectedOutcome = 'Full recovery expected with appropriate intervention';
    timeframe = '1-2 weeks for visible improvement, 3-4 weeks for full recovery';
    fullRecoveryExpected = true;
  } else if (healthScore >= 50) {
    expectedOutcome = 'Good recovery likely with consistent treatment adherence';
    timeframe = '2-3 weeks for noticeable improvement, 4-6 weeks for full recovery';
    fullRecoveryExpected = true;
  } else if (healthScore >= 30) {
    expectedOutcome = 'Recovery possible but will require aggressive intervention';
    timeframe = '3-4 weeks for stabilization, 6-8 weeks for significant recovery';
    fullRecoveryExpected = urgency !== 'critical';
  } else {
    expectedOutcome = 'Guarded prognosis - plant survival depends on immediate aggressive action';
    timeframe = '24-48 hours critical for stabilization';
    fullRecoveryExpected = false;
  }

  // Adjust based on diagnosis type
  const diagLower = diagnosis.toLowerCase();
  if (diagLower.includes('mildew') || diagLower.includes('rot')) {
    expectedOutcome = 'Pathogen can be managed with prompt treatment; damaged tissue will not recover';
    fullRecoveryExpected = urgency !== 'critical';
  }

  if (diagLower.includes('deficiency')) {
    expectedOutcome = 'Full recovery expected once nutrient balance is restored; existing damage will not reverse';
    timeframe = '3-5 days to halt progression, 2-3 weeks for new healthy growth';
    fullRecoveryExpected = true;
  }

  // Factors affecting outcome
  const factorsAffectingOutcome: string[] = [];

  if (inputParameters?.phLevel) {
    factorsAffectingOutcome.push('pH management will affect nutrient availability');
  }

  if (inputParameters?.temperature || inputParameters?.temperatureCelsius) {
    factorsAffectingOutcome.push('Temperature stability affects recovery rate');
  }

  factorsAffectingOutcome.push('Treatment adherence and timing');
  factorsAffectingOutcome.push('Overall plant vigor and genetics');

  if (urgency === 'critical') {
    factorsAffectingOutcome.unshift('Speed of emergency intervention is critical');
  }

  return {
    expectedOutcome,
    timeframe,
    factorsAffectingOutcome,
    fullRecoveryExpected
  };
}

/**
 * Validates that enriched report meets quality thresholds
 */
export function validateEnrichedReport(sections: EnrichedReportSections): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];

  // Validate confidence assessment
  if (sections.confidenceAssessment.drivers.length === 0) {
    issues.push('Confidence assessment missing drivers');
  }

  // Validate urgency deep dive
  if (sections.urgencyDeepDive.primaryDrivers.length === 0) {
    issues.push('Urgency deep dive missing primary drivers');
  }

  // Validate health score analysis
  if (sections.healthScoreAnalysis.categoryAnalysis.length === 0) {
    issues.push('Health score analysis missing category breakdown');
  }

  // Validate evidence narrative
  if (sections.evidenceNarrative.keyFindings.length === 0) {
    issues.push('Evidence narrative missing key findings');
  }

  // Validate uncertainty analysis
  if (sections.uncertaintyAnalysis.dataGaps.length === 0 &&
      sections.uncertaintyAnalysis.diagnosticLimitations.length === 0) {
    issues.push('Uncertainty analysis should identify at least some limitations');
  }

  // Validate recommendation rationale
  if (sections.recommendationRationale.immediate.length === 0 &&
      sections.recommendationRationale.shortTerm.length === 0) {
    issues.push('Recommendation rationale should have at least some recommendations');
  }

  return {
    valid: issues.length === 0,
    issues
  };
}

/**
 * Merges enriched report sections with existing analysis
 */
export function mergeEnrichmentWithAnalysis(
  analysis: PlantAnalysisApiResult,
  enriched: EnrichedReportSections
): PlantAnalysisApiResult {
  return {
    ...analysis,
    confidenceAssessment: enriched.confidenceAssessment,
    followUpSchedule: enriched.followUpSchedule,
    prognosis: enriched.prognosis,
    urgencyDeepDive: enriched.urgencyDeepDive,
    healthScoreAnalysis: enriched.healthScoreAnalysis,
    evidenceNarrative: enriched.evidenceNarrative,
    uncertaintyAnalysis: enriched.uncertaintyAnalysis,
    recommendationRationale: enriched.recommendationRationale
  };
}
