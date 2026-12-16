/**
 * LM Studio AI Provider - Dynamic Model Selection
 * Auto-detects available models and allows runtime selection.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getLogger } from './logger';
import { getPersistedJobModels } from './job-models';

const log = getLogger().child({ tag: '[LMSTUDIO]' });

function isServerlessEnv(): boolean {
  return Boolean(process.env.NETLIFY || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function normalizeBaseUrl(value?: string): string {
  return (value || 'http://localhost:1234')
    .trim()
    .replace(/\/(?:api\/)?v1\/?$/i, '')
    .replace(/\/api\/?$/i, '')
    .replace(/\/$/, '');
}

function getLMStudioBaseUrl(value?: string): string {
  return normalizeBaseUrl(value || process.env.LM_STUDIO_BASE_URL || process.env.LM_STUDIO_URL);
}

export function getLMStudioEndpointCandidates(configuredBaseUrl?: string): string[] {
  if (configuredBaseUrl?.trim()) return [getLMStudioBaseUrl(configuredBaseUrl)];
  return Array.from(new Set([
    getLMStudioBaseUrl(),
    'http://127.0.0.1:1234',
    'http://localhost:1234',
  ].map(normalizeBaseUrl)));
}

function createTimeoutSignal(timeoutMs: number): AbortSignal {
  const timeout = (AbortSignal as typeof AbortSignal & {
    timeout?: (milliseconds: number) => AbortSignal;
  }).timeout;
  if (typeof timeout === 'function') return timeout(timeoutMs);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return controller.signal;
}

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<Response>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`LM Studio request timed out after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([fetch(input, init), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getLMStudioApiKey(): string {
  if (process.env.LM_STUDIO_API_KEY) return process.env.LM_STUDIO_API_KEY;
  if (process.env.LM_API_TOKEN) return process.env.LM_API_TOKEN;

  try {
    const tokenPath = path.join(process.env.HOME || '', '.lmstudio', 'secrets', 'lm_api_token');
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    if (token) return token;
  } catch {
    // LM Studio authentication is optional on older/local server versions.
  }

  try {
    const configPath = path.join(process.env.HOME || '', '.lmstudio', 'mcp.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const findToken = (value: unknown): string | undefined => {
      if (!value || typeof value !== 'object') return undefined;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findToken(item);
          if (found) return found;
        }
        return undefined;
      }

      const record = value as Record<string, unknown>;
      if (typeof record.LM_API_TOKEN === 'string' && record.LM_API_TOKEN.trim()) {
        return record.LM_API_TOKEN.trim();
      }
      for (const child of Object.values(record)) {
        const found = findToken(child);
        if (found) return found;
      }
      return undefined;
    };

    return findToken(config) || '';
  } catch {
    return '';
  }
}

// Runtime-selected values are intentionally mutable. The previous adapter
// captured environment variables at module import, so changing a model in the
// Settings UI had no effect until the whole process restarted.
export let LM_STUDIO_VISION_MODEL = process.env.LM_STUDIO_VISION_MODEL || process.env.LM_STUDIO_MODEL || '';
export let LM_STUDIO_TEXT_MODEL = process.env.LM_STUDIO_TEXT_MODEL || process.env.LM_STUDIO_MODEL || '';

let availableModelsCache: string[] | null = null;
let cacheTime = 0;
let cacheBaseUrl = '';
const CACHE_TTL = 60000;

function getHeaders(includeJson = false, apiKeyOverride?: string): Record<string, string> {
  const apiKey = apiKeyOverride?.trim() || getLMStudioApiKey();
  return {
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

function normalizeImageUrl(image?: string): string | undefined {
  if (!image) return undefined;
  const value = String(image).trim();
  if (!value) return undefined;
  if (value.startsWith('data:')) return value;
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  return `data:image/png;base64,${value}`;
}

function isEmbeddingModel(id: string): boolean {
  const value = id.toLowerCase();
  return value.includes('embedding') || value.includes('embed-') || value.endsWith('-embed') || value.includes('reranker');
}

function isNonChatModel(model: any): boolean {
  const type = typeof model?.type === 'string' ? model.type.toLowerCase() : '';
  if (type === 'embedding' || type === 'reranker' || type === 'image-embedding') return true;
  const id = String(model?.id || model?.key || '').trim();
  return id ? isEmbeddingModel(id) : false;
}

function modelIdsFromCatalog(data: any, nativeCatalog: boolean): string[] {
  const entries = nativeCatalog
    ? (Array.isArray(data?.models) ? data.models : [])
    : (Array.isArray(data?.data) ? data.data : []);
  const ids = new Set<string>();
  for (const model of entries) {
    if (isNonChatModel(model)) continue;
    const id = typeof model === 'string' ? model : model?.id || model?.key;
    if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    for (const instance of Array.isArray(model?.loaded_instances) ? model.loaded_instances : []) {
      const instanceId = instance?.id;
      if (typeof instanceId === 'string' && instanceId.trim()) ids.add(instanceId.trim());
    }
  }
  return Array.from(ids);
}

async function fetchModelCatalog(endpoint: string, timeoutMs: number, apiKeyOverride?: string): Promise<{ models: string[]; responseEndpoint: string } | null> {
  let successfulEmptyEndpoint: string | undefined;
  // Keep the OpenAI-compatible route first for older LM Studio versions and
  // existing deployments; fall back to the native catalog when that route is
  // unavailable or returns no usable models.
  for (const path of ['/v1/models', '/api/v1/models']) {
    try {
      const response = await fetchWithTimeout(`${endpoint}${path}`, {
        method: 'GET',
        headers: getHeaders(false, apiKeyOverride),
      }, timeoutMs);
      if (!response.ok) continue;
      const models = modelIdsFromCatalog(
        await response.json().catch(() => ({})),
        path === '/api/v1/models',
      );
      if (models.length > 0) return { models, responseEndpoint: `${endpoint}${path}` };
      successfulEmptyEndpoint ||= `${endpoint}${path}`;
    } catch {
      if (path === '/v1/models') return null;
      // A network failure means this loopback candidate is unavailable; move
      // on so localhost and 127.0.0.1 can be tried independently.
    }
  }
  return successfulEmptyEndpoint ? { models: [], responseEndpoint: successfulEmptyEndpoint } : null;
}

export function looksLikeVisionModel(id: string): boolean {
  const value = id.toLowerCase();
  return (
    value.includes('vision') ||
    value.includes('vl') ||
    value.includes('llava') ||
    value.includes('omni') ||
    value.includes('multimodal') ||
    value.includes('mmproj') ||
    // Known multimodal model families (matched by family, never specific IDs).
    value.includes('gemma-3') ||
    value.includes('gemma-4') ||
    // MiniCPM-V (vision) only - text-only MiniCPM (e.g. minicpm5-2b)
    // must not match. Native capability metadata is authoritative
    // when available (see getNativeVisionCatalog).
    value.includes('minicpm-v')
  );
}

function textFromCompletionMessage(message: any): string {
  const content = message?.content;
  if (Array.isArray(content)) {
    const text = content
      .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
      .map((part: any) => part.text)
      .join('')
      .trim();
    if (text) return text;
  }
  if (typeof content === 'string' && content.trim()) return content.trim();
  return typeof message?.reasoning_content === 'string'
    ? message.reasoning_content.trim()
    : '';
}

export interface LMStudioProviderResult {
  available: boolean;
  isAvailable: boolean;
  reason: string;
  provider: 'lm-studio';
  config?: { url: string; hasApiKey: boolean };
  models?: string[];
  error?: string;
}

export async function checkLMStudio(includeModels = false, configuredBaseUrl?: string, apiKeyOverride?: string): Promise<LMStudioProviderResult> {
  const buildResult = (result: Omit<LMStudioProviderResult, 'isAvailable'>): LMStudioProviderResult => ({
    ...result,
    isAvailable: result.available,
  });

  if (isServerlessEnv()) {
    return buildResult({
      available: false,
      reason: 'LM Studio not supported in serverless environments',
      provider: 'lm-studio',
      config: {
        url: getLMStudioBaseUrl(),
        hasApiKey: Boolean(getLMStudioApiKey()),
      },
    });
  }

  let lastError = 'connection refused';
  for (const url of getLMStudioEndpointCandidates(configuredBaseUrl)) {
    try {
      const catalog = await fetchModelCatalog(url, 3000, apiKeyOverride);
      if (!catalog) {
        lastError = 'LM Studio model catalog request failed';
        continue;
      }
      const models = catalog.models;

      if (models.length === 0) {
        return buildResult({
          available: false,
          reason: 'LM Studio is running but no chat model is available',
          provider: 'lm-studio',
          config: { url, hasApiKey: Boolean(apiKeyOverride || getLMStudioApiKey()) },
          error: 'No chat-capable models were returned by LM Studio',
        });
      }

      return buildResult({
        available: true,
        reason: `LM Studio is running with ${models.length} model(s)`,
        provider: 'lm-studio',
        config: { url, hasApiKey: Boolean(apiKeyOverride || getLMStudioApiKey()) },
        models: includeModels ? models : undefined,
      });
    } catch (error: any) {
      lastError = error?.message || lastError;
    }
  }

  return buildResult({
    available: false,
    reason: `LM Studio not available: ${lastError}`,
    provider: 'lm-studio',
    config: { url: getLMStudioBaseUrl(), hasApiKey: Boolean(getLMStudioApiKey()) },
    error: lastError,
  });
}

export async function getAvailableModels(forceRefresh = false, configuredBaseUrl?: string, apiKeyOverride?: string): Promise<string[]> {
  const now = Date.now();
  const baseUrl = getLMStudioBaseUrl(configuredBaseUrl);

  if (
    !forceRefresh &&
    availableModelsCache &&
    cacheBaseUrl === baseUrl &&
    (now - cacheTime) < CACHE_TTL
  ) {
    return availableModelsCache;
  }

  for (const endpoint of getLMStudioEndpointCandidates(configuredBaseUrl)) {
    try {
      const catalog = await fetchModelCatalog(endpoint, 5000, apiKeyOverride);
      if (!catalog) continue;
      const models = catalog.models;

      // Do not cache an empty transient response. A model may be loading or
      // LM Studio may be switching JIT state, and an empty minute-long cache
      // made that look like a persistent failure. Keep the endpoint that
      // actually answered so inference follows the same working socket.
      if (models.length > 0) {
        availableModelsCache = models;
        cacheTime = now;
        cacheBaseUrl = endpoint;
        return models;
      }
    } catch {
      // Try the next loopback candidate. localhost and 127.0.0.1 can resolve
      // to different stacks on macOS.
    }
  }

  availableModelsCache = null;
  cacheTime = 0;
  cacheBaseUrl = '';
  return [];
}

/**
 * Native capability catalog, split by what LM Studio actually states.
 * A model whose entry OMITS capability metadata lands in neither set:
 * missing metadata is not authoritative evidence that a model is
 * text-only, and callers must not treat it that way.
 */
