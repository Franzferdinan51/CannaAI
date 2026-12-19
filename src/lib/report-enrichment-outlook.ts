/**
 * Report Enrichment — Follow-up Schedule & Prognosis
 *
 * Extracted from report-enrichment.ts (wave 64 oversized-files split):
 * the follow-up schedule and prognosis generators. Both are pure
 * functions of the analysis result; report-enrichment imports them
 * so its callers are unchanged.
 */

import type {
  PlantAnalysisApiResult,
  PlantAnalysisUrgency,
  FollowUpSchedule,
  Prognosis
} from '@/types/plant-analysis';

/**
 * Generates follow-up schedule
 */
export function generateFollowUpSchedule(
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
export function generatePrognosis(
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

