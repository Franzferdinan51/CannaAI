/**
 * Report Enrichment Detail Helpers
 *
 * Leaf helpers extracted from report-enrichment.ts (wave 57): the health-score
 * category interpreters and the recommendation-rationale group. These are pure
 * functions of their arguments; report-enrichment.ts composes them into the
 * enriched report sections.
 */

import type { PlantAnalysisApiResult } from '@/types/plant-analysis';

export interface RecommendationRationale {
  immediate: RecommendationDetail[];
  shortTerm: RecommendationDetail[];
  longTerm: RecommendationDetail[];
  prioritizationLogic: string;
  expectedOutcomes: string[];
}

export interface RecommendationDetail {
  action: string;
  rationale: string;
  scientificBasis: string;
  alternativeApproaches: string[];
  successMetrics: string[];
}

export function getCategoryInterpretation(category: string, score: number): string {
  const name = formatCategoryName(category);
  if (score >= 85) return `${name} is within optimal range - no action needed`;
  if (score >= 70) return `${name} shows minor issues but is acceptable`;
  if (score >= 55) return `${name} shows moderate issues requiring scheduled attention`;
  if (score >= 40) return `${name} shows significant issues needing prompt correction`;
  return `${name} is critically compromised - immediate intervention required`;
}

export function getCategorySuggestions(category: string, score: number): string[] {
  const suggestions: string[] = [];
  const catLower = category.toLowerCase();

  if (catLower.includes('vigor')) {
    if (score < 70) {
      suggestions.push('Review feeding schedule and environmental conditions');
      suggestions.push('Consider root zone health assessment');
    } else {
      suggestions.push('Maintain current cultivation approach');
    }
  }

  if (catLower.includes('leaf')) {
    if (score < 70) {
      suggestions.push('Inspect leaves daily for symptom progression');
      suggestions.push('Review nutrient regimen for deficiencies or toxicities');
    } else {
      suggestions.push('Continue regular leaf inspection routine');
    }
  }

  if (catLower.includes('pest')) {
    if (score < 70) {
      suggestions.push('Implement integrated pest management protocol');
      suggestions.push('Increase inspection frequency to daily');
    } else {
      suggestions.push('Maintain preventive pest management practices');
    }
  }

  if (catLower.includes('environment')) {
    if (score < 70) {
      suggestions.push('Calibrate environmental controls');
      suggestions.push('Review temperature, humidity, and airflow parameters');
    } else {
      suggestions.push('Continue monitoring environmental stability');
    }
  }

  if (catLower.includes('root')) {
    if (score < 70) {
      suggestions.push('Check root zone for signs of rot or pathogens');
      suggestions.push('Review watering frequency and drainage');
    } else {
      suggestions.push('Maintain current root zone management');
    }
  }

  return suggestions.length > 0 ? suggestions : ['Continue current management practices'];
}

export function formatCategoryName(category: string): string {
  return category
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, s => s.toUpperCase())
    .replace('Pest Free', 'Pest-Free Status')
    .replace('Leaf Condition', 'Leaf Health')
    .replace('Environment Optimal', 'Environmental Conditions')
    .replace('Growth Stage Appropriate', 'Growth Stage Alignment');
}

/**
 * Generates recommendation rationale
 */