async function getNativeVisionCatalog(configuredBaseUrl?: string, apiKeyOverride?: string): Promise<{
  visionIds: string[];
  textOnlyIds: string[];
} | null> {
  const baseUrl = configuredBaseUrl ? getLMStudioBaseUrl(configuredBaseUrl) : cacheBaseUrl || getLMStudioBaseUrl();
  try {
    const response = await fetch(`${baseUrl}/api/v1/models`, {
      method: 'GET',
      headers: getHeaders(false, apiKeyOverride),
      signal: createTimeoutSignal(5000),
    });
    if (!response.ok) return null;

    const data = await response.json();
    if (!Array.isArray(data?.models)) return null;

    const visionIds = new Set<string>();
    const textOnlyIds = new Set<string>();
    for (const model of data.models) {
      if (model?.type === 'embedding') continue;
      const ids = new Set<string>();
      if (typeof model?.key === 'string' && model.key) ids.add(model.key);
      if (typeof model?.id === 'string' && model.id) ids.add(model.id);
      if (Array.isArray(model?.loaded_instances)) {
        for (const instance of model.loaded_instances) {
          if (typeof instance?.id === 'string' && instance.id) ids.add(instance.id);
        }
      }
      if (model?.capabilities?.vision === true) {
        for (const id of ids) visionIds.add(id);
      } else if (model?.capabilities?.vision === false) {
        for (const id of ids) textOnlyIds.add(id);
      }
    }
    return { visionIds: Array.from(visionIds), textOnlyIds: Array.from(textOnlyIds) };
  } catch {
    return null;
  }
}

