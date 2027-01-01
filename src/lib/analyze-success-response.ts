/**
 * Analyze-route success response (extracted from src/app/api/analyze/route.ts,
 * wave 77): builds the comprehensive success NextResponse (analysis, triage,
 * image info, metadata, diagnostic capabilities, provider block, rate-limit
 * and security blocks) for a completed analysis. Behavior is unchanged.
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only next/server, node crypto, and the route helpers
 * (rate-limit constants).
 */
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { RATE_LIMIT_WINDOW, MAX_REQUESTS_PER_WINDOW } from '@/lib/analyze-route-helpers';

export function buildAnalyzeSuccessResponse(options: {
  mode: any;
  analysisResult: any;
  triage: any;
  processedImageInfo: any;
  processingTime: number;
  resolvedLMStudioModel: any;
  hasImage: boolean;
  hasSecondaryImage: boolean;
  usedProvider: string;
  primaryProvider: any;
  providerDetection: any;
  rateLimitCheck: { remaining?: number };
}): NextResponse {
  const { mode, analysisResult, triage, processedImageInfo, processingTime, resolvedLMStudioModel, usedProvider, primaryProvider, providerDetection, rateLimitCheck } = options;
  const imageBase64ForAI = options.hasImage ? true : null;
  const secondaryImageBase64ForAI = options.hasSecondaryImage ? true : null;
    // Create comprehensive success response with enhanced metadata
    const response = NextResponse.json({
      success: true,
      mode,
      analysis: analysisResult,
      // Present in `auto` mode: the stage-1 triage that focused the analysis.
      triage: triage ?? undefined,
      imageInfo: processedImageInfo,
      metadata: {
        analysisId: crypto.randomUUID(),
        processingTime,
        timestamp: new Date().toISOString(),
        model: resolvedLMStudioModel || (analysisResult as any)?.analysisMetadata?.model || null,
        visionUsed: !!imageBase64ForAI,
        imageViews: secondaryImageBase64ForAI ? ['main', 'bottom'] : (imageBase64ForAI ? ['main'] : []),
        cannedSuspected: (analysisResult as any)?.cannedSuspected ?? false,
        environmentCap: (analysisResult as any)?.environmentCap ?? null,
        version: '4.0.0-Enhanced-Comprehensive',
        contract: {
          id: 'cannaai.analysis.agent.v1',
          version: '1.0.0',
          schemaPath: '/docs/developer/api/schemas/analysis-agent-contract.schema.json'
        },
        features: {
          trichomeAnalysis: !!imageBase64ForAI,
          visualChangeDetection: true,
          multiModalAnalysis: true,
          comprehensiveDiagnostics: true,
          microNutrientAnalysis: true,
          pestDiseaseLifecycle: true,
          harvestReadiness: true,
          morphologicalAnalysis: true,
          priorityActions: true,
          costEstimates: true
        }
      },
      diagnosticCapabilities: {
        imageAnalysis: !!imageBase64ForAI,
        visualDiagnostics: imageBase64ForAI && Array.isArray(analysisResult?.imageAnalysis?.visualFindings)
          ? analysisResult.imageAnalysis.visualFindings
          : [],
        textBasedDiagnostics: ['nutrientAnalysis', 'diseaseIdentification', 'environmentalStressDetection'],
        strainSpecificAnalysis: true,
        usHempResearchIntegration: true,
        exactDosageCalculations: true,
        confidenceScoring: true,
        treatmentProtocols: true
      },
      provider: {
        used: usedProvider,
        primary: primaryProvider.provider,
        available: providerDetection?.all
          ?.filter((provider: any) => provider.isAvailable)
          .map((provider: any) => provider.provider) || [],
        recommendations: primaryProvider.isAvailable ? [] : ['Check LM Studio is running locally', 'Verify OpenClaw Gateway is online'],
        status: 'ai_analysis'
      },
      rateLimit: {
        limit: MAX_REQUESTS_PER_WINDOW,
        remaining: rateLimitCheck.remaining || 0,
        window: RATE_LIMIT_WINDOW / 60000
      },
      security: {
        inputValidation: 'enhanced',
        sanitization: 'applied',
        rateLimiting: 'active'
      }
    });
    return response;
}
