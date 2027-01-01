/**
 * Analyze-route request parsing (extracted from src/app/api/analyze/route.ts,
 * wave 77): reads the JSON body, normalizes the documented `image` alias and
 * raw-base64 image fields, validates against AnalysisRequestSchema, and
 * builds the 400 validation-error response (with its field-specific error
 * messages) when validation fails. Returns the parsed body on success, or
 * the NextResponse to send on failure (the route checks instanceof).
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only the base64 normalizer, the route helpers (schema +
 * security headers), next/server, and the Logger type.
 */
import { NextRequest, NextResponse } from 'next/server';
import { normalizeBase64ImageData } from '@/lib/base64';
import { AnalysisRequestSchema, addSecurityHeaders } from '@/lib/analyze-route-helpers';
import type { Logger } from '@/lib/logger';
import type { z } from 'zod';

export type AnalyzeRequestBody = z.infer<typeof AnalysisRequestSchema>;

export async function parseAnalyzeRequest(request: NextRequest, log: Logger): Promise<AnalyzeRequestBody | NextResponse> {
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
    return body as AnalyzeRequestBody;
}