async function getVisionModelCatalog(configuredBaseUrl?: string, apiKeyOverride?: string): Promise<{
  models: string[];
  textOnlyModels: string[];
  metadataAvailable: boolean;
}> {
  const models = await getAvailableModels(false, configuredBaseUrl, apiKeyOverride);
  if (models.length === 0) return { models: [], textOnlyModels: [], metadataAvailable: false };

  const native = await getNativeVisionCatalog(configuredBaseUrl, apiKeyOverride);
  if (native !== null) {
    return {
      // Vision-capable = native metadata says so, OR the entry omits
      // capability metadata and the name heuristic says vision. Only an
      // explicit native `vision: false` marks a model text-only.
      models: models.filter(id => native.visionIds.includes(id)
        || (!native.textOnlyIds.includes(id) && looksLikeVisionModel(id))),
      textOnlyModels: models.filter(id => native.textOnlyIds.includes(id)),
      metadataAvailable: native.visionIds.length > 0 || native.textOnlyIds.length > 0,
    };
  }

  // Older LM Studio builds may not expose native capability metadata.
  return {
    models: models.filter(looksLikeVisionModel),
    textOnlyModels: [],
    metadataAvailable: false,
  };
}

export async function getVisionModels(configuredBaseUrl?: string, apiKeyOverride?: string): Promise<string[]> {
  return (await getVisionModelCatalog(configuredBaseUrl, apiKeyOverride)).models;
}

