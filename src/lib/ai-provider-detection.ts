/**
 * AI Provider Detection and Management
 *
 * Provider priority is local-first. Provider checks are deliberately isolated
 * so a slow or broken provider cannot make the whole chat path unusable.
 */

import { checkOpenClaw, executeWithOpenClaw } from './ai-provider-openclaw';
import { checkOpenRouter, executeWithOpenRouter } from './ai-provider-openrouter';
import { executeWithLMStudio, checkLMStudio, getLMStudioApiKey } from './ai-provider-lmstudio';
import { checkMiniMax, executeWithMiniMax } from './ai-provider-minimax';
import { checkHermes, executeWithHermes } from './ai-provider-hermes';
import {
  checkCustom,
  executeWithCustom,
  getCustomConfigSync,
  getPersistedCustomSettings,
  isCustomActiveProvider,
} from './ai-provider-custom';
import { getLogger } from './logger';

const log = getLogger().child({ tag: '[DETECTION]' });

export interface ProviderDetectionResult {
  isAvailable: boolean;
  available?: boolean;
  provider: string;
  reason: string;
  config?: Record<string, any>;
  models?: string[];
  recommendations?: string[];
  error?: string;
}

export interface AIExecutionOptions {
  model?: string;
  baseUrl?: string;
  image?: string;
  requireVision?: boolean;
  temperature?: number;
  primaryProvider?: string;
  timeout?: number;
  maxRetries?: number;
  /**
   * Restrict execution to LM Studio only. Plant image analysis sets this:
   * a vision request must run on the pinned LM Studio path or fail with an
   * explicit AI-unavailable error — it must never degrade to an agent or
   * cloud provider because detection flapped or the pinned path hiccuped.
   */
  lmStudioOnly?: boolean;
}

// Backwards-compatible names used by the MiniMax adapter and older callers.
// Keep one canonical shape while preventing a stale type alias from breaking
// the local-provider compilation path.
export interface AIProviderResult {
  available: boolean;
  isAvailable?: boolean;
  provider?: string;
  reason: string;
  config?: Record<string, any>;
  models?: string[];
  recommendations?: string[];
  error?: string;
}
export type AIExecuteOptions = AIExecutionOptions & {
  imageBase64?: string;
  plantInfo?: Record<string, unknown>;
};

// Re-export provider checkers so consumers (tests, /api/providers) can import them from this module
export { checkLMStudio } from './ai-provider-lmstudio';
export { checkOpenRouter } from './ai-provider-openrouter';
export { checkMiniMax } from './ai-provider-minimax';
export { checkCustom } from './ai-provider-custom';
export { checkOpenClaw } from './ai-provider-openclaw';

export const isServerless = process.env.NETLIFY || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME;
export const isDevelopment = process.env.NODE_ENV === 'development';

export class AIProviderUnavailableError extends Error {
  public readonly recommendations: string[];
  public readonly availableProviders: string[];
  public readonly setupRequired: boolean;
  public readonly attemptedProviders?: string[];

  constructor(message: string, details: {
    recommendations: string[];
    availableProviders: string[];
    setupRequired: boolean;
    attemptedProviders?: string[];
  }) {
    super(message);
    this.name = 'AIProviderUnavailableError';
    this.recommendations = details.recommendations;
    this.availableProviders = details.availableProviders;
    this.setupRequired = details.setupRequired;
    this.attemptedProviders = details.attemptedProviders;
  }
}

function normalizeProviderName(provider?: string): string | undefined {
  if (!provider) return undefined;
  const normalized = provider.trim().toLowerCase();
  if (normalized === 'lm-studio' || normalized === 'lm_studio') return 'lmstudio';
  if (normalized === 'open-router' || normalized === 'open_router') return 'openrouter';
  return normalized;
}

