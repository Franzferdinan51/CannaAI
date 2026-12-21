import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import crypto from 'crypto';

/**
 * Request-shaping helpers for the /api/analyze route: the request
 * validation schema, the per-client rate limiter, the security-header
 * wrapper, the bounded database-write timeout, and small input/file
 * helpers. Extracted from the route (wave 67) so the route file holds
 * the analysis pipeline itself; behavior is unchanged.
 */
// Environment detection
export const isStaticExport = process.env.BUILD_MODE === 'static';

// Enhanced security configuration
export const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
export const MAX_REQUESTS_PER_WINDOW = 20;
export const ANALYSIS_DATABASE_TIMEOUT_MS = 2000;
const requestTracker = new Map<string, { count: number; resetTime: number }>();
export async function withAnalysisDatabaseTimeout<T>(operation: Promise<T>): Promise<T> {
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
export const AnalysisRequestSchema = z.object({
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
export function addSecurityHeaders(response: NextResponse) {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-XSS-Protection', '1; mode=block');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  return response;
}

// Rate limiting middleware
export function checkRateLimit(request: NextRequest): { allowed: boolean; resetTime?: number; remaining?: number } {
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
export function sanitizeInput(input: string): string {
  return input
    .replace(/[<>]/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+=/gi, '')
    .trim();
}

// File size formatting helper
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}