export async function getTextModels(configuredBaseUrl?: string, apiKeyOverride?: string): Promise<string[]> {
  return getAvailableModels(false, configuredBaseUrl, apiKeyOverride);
}

function getConfiguredModel(type: 'vision' | 'text'): string {
  if (type === 'vision') {
    return process.env.LM_STUDIO_VISION_MODEL || process.env.LM_STUDIO_MODEL || LM_STUDIO_VISION_MODEL || '';
  }
  return process.env.LM_STUDIO_TEXT_MODEL || process.env.LM_STUDIO_MODEL || LM_STUDIO_TEXT_MODEL || '';
}


async function fetchNativeCatalogEntries(apiKeyOverride?: string): Promise<Array<{ key: string; loaded: boolean }> | null> {
  const baseUrl = cacheBaseUrl || getLMStudioBaseUrl();
  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/v1/models`, {
      method: 'GET',
      headers: getHeaders(false, apiKeyOverride),
    }, 5000);
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data?.models)) return null;
    const entries: Array<{ key: string; loaded: boolean }> = [];
    for (const model of data.models) {
      const key = typeof model?.key === 'string' && model.key
        ? model.key
        : typeof model?.id === 'string' && model.id ? model.id : null;
      if (!key) continue;
      entries.push({
        key,
        loaded: Array.isArray(model?.loaded_instances) && model.loaded_instances.length > 0,
      });
    }
    return entries;
  } catch {
    return null;
  }
}

/**
 * Self-heal for the deployment pin: when the pinned model exists in LM
 * Studio's catalog but has no loaded instance, ask LM Studio to load
 * that exact model and confirm it is loaded afterwards. Returns false
 * when the pin is not in the catalog at all or the load cannot be
 * confirmed; the caller then refuses, exactly as before.
 */
async function tryLoadPinnedModel(pinned: string, apiKeyOverride?: string): Promise<boolean> {
  const entries = await fetchNativeCatalogEntries(apiKeyOverride);
  if (!entries) return false;
  const entry = entries.find(e => e.key === pinned || e.key.endsWith(`/${pinned}`));
  if (!entry) return false;
  if (entry.loaded) return true;

  const baseUrl = cacheBaseUrl || getLMStudioBaseUrl();
  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/v1/models/load`, {
      method: 'POST',
      headers: getHeaders(true, apiKeyOverride),
      body: JSON.stringify({ model: entry.key }),
    }, 240000);
    if (!response.ok) return false;
  } catch {
    return false;
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const models = await getAvailableModels(true, undefined, apiKeyOverride);
    if (models.includes(pinned)) return true;
    const after = await fetchNativeCatalogEntries(apiKeyOverride);
    if (after?.find(e => e.key === entry.key)?.loaded) return true;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  return false;
}

