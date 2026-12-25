import { z } from 'zod';
import { isRecord } from './analysis-json-extraction';
import {
  filterMeaningfulStrings,
  normalizeMeaningfulAction,
  normalizeMeaningfulString,
  normalizeMeaningfulStringArray,
  normalizeOptionalString,
  normalizePriority,
  uniqStrings
} from './plant-analysis-report-utils';
import type {
  DetectedIssue,
  LegacyPlantAnalysisRecommendations,
  PrioritizedActionItem,
  PrioritizedActionPlan
} from '@/types/plant-analysis';

type AnalysisRecord = Record<string, any>;

export const PrioritizedActionItemSchema = z.object({
  priority: z.number().int().min(1),
  action: z.string().min(1),
  reason: z.string().min(1),
  relatedIssue: z.string().optional()
});

export const PrioritizedActionPlanSchema = z.object({
  immediate: z.array(PrioritizedActionItemSchema),
  within24Hours: z.array(PrioritizedActionItemSchema),
  within7Days: z.array(PrioritizedActionItemSchema)
});

export function normalizePrioritizedActionPlan(
  result: AnalysisRecord,
  urgencyReasons: string[],
  detectedIssues: DetectedIssue[]
): PrioritizedActionPlan {
  const rawPlan = isRecord(result.prioritizedActionPlan) ? result.prioritizedActionPlan : {};
  const usedActions = new Set<string>();
  const derivedFallbacks = deriveFallbackActionGroups(detectedIssues, result);

  const immediateFallback = filterMeaningfulStrings(uniqStrings([
    ...normalizeMeaningfulStringArray(result.recommendations?.immediate, []),
    ...normalizeMeaningfulStringArray(result.priorityActions, []),
    ...normalizeMeaningfulStringArray(result.treatment, []).slice(0, 3),
    ...derivedFallbacks.immediate.map(item => item.action)
  ]));
  const within24Fallback = filterMeaningfulStrings(uniqStrings([
    ...normalizeMeaningfulStringArray(rawPlan.within24Hours || rawPlan.next24Hours || rawPlan['24h'], []),
    ...normalizeMeaningfulStringArray(result.priorityActions, []),
    ...normalizeMeaningfulStringArray(result.treatment, []),
    ...normalizeMeaningfulStringArray(result.recommendations?.shortTerm, []),
    ...derivedFallbacks.within24Hours.map(item => item.action)
  ])).filter(action => !includesAction(usedActions, action));
  const within7Fallback = filterMeaningfulStrings(uniqStrings([
    ...normalizeMeaningfulStringArray(rawPlan.within7Days || rawPlan.next7Days || rawPlan['7d'], []),
    ...normalizeMeaningfulStringArray(result.recommendations?.shortTerm, []),
    ...normalizeMeaningfulStringArray(result.followUpSchedule?.whatToMonitor, []),
    ...normalizeMeaningfulStringArray(result.preventativeMeasures, []),
    ...derivedFallbacks.within7Days.map(item => item.action)
  ]));

  const immediate = normalizeActionGroup(
    rawPlan.immediate || result.recommendations?.immediate || result.priorityActions || result.treatment || immediateFallback,
    usedActions,
    urgencyReasons[0] || 'Immediate stabilization is recommended.',
    detectedIssues
  );
  const within24Hours = normalizeActionGroup(
    rawPlan.within24Hours || rawPlan.next24Hours || rawPlan['24h'] || within24Fallback,
    usedActions,
    urgencyReasons[1] || urgencyReasons[0] || 'Follow-up action is recommended within 24 hours.',
    detectedIssues
  );
  const within7Days = normalizeActionGroup(
    rawPlan.within7Days || rawPlan.next7Days || rawPlan['7d'] || within7Fallback,
    usedActions,
    'Track whether the plant stabilizes over the next week.',
    detectedIssues
  );

  const plan: PrioritizedActionPlan = {
    immediate:
      immediate.length > 0
        ? immediate
        : [
            {
              priority: 1,
              action:
                immediateFallback[0] ||
                'Review the diagnosis details and stabilize the most affected area.',
              reason: urgencyReasons[0] || 'Immediate stabilization is recommended.',
              relatedIssue: detectedIssues[0]?.name
            }
          ],
    within24Hours:
      within24Hours.length > 0
        ? within24Hours
        : [
            {
              priority: 1,
              action:
                within24Fallback[0] ||
                'Verify whether the initial corrective action stops further decline within 24 hours.',
              reason: urgencyReasons[1] || urgencyReasons[0] || 'A short-interval follow-up is recommended.',
              relatedIssue: detectedIssues[0]?.name
            }
          ],
    within7Days:
      within7Days.length > 0
        ? within7Days
        : [
            {
              priority: 1,
              action:
                within7Fallback[0] ||
                'Document symptom changes and reassess the plant in one week.',
              reason: 'Week-scale follow-up confirms whether the intervention worked.',
              relatedIssue: detectedIssues[0]?.name
            }
          ]
  };

  return PrioritizedActionPlanSchema.parse(plan);
}

