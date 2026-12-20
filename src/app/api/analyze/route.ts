import { NextRequest, NextResponse } from 'next/server';
import { base64ToBuffer, ImageProcessingError, normalizeBase64ImageData } from '@/lib/base64';
// processImageForVisionModel is loaded dynamically to avoid sharp/heic-convert crashing on android-arm64 server
import { executeAIWithFallback, detectAvailableProviders, getProviderConfig, AIProviderUnavailableError } from '@/lib/ai-provider-detection';
import { executeWithLMStudio } from '@/lib/ai-provider-lmstudio';
import { executeWithOpenClaw } from '@/lib/ai-provider-openclaw';
import { executeWithHermes } from '@/lib/ai-provider-hermes';
import { executeWithMiniMax } from '@/lib/ai-provider-minimax';
import { normalizePlantAnalysisResult } from '@/lib/plant-analysis-report-v2';
import { JSON_ONLY_RETRY_SUFFIX } from '@/lib/analysis-retry';
import { flattenRecommendations, landAnalysisOnPlant } from '@/lib/analysis-landing';
import { generateAnalysisPromptV2 } from '@/lib/analysis-prompt-v2';
import { enrichReport, mergeEnrichmentWithAnalysis, validateEnrichedReport } from '@/lib/report-enrichment';
import { getAnalyzeCache } from '@/lib/analyze-cache';
import { withRequest } from '@/lib/logger';
import {
  runTriageStage,
  formatTriageForPrompt,
  type TriageResult,
} from '@/lib/diagnosis-pipeline';

/**
 * Provider routing:
 * - Requests WITH a plant image are pinned: LM Studio's configured vision
 *   model, or an explicitly configured image provider
 *   (CANNAAI_IMAGE_PROVIDER=openclaw|hermes) — a deliberate operator
 *   setting, not a fallback. If that path fails, the request fails with
 *   an explicit AI-unavailable error; a photo is never silently rerouted
 *   to another provider.
 * - Text-only requests use the local-first provider chain (LM Studio,
 *   OpenClaw, Hermes, then cloud providers when the local-only lock is
 *   explicitly lifted).
 */
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { getPersistedLMStudioSettings } from '@/lib/lmstudio-settings';
import { getPersistedJobModels, resolveAgentModel, resolveAnalyzeChatModel, resolveAnalyzeVisionModel } from '@/lib/job-models';
import { assessEnvironment, applyEnvironmentCap, detectCannedResult } from '@/lib/environment-cap';

// Environment detection
const isStaticExport = process.env.BUILD_MODE === 'static';

