/**
 * Analyze-route provider routing (extracted from src/app/api/analyze/route.ts,
 * wave 75): provider detection plus the primary-provider decision for one
 * analyze request — including the rule that an image request is pinned to
 * the LM Studio vision path (or the explicitly configured image provider)
 * and never silently rerouted by a flapping detection probe.
 * One-directional dependency: the analyze route imports this helper; this
 * module imports only the provider-detection entry point and the Logger type.
 */
import { detectAvailableProviders } from '@/lib/ai-provider-detection';
import type { Logger } from '@/lib/logger';

export interface AnalyzeProviderRouting {
  providerDetection: Awaited<ReturnType<typeof detectAvailableProviders>>;
  primaryProvider: { isAvailable: boolean; provider: string; reason: string };
}

export async function resolveAnalyzeProviderRouting(options: {
  baseUrl?: string;
  apiKey?: string;
  hasImage: boolean;
  log: Logger;
}): Promise<AnalyzeProviderRouting> {
  const effectiveBaseUrl = options.baseUrl;
  const effectiveApiKey = options.apiKey;
  const imageBase64ForAI = options.hasImage;
  const log = options.log;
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
  return { providerDetection, primaryProvider };
}