function normalizeActionGroup(
  value: unknown,
  usedActions: Set<string>,
  fallbackReason: string,
  detectedIssues: DetectedIssue[]
): PrioritizedActionItem[] {
  const values = Array.isArray(value) ? value : normalizeMeaningfulStringArray(value, []);
  const actions: PrioritizedActionItem[] = [];

  values.forEach((item, index) => {
    const normalized = normalizeActionItem(item, index, fallbackReason, detectedIssues[index]);
    if (!normalized) {
      return;
    }

    if (includesAction(usedActions, normalized.action)) {
      return;
    }

    usedActions.add(normalized.action.toLowerCase());
    actions.push(normalized);
  });

  return actions;
}

function normalizeActionItem(
  value: unknown,
  index: number,
  fallbackReason: string,
  relatedIssue?: DetectedIssue
): PrioritizedActionItem | null {
  if (typeof value === 'string') {
    const action = normalizeMeaningfulAction(value);
    if (!action) {
      return null;
    }

    return PrioritizedActionItemSchema.parse({
      priority: index + 1,
      action,
      reason: normalizeMeaningfulString(fallbackReason, 'Targeted follow-up action is recommended.'),
      relatedIssue: relatedIssue?.name
    });
  }

  if (!isRecord(value)) {
    return null;
  }

  const action = normalizeMeaningfulAction(
    value.action || value.step || value.task || value.recommendation || value.title,
  );
  if (!action) {
    return null;
  }

  return PrioritizedActionItemSchema.parse({
    priority: normalizePriority(value.priority, index + 1),
    action,
    reason: normalizeMeaningfulString(value.reason, fallbackReason),
    relatedIssue: normalizeOptionalString(value.relatedIssue || value.issue || relatedIssue?.name)
  });
}

export function normalizeLegacyRecommendations(
  result: AnalysisRecord,
  actionPlan: PrioritizedActionPlan
): LegacyPlantAnalysisRecommendations {
  const existing = isRecord(result.recommendations) ? result.recommendations : {};

  const recommendations: LegacyPlantAnalysisRecommendations = {
    immediate: normalizeMeaningfulStringArray(
      existing.immediate,
      actionPlan.immediate.map(item => item.action)
    ),
    shortTerm: normalizeMeaningfulStringArray(
      existing.shortTerm,
      uniqStrings([
        ...actionPlan.within24Hours.map(item => item.action),
        ...actionPlan.within7Days.map(item => item.action)
      ])
    ),
    longTerm: normalizeMeaningfulStringArray(
      existing.longTerm,
      normalizeMeaningfulStringArray(result.preventativeMeasures, [
        'Document plant response over time and keep environmental conditions stable.'
      ])
    )
  };

  if (recommendations.immediate.length === 0) {
    recommendations.immediate = actionPlan.immediate.map(item => item.action);
  }
  if (recommendations.shortTerm.length === 0) {
    recommendations.shortTerm = uniqStrings([
      ...actionPlan.within24Hours.map(item => item.action),
      ...actionPlan.within7Days.map(item => item.action)
    ]);
  }
  if (recommendations.longTerm.length === 0) {
    recommendations.longTerm = ['Document plant response over time and keep environmental conditions stable.'];
  }

  return recommendations;
}

