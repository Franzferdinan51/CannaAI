/**
 * Analyze-route GET handler (extracted from src/app/api/analyze/route.ts,
 * wave 77): the service-status response for GET /api/analyze — the static-
 * export compatibility message, or the server-mode feature list. Behavior
 * is unchanged. One-directional dependency: the analyze route imports this
 * helper; this module imports only next/server and the route helpers
 * (isStaticExport).
 */
import { NextResponse } from 'next/server';
import { isStaticExport } from '@/lib/analyze-route-helpers';

export async function handleAnalyzeGet(): Promise<NextResponse> {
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