/**
 * Idle window after the last pinned-vision completion before the pinned
 * model is unloaded again. Long enough for one grow check's back-to-back
 * photo analyses to share a single load.
 */
const PINNED_VISION_IDLE_UNLOAD_MS = 180000;

let pinnedVisionUnloadTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Unload the pinned vision model if it is currently loaded. This LM
 * Studio build gives explicitly loaded models no TTL (its REST load
 * endpoint rejects a `ttl` field — verified 2026-12-08), so a model
 * loaded by tryLoadPinnedModel would otherwise sit in memory forever.
 * Only the pinned model is ever unloaded here; every other loaded
 * model is left untouched. Best-effort: failures are logged, never
 * thrown into the analysis path.
 */
async function unloadPinnedVisionModel(apiKeyOverride?: string): Promise<void> {
  const pinned = getConfiguredModel('vision').trim();
  if (!pinned) return;
  try {
    const entries = await fetchNativeCatalogEntries(apiKeyOverride);
    const entry = entries?.find(e => e.key === pinned || e.key.endsWith(`/${pinned}`));
    if (!entry?.loaded) return;
    const baseUrl = cacheBaseUrl || getLMStudioBaseUrl();
    const response = await fetchWithTimeout(`${baseUrl}/api/v1/models/unload`, {
      method: 'POST',
      headers: getHeaders(true, apiKeyOverride),
      body: JSON.stringify({ instance_id: entry.key }),
    }, 60000);
    if (!response.ok) {
      log.warn('lmstudio.pinned_vision_unload_bad_status', { model: entry.key, status: response.status });
    }
  } catch (error) {
    log.warn('lmstudio.pinned_vision_unload_failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * (Re)arm the idle unload for the pinned vision model. Called after
 * every pinned vision completion; each call resets the window, so the
 * model stays up while analyses are actively running and is unloaded
 * PINNED_VISION_IDLE_UNLOAD_MS after the last one finishes — the
 * JIT-style lifecycle the server gives its own JIT loads.
 */
function schedulePinnedVisionUnload(apiKeyOverride?: string): void {
  if (!getConfiguredModel('vision').trim()) return;
  if (pinnedVisionUnloadTimer) clearTimeout(pinnedVisionUnloadTimer);
  pinnedVisionUnloadTimer = setTimeout(() => {
    pinnedVisionUnloadTimer = null;
    void unloadPinnedVisionModel(apiKeyOverride);
  }, PINNED_VISION_IDLE_UNLOAD_MS);
  pinnedVisionUnloadTimer.unref?.();
}

/**
 * Vision analysis is pinned by deployment configuration
 * (LM_STUDIO_VISION_MODEL). The pin always wins:
 *
 * - Caller-supplied model IDs and base URLs are ignored for vision
 *   requests. Analyze routes accept them from request bodies, and letting
 *   them through would silently run plant diagnosis on a different model
 *   (or a different server) than the operator configured.
 * - Availability is judged against the deployment's own LM Studio
 *   endpoint, never a caller-supplied URL.
 * - If the pinned model is in LM Studio's catalog but not loaded (LM
 *   Studio evicts idle models, and its JIT toggle has flipped before),
 *   the provider asks LM Studio to load that exact model first and
 *   refuses only if the load cannot be confirmed. Loading the pin is
 *   not substitution: no other model is ever loaded or used instead.
 * - If the pinned model cannot be confirmed available and vision-capable,
 *   this throws an explicit error. It never substitutes another vision
 *   model: a wrong local model can produce confident nonsense, and some
 *   local vision models are known to crash the LM Studio server.
 */
async function resolvePinnedVisionModel(pinned: string, apiKeyOverride?: string): Promise<string> {
  let available = await getAvailableModels(false, undefined, apiKeyOverride);
  const visionCatalog = await getVisionModelCatalog(undefined, apiKeyOverride);

  if (available.length === 0) {
    throw new Error(
      `Pinned vision model "${pinned}" (LM_STUDIO_VISION_MODEL) could not be verified: LM Studio returned no available models. Refusing to substitute another vision model.`,
    );
  }

  if (!available.includes(pinned)) {
    // The pin may be installed but unloaded. Try to load the pinned
    // model itself before refusing; substitution is still never an
    // option, and a failed load falls through to the refusal below.
    if (await tryLoadPinnedModel(pinned, apiKeyOverride)) {
      available = await getAvailableModels(true, undefined, apiKeyOverride);
    }
  }

  if (!available.includes(pinned)) {
    throw new Error(
      `Pinned vision model "${pinned}" (LM_STUDIO_VISION_MODEL) is not available in LM Studio. Refusing to substitute another vision model.`,
    );
  }

  if (visionCatalog.textOnlyModels.includes(pinned)) {
    throw new Error(
      `Pinned vision model "${pinned}" (LM_STUDIO_VISION_MODEL) is marked text-only in LM Studio metadata. Refusing to substitute another vision model.`,
    );
  }

  return pinned;
}

async function resolveModel(type: 'vision' | 'text', explicitModel?: string, configuredBaseUrl?: string, apiKeyOverride?: string): Promise<string> {
  const requested = explicitModel?.trim();
  if (requested && type === 'text') return requested;

  const configured = getConfiguredModel(type).trim();

  if (type === 'vision') {
    // Wave 59: a settings jobModels.visionModel pick outranks the env pin
    // (LM_STUDIO_VISION_MODEL -> LM_STUDIO_MODEL) and becomes the pin here,
    // so every vision caller runs the model /api/health reports. The read
    // is bounded and cached; when settings has no pick, the env-pin path
    // below is exactly the pre-wave-59 behavior.
    try {
      const settingsVision = (await getPersistedJobModels()).visionModel;
      if (settingsVision) {
        return resolvePinnedVisionModel(settingsVision, apiKeyOverride);
      }
    } catch {
      // Fall through to the env pin.
    }
  }

  if (type === 'vision' && configured) {
    // Deployment pin configured: it decides, callers do not.
    return resolvePinnedVisionModel(configured, apiKeyOverride);
  }

  const available = await getAvailableModels(
    false,
    type === 'vision' ? undefined : configuredBaseUrl,
    apiKeyOverride,
  );

  if (type === 'vision') {
    const visionCatalog = await getVisionModelCatalog(undefined, apiKeyOverride);
    const candidate = requested || configured;

    if (candidate) {
      // An explicitly selected (or configured) model is authoritative:
      // never silently swap it for a different vision model. The one hard
      // refusal is a model LM Studio's native metadata explicitly marks
      // text-only — sending it an image would produce a text-only answer
      // dressed up as vision analysis.
      if (visionCatalog.textOnlyModels.includes(candidate)) {
        throw new Error(
          `LM Studio model "${candidate}" is advertised as text-only and cannot process images.`,
        );
      }
      // Known vision-capable, capability-unknown (the native entry omits
      // metadata, which is not authoritative), or absent from the catalog
      // entirely (a possible JIT target): forward the caller's model and
      // let LM Studio itself validate it.
      return candidate;
    }

    const visionModels = visionCatalog.models;
    if (visionModels.length > 0) return visionModels[0];

    throw new Error(
      'LM Studio is reachable but no vision-capable model is available. Load a vision model or configure LM_STUDIO_VISION_MODEL.',
    );
  }

  if (configured) {
    // If model discovery temporarily fails, preserve an explicit user choice
    // and let the completion endpoint produce the authoritative error.
    if (available.length === 0 || available.includes(configured)) return configured;
  }

  if (available.length > 0) return available[0];
  if (configured) return configured;

  throw new Error(
    'LM Studio is reachable but no chat model is available. Download/load a model or configure LM_STUDIO_MODEL.',
  );
}

/**
 * Find an image embedded in message content: an OpenAI-style `image_url`
 * part, a loose `image` part, or a direct `image` field on the message.
 * Callers that build chat messages by hand often embed the image this way
 * instead of using the explicit `image` option; both forms are vision.
 */
function findMessageImage(messages: any[]): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages) {
    if (typeof message?.image === 'string') {
      const direct = normalizeImageUrl(message.image);
      if (direct) return direct;
    }
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type === 'image_url' && typeof part?.image_url?.url === 'string' && part.image_url.url) {
        return normalizeImageUrl(part.image_url.url);
      }
      if (part?.type === 'image') {
        const url = typeof part?.image_url === 'string' ? part.image_url : part?.image_url?.url;
        if (typeof url === 'string' && url) return normalizeImageUrl(url);
      }
    }
  }
  return undefined;
}