function deriveFallbackActionGroups(
  detectedIssues: DetectedIssue[],
  result: AnalysisRecord
): PrioritizedActionPlan {
  const topIssues = detectedIssues.slice(0, 3);
  const immediate = topIssues.map((issue, index) => ({
    priority: index + 1,
    action: buildIssueAction(issue, 'immediate'),
    reason: issue.evidence[0] || `Address ${issue.name.toLowerCase()} promptly.`,
    relatedIssue: issue.name
  }));
  const within24Hours = topIssues.map((issue, index) => ({
    priority: index + 1,
    action: buildIssueAction(issue, '24h'),
    reason: issue.evidence[1] || issue.evidence[0] || `Recheck ${issue.name.toLowerCase()} within 24 hours.`,
    relatedIssue: issue.name
  }));
  const within7Days = topIssues.map((issue, index) => ({
    priority: index + 1,
    action: buildIssueAction(issue, '7d'),
    reason: `Week-scale follow-up confirms whether ${issue.name.toLowerCase()} is improving.`,
    relatedIssue: issue.name
  }));

  return {
    immediate: immediate.length > 0 ? immediate : [
      {
        priority: 1,
        action: 'Review the preserved analysis details and stabilize the most affected area.',
        reason: 'No structured action list was returned, so the response falls back to manual review.',
        relatedIssue: normalizeOptionalString(result.diagnosis)
      }
    ],
    within24Hours: within24Hours.length > 0 ? within24Hours : [
      {
        priority: 1,
        action: 'Verify that the first corrective step stops further decline within 24 hours.',
        reason: 'Short-interval follow-up is required when the action plan was derived heuristically.',
        relatedIssue: normalizeOptionalString(result.diagnosis)
      }
    ],
    within7Days: within7Days.length > 0 ? within7Days : [
      {
        priority: 1,
        action: 'Document symptom changes and reassess the plant over the next 7 days.',
        reason: 'Week-scale follow-up confirms whether the intervention worked.',
        relatedIssue: normalizeOptionalString(result.diagnosis)
      }
    ]
  };
}

function buildIssueAction(issue: DetectedIssue, timeframe: 'immediate' | '24h' | '7d'): string {
  const issueName = issue.name.toLowerCase();

  switch (issue.type) {
    case 'nutrient_deficiency':
      return timeframe === 'immediate'
        ? `Correct the suspected ${issueName} deficiency and document the first adjustment.`
        : timeframe === '24h'
          ? `Recheck whether ${issueName} deficiency symptoms stop spreading after the first correction.`
          : `Track new growth for one week to confirm the ${issueName} deficiency is resolving.`;
    case 'nutrient_toxicity':
      return timeframe === 'immediate'
        ? `Reduce or rebalance feed strength to relieve ${issueName} toxicity.`
        : timeframe === '24h'
          ? `Confirm that excess ${issueName} symptoms stabilize after feed correction.`
          : `Monitor the plant for one week to ensure ${issueName} toxicity symptoms fade.`;
    case 'pest':
      return timeframe === 'immediate'
        ? `Inspect and treat affected foliage for ${issueName}.`
        : timeframe === '24h'
          ? `Reinspect leaves within 24 hours to confirm ${issueName} activity is reduced.`
          : `Repeat scouting over the next week to confirm ${issueName} does not rebound.`;
    case 'disease':
      return timeframe === 'immediate'
        ? `Isolate affected tissue and apply control steps for ${issueName}.`
        : timeframe === '24h'
          ? `Check whether ${issueName} progression slows after the first treatment.`
          : `Track lesion spread and plant recovery for seven days after treating ${issueName}.`;
    case 'environmental':
      return timeframe === 'immediate'
        ? `Adjust ${issueName} toward the target range.`
        : timeframe === '24h'
          ? `Recheck ${issueName} within 24 hours to confirm the environment is stabilizing.`
          : `Log ${issueName} readings for seven days to confirm the correction holds.`;
    case 'analysis_response':
      return timeframe === 'immediate'
        ? 'Review the provider narrative before applying aggressive treatment.'
        : timeframe === '24h'
          ? 'Validate the diagnosis with a second observation set within 24 hours.'
          : 'Re-run the analysis within a week if symptoms remain unclear.';
    default:
      return timeframe === 'immediate'
        ? `Address ${issueName} based on the supporting evidence.`
        : timeframe === '24h'
          ? `Reassess ${issueName} within 24 hours to confirm the first intervention worked.`
          : `Track ${issueName} for seven days to confirm the plant is recovering.`;
  }
}

function includesAction(usedActions: Set<string>, action: string): boolean {
  return usedActions.has(action.toLowerCase());
}
