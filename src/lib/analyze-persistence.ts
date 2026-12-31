/**
 * Analyze-route persistence (extracted from src/app/api/analyze/route.ts,
 * wave 76): the best-effort PlantAnalysis archive write plus, when the
 * request names a real plant, landing the result on that plant (health
 * analytics row, analysis history entry, Plant.health). Returns the saved
 * analysis id, or undefined when the archive write failed (best-effort —
 * a persistence failure never fails the analysis itself).
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only prisma, the bounded DB-write timeout helper, the
 * analysis-landing helpers, and the Logger type.
 */
import { prisma } from '@/lib/prisma';
import { withAnalysisDatabaseTimeout } from '@/lib/analyze-route-helpers';
import { flattenRecommendations, landAnalysisOnPlant } from '@/lib/analysis-landing';
import type { Logger } from '@/lib/logger';

export async function persistAndLandAnalyzeResult(options: {
  plantId: any;
  requestFields: {
    strain: any;
    leafSymptoms: any;
    phLevel: any;
    temperature: any;
    humidity: any;
    medium: any;
    growthStage: any;
    pestDiseaseFocus: any;
    urgency: any;
    additionalNotes: any;
    temperatureUnit: any;
    observationScope: any;
    expectedPlantCount: any;
    imageFilename: any;
  };
  resolvedLMStudioModel: any;
  effectiveBaseUrl: any;
  hasImage: boolean;
  hasSecondaryImage: boolean;
  analysisResult: any;
  usedProvider: string;
  processedImageInfo: any;
  log: Logger;
}): Promise<string | undefined> {
  const { log, analysisResult, usedProvider, processedImageInfo, resolvedLMStudioModel, effectiveBaseUrl } = options;
  const body = { plantId: options.plantId };
  const {
    strain, leafSymptoms, phLevel, temperature, humidity, medium, growthStage,
    pestDiseaseFocus, urgency, additionalNotes, temperatureUnit,
    observationScope, expectedPlantCount, imageFilename,
  } = options.requestFields;
  const imageBase64ForAI = options.hasImage ? true : null;
  const secondaryImageBase64ForAI = options.hasSecondaryImage ? true : null;
// Persist analysis result for history/plant linkage (best-effort)
let savedAnalysisId: string | undefined;
try {
  const savedAnalysis = await withAnalysisDatabaseTimeout(
    prisma.plantAnalysis.create({
      data: {
        plantId: body.plantId,
        request: {
          strain,
          leafSymptoms,
          phLevel,
          temperature,
          humidity,
          medium,
          growthStage,
          pestDiseaseFocus,
          urgency,
          additionalNotes,
          temperatureUnit,
          model: resolvedLMStudioModel,
          baseUrl: effectiveBaseUrl,
          observationScope,
          expectedPlantCount,
          imageViews: secondaryImageBase64ForAI ? ['main', 'bottom'] : (imageBase64ForAI ? ['main'] : []),
          imageFilename: imageFilename || undefined
        },
        result: analysisResult,
        provider: usedProvider,
        imageInfo: processedImageInfo
      }
    }),
  );
  savedAnalysisId = savedAnalysis?.id;
} catch (persistError) {
  log.warn('analyze.persist_failed', { error: persistError instanceof Error ? persistError.message : 'unknown' });
}

// When the analysis names a real plant, land the result on the plant
// itself (health analytics row, analysis history entry, Plant.health)
// so the plants UI reflects it. Report-v2 carries confidence on the
// 0-100 scale; the landing stores it on the 0-1 scale. Guarded
// internally: a landing failure never fails this analysis.
if (body.plantId) {
  const detectedIssues = Array.isArray(analysisResult?.detectedIssues)
    ? analysisResult.detectedIssues
    : [];
  const flatRecommendations = flattenRecommendations(analysisResult?.recommendations);
  const confidence01 = typeof analysisResult?.confidence === 'number'
    ? analysisResult.confidence / 100
    : undefined;
  await landAnalysisOnPlant({
    plantId: body.plantId,
    analysisId: savedAnalysisId,
    analysisType: 'manual_comprehensive',
    source: 'api_analyze',
    provider: usedProvider,
    diagnosis: typeof analysisResult?.diagnosis === 'string' ? analysisResult.diagnosis : undefined,
    healthScore: typeof analysisResult?.healthScore === 'number' ? analysisResult.healthScore : undefined,
    confidence: confidence01,
    urgency: typeof analysisResult?.urgency === 'string' ? analysisResult.urgency : undefined,
    issues: detectedIssues,
    recommendations: flatRecommendations,
    historyData: {
      diagnosis: analysisResult?.diagnosis,
      confidence: confidence01,
      recommendations: flatRecommendations,
      urgency: analysisResult?.urgency,
      potentialIssues: detectedIssues
        .map((issue: any) => issue?.name)
        .filter((name: unknown): name is string => typeof name === 'string'),
      suggestedActions: Array.isArray(analysisResult?.priorityActions)
        ? analysisResult.priorityActions
        : undefined,
      nextSteps: Array.isArray(analysisResult?.uncertainties)
        ? analysisResult.uncertainties
        : undefined,
    },
  });
}
  return savedAnalysisId;
}