/**
 * Local-only lock (deployment safety).
 *
 * CannaAI is deployed local-first: plant photos and grow data must not be
 * sent to third-party cloud AI APIs unless the operator explicitly opts in
 * with CANNAAI_ALLOW_CLOUD_AI=true. While the lock is on (the default),
 * cloud providers are pruned from provider detection and from the
 * execution fallback chain entirely — they are not probed, not listed as
 * primary/fallback, and cannot be promoted back in by a caller-supplied
 * primaryProvider. Before this lock, simply configuring a cloud API key
 * (for an unrelated experiment, say) silently armed cloud fallback for
 * every plant image LM Studio failed to answer.
 *
 * "Local" means the operator's own self-hosted endpoints:
 * - lmstudio — LM Studio on the operator's machine (loopback/tailnet).
 * - openclaw — the operator's OpenClaw gateway (local process, ACP).
 * - hermes   — the operator's Hermes agent server (defaults to
 *   http://127.0.0.1:8642; HERMES_API_URL is the operator's own choice of
 *   where their agent runs, not a third-party API).
 * "Cloud" means third-party hosted APIs: minimax (api.minimax.io)
 * and openrouter (openrouter.ai).
 *
 * The custom provider is the operator's own configured endpoint
 * (baseUrl chosen in Settings, often a local/self-hosted server), so it
 * is NOT in the cloud set. But it is gated on explicit selection
 * (pass 3): it participates — as primary — only when the persisted
 * active provider is `custom` and it is configured, or when a caller
 * explicitly requests `primaryProvider: 'custom'` for one call. When
 * it is not selected it appears in neither the detection chain nor
 * the execution fallback order at all; with any other provider
 * active, a failing local call must never send prompts/images to a
 * configured-but-unselected custom base URL.
 */
export const CLOUD_AI_PROVIDERS: ReadonlySet<string> = new Set([
  'minimax',
  'openrouter',
]);

export function isCloudAIAllowed(): boolean {
  // Read at call time, not module load, so the operator (and tests) can
  // toggle the lock without restarting the process.
  return process.env.CANNAAI_ALLOW_CLOUD_AI === 'true';
}

export function isCloudProvider(provider?: string): boolean {
  const normalized = normalizeProviderName(provider);
  return normalized !== undefined && CLOUD_AI_PROVIDERS.has(normalized);
}

export function isLocalProvider(provider?: string): boolean {
  return !isCloudProvider(provider);
}

/**
 * Promise timeout helper.
 *
 * AbortSignal.timeout(ms) returns an AbortSignal object immediately; it is not
 * a promise that settles after `ms`. Passing that object directly to
 * Promise.race therefore makes the race resolve immediately. Keep timeout
 * behavior explicit here instead.
 */
