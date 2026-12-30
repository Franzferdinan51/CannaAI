/**
 * Analyze-route error response (extracted from src/app/api/analyze/route.ts,
 * wave 75): classification of a failed analyze request into an HTTP status
 * plus a user-friendly message, and construction of the error response
 * (security headers applied here, as the route's catch block did).
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only NextResponse, node crypto, and the route helpers'
 * security-header function.
 */
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { addSecurityHeaders } from '@/lib/analyze-route-helpers';

export function buildAnalyzeErrorResponse(error: any) {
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
