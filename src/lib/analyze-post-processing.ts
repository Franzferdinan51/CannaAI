/**
 * Analyze-route post-processing (extracted from src/app/api/analyze/route.ts,
 * wave 76): the deterministic environment cap and the canned-result flag
 * applied to a normalized analysis result before the response is built.
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only the environment-cap helpers, prisma, the bounded
 * DB-write timeout helper, and the Logger type.
 */
import { assessEnvironment, applyEnvironmentCap, detectCannedResult } from '@/lib/environment-cap';
import { prisma } from '@/lib/prisma';
import { withAnalysisDatabaseTimeout } from '@/lib/analyze-route-helpers';
import type { Logger } from '@/lib/logger';

export async function applyAnalyzePostProcessing(
  analysisResult: any,
  options: {
    humidity: any;
    temperatureCelsius?: number;
    vpd: any;
    growthStage: any;
    log: Logger;
  },
): Promise<any> {
  const { humidity, temperatureCelsius, vpd, growthStage, log } = options;
// DETERMINISTIC ENVIRONMENT CAP (2026-12-15): whether the tent climate
// sits inside the stage band is arithmetic, not a model opinion. The
// pinned vision model called 43.5% RH / VPD 1.67 "within optimal" on an
// early-flower run and scored it 92; the cap in environment-cap.ts now
// recomputes the environment from the actual readings and caps the
// headline score accordingly. The model's own score and prose are
// preserved on the result (environmentCap.modelScore) — the correction
// is additive, never a silent rewrite.
try {
  const humidityValue = typeof humidity === 'string' ? parseFloat(humidity) : humidity;
  const temperatureF = temperatureCelsius !== undefined
    ? (temperatureCelsius * 9) / 5 + 32
    : undefined;
  const assessment = assessEnvironment(
    {
      temperatureF,
      humidity: typeof humidityValue === 'number' && !isNaN(humidityValue) ? humidityValue : undefined,
      vpd: typeof vpd === 'number' && !isNaN(vpd) ? vpd : undefined,
    },
    growthStage,
  );
  analysisResult = applyEnvironmentCap(analysisResult as any, assessment);
  if (assessment.outOfBand) {
    log.info('analyze.environment_cap', {
      stage: assessment.stage,
      penalty: assessment.penalty,
      scoreCap: assessment.scoreCap,
      modelScore: (analysisResult as any)?.environmentCap?.modelScore,
      finalScore: (analysisResult as any)?.healthScore,
    });
  }
} catch (capError) {
  log.warn('analyze.environment_cap_failed', { error: capError instanceof Error ? capError.message : 'unknown' });
}

// CANNED-RESULT FLAG (2026-12-15): 25 of the last 30 stored analyses
// were healthScore 92 with byte-identical diagnosis text — a verdict
// that never changes is not a measurement. When this result's model
// score AND diagnosis match the previous 3 stored analyses, mark it
// cannedSuspected on the result (and in the response metadata) instead
// of presenting it as a fresh reading. The model's output is stored
// exactly as returned; the flag rides alongside it.
try {
  const previousRows = await withAnalysisDatabaseTimeout(
    prisma.plantAnalysis.findMany({
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { result: true },
    }),
  );
  const canned = detectCannedResult(
    analysisResult as any,
    previousRows.map((row) => row.result),
  );
  (analysisResult as any).cannedSuspected = canned.cannedSuspected;
  (analysisResult as any).cannedCheck = canned;
  if (canned.cannedSuspected) {
    log.warn('analyze.canned_suspected', {
      identicalStreak: canned.identicalStreak,
      healthScore: (analysisResult as any)?.healthScore,
      diagnosis: (analysisResult as any)?.diagnosis,
    });
  }
} catch (cannedError) {
  log.warn('analyze.canned_check_failed', { error: cannedError instanceof Error ? cannedError.message : 'unknown' });
}
  return analysisResult;
}