export async function executeWithLMStudio(
  messages: any[],
  options: {
    model?: string;
    baseUrl?: string;
    image?: string;
    /** Multiple images for one request (e.g. top + under-canopy views).
     *  Sent as multiple image_url parts on the last user turn, in order.
     *  Combined with `image` when both are given (`image` first). */
    images?: string[];
    temperature?: number;
    useVision?: boolean;
    timeout?: number;
    maxTokens?: number;
    returnMetadata?: boolean;
    apiKey?: string;
  } = {},
) {
  const messageImage = findMessageImage(messages);
  const wantsVision = options.useVision !== false
    && (Boolean(options.image) || Boolean(options.images?.length) || Boolean(messageImage));
  const model = await resolveModel(wantsVision ? 'vision' : 'text', options.model, options.baseUrl, options.apiKey);
  // True when this call runs on the deployment-pinned vision model
  // (as opposed to a caller-chosen or fallback model). Only pinned
  // vision calls take part in the load/unload lifecycle below.
  const pinnedVisionInUse = wantsVision && model !== '' && model === getConfiguredModel('vision').trim();
  // A new pinned analysis is starting: cancel any pending idle unload
  // so the model cannot be pulled from under an in-flight request.
  if (pinnedVisionInUse && pinnedVisionUnloadTimer) {
    clearTimeout(pinnedVisionUnloadTimer);
    pinnedVisionUnloadTimer = null;
  }

  let formattedMessages = messages;
  const normalizedImages = [
    ...(options.image ? [normalizeImageUrl(options.image)] : []),
    ...(Array.isArray(options.images)
      ? options.images.map((img) => normalizeImageUrl(img))
      : []),
  ].filter((url): url is string => Boolean(url));
  if (normalizedImages.length === 0 && wantsVision && messageImage) {
    normalizedImages.push(messageImage);
  }
  const normalizedImage = normalizedImages[0];

  if (normalizedImage && options.useVision !== false) {
    // Attach the image only to the last user turn. The previous implementation
    // duplicated the same image into every historical user message, which can
    // rapidly inflate context and confuse multimodal local models.
    let imageAttached = false;
    formattedMessages = [...messages].reverse().map((message: any) => {
      if (!imageAttached && message?.role === 'user') {
        imageAttached = true;
        // The image may already be embedded in this message as an
        // image_url part; keep it as-is instead of attaching a duplicate.
        const existingParts = Array.isArray(message.content) ? message.content : [];
        if (existingParts.some((part: any) => part?.type === 'image_url' && typeof part?.image_url?.url === 'string')) {
          return message;
        }
        const text = typeof message.content === 'string'
          ? message.content
          : Array.isArray(message.content)
            ? message.content
              .filter((part: any) => part?.type === 'text')
              .map((part: any) => part?.text || '')
              .join('\n')
            : String(message.content || '');
        return {
          role: 'user',
          content: [
            { type: 'text', text },
            ...normalizedImages.map((url) => ({
              type: 'image_url',
              image_url: { url },
            })),
          ],
        };
      }
      return message;
    }).reverse();
  }

  // Vision inference always targets the deployment's LM Studio endpoint
  // (the catalog query in resolveModel has already pinned cacheBaseUrl to
  // it). A caller-supplied baseUrl must not redirect image analysis — or
  // the pinned vision model — to a different server.
  try {
    const endpoint = !wantsVision && options.baseUrl
      ? getLMStudioBaseUrl(options.baseUrl)
      : cacheBaseUrl || getLMStudioBaseUrl();
    const response = await fetch(`${endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: getHeaders(true, options.apiKey),
      body: JSON.stringify({
        model,
        messages: formattedMessages,
        temperature: options.temperature ?? 0.7,
        stream: false,
        // Bound the generation. Without a cap, llama.cpp generates until
        // the model emits EOS or the context fills; the pinned vision
        // model can complete its analysis JSON and then keep generating
        // (observed 2026-12-08: 53K+ tokens and counting), which burns
        // the entire fetch timeout and loses the analysis. A caller's
        // maxTokens always wins; vision requests default to a cap sized
        // for the full analysis JSON with headroom.
        max_tokens: options.maxTokens ?? (wantsVision ? 16384 : undefined),
      }),
      // Large local vision models (including 35B MoE models) can legitimately
      // need several minutes on CPU/shared-memory hardware. Keep this bounded,
      // but do not abort a healthy inference at the two-minute mark.
      signal: createTimeoutSignal(
        options.timeout && options.timeout > 0
          ? options.timeout
          : parseInt(process.env.LM_STUDIO_TIMEOUT || '300000', 10),
      ),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`LM Studio error: ${response.status} - ${error}`);
    }

    const data = await response.json();
    const content = textFromCompletionMessage(data.choices?.[0]?.message);
    return options.returnMetadata
      ? { content, result: content, model }
      : content;
  } finally {
    // JIT-style lifecycle for the pinned vision model: it is loaded
    // on demand (see tryLoadPinnedModel), and because an explicitly
    // loaded model gets no server-side TTL on this LM Studio build,
    // the provider schedules its own idle unload after each use.
    if (pinnedVisionInUse) schedulePinnedVisionUnload(options.apiKey);
  }
}

export function getConfiguredModels() {
  return {
    vision: getConfiguredModel('vision'),
    text: getConfiguredModel('text'),
  };
}

export function setModel(type: 'vision' | 'text', model: string) {
  const normalized = model.trim();
  if (type === 'vision') {
    LM_STUDIO_VISION_MODEL = normalized;
    process.env.LM_STUDIO_VISION_MODEL = normalized;
  } else {
    LM_STUDIO_TEXT_MODEL = normalized;
    process.env.LM_STUDIO_TEXT_MODEL = normalized;
    // Keep the generic model setting synchronized for older callers that only
    // know about LM_STUDIO_MODEL.
    process.env.LM_STUDIO_MODEL = normalized;
  }

  availableModelsCache = null;
  cacheTime = 0;
  cacheBaseUrl = '';
}