export function generateRecommendationRationale(
  analysis: PlantAnalysisApiResult,
  inputParameters?: Record<string, unknown>
): RecommendationRationale {
  const immediate: RecommendationDetail[] = [];
  const shortTerm: RecommendationDetail[] = [];
  const longTerm: RecommendationDetail[] = [];

  const getRecommendationAction = (recommendation: unknown): string => {
    if (typeof recommendation === 'string') return recommendation;
    if (recommendation && typeof recommendation === 'object' && 'action' in recommendation) {
      const action = (recommendation as { action?: unknown }).action;
      if (typeof action === 'string') return action;
    }
    return 'See details';
  };

  // Process recommendations from analysis
  const recs = analysis.recommendations;

  if (recs?.immediate) {
    for (const rec of recs.immediate.slice(0, 3)) {
      const action = getRecommendationAction(rec);
      immediate.push({
        action,
        rationale: getRecommendationRationale(action, 'immediate', analysis),
        scientificBasis: getScientificBasis(action, analysis),
        alternativeApproaches: getAlternativeApproaches(action),
        successMetrics: getSuccessMetrics(action, 'immediate')
      });
    }
  }

  if (recs?.shortTerm) {
    for (const rec of recs.shortTerm.slice(0, 3)) {
      const action = getRecommendationAction(rec);
      shortTerm.push({
        action,
        rationale: getRecommendationRationale(action, 'shortTerm', analysis),
        scientificBasis: getScientificBasis(action, analysis),
        alternativeApproaches: getAlternativeApproaches(action),
        successMetrics: getSuccessMetrics(action, 'shortTerm')
      });
    }
  }

  if (recs?.longTerm) {
    for (const rec of recs.longTerm.slice(0, 3)) {
      const action = getRecommendationAction(rec);
      longTerm.push({
        action,
        rationale: getRecommendationRationale(action, 'longTerm', analysis),
        scientificBasis: getScientificBasis(action, analysis),
        alternativeApproaches: getAlternativeApproaches(action),
        successMetrics: getSuccessMetrics(action, 'longTerm')
      });
    }
  }

  // Generate prioritization logic
  const prioritizationLogic = generatePrioritizationLogic(analysis);

  // Expected outcomes
  const expectedOutcomes = generateExpectedOutcomes(analysis);

  return {
    immediate,
    shortTerm,
    longTerm,
    prioritizationLogic,
    expectedOutcomes
  };
}

function getRecommendationRationale(action: string, timeframe: string, analysis: PlantAnalysisApiResult): string {
  const actionLower = action.toLowerCase();
  const diagnosis = (analysis.diagnosis || '').toLowerCase();

  if (timeframe === 'immediate') {
    if (actionLower.includes('epsom') || actionLower.includes('magnesium')) {
      return 'Magnesium is a mobile nutrient; foliar application provides fastest correction for deficiency symptoms';
    }
    if (actionLower.includes('flush')) {
      return 'Flushing removes excess salts and resets root zone pH, addressing potential nutrient lockout';
    }
    if (actionLower.includes('isolate') || actionLower.includes('remove')) {
      return 'Immediate isolation prevents spread of pathogens or pests to other plants';
    }
    if (actionLower.includes('ph')) {
      return 'pH directly affects nutrient availability; correction is prerequisite to addressing deficiencies';
    }
    return 'Immediate action addresses the most critical aspect of the identified issue';
  }

  if (timeframe === 'shortTerm') {
    if (actionLower.includes('monitor') || actionLower.includes('check')) {
      return 'Regular monitoring enables early detection of treatment effectiveness or need for adjustment';
    }
    if (actionLower.includes('supplement')) {
      return 'Consistent supplementation maintains therapeutic nutrient levels during recovery';
    }
    return 'Short-term actions consolidate gains from immediate interventions and prevent regression';
  }

  // Long-term
  if (actionLower.includes('schedule') || actionLower.includes('routine')) {
    return 'Establishing consistent routines prevents recurrence and enables early problem detection';
  }
  if (actionLower.includes('document') || actionLower.includes('journal')) {
    return 'Documentation enables pattern recognition and continuous improvement of cultivation practices';
  }
  return 'Long-term actions build resilience and prevent future occurrences';
}

function getScientificBasis(action: string, analysis: PlantAnalysisApiResult): string {
  const diagnosis = (analysis.diagnosis || '').toLowerCase();

  if (diagnosis.includes('magnesium')) {
    return 'Magnesium is the central atom in chlorophyll molecules; deficiency directly impairs photosynthesis';
  }
  if (diagnosis.includes('nitrogen')) {
    return 'Nitrogen is essential for amino acid and protein synthesis; mobile in plant tissue';
  }
  if (diagnosis.includes('phosphorus')) {
    return 'Phosphorus is critical for energy transfer (ATP) and root development';
  }
  if (diagnosis.includes('potassium')) {
    return 'Potassium regulates stomatal function and enzyme activation';
  }
  if (diagnosis.includes('mildew') || diagnosis.includes('fung')) {
    return 'Fungal pathogens reproduce via spores; early intervention prevents exponential spread';
  }
  if (diagnosis.includes('pest')) {
    return 'Pest populations can grow exponentially; early control prevents infestation';
  }

  return 'Based on established plant physiology and pathology principles';
}