// Enhanced security configuration
const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
const MAX_REQUESTS_PER_WINDOW = 20;
const ANALYSIS_DATABASE_TIMEOUT_MS = 2000;
const requestTracker = new Map<string, { count: number; resetTime: number }>();
async function withAnalysisDatabaseTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Analysis history write timed out after ${ANALYSIS_DATABASE_TIMEOUT_MS}ms`)),
        ANALYSIS_DATABASE_TIMEOUT_MS,
      );
      timer.unref?.();
    });
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Enhanced validation schema with Zod - more flexible for frontend compatibility
const AnalysisRequestSchema = z.object({
  plantId: z.string().optional(),
  strain: z.string().max(100).transform(val => val?.trim() || undefined).optional(),
  leafSymptoms: z.string().max(1000).transform(val => {
    const trimmed = val.trim();
    return trimmed === '' ? 'No symptoms specified' : trimmed;
  }),
  phLevel: z.union([
    z.string().regex(/^\d*\.?\d*$/).transform(val => val === '' ? undefined : parseFloat(val)),
    z.number().optional()
  ]).optional().transform(val => isNaN(val) ? undefined : val),
  temperature: z.union([
    z.string().regex(/^\d*\.?\d*$/).transform(val => val === '' ? undefined : parseFloat(val)),
    z.number().optional()
  ]).optional().transform(val => isNaN(val) ? undefined : val),
  humidity: z.union([
    z.string().regex(/^\d*\.?\d*$/).transform(val => val === '' ? undefined : parseFloat(val)),
    z.number().optional()
  ]).optional().transform(val => isNaN(val) ? undefined : val),
  medium: z.string().max(100).optional().transform(val => val?.trim()),
  growthStage: z.string().max(100).optional().transform(val => val?.trim()),
  temperatureUnit: z.enum(['C', 'F']).optional().default('F'),
  plantImage: z.string().max(50 * 1024 * 1024).optional(), // 50MB max base64
  // Optional second view of the same run: the Spectron under-canopy frame.
  // When both views are supplied they are analyzed together in one vision
  // request — lower-canopy symptoms are invisible in the top view alone.
  underCanopyImage: z.string().max(50 * 1024 * 1024).optional(), // 50MB max base64
  // Optional bare filename of the submitted top frame in the tent-camera
  // store (e.g. "2026-12-15-pm-spectron.jpg"). When no underCanopyImage is
  // supplied, the matching "-spectron-bottom" sibling frame is paired in
  // server-side so camera agents that only upload the top frame still get
  // a two-view analysis.
  imageFilename: z.string().max(200).optional().transform(val => val?.trim() || undefined),
  // Optional caller-measured VPD (kPa). When absent, the deterministic
  // environment check computes air VPD from temperature + humidity.
  vpd: z.union([
    z.string().regex(/^\d*\.?\d*$/).transform(val => val === '' ? undefined : parseFloat(val)),
    z.number().optional()
  ]).optional().transform(val => (typeof val === 'number' && isNaN(val)) ? undefined : val),
  // Optional per-request override used by local clients and agent captures.
  // The server still validates that the selected model is available before
  // sending it to LM Studio.
  model: z.string().max(200).transform(val => val.trim() || undefined).optional(),
  baseUrl: z.string().url().max(500).transform(val => val.replace(/\/+$/, '')).optional(),
  pestDiseaseFocus: z.string().max(500).optional().transform(val => val?.trim()),
  urgency: z.enum(['low', 'medium', 'high', 'critical']).optional().default('medium'),
  additionalNotes: z.string().max(2000).optional().transform(val => val?.trim()),
  observationScope: z.enum(['single-plant', 'multiple-plants', 'crop']).optional().default('single-plant'),
  // JSON callers from phone/agent bridges sometimes serialize form values as
  // strings. Accept numeric strings while still rejecting blanks, fractions,
  // and counts outside the supported range.
  expectedPlantCount: z.preprocess(
    (value) => value === '' || value === null || value === undefined
      ? undefined
      : typeof value === 'string' ? Number(value) : value,
    z.number().int().min(1).max(100).optional()
  ),
  // Diagnosis pipeline mode:
  // - full: the classic single-pass V2 analysis (default; unchanged behavior)
  // - triage: fast classification only (healthy/stressed/critical)
  // - auto: triage first, then the full analysis guided by triage findings
  mode: z.enum(['full', 'triage', 'auto']).optional().default('full'),
});

// Enhanced security headers
function addSecurityHeaders(response: NextResponse) {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-XSS-Protection', '1; mode=block');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  return response;
}

// Rate limiting middleware
function checkRateLimit(request: NextRequest): { allowed: boolean; resetTime?: number; remaining?: number } {
  const clientIP = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || request.headers.get('x-real-ip')
    || 'unknown';
  const hashedIP = crypto.createHash('sha256').update(clientIP).digest('hex').substring(0, 16);
  const now = Date.now();
  // Cleanup expired entries to prevent memory leak
  for (const [key, value] of requestTracker.entries()) {
    if (now > value.resetTime) {
      requestTracker.delete(key);
    }
  }

  const tracker = requestTracker.get(hashedIP);

  if (!tracker || now > tracker.resetTime) {
    requestTracker.set(hashedIP, {
      count: 1,
      resetTime: now + RATE_LIMIT_WINDOW
    });
    return { allowed: true, remaining: MAX_REQUESTS_PER_WINDOW - 1 };
  }

  if (tracker.count >= MAX_REQUESTS_PER_WINDOW) {
    return {
      allowed: false,
      resetTime: tracker.resetTime,
      remaining: 0
    };
  }

  tracker.count++;
  return { allowed: true, remaining: MAX_REQUESTS_PER_WINDOW - tracker.count };
}

// Input sanitization helper
function sanitizeInput(input: string): string {
  return input
    .replace(/[<>]/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+=/gi, '')
    .trim();
}

// Export configuration for dual-mode compatibility
export const dynamic = 'auto';
export const revalidate = false;
export const runtime = 'nodejs';

// File size formatting helper
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

export async function GET(request: NextRequest) {
  // For static export, provide client-side compatibility response
  if (isStaticExport) {
    return NextResponse.json({
      success: false,
      message: 'AI analysis is handled client-side in static export mode. Please configure your AI provider using the AI Config button.',
      clientSide: true,
      buildMode: 'static'
    });
  }

  // Full server-side functionality for local development
  try {
    return NextResponse.json({
      success: true,
      message: 'Plant analysis service is running (server mode)',
      buildMode: 'server',
      supportedFeatures: {
        aiAnalysis: true,
        purpleDetection: true,
        imageProcessing: true,
        multiProviderSupport: true,
        realTimeProcessing: true,
        requiresAIProvider: true
      }
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize analysis service',
        buildMode: 'server',
        timestamp: new Date().toISOString()
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const log = withRequest(request, { route: '/api/analyze' });
  // For static export, provide client-side compatibility response
  if (isStaticExport) {
    const response = NextResponse.json({
      success: false,
      message: 'AI analysis is handled client-side in static export mode. Please configure your AI provider using the AI Config button.',
      clientSide: true,
      buildMode: 'static'
    });
    return addSecurityHeaders(response);
  }

  // Enhanced rate limiting check
  const rateLimitCheck = checkRateLimit(request);
  if (!rateLimitCheck.allowed) {
    const response = NextResponse.json({
      success: false,
      error: 'Rate limit exceeded. Please try again later.',
      resetTime: rateLimitCheck.resetTime,
      message: `Maximum of ${MAX_REQUESTS_PER_WINDOW} requests per ${RATE_LIMIT_WINDOW / 60000} minutes allowed.`
    }, {
      status: 429,
      headers: {
        'X-RateLimit-Limit': MAX_REQUESTS_PER_WINDOW.toString(),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': rateLimitCheck.resetTime?.toString() || '',
        'Retry-After': Math.ceil((rateLimitCheck.resetTime! - Date.now()) / 1000).toString()
      }
    });
    return addSecurityHeaders(response);
  }

  // Hard cap on request body size — a 25 MB ceiling protects the process
  // from accidental multi-megapixel dumps while still allowing typical
  // 4-8 MP leaf photos that compress to ~2-6 MB of base64.
  const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_BODY_BYTES) {
    const response = NextResponse.json({
      success: false,
      error: 'Request body too large',
      message: `Maximum request size is ${MAX_BODY_BYTES / 1024 / 1024} MB`,
      maxBytes: MAX_BODY_BYTES,
    }, { status: 413 });
    return addSecurityHeaders(response);
  }

  try {
    // Enhanced validation with comprehensive schema
    let body;
    let rawBody: any = {};
    try {
      rawBody = await request.json();

      // Accept the documented `image` alias and normalize it to the UI field
      // before Zod parsing, otherwise unknown keys are stripped silently.
      if (!rawBody.plantImage && rawBody.image) {
        rawBody.plantImage = rawBody.image;
      }

      // Camera agents commonly send raw base64 while the browser sends a data
      // URL. Normalize both forms before validation so vision is not silently
      // downgraded to text-only analysis. Preserve valid non-image data URLs
      // too: Android/agent capture pipelines may use application/octet-stream
      // while still carrying a decodable image payload.
      if (rawBody.plantImage) {
        rawBody.plantImage = normalizeBase64ImageData(rawBody.plantImage);
      }
      if (rawBody.underCanopyImage) {
        rawBody.underCanopyImage = normalizeBase64ImageData(rawBody.underCanopyImage);
      }

      body = AnalysisRequestSchema.parse(rawBody);
    } catch (validationError) {
      log.error('analyze.validation_failed', { error: validationError instanceof Error ? validationError.message : 'unknown' });
      log.error('analyze.validation_request_summary', {
        fields: Object.keys(rawBody),
        hasImage: Boolean(rawBody.plantImage),
        imageBytes: typeof rawBody.plantImage === 'string' ? rawBody.plantImage.length : 0,
      });

      // Enhanced error details for debugging
      let errorMessage = 'Invalid request format';
      let validationDetails = 'Validation error';

      if (validationError instanceof Error) {
        validationDetails = validationError.message;

        // Specific validation error handling for better debugging
        if (validationError.message.includes('phLevel')) {
          errorMessage = 'Invalid pH level format';
        } else if (validationError.message.includes('temperature')) {
          errorMessage = 'Invalid temperature format';
        } else if (validationError.message.includes('humidity')) {
          errorMessage = 'Invalid humidity format';
        } else if (validationError.message.includes('strain')) {
          errorMessage = 'Strain is required';
        } else if (validationError.message.includes('leafSymptoms')) {
          errorMessage = 'Symptoms description is required';
        }
      }

      const response = NextResponse.json({
        success: false,
        error: errorMessage,
        details: validationDetails,
        debugData: process.env.NODE_ENV === 'development' ? {
          receivedFields: Object.keys(rawBody),
          sampleData: {
            strain: rawBody.strain,
            leafSymptoms: rawBody.leafSymptoms?.substring(0, 50) + '...',
            phLevel: rawBody.phLevel,
            temperature: rawBody.temperature,
            humidity: rawBody.humidity
          }
        } : undefined,
        timestamp: new Date().toISOString()
      }, { status: 400 });
      return addSecurityHeaders(response);
    }
    const {
      strain,
      leafSymptoms,
      phLevel,
      temperature,
      humidity,
      medium,
      growthStage,
      temperatureUnit,
      plantImage,
      underCanopyImage,
      imageFilename,
      vpd,
      model: requestedModel,
      baseUrl: requestedBaseUrl,
      pestDiseaseFocus,
      urgency,
      additionalNotes,
      observationScope,
      expectedPlantCount,
      mode
    } = body;

    // Photo/phone callers historically omitted the Settings selection. Use
    // the persisted LM Studio choice when no per-request override was sent,
    // while keeping the database lookup bounded and non-blocking for local
    // installs whose SQLite store is unavailable.
    const storedLMStudio = !requestedModel || !requestedBaseUrl
      ? await getPersistedLMStudioSettings()
      : {};
    const effectiveBaseUrl = requestedBaseUrl || storedLMStudio.baseUrl;
    const effectiveApiKey = storedLMStudio.apiKey;

    // Per-job model picks (wave 59). The single resolution below
    // (resolveAnalyzeVisionModel/ChatModel in job-models) feeds both
    // the adapter call and the result-cache key, so they agree.
    const storedJobModels = await getPersistedJobModels();

    // Temperature conversion logic
    let temperatureCelsius: number | undefined;
    if (temperature !== undefined) {
      const tempNum = typeof temperature === 'string' ? parseFloat(temperature) : temperature;
      if (!isNaN(tempNum)) {
        if (temperatureUnit === 'F') {
          temperatureCelsius = parseFloat(((tempNum - 32) * 5/9).toFixed(1));
        } else {
          temperatureCelsius = tempNum;
        }
      }
    }

    // Process plant image if provided
    let processedImageInfo = null;
    let imageBase64ForAI = null;
    let secondaryImageInfo = null;
    let secondaryImageBase64ForAI = null;

    if (plantImage) {
      try {
        const { buffer } = base64ToBuffer(plantImage);

        // Check initial image size and validate
        const originalSize = buffer.length;
        if (originalSize > 500 * 1024 * 1024) { // 500MB limit
          throw new Error('Image too large. Please use an image under 500MB.');
        }

        // Get image metadata for adaptive processing (uses image-simple to avoid sharp on android-arm64)
        const { getImageMetadata } = await import('@/lib/image-simple');
        const metadata = await getImageMetadata(buffer);
        const originalMegapixels = (metadata.width || 0) * (metadata.height || 0) / 1000000;

        // Adaptive compression based on image size and quality requirements
        let processingOptions: {
          width?: number;
          height?: number;
          quality?: number;
          format: 'JPEG';
          withoutEnlargement: boolean;
          fastShrinkOnLoad: boolean;
        } = {
          format: 'JPEG' as const,
          withoutEnlargement: true,
          fastShrinkOnLoad: false
        };

        // Smart processing based on original image characteristics
        if (originalMegapixels > 20) {
          // Ultra-high resolution images (8K+) - Maintain 90% quality
          processingOptions = {
            ...processingOptions,
            width: 1600,
            height: 1600,
            quality: 90
          };
        } else if (originalMegapixels > 8) {
          // High resolution images (4K-8K) - Maintain 90% quality
          processingOptions = {
            ...processingOptions,
            width: 1200,
            height: 1200,
            quality: 90
          };
        } else if (originalMegapixels > 2) {
          // Medium resolution images - Maintain 90% quality
          processingOptions = {
            ...processingOptions,
            width: 1000,
            height: 1000,
            quality: 90
          };
        } else {
          // Standard resolution images - Maintain 90% quality
          processingOptions = {
            ...processingOptions,
            width: 800,
            height: 800,
            quality: 90
          };
        }

        // Process image with adaptive settings (uses image-simple to avoid sharp/heic-convert on android-arm64)
        const { processImageForVisionModel } = await import('@/lib/image-simple');
        const processedImage = await processImageForVisionModel(buffer, processingOptions);

        // Calculate compression efficiency
        const compressionEfficiency = ((originalSize - processedImage.compressedSize) / originalSize) * 100;

        log.info('analyze.image_processed', {
          originalBytes: originalSize,
          originalWidth: metadata.width,
          originalHeight: metadata.height,
          originalMegapixels: Number(originalMegapixels.toFixed(1)),
          processedBytes: processedImage.compressedSize,
          processedWidth: processedImage.metadata.width,
          processedHeight: processedImage.metadata.height,
          compressionEfficiencyPercent: Number(compressionEfficiency.toFixed(1)),
          quality: processingOptions.quality
        });

        processedImageInfo = {
          originalSize: processedImage.originalSize,
          compressedSize: processedImage.compressedSize,
          dimensions: `${processedImage.metadata.width}x${processedImage.metadata.height}`,
          format: processedImage.metadata.format,
          originalDimensions: `${metadata.width}x${metadata.height}`,
          megapixels: originalMegapixels.toFixed(1),
          qualityLevel: processingOptions.quality,
          compressionEfficiency: compressionEfficiency.toFixed(1),
          isHighResolution: originalMegapixels > 8,
          isUltraHighResolution: originalMegapixels > 20
        };

        imageBase64ForAI = processedImage.base64;
      } catch (imageError) {
        // Never silently downgrade an explicitly requested vision analysis to
        // text-only output. That produced confident-looking reports that had
        // not seen the submitted photo.
        log.warn('analyze.image_processing_failed', { error: imageError instanceof Error ? imageError.message : 'unknown' });
        const response = NextResponse.json({
          success: false,
          error: 'Image processing failed; the photo was not analyzed.',
          details: imageError instanceof Error ? imageError.message : 'Invalid image data',
        }, { status: 422 });
        return addSecurityHeaders(response);
      }
    }

    // SECOND VIEW (under-canopy): resolve the second Spectron frame for
    // this run — explicitly uploaded via underCanopyImage, or paired
    // server-side from the tent-camera store when the caller named the top
    // frame's file. Lower-canopy symptoms (the chlorosis found on
    // 2026-12-15) are invisible in the top view alone, and a top-only
    // pipeline graded them "healthy" for weeks.
    let secondaryImageSource: string | null = underCanopyImage || null;
    if (!secondaryImageSource && imageFilename && plantImage) {
      try {
        const { findTentFrameByFilename, readTentFrame } = await import('@/lib/plant-images');
        const mainFrame = await findTentFrameByFilename(imageFilename);
        if (mainFrame && mainFrame.view === 'main') {
          const bottomName = mainFrame.filename.replace(/-spectron(\.[^.]+)$/i, '-spectron-bottom$1');
          const bottomFrame = await findTentFrameByFilename(bottomName);
          if (bottomFrame) {
            const { buffer, contentType } = await readTentFrame(bottomFrame.filename);
            // base64ToBuffer downstream requires a data URL (the uploaded
            // underCanopyImage arrives as one; normalizeBase64ImageData
            // produces the same shape for the main image). Raw base64 here
            // threw "Invalid base64 data URL format" and the fallback
            // silently dropped the second view (2026-12-19).
            secondaryImageSource = `data:${contentType};base64,${buffer.toString('base64')}`;
            log.info('analyze.under_canopy_paired', { main: mainFrame.filename, bottom: bottomFrame.filename });
          }
        }
      } catch (pairError) {
        log.warn('analyze.under_canopy_pairing_failed', { error: pairError instanceof Error ? pairError.message : 'unknown' });
      }
    }

    if (secondaryImageSource) {
      try {
        const { buffer } = base64ToBuffer(secondaryImageSource);
        const { getImageMetadata } = await import('@/lib/image-simple');
        const secondaryMetadata = await getImageMetadata(buffer);
        const secondaryMegapixels = (secondaryMetadata.width || 0) * (secondaryMetadata.height || 0) / 1000000;
        // Same adaptive tiers as the main image pipeline above.
        const secondaryOptions = secondaryMegapixels > 20
          ? { width: 1600, height: 1600, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
          : secondaryMegapixels > 8
            ? { width: 1200, height: 1200, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
            : secondaryMegapixels > 2
              ? { width: 1000, height: 1000, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
              : { width: 800, height: 800, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false };
        const { processImageForVisionModel } = await import('@/lib/image-simple');
        const processedSecondary = await processImageForVisionModel(buffer, secondaryOptions);
        secondaryImageInfo = {
          originalSize: processedSecondary.originalSize,
          compressedSize: processedSecondary.compressedSize,
          dimensions: `${processedSecondary.metadata.width}x${processedSecondary.metadata.height}`,
          format: processedSecondary.metadata.format,
          originalDimensions: `${secondaryMetadata.width}x${secondaryMetadata.height}`
        };
        secondaryImageBase64ForAI = processedSecondary.base64;
        if (processedImageInfo) {
          (processedImageInfo as any).views = ['main', 'bottom'];
          (processedImageInfo as any).secondaryImage = secondaryImageInfo;
        }
        log.info('analyze.under_canopy_processed', { processedBytes: processedSecondary.compressedSize });
      } catch (secondaryError) {
        // An explicitly uploaded second view that cannot be processed
        // fails closed, exactly like the main image. A server-paired frame
        // that fails only loses the enhancement — the run continues with
        // the single-view analysis and the warning is logged.
        if (underCanopyImage) {
          log.warn('analyze.under_canopy_processing_failed', { error: secondaryError instanceof Error ? secondaryError.message : 'unknown' });
          const response = NextResponse.json({
            success: false,
            error: 'Under-canopy image processing failed; the photos were not analyzed.',
            details: secondaryError instanceof Error ? secondaryError.message : 'Invalid image data',
          }, { status: 422 });
          return addSecurityHeaders(response);
        }
        log.warn('analyze.under_canopy_processing_failed_fallback', { error: secondaryError instanceof Error ? secondaryError.message : 'unknown' });
        secondaryImageBase64ForAI = null;
        secondaryImageInfo = null;
      }
    }

    // Two-stage diagnosis: run the fast triage classifier first when the
    // caller asked for it. Triage never replaces the deep analysis in `auto`
    // mode — its findings focus the V2 prompt instead.
    let triage: TriageResult | undefined;
    let triageFindings: string | undefined;
    if ((mode === 'triage' || mode === 'auto') && imageBase64ForAI) {
      triage = await runTriageStage(
        imageBase64ForAI,
        { strain, growthStage, leafSymptoms },
        async (triagePrompt, image, options) => {
          const res: any = await executeAIWithFallback(triagePrompt, image ?? '', {
            temperature: options.temperature ?? 0.2,
            timeout: options.timeout ?? 45000,
            maxRetries: 1,
            // Triage looks at the same photo, so it is pinned to the same
            // LM Studio vision path as the full analysis.
            lmStudioOnly: true,
          });
          if (!res?.success) throw new Error(res?.error || 'triage provider failed');
          return {
            text: typeof res.result === 'string' ? res.result : JSON.stringify(res.result ?? ''),
            provider: res.provider,
          };
        },
      );
      log.info('analyze.triage', {
        mode,
        healthStatus: triage.healthStatus,
        confidence: triage.confidence,
        triageMs: triage.triageMs,
      });
      if (mode === 'triage') {
        return addSecurityHeaders(NextResponse.json({
          success: true,
          mode: 'triage',
          triage,
        }));
      }
      triageFindings = formatTriageForPrompt(triage);
    }

    // Generate V2 enhanced analysis prompt with structured JSON schema
    const prompt = generateAnalysisPromptV2({
      strain,
      leafSymptoms,
      phLevel,
      temperature,
      temperatureCelsius,
      humidity,
      medium,
      growthStage,
      pestDiseaseFocus,
      urgency,
      additionalNotes,
      observationScope,
      triageFindings,
      expectedPlantCount,
      hasImage: !!imageBase64ForAI
    });

    // When both Spectron views are attached, say so explicitly: the first
    // image is the top/main canopy, the second is the under-canopy view of
    // the same plants in the same run. Without this note a vision model
    // can treat the pair as two unrelated plants.
    const effectivePrompt = secondaryImageBase64ForAI
      ? prompt + '\n\n📸 TWO VIEWS ATTACHED: the first image is the top/main canopy view and the second image is the under-canopy view of the same plants in the same run. Assess BOTH views. Lower-canopy symptoms (chlorosis, spotting, die-off, pests under leaves) are usually only visible in the under-canopy view and must be reflected in the diagnosis and health score.'
      : prompt;

    log.info('analyze.started', {
      strain,
      growthStage,
      urgency
    });

    // Effective LM Studio model for this request, resolved once so the
    // primary call, the JSON-only retry, the response metadata, and the
    // cache key all agree. This is the adapter's own precedence
    // (wave 59 pass 2): settings job pick → env pin → per-request
    // model → stored lmStudio.model. The resolved value is passed to
    // the adapter as its caller model; because the adapter applies
    // settings → env pin before the caller model for vision, execution
    // and cache identity converge in every combination.
    const resolvedLMStudioModel: string | undefined = (imageBase64ForAI
      ? resolveAnalyzeVisionModel(storedJobModels, {
        requestModel: requestedModel,
        storedModel: storedLMStudio.model,
      })
      : resolveAnalyzeChatModel(storedJobModels, {
        requestModel: requestedModel,
        storedModel: storedLMStudio.model,
      })).model || undefined;

    // Result-cache lookup — same image + same inputs in the last 10 minutes
    // returns the prior analysis instantly with cached:true so the UI can
    // show it came from cache. This is the single biggest win for repeat
    // uploads of the same plant photo from the same mobile device.
    const analyzeCache = getAnalyzeCache();
    const cacheKey = analyzeCache.buildKey({
      imageBase64: secondaryImageBase64ForAI
        ? `${imageBase64ForAI}.${secondaryImageBase64ForAI}`
        : imageBase64ForAI,
      strain, growthStage, medium, leafSymptoms,
      phLevel, temperature, humidity,
      model: resolvedLMStudioModel,
      baseUrl: effectiveBaseUrl,
      observationScope,
      expectedPlantCount,
      // Auto mode returns a triage block and a full analysis differs from a
      // triage-only response. plantId is included so a cached result is never
      // returned before it has been landed on the requested plant, and the
      // remaining inputs all change the V2 prompt.
      mode,
      plantId: body.plantId,
      urgency,
      pestDiseaseFocus,
      additionalNotes,
      temperatureUnit,
    });
    const cached = analyzeCache.get<any>(cacheKey);
    if (cached) {
      log.info('analyze.cache_hit', { cacheKeyPrefix: cacheKey.slice(0, 16) });
      const cacheResp = NextResponse.json({ ...cached, cached: true, cacheKey });
      cacheResp.headers.set('X-Cache', 'HIT');
      return addSecurityHeaders(cacheResp);
    }

    // Enhanced AI provider detection with detailed logging
    const providerDetection = await detectAvailableProviders({
      lmStudioBaseUrl: effectiveBaseUrl,
      lmStudioApiKey: effectiveApiKey,
      fastLocal: true,
    });
    const imageProviderOverride = imageBase64ForAI && process.env.CANNAAI_IMAGE_PROVIDER;
    const detectedPrimary = providerDetection.primary;
    const detectedPrimaryProvider = imageProviderOverride === 'openclaw'
      ? { isAvailable: true, provider: 'openclaw', reason: 'Configured image provider: OpenClaw/MiniMax M3' }
      : imageProviderOverride === 'hermes'
        ? { isAvailable: true, provider: 'hermes', reason: 'Configured image provider: Hermes Agent' }
      : detectedPrimary.provider === 'lmstudio'
        ? { isAvailable: true, provider: 'lmstudio', reason: 'LM Studio is available' }
        : detectedPrimary.provider === 'openclaw'
          ? { isAvailable: true, provider: 'openclaw', reason: 'OpenClaw Gateway is running' }
          : detectedPrimary.provider === 'hermes'
            ? { isAvailable: true, provider: 'hermes', reason: 'Hermes Agent is available' }
          : detectedPrimary.provider === 'openrouter'
              ? { isAvailable: true, provider: 'openrouter', reason: 'OpenRouter is available' }
              : detectedPrimary.provider === 'minimax'
                ? { isAvailable: true, provider: 'minimax', reason: 'MiniMax API is available' }
                : { isAvailable: false, provider: 'fallback', reason: 'No AI providers detected' };

    // Image requests ignore the detection result entirely. Provider
    // health detection flapped in production (a busy LM Studio lost its
    // probe race) and silently rerouted a plant photo to an agent chat
    // provider; with a photo attached, the route is the pinned LM Studio
    // vision path, or the explicitly configured image provider when one
    // is set. Detection remains in use for text-only requests and for
    // the status metadata in the response.
    const primaryProvider = imageBase64ForAI
      && imageProviderOverride !== 'openclaw'
      && imageProviderOverride !== 'hermes'
      ? { isAvailable: true, provider: 'lmstudio', reason: 'Image analysis is pinned to LM Studio' }
      : detectedPrimaryProvider;

    log.info('analyze.provider_detected', { provider: primaryProvider.provider, reason: primaryProvider.reason });

    const allProviderNames = (providerDetection.all ?? []).map((r: any) => r.provider);
    const fallbackProviders = allProviderNames
      .filter((name: string) => name !== primaryProvider.provider);
    if (fallbackProviders.length > 0) {
      log.info('analyze.fallback_providers_available', { fallbackProviders });
    }

    let analysisResult;
    let fallbackUsed = false;
    let fallbackReason = '';
    let usedProvider = 'unknown';
    let processingTime = 0;

    try {
      const analysisStartTime = Date.now();

      // Check if AI providers are available before processing
      if (!primaryProvider.isAvailable || primaryProvider.provider === 'fallback') {
        throw new AIProviderUnavailableError(
          'No AI providers are configured. Please connect an AI provider to use plant analysis.',
          {
            recommendations: [
              'Start LM Studio and load a local chat or vision model (recommended)',
              'Connect OpenClaw or Hermes for agent fallback, or configure a cloud provider',
              'Visit Settings to configure your AI provider'
            ],
            availableProviders: [],
            setupRequired: true
          }
        );
      }

      // Execute AI analysis with vision-aware fallback
      let aiResult;
      const hasUsableResult = (candidate: any) => {
        if (typeof candidate === 'string') return candidate.trim().length > 0;
        return candidate && typeof candidate === 'object' && Object.keys(candidate).length > 0;
      };

      if (primaryProvider.provider === 'lmstudio') {
        // PRIMARY: Use LM Studio locally for vision and text
        log.info('analyze.provider_lmstudio', { provider: 'lmstudio' });
        // Let the LM Studio adapter resolve the configured or currently
        // advertised model. Hard-coding a Qwen id here made healthy local
        // installs using Ornith (or any other model) fail before inference.
        const lmStudioModel = resolvedLMStudioModel;
        let lmStudioRaw;
        try {
          lmStudioRaw = await executeWithLMStudio(
            [{ role: 'user', content: effectivePrompt }],
            {
              image: imageBase64ForAI,
              ...(secondaryImageBase64ForAI ? { images: [secondaryImageBase64ForAI] } : {}),
              ...(lmStudioModel ? { model: lmStudioModel } : {}),
              ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
              ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
              temperature: 0.15,
              useVision: !!imageBase64ForAI,
              // Bound vision inference so a stuck LM Studio JIT-load/queue
              // surfaces this route's clean timeout error instead of hanging
              // forever — but the cap must clear a real slow run: the pinned
              // vision model is now duckets/inkling-2-mini-mlx (17 GB) and a
              // verified healthy end-to-end analyze took ~179s on
              // 2026-11-23, so the wave-15 150s cap converted working slow
              // runs into ai_provider_unavailable failures (Day 18 AM,
              // 2026-11-24). 420s is the bound as of 2026-11-24.
              timeout: imageBase64ForAI ? 420000 : 120000,
            }
          );
        } catch (lmError) {
          if (imageBase64ForAI) {
            // Fail closed: an image request that cannot run on the pinned
            // LM Studio vision path returns an explicit AI-unavailable
            // error. It never degrades to another provider.
            throw new AIProviderUnavailableError(
              `Pinned LM Studio vision path failed: ${lmError instanceof Error ? lmError.message : 'unknown error'}`,
              {
                recommendations: [
                  'Check LM Studio is running and the pinned vision model is available',
                  'Retry the analysis once LM Studio is reachable',
                ],
                availableProviders: [],
                setupRequired: false,
                attemptedProviders: ['lmstudio'],
              },
            );
          }
          throw lmError;
        }
        aiResult = {
          success: true,
          provider: 'lmstudio',
          model: lmStudioModel || 'lmstudio-auto',
          visionUsed: !!imageBase64ForAI,
          result: lmStudioRaw,
        };
      } else if (primaryProvider.provider === 'openclaw') {
        log.info('analyze.provider_openclaw', { provider: 'openclaw' });
        aiResult = await executeWithOpenClaw({
          prompt: prompt,
          image: imageBase64ForAI,
          model: resolveAgentModel(storedJobModels, process.env.OPENCLAW_MODEL) || 'minimax-portal/MiniMax-M3'
        });

        // A gateway can return HTTP success with an empty/unsupported vision
        // response. For an image request that is a hard failure: this
        // branch only runs when OpenClaw is the explicitly configured
        // image provider, and the photo is never rerouted elsewhere.
        if (!aiResult.success || !hasUsableResult(aiResult.result)) {
          if (imageBase64ForAI) {
            throw new AIProviderUnavailableError(
              'Configured image provider (OpenClaw) returned no usable vision result; the image was not rerouted to another provider.',
              {
                recommendations: ['Check the configured image provider and retry'],
                availableProviders: [],
                setupRequired: false,
                attemptedProviders: ['openclaw'],
              },
            );
          }
          log.info('analyze.openclaw_no_result_fallback', { provider: 'openclaw', fallback: 'provider_chain' });
          aiResult = await executeAIWithFallback(
            [{ role: 'user', content: prompt }],
            { image: imageBase64ForAI || undefined }
          );
        }
      } else if (primaryProvider.provider === 'hermes') {
        log.info('analyze.provider_hermes', { provider: 'hermes' });
        aiResult = await executeWithHermes({
          prompt,
          image: imageBase64ForAI,
          model: resolveAgentModel(storedJobModels, process.env.HERMES_MODEL) || undefined,
        });

        if (!aiResult.success || !hasUsableResult(aiResult.result)) {
          if (imageBase64ForAI) {
            // Same fail-closed rule as OpenClaw: a configured image
            // provider that fails ends the request honestly.
            throw new AIProviderUnavailableError(
              'Configured image provider (Hermes) returned no usable vision result; the image was not rerouted to another provider.',
              {
                recommendations: ['Check the configured image provider and retry'],
                availableProviders: [],
                setupRequired: false,
                attemptedProviders: ['hermes'],
              },
            );
          }
          log.info('analyze.hermes_no_result_fallback', { provider: 'hermes', fallback: 'provider_chain' });
          aiResult = await executeAIWithFallback(
            [{ role: 'user', content: prompt }],
            {
              image: imageBase64ForAI || undefined,
              requireVision: !!imageBase64ForAI,
            },
          );
        }
      } else if (primaryProvider.provider === 'minimax') {
        // PRIMARY: Use MiniMax API directly - VISION CAPABLE
        log.info('analyze.provider_minimax', { provider: 'minimax' });
        log.debug('analyze.minimax_provider_probe', { provider: primaryProvider.provider, providerType: typeof primaryProvider.provider });
        const minimaxResult = await executeWithMiniMax(
          [{ role: 'user', content: prompt }],
          {
            imageBase64: imageBase64ForAI,
            plantInfo: { strain, growthStage, leafSymptoms },
          }
        );
        aiResult = {
          success: true,
          provider: 'minimax',
          model: process.env.MINIMAX_MODEL || 'MiniMax-M3',
          visionUsed: !!imageBase64ForAI,
          result: minimaxResult,
        };
      } else {
        // FALLBACK 2: Use standard fallback chain (vision-aware)
        log.info('analyze.provider_fallback', { provider: primaryProvider.provider, providerType: typeof primaryProvider.provider });
        aiResult = await executeAIWithFallback(prompt, imageBase64ForAI, {
          primaryProvider: primaryProvider.provider as 'lm-studio' | 'openrouter',
          timeout: 90000,
          maxRetries: 2,
          requireVision: !!imageBase64ForAI
        });
      }

      analysisResult = aiResult.result;
      usedProvider = aiResult.provider;
      fallbackUsed = false;
      processingTime = Date.now() - analysisStartTime;

      log.info('analyze.completed', {
        provider: aiResult.provider,
        model: aiResult.model || 'default',
        visionUsed: aiResult.visionUsed || false,
        processingTimeMs: processingTime,
        imageAnalysis: !!imageBase64ForAI
      });

      log.info('analyze.normalizing_report');
      analysisResult = normalizePlantAnalysisResult(analysisResult, {
        inputParameters: { strain, leafSymptoms, phLevel, temperature, humidity, medium, growthStage, observationScope, expectedPlantCount },
        imageAnalysis: !!imageBase64ForAI,
        processingTime,
        provider: usedProvider
      });
      log.info('analyze.report_ready', {
        parsedFromStructuredJson: Boolean(analysisResult.analysisMetadata?.parsedFromStructuredJson),
        urgency: analysisResult.urgency,
        detectedIssues: Array.isArray(analysisResult.detectedIssues)
          ? analysisResult.detectedIssues.length
          : 0
      });

      // JSON-ONLY RETRY: the model sometimes replies with planning prose
      // instead of the JSON object (2026-12-02: "The user wants me to
      // output a single JSON object... I need to: 1. Start with {...").
      // That normalizes to a score-0 fallback. On the pinned LM Studio
      // path, retry once with an explicit correction suffix before
      // accepting the fallback; a failed or still-unstructured retry
      // keeps the original result untouched.
      if (!analysisResult.analysisMetadata?.parsedFromStructuredJson && usedProvider === 'lmstudio') {
        const lmStudioModel = resolvedLMStudioModel;
        try {
          const retryRaw = await executeWithLMStudio(
            [{ role: 'user', content: effectivePrompt + JSON_ONLY_RETRY_SUFFIX }],
            {
              image: imageBase64ForAI,
              ...(secondaryImageBase64ForAI ? { images: [secondaryImageBase64ForAI] } : {}),
              ...(lmStudioModel ? { model: lmStudioModel } : {}),
              ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
              ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
              temperature: 0.15,
              useVision: !!imageBase64ForAI,
              timeout: imageBase64ForAI ? 420000 : 120000,
            }
          );
          const retryResult = normalizePlantAnalysisResult(retryRaw, {
            inputParameters: { strain, leafSymptoms, phLevel, temperature, humidity, medium, growthStage, observationScope, expectedPlantCount },
            imageAnalysis: !!imageBase64ForAI,
            processingTime,
            provider: usedProvider
          });
          if (retryResult.analysisMetadata?.parsedFromStructuredJson) {
            analysisResult = retryResult;
            log.info('analyze.json_retry_succeeded', {
              urgency: analysisResult.urgency,
              detectedIssues: Array.isArray(analysisResult.detectedIssues)
                ? analysisResult.detectedIssues.length
                : 0
            });
          } else {
            log.warn('analyze.json_retry_unstructured', {
              provider: usedProvider
            });
          }
        } catch (retryError) {
          log.warn('analyze.json_retry_failed', {
            error: retryError instanceof Error ? retryError.message : 'Unknown error'
          });
        }
      }

      // 🔬 ENRICHMENT PASS: Add production-quality explanations for medium/high urgency
      log.info('analyze.enrichment_started');
      const enrichmentContext = {
        analysis: analysisResult,
        inputParameters: { strain, leafSymptoms, phLevel, temperature, humidity, medium, growthStage, observationScope, expectedPlantCount },
        imageAnalysis: !!imageBase64ForAI,
        processingTime,
        provider: usedProvider
      };
      const enriched = enrichReport(enrichmentContext);
      const validation = validateEnrichedReport(enriched);

      if (validation.valid) {
        analysisResult = mergeEnrichmentWithAnalysis(analysisResult, enriched);
        log.info('analyze.enrichment_completed', {
          urgencyLevel: enriched.urgencyDeepDive.urgencyLevel,
          primaryDrivers: enriched.urgencyDeepDive.primaryDrivers.length,
          healthCategories: enriched.healthScoreAnalysis.categoryAnalysis.length,
          confidenceScore: enriched.confidenceAssessment.overall,
          recommendationDetails: {
            immediate: enriched.recommendationRationale.immediate.length,
            shortTerm: enriched.recommendationRationale.shortTerm.length,
            longTerm: enriched.recommendationRationale.longTerm.length
          }
        });
      } else {
        log.warn('analyze.enrichment_validation_failed', { issues: validation.issues });
        // Still merge partial enrichment even if validation has issues
        analysisResult = mergeEnrichmentWithAnalysis(analysisResult, enriched);
      }

    } catch (error) {
      // Handle AI provider unavailability specifically
      if (error instanceof AIProviderUnavailableError) {
        log.error('analyze.provider_unavailable', { error: error.message });

        const errorResponse = NextResponse.json({
          success: false,
          error: {
            type: 'ai_provider_unavailable',
            message: 'AI Provider Required',
            userMessage: 'An AI provider is required for plant analysis. Please configure an AI provider in Settings.',
            details: error.message,
            recommendations: error.recommendations,
            setupRequired: error.setupRequired,
            timestamp: new Date().toISOString(),
            requestId: crypto.randomUUID().substring(0, 8)
          },
          setupGuide: {
            title: 'Configure AI Provider',
            steps: [
              'Go to Settings → AI Configuration',
              'Configure OpenRouter API key (recommended for production)',
              'Or set up LM Studio for local development',
              'Test connection and return to analysis'
            ],
            helpText: 'AI analysis is required for accurate plant health diagnosis. Rule-based analysis has been removed to ensure accuracy.'
          },
          alternatives: {
            manualAnalysis: true,
            expertConsultation: true,
            setupRequired: true
          }
        }, { status: 503 }); // Service Unavailable

        return addSecurityHeaders(errorResponse);
      }

      // Other errors during AI analysis
      log.error('analyze.ai_failed', { error: error instanceof Error ? error.message : 'Unknown error' });
      throw error; // Re-throw to be handled by outer catch block
    }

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

    // Add enhanced security headers to response
    addSecurityHeaders(response);

    // Add rate limiting headers
    response.headers.set('X-RateLimit-Limit', MAX_REQUESTS_PER_WINDOW.toString());
    response.headers.set('X-RateLimit-Remaining', (rateLimitCheck.remaining || 0).toString());
    response.headers.set('X-Analysis-Version', '4.0.0-Enhanced-Comprehensive');
    response.headers.set('X-Cache', 'MISS');

    // Populate the analyze result cache so a repeat upload of the same image
    // (e.g. accidental double-tap, network retry) hits the cache instantly.
    try {
      // Some lightweight test/adapter responses do not implement clone().
      // Production NextResponse does; skip cache population for those
      // adapters while preserving the primary response path.
      if (typeof response.clone === 'function') {
        const cachePayload = await response.clone().json();
        analyzeCache.set(cacheKey, cachePayload);
      }
    } catch (cacheWriteError) {
      log.warn('analyze.cache_write_failed', { error: String(cacheWriteError) });
    }

    log.info('analyze.success', {
      provider: usedProvider,
      processingTimeMs: processingTime,
      visionUsed: !!imageBase64ForAI,
    });

    return response;

  } catch (error) {
    log.error('analyze.failed', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });

    // Enhanced error classification and response
    let statusCode = 500;
    let errorMessage = 'Failed to analyze plant data';
    let errorType = 'internal_error';
    let userFriendlyMessage = 'We encountered an error while analyzing your plant. Please try again.';

    if (error instanceof Error) {
      // Specific error handling with user-friendly messages
      if (error.message.includes('timeout') || error.message.includes('TIMEOUT')) {
        statusCode = 504;
        errorMessage = 'Analysis service timeout';
        errorType = 'timeout_error';
        userFriendlyMessage = 'The analysis took too long to complete. Please try again with a smaller image or simpler description.';
      } else if (error.message.includes('LM Studio') || error.message.includes('Open Router') || error.message.includes('AI provider')) {
        statusCode = 503;
        errorMessage = 'AI analysis services unavailable';
        errorType = 'service_unavailable';
        userFriendlyMessage = 'AI analysis services are currently experiencing issues. Please try again in a few minutes or use our expert rule-based analysis.';
      } else if (error.message.includes('validation') || error.message.includes('Invalid request')) {
        statusCode = 400;
        errorMessage = 'Invalid request format';
        errorType = 'validation_error';
        userFriendlyMessage = 'Please check your input data and try again. Make sure all required fields are filled correctly.';
      } else if (error.message.includes('rate limit') || error.message.includes('429')) {
        statusCode = 429;
        errorMessage = 'Rate limit exceeded';
        errorType = 'rate_limit_error';
        userFriendlyMessage = 'You\'ve made too many requests. Please wait a few minutes before trying again.';
      } else if (error.message.includes('image') || error.message.includes('file size')) {
        statusCode = 413;
        errorMessage = 'Image processing error';
        errorType = 'image_error';
        userFriendlyMessage = 'There was an issue processing your image. Please try a smaller image or check the file format.';
      } else if (error.message.includes('network') || error.message.includes('connection')) {
        statusCode = 503;
        errorMessage = 'Network connectivity issue';
        errorType = 'network_error';
        userFriendlyMessage = 'We\'re having trouble connecting to our analysis services. Please check your connection and try again.';
      }
    }

    // Create enhanced error response with debugging information
    const errorResponse = NextResponse.json({
      success: false,
      error: {
        type: errorType,
        message: errorMessage,
        userMessage: userFriendlyMessage,
        details: process.env.NODE_ENV === 'development' ? error?.message : undefined,
        timestamp: new Date().toISOString(),
        requestId: crypto.randomUUID().substring(0, 8)
      },
      alternatives: {
        textOnlyAnalysis: false,
        retryRecommendations: [
          'Check your internet connection',
          'Verify AI provider is configured in Settings',
          'Try a smaller image file',
          'Simplify your symptom description',
          'Wait a few minutes and try again'
        ],
        setupRequired: true
      },
      support: {
        helpText: 'If this problem persists, please contact support with the error details above.',
        canRetry: ['validation_error', 'timeout_error', 'network_error'].includes(errorType)
      }
    }, { status: statusCode });

    // Add security headers to error response as well
    return addSecurityHeaders(errorResponse);
  }
}