async function withTimeout<T>(promise: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${name} provider check timed out after ${ms}ms`)),
        ms,
      );
      timer.unref?.();
    });

    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getPromptFromMessages(messages: any[]): string {
  if (!Array.isArray(messages)) return String(messages || '');
  return messages
    .map((message: any) => {
      if (typeof message?.content === 'string') return message.content;
      if (Array.isArray(message?.content)) {
        return message.content
          .filter((part: any) => part?.type === 'text' && typeof part?.text === 'string')
          .map((part: any) => part.text)
          .join('\n');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function providerRecommendations(provider: string, isAvailable: boolean): string[] {
  if (isAvailable) return [];
  switch (provider) {
    case 'lmstudio':
      return ['Start LM Studio, enable its local server, and make sure at least one chat model is downloaded or loaded'];
    case 'openclaw':
      return ['Start or reconnect the OpenClaw gateway'];
    case 'openrouter':
      return ['Configure OPENROUTER_API_KEY if OpenRouter should be used'];
    case 'minimax':
      return ['Configure MINIMAX_API_KEY if MiniMax should be used'];
    case 'hermes':
      return ['Start Hermes API server with `hermes gateway` or configure the legacy Hermes proxy'];
    case 'custom':
      return ['Set the custom endpoint base URL in Settings → AI Configuration'];
    default:
      return [];
  }
}

// Check all available providers.
export async function detectAvailableProviders(options: { lmStudioBaseUrl?: string; lmStudioApiKey?: string; fastLocal?: boolean; localOnly?: boolean } = {}) {
  const runCheck = async <T>(promise: Promise<T>, ms: number, name: string) => {
    try {
      const result = await withTimeout(promise, ms, name);
      // Providers in this repository historically used both keys. Normalize
      // them at this boundary instead of making every caller special-case it.
      const isAvailable = typeof result === 'boolean'
        ? result
        : Boolean((result as any)?.isAvailable ?? (result as any)?.available);
      log.debug('detection.provider_check_resolved', { provider: name, isAvailable });
      return { r: result, isAvailable };
    } catch (error: any) {
      log.debug('detection.provider_check_failed', { provider: name, error: error instanceof Error ? error.message : String(error) });
      return { r: false as any, isAvailable: false };
    }
  };

  if (options.fastLocal) {
    // A persisted `custom` selection outranks the local-first shortcut:
    // when the owner set the custom endpoint active and it is
    // configured, it is the primary before any local probe runs. When
    // it is not selected (or not configured) this is exactly a no-op.
    const persistedCustom = await getPersistedCustomSettings();
    if (isCustomActiveProvider(persistedCustom.activeProvider) && persistedCustom.baseUrl) {
      const primary = {
        provider: 'custom',
        isAvailable: true,
        reason: 'Custom endpoint is the selected active provider',
        recommendations: [],
        data: {
          isAvailable: true,
          provider: 'custom',
          reason: 'Custom endpoint configured',
          config: {
            baseUrl: persistedCustom.baseUrl,
            apiKey: persistedCustom.apiKey,
            model: persistedCustom.model,
          },
        },
      };
      return {
        primary,
        fallback: [],
        all: [primary],
        recommendations: [],
      };
    }

    const local = await runCheck(
      checkLMStudio(true, options.lmStudioBaseUrl, options.lmStudioApiKey),
      // The catalog probe walks up to two endpoints x two paths with its
      // own per-request timeouts; a 3s outer race lost to that sequence
      // whenever LM Studio was busy or the tunnel was slow, which made a
      // healthy server flap to "unavailable" in live logs. Give the probe
      // room to finish.
      10000,
      'lmstudio',
    );
    if (local.isAvailable) {
      const primary = {
        provider: 'lmstudio',
        isAvailable: true,
        reason: (local.r as any)?.reason || 'LM Studio is running',
        recommendations: [],
        models: (local.r as any)?.models || [],
        data: local.r,
      };
      // Local-first callers can begin inference immediately. They do not
      // need to wait for unrelated agent/cloud health probes; a later retry
      // still uses the complete fallback detection path if local AI fails.
      return {
        primary,
        fallback: [],
        all: [primary],
        recommendations: [],
      };
    }
    if (options.localOnly) {
      const localEntry = {
        provider: 'lmstudio',
        isAvailable: false,
        reason: (local.r as any)?.reason || 'LM Studio is not reachable',
        recommendations: providerRecommendations('lmstudio', false),
        data: local.r,
      };
      return {
        primary: {
          provider: 'fallback',
          isAvailable: false,
          reason: 'no local provider available',
          recommendations: localEntry.recommendations,
          data: false,
        },
        fallback: [],
        all: [localEntry],
        recommendations: localEntry.recommendations,
      };
    }
  }

  // Local-only lock: while it is on, cloud providers are not even probed —
  // a health check would still send request metadata to a third-party API.
  const cloudAllowed = isCloudAIAllowed();
  const cloudDisabled = { r: false as any, isAvailable: false };

  // Custom selection gate (pass 3): unselected custom must not appear
  // in the detection chain at all. The persisted read is cached, so
  // this costs nothing beyond the probe checkCustom already performs.
  const persistedCustom = await getPersistedCustomSettings();
  const customSelected = isCustomActiveProvider(persistedCustom.activeProvider);

  // Run local / inexpensive probes together. These timeouts are outer safety
  // rails; provider implementations may also abort their own fetch calls.
  const [lmstudio, openclaw, hermes, custom, openrouter, minimax] = await Promise.all([
    runCheck(checkLMStudio(false, options.lmStudioBaseUrl, options.lmStudioApiKey), 10000, 'lmstudio'),
    // OpenClaw's ACP/gateway status check includes a local RPC handshake and
    // can legitimately take longer than an HTTP health probe.
    runCheck(checkOpenClaw(), 20000, 'openclaw'),
    runCheck(checkHermes(), 10000, 'hermes'),
    // Custom availability is configuration-only (baseUrl set in the
    // persisted settings), so this probe is a bounded settings read.
    // It only runs when custom is the selected provider; otherwise
    // custom is not even probed (pass 3 gate).
    customSelected ? runCheck(checkCustom(), 10000, 'custom') : Promise.resolve(cloudDisabled),
    cloudAllowed ? runCheck(checkOpenRouter(), 20000, 'openrouter') : Promise.resolve(cloudDisabled),
    cloudAllowed ? runCheck(checkMiniMax(), 20000, 'minimax') : Promise.resolve(cloudDisabled),
  ]);

  const results = [
    {
      provider: 'lmstudio',
      isAvailable: lmstudio.isAvailable,
      reason: lmstudio.isAvailable ? (lmstudio.r as any)?.reason || 'connected' : (lmstudio.r as any)?.reason || 'not reachable',
      recommendations: providerRecommendations('lmstudio', lmstudio.isAvailable),
      data: lmstudio.r,
    },
    {
      provider: 'openclaw',
      isAvailable: openclaw.isAvailable,
      reason: openclaw.isAvailable ? (openclaw.r as any)?.reason || 'connected' : (openclaw.r as any)?.reason || 'not reachable',
      recommendations: providerRecommendations('openclaw', openclaw.isAvailable),
      data: openclaw.r,
    },
    {
      provider: 'hermes',
      isAvailable: hermes.isAvailable,
      reason: hermes.isAvailable ? (hermes.r as any)?.reason || 'connected' : (hermes.r as any)?.reason || 'not reachable',
      recommendations: providerRecommendations('hermes', hermes.isAvailable),
      data: hermes.r,
    },
    {
      provider: 'custom',
      isAvailable: custom.isAvailable,
      reason: custom.isAvailable ? (custom.r as any)?.reason || 'configured' : (custom.r as any)?.reason || 'not configured',
      recommendations: providerRecommendations('custom', custom.isAvailable),
      data: custom.r,
    },
    {
      provider: 'openrouter',
      isAvailable: openrouter.isAvailable,
      reason: openrouter.isAvailable ? (openrouter.r as any)?.reason || 'connected' : (openrouter.r as any)?.reason || 'not reachable',
      recommendations: providerRecommendations('openrouter', openrouter.isAvailable),
      data: openrouter.r,
    },
    {
      provider: 'minimax',
      isAvailable: minimax.isAvailable,
      reason: minimax.isAvailable ? (minimax.r as any)?.reason || 'connected' : (minimax.r as any)?.reason || 'not configured',
      recommendations: providerRecommendations('minimax', minimax.isAvailable),
      data: minimax.r,
    },
  ];

  // Custom selection gate (pass 3): when custom is not the selected
  // provider it is removed from the reported chain entirely — not a
  // primary, not a fallback, not a status entry. When the owner set
  // the custom endpoint as the active provider and it is configured,
  // it stays and is promoted to primary ahead of the local-first
  // order. (An explicitly requested `primaryProvider: 'custom'` is an
  // execution-path concern; detection has no such option.)
  const gatedResults = customSelected
    ? results
    : results.filter(result => result.provider !== 'custom');
  if (customSelected) {
    const customIndex = gatedResults.findIndex(result => result.provider === 'custom');
    if (customIndex > 0 && gatedResults[customIndex].isAvailable) {
      const [preferred] = gatedResults.splice(customIndex, 1);
      gatedResults.unshift(preferred);
    }
  }

  // Local-only lock: prune cloud providers from the reported set entirely,
  // so no status surface or fallback list can offer them while locked.
  const effectiveResults = cloudAllowed
    ? gatedResults
    : gatedResults.filter(result => isLocalProvider(result.provider));
  if (!cloudAllowed) {
    log.info('detection.cloud_providers_pruned', { reason: 'local_only_lock' });
  }

  const available = effectiveResults.filter(result => result.isAvailable);
  const unavailableRecommendations = effectiveResults.flatMap(result => result.recommendations);
  const primary = available[0] || {
    provider: 'fallback',
    isAvailable: false,
    reason: 'no providers available',
    recommendations: unavailableRecommendations.length > 0
      ? unavailableRecommendations
      : ['Configure an AI provider in Settings → AI Configuration'],
    data: false,
  };

  log.info('detection.available_providers', { providers: available.map(item => item.provider).join(', ') || 'none' });
  log.info('detection.primary_provider', { provider: primary.provider, isAvailable: primary.isAvailable });

  return {
    primary,
    // Keep all non-primary providers here, not only the available ones. The
    // chat/status APIs use this collection for both available and unavailable
    // diagnostics.
    fallback: effectiveResults.filter(result => result.provider !== primary.provider),
    all: effectiveResults,
    recommendations: primary.isAvailable
      ? []
      : primary.recommendations,
  };
}

/**
 * Drop-in replacement for the old unified-ai `refreshProviderHealth()`.
 * Returns one entry per detected provider in the legacy shape
 * `{ name, health: { status }, capabilities }` so migrated routes keep working
 * without the old provider registry.
 */
export async function refreshProviderHealth(): Promise<Array<{
  name: string;
  health: { status: 'healthy' | 'unhealthy'; lastError: string | null };
  capabilities: { text: boolean; vision: boolean; functionCalling: boolean };
  reason: string;
}>> {
  const detected = await detectAvailableProviders();
  const { looksLikeVisionModel, getVisionModels } = await import('./ai-provider-lmstudio');
  // Metadata-backed LM Studio vision check: the native catalog reports
  // capabilities.vision per model, so a text-only model whose name
  // matches a vision heuristic (e.g. minicpm5-2b) cannot false-positive.
  let lmStudioVision: boolean | null = null;
  try {
    lmStudioVision = (await getVisionModels()).length > 0;
  } catch {
    lmStudioVision = null;
  }
  return (detected?.all || [])
    .filter((r: any) => r.provider && r.provider !== 'fallback')
    .map((r: any) => {
      // Vision is reported honestly: LM Studio depends on the loaded model.
      const models: string[] = Array.isArray(r.models) ? r.models : [];
      const vision =
        r.provider === 'lmstudio'
          ? (lmStudioVision ?? models.some(looksLikeVisionModel))
          : r.provider === 'openclaw' || r.provider === 'hermes';
      return {
        name: r.provider,
        health: {
          status: (r.isAvailable ? 'healthy' : 'unhealthy') as 'healthy' | 'unhealthy',
          lastError: r.isAvailable ? null : (r.reason || 'unavailable'),
        },
        capabilities: {
          text: true,
          vision,
          functionCalling: r.provider === 'openclaw' || r.provider === 'hermes',
        },
        reason: r.reason || (r.isAvailable ? 'connected' : 'unavailable'),
      };
    });
}

// Get provider config.
export function getProviderConfig(provider: string) {
  switch (normalizeProviderName(provider)) {
    case 'lmstudio': {
      const rawUrl = process.env.LM_STUDIO_BASE_URL || process.env.LM_STUDIO_URL || 'http://localhost:1234';
      const url = rawUrl
        .replace(/\/(?:api\/)?v1\/?$/i, '')
        .replace(/\/api\/?$/i, '')
        .replace(/\/$/, '');
      return {
        // Keep both names because older API routes consume `url`, while the
        // newer provider manager consumes `baseUrl`.
        url,
        baseUrl: url,
        // LM Studio stores its local server token in ~/.lmstudio when
        // authentication is enabled. Reuse the adapter's resolver so routes
        // using the provider manager behave exactly like direct local calls.
        apiKey: getLMStudioApiKey(),
        model: process.env.LM_STUDIO_MODEL || process.env.LM_STUDIO_TEXT_MODEL || '',
        timeout: parseInt(process.env.LM_STUDIO_TIMEOUT || '300000', 10),
      };
    }
    case 'openclaw':
      return {
        baseUrl: 'openclaw://gateway/acp',
        transport: 'acp',
        managedAuth: true,
      };
    case 'openrouter':
      return {
        baseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
        apiKey: process.env.OPENROUTER_API_KEY || '',
        model: process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.1-8b-instruct:free',
        timeout: parseInt(process.env.OPENROUTER_TIMEOUT || '60000', 10),
      };
    case 'minimax':
      return {
        baseUrl: process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1',
        apiKey: process.env.MINIMAX_API_KEY || '',
        model: process.env.MINIMAX_MODEL || 'MiniMax-M3',
      };
    case 'custom': {
      // Sync getter over the adapter's last-known persisted config (the
      // async persisted read populates it; env CUSTOM_* is the fallback
      // before that, mirroring the env-based cases above).
      const custom = getCustomConfigSync();
      return {
        url: custom.baseUrl,
        baseUrl: custom.baseUrl,
        apiKey: custom.apiKey,
        model: custom.model,
        timeout: custom.timeout,
      };
    }
    case 'fallback':
      return {
        type: 'setup-required',
        setupRequired: true,
      };
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

// Execute AI with fallback chain (LOCAL FIRST).
//
// The function accepts both the current `(messages, options)` shape and the
// older `(prompt, image, options)` shape still used by a few legacy callers.
export async function executeAIWithFallback(
  messagesOrPrompt: any[] | string,
  imageOrOptions: string | AIExecutionOptions = {},
  legacyOptions: AIExecutionOptions = {},
) {
  const messages = typeof messagesOrPrompt === 'string'
    ? [{ role: 'user' as const, content: messagesOrPrompt }]
    : messagesOrPrompt;
  const options: AIExecutionOptions = typeof imageOrOptions === 'string'
    ? { ...legacyOptions, image: imageOrOptions }
    : { ...imageOrOptions, ...legacyOptions };

  const prompt = getPromptFromMessages(messages);
  const providerChain = [
    {
      name: 'lmstudio',
      fn: () => executeWithLMStudio(messages, {
        ...options,
        useVision: options.requireVision ?? Boolean(options.image),
        returnMetadata: true,
      }),
    },
    {
      name: 'openclaw',
      fn: () => executeWithOpenClaw(messages, options),
    },
    {
      name: 'hermes',
      fn: () => executeWithHermes(messages, options),
    },
    {
      name: 'custom',
      fn: () => executeWithCustom(messages, {
        ...options,
        imageBase64: options.image,
      }),
    },
    {
      name: 'minimax',
      fn: () => executeWithMiniMax(messages, {
        ...options,
        // MiniMax retains the legacy `imageBase64` option name while the
        // shared provider chain uses `image`. Preserve the image during
        // fallback instead of silently sending a text-only request.
        imageBase64: options.image,
      }),
    },
    {
      name: 'openrouter',
      fn: () => executeWithOpenRouter({
        prompt,
        image: options.image,
        model: options.model,
        requireVision: Boolean(options.image),
      }),
    },
  ];

  // Local-only lock (default on): cloud providers are pruned from the
  // fallback chain entirely unless the operator set
  // CANNAAI_ALLOW_CLOUD_AI=true. Filtering runs before primary promotion,
  // so a caller-supplied primaryProvider cannot resurrect a pruned cloud
  // provider.
  const providers = isCloudAIAllowed()
    ? providerChain
    : providerChain.filter(provider => isLocalProvider(provider.name));

  // Custom selection gate (pass 3): an unselected custom endpoint
  // must never receive traffic — not as a fallback behind a failing
  // local provider, and not via the local-only filter (custom is not
  // a cloud provider, so that filter kept it). Custom participates
  // only when explicitly selected for this call: either this request
  // asks for `primaryProvider: 'custom'`, or the persisted active
  // provider is `custom` and the endpoint is configured. The pinned
  // LM Studio path and the local-only lock still win over both.
  const requestedPrimaryForGate = options.lmStudioOnly
    ? undefined
    : normalizeProviderName(options.primaryProvider);
  const customExplicitlyRequested = requestedPrimaryForGate === 'custom';
  let customPersistedSelected = false;
  if (!options.lmStudioOnly && !customExplicitlyRequested) {
    const persistedCustom = await getPersistedCustomSettings();
    customPersistedSelected = isCustomActiveProvider(persistedCustom.activeProvider)
      && Boolean(persistedCustom.baseUrl);
  }
  if (!customExplicitlyRequested && !customPersistedSelected) {
    const kept = providers.filter(provider => provider.name !== 'custom');
    providers.length = 0;
    providers.push(...kept);
  }

  // Pinned-vision policy: callers analysing a plant image can require the
  // LM Studio path only. Filtering runs before primary promotion, so a
  // caller-supplied primaryProvider cannot reroute the image elsewhere.
  if (options.lmStudioOnly) {
    const lmStudioOnly = providers.filter(provider => provider.name === 'lmstudio');
    providers.length = 0;
    providers.push(...lmStudioOnly);
  }

  const requestedPrimary = options.lmStudioOnly
    ? undefined
    : normalizeProviderName(options.primaryProvider);
  if (requestedPrimary) {
    const index = providers.findIndex(provider => provider.name === requestedPrimary);
    if (index > 0) {
      const [preferred] = providers.splice(index, 1);
      providers.unshift(preferred);
    }
  } else if (!options.lmStudioOnly && customPersistedSelected) {
    // Persisted selection honoring (custom only): when the owner set
    // the custom endpoint active (and configured), it is the first
    // provider the chain tries. An explicit primaryProvider above
    // still wins; for every other persisted selection the chain order
    // is unchanged and custom has already been gated out above.
    const index = providers.findIndex(provider => provider.name === 'custom');
    if (index > 0) {
      const [preferred] = providers.splice(index, 1);
      providers.unshift(preferred);
    }
  }

  const attempted: string[] = [];

  for (const provider of providers) {
    const startedAt = Date.now();
    try {
      log.debug('detection.provider_attempt', { provider: provider.name });
      const rawResult: any = options.timeout && options.timeout > 0
        ? await withTimeout(provider.fn(), options.timeout, provider.name)
        : await provider.fn();
      const content = typeof rawResult === 'string'
        ? rawResult
        : rawResult?.result ?? rawResult?.content ?? rawResult?.response;
      const hasContent = typeof content === 'string'
        ? content.trim().length > 0
        : Boolean(content && typeof content === 'object' && Object.keys(content).length > 0);

      if (rawResult?.success === false || !hasContent) {
        throw new Error(rawResult?.error || `${provider.name} returned an empty response`);
      }

      log.debug('detection.provider_succeeded', { provider: provider.name });

      if (typeof rawResult === 'string') {
        return {
          success: true,
          provider: provider.name,
          result: rawResult,
          content: rawResult,
          ...(provider.name === 'lmstudio' && options.model
            ? { model: options.model }
            : {}),
          processingTime: Math.max(1, Date.now() - startedAt),
        };
      }

      return {
        ...rawResult,
        success: rawResult?.success !== false,
        provider: rawResult?.provider || provider.name,
        result: content,
        content: rawResult?.content ?? content,
        processingTime: rawResult?.processingTime ?? Math.max(1, Date.now() - startedAt),
      };
    } catch (error: any) {
      log.info('detection.provider_failed', { provider: provider.name, error: error instanceof Error ? error.message : String(error) });
      attempted.push(provider.name);
    }
  }

  if (options.lmStudioOnly) {
    throw new AIProviderUnavailableError(
      'Pinned LM Studio vision path is unavailable; no other provider was tried for this image request',
      {
        recommendations: [
          'Check LM Studio is running locally and the pinned vision model is available',
          'Check the LM Studio connection (tunnel/endpoint) and try again',
        ],
        availableProviders: [],
        setupRequired: true,
        attemptedProviders: attempted,
      },
    );
  }

  throw new AIProviderUnavailableError('All AI providers failed', {
    recommendations: [
      'Check LM Studio is running locally',
      'Verify API keys are configured',
      'Check network connectivity',
    ],
    availableProviders: [],
    setupRequired: true,
    attemptedProviders: attempted,
  });
}

// Simplified wrapper for chat API calls that passes a string prompt.
export async function executeChatWithFallback(
  prompt: string,
  options: AIExecutionOptions = {},
) {
  const messages = [{ role: 'user' as const, content: prompt }];
  const result = await executeAIWithFallback(messages, options);
  return {
    result: result?.result || result?.content || '',
    provider: result?.provider || 'unknown',
    processingTime: result?.processingTime || 0,
    fallbackReason: result?.fallbackReason || '',
    ...result,
  };
}