function getAlternativeApproaches(action: string): string[] {
  const actionLower = action.toLowerCase();
  const alternatives: string[] = [];

  if (actionLower.includes('epsom')) {
    alternatives.push('Calcium-magnesium (Cal-Mag) supplement as soil drench');
    alternatives.push('Magnesium sulfate foliar spray at 2% solution');
  }

  if (actionLower.includes('flush')) {
    alternatives.push('pH-adjusted water at 2-3x container volume');
    alternatives.push('Enzyme flush treatment for root zone reset');
  }

  if (actionLower.includes('neem') || actionLower.includes('soap')) {
    alternatives.push('Insecticidal soap at 2-3% solution');
    alternatives.push('Spinosad-based treatment for resistant pests');
    alternatives.push('Predatory insect introduction (biological control)');
  }

  if (actionLower.includes('mildew') || actionLower.includes('fung')) {
    alternatives.push('Potassium bicarbonate spray');
    alternatives.push('Biological fungicide (Bacillus subtilis)');
    alternatives.push('Sulfur-based treatment (not during flowering)');
  }

  return alternatives.length > 0 ? alternatives : ['Consult cultivation guide for alternative approaches'];
}

function getSuccessMetrics(action: string, timeframe: string): string[] {
  const metrics: string[] = [];

  if (timeframe === 'immediate') {
    metrics.push('Treatment applied correctly and completely');
    metrics.push('No adverse reaction within 24 hours');
  }

  if (timeframe === 'shortTerm') {
    metrics.push('Symptom progression halts');
    metrics.push('New growth appears healthy');
    metrics.push('Environmental parameters stable');
  }

  if (timeframe === 'longTerm') {
    metrics.push('Full recovery with healthy new growth');
    metrics.push('No recurrence of symptoms');
    metrics.push('Plant vigor restored');
  }

  return metrics;
}

function generatePrioritizationLogic(analysis: PlantAnalysisApiResult): string {
  const urgency = analysis.urgency || 'medium';
  const severity = analysis.severity || 'moderate';

  const logicParts: string[] = [];

  // Urgency-based prioritization
  if (urgency === 'critical') {
    logicParts.push('Emergency protocol activated - all other priorities superseded by immediate survival needs');
  } else if (urgency === 'high') {
    logicParts.push('Prompt action prioritized to prevent irreversible damage within 48-hour window');
  } else if (urgency === 'medium') {
    logicParts.push('Scheduled intervention to prevent progression while avoiding unnecessary stress');
  }

  // Severity consideration
  if (['severe', 'critical'].includes(severity)) {
    logicParts.push(`Severity level (${severity}) indicates advanced condition requiring aggressive response`);
  }

  // Issue-based prioritization
  if (analysis.detectedIssues && analysis.detectedIssues.length > 0) {
    const pathogens = analysis.detectedIssues.filter(i => i.type === 'disease');
    const pests = analysis.detectedIssues.filter(i => i.type === 'pest');
    const deficiencies = analysis.detectedIssues.filter(i => i.type === 'nutrient_deficiency');

    if (pathogens.length > 0) {
      logicParts.push('Pathogen issues prioritized due to exponential reproduction potential');
    }
    if (pests.length > 0) {
      logicParts.push('Pest issues addressed early to prevent population explosion');
    }
    if (deficiencies.length > 0) {
      logicParts.push('Nutrient issues addressed through supplementation after ruling out lockout');
    }
  }

  return logicParts.join('. ');
}

function generateExpectedOutcomes(analysis: PlantAnalysisApiResult): string[] {
  const outcomes: string[] = [];
  const diagnosis = (analysis.diagnosis || '').toLowerCase();

  // General outcomes
  outcomes.push('Stabilization of current symptoms within 3-5 days');
  outcomes.push('Visible improvement in new growth within 7-10 days');

  // Diagnosis-specific outcomes
  if (diagnosis.includes('deficiency')) {
    outcomes.push('Existing damaged tissue will not recover but will not spread');
    outcomes.push('New growth will display normal coloration after treatment');
  }

  if (diagnosis.includes('mildew') || diagnosis.includes('fung')) {
    outcomes.push('Pathogen spread halted within 48-72 hours');
    outcomes.push('Existing lesions will not heal but will not expand');
  }

  if (diagnosis.includes('pest')) {
    outcomes.push('Pest population reduction visible within 3-5 days');
    outcomes.push('New damage prevented with consistent treatment');
  }

  return outcomes;
}
