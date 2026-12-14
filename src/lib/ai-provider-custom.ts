import { prisma } from '@/lib/prisma';
import { isMaskedValue } from '@/lib/settings-security';
import { getLogger } from './logger';

const log = getLogger().child({ tag: '[CUSTOM]' });

/**
 * Owner-configured custom OpenAI-compatible endpoint (wave 59 pass 2).
 *
 * The settings UI has always been able to save a `custom` section
 * (baseUrl/apiKey/model) and mark it active, but until now no runtime
 * path could call it. This adapter closes that gap, modeled on the
 * minimax/openrouter adapters: a persisted-settings read (bounded and
 * cached, same pattern as job-models/lmstudio-settings), a configured
 * check, and an OpenAI-compatible chat-completions execution path with
 * image_url data-URL vision support. The API key is optional — local
 * endpoints often have none.
 */
export interface CustomProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface PersistedCustomSettings extends CustomProviderConfig {
  /** Normalised persisted `aiProvider` selection, e.g. 'custom'. */
  activeProvider: string;
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanBaseUrl(value: unknown): string {
  return cleanText(value).replace(/\/+$/, '');
}

/** A credential is usable only when non-empty and not a masked placeholder. */
function usableSecret(value: unknown): string {
  const text = cleanText(value);
  return text && !isMaskedValue(text) ? text : '';
}

function envCustomConfig(): CustomProviderConfig {
  return {
    baseUrl: cleanBaseUrl(process.env.CUSTOM_BASE_URL),
    apiKey: usableSecret(process.env.CUSTOM_API_KEY),
    model: cleanText(process.env.CUSTOM_MODEL),
  };
}

function getCustomTimeoutMs(): number {
  const value = Number.parseInt(process.env.CUSTOM_TIMEOUT_MS || '60000', 10);
  return Number.isFinite(value) && value > 0 ? value : 60000;
}

const CACHE_TTL_MS = 30000;
const LOOKUP_TIMEOUT_MS = 750;

let cache: (PersistedCustomSettings & { expiresAt: number }) | null = null;

function mergeWithEnv(persisted: Partial<CustomProviderConfig>, activeProvider: string): PersistedCustomSettings {
  const env = envCustomConfig();
  return {
    baseUrl: cleanBaseUrl(persisted.baseUrl) || env.baseUrl,
    apiKey: usableSecret(persisted.apiKey) || env.apiKey,
    model: cleanText(persisted.model) || env.model,
    activeProvider,
  };
}

/**
 * Bounded persisted read of the `custom` settings section plus the
 * persisted active-provider selection. A slow or missing database must
 * never block or break a call, so failures resolve to the env-only
 * config and are cached like job-models' negative results.
 */
export async function getPersistedCustomSettings(): Promise<PersistedCustomSettings> {
  if (cache && cache.expiresAt > Date.now()) {
    return {
      baseUrl: cache.baseUrl,
      apiKey: cache.apiKey,
      model: cache.model,
      activeProvider: cache.activeProvider,
    };
  }
  let resolved: PersistedCustomSettings = mergeWithEnv({}, '');
  try {
    const lookup = prisma.automationSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
    const timeout = new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
      timer.unref?.();
    });
    const stored = await Promise.race([lookup, timeout]);
    if (stored && typeof stored.config === 'object' && !Array.isArray(stored.config)) {
      const record = stored.config as Record<string, any>;
      const section = record.custom && typeof record.custom === 'object' && !Array.isArray(record.custom)
        ? (record.custom as Record<string, unknown>)
        : {};
      resolved = mergeWithEnv(
        {
          baseUrl: cleanText(section.baseUrl) || cleanText(section.url),
          apiKey: usableSecret(section.apiKey),
          model: cleanText(section.model),
        },
        cleanText(record.aiProvider).toLowerCase(),
      );
    }
  } catch {
    resolved = mergeWithEnv({}, '');
  }
  cache = { ...resolved, expiresAt: Date.now() + CACHE_TTL_MS };
  return resolved;
}

/**
 * Synchronous last-known custom config for `getProviderConfig` (which is
 * sync and env-based for every other provider). Falls back to the env
 * config until the async persisted read has populated the cache.
 */
export function getCustomConfigSync(): CustomProviderConfig & { timeout: number } {
  const base = cache
    ? { baseUrl: cache.baseUrl, apiKey: cache.apiKey, model: cache.model }
    : envCustomConfig();
  return { ...base, timeout: getCustomTimeoutMs() };
}

/** True when the persisted active provider is the custom endpoint. */
export function isCustomActiveProvider(activeProvider: string | undefined): boolean {
  return cleanText(activeProvider).toLowerCase() === 'custom';
}

/**
 * Seed the in-memory cache from a just-saved settings section, so a
 * memory-only save (database write failed) still leaves the runtime
 * seeing the owner's custom endpoint until the next persisted reload.
 */
export function primeCustomConfigCache(config: Partial<CustomProviderConfig>, activeProvider?: string): void {
  const resolved = mergeWithEnv(
    {
      baseUrl: cleanText(config.baseUrl),
      apiKey: usableSecret(config.apiKey),
      model: cleanText(config.model),
    },
    cleanText(activeProvider).toLowerCase(),
  );
  cache = { ...resolved, expiresAt: Date.now() + CACHE_TTL_MS };
}

/** Test hook: drop the persisted-read cache so a new test sees fresh mocks. */
export function resetCustomConfigCache(): void {
  cache = null;
}

/** Preserve provider-native data URLs while still accepting raw base64 input. */
export function normalizeCustomImage(image: unknown): string | undefined {
  if (typeof image !== 'string') return undefined;
  const value = image.trim();
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^data:/i.test(value)) {
    return value.includes(',') && value.slice(value.indexOf(',') + 1).trim() ? value : undefined;
  }
  const base64 = value.replace(/\s/g, '');
  return base64 ? `data:image/jpeg;base64,${base64}` : undefined;
}

/**
 * Availability is "configured": a non-empty baseUrl. No network probe —
 * the execution path fails fast and the fallback chain moves on when
 * the endpoint is down, exactly as it does for a dead local provider.
 */
export async function checkCustom(): Promise<{
  available: boolean;
  isAvailable: boolean;
  provider: string;
  reason: string;
  config: CustomProviderConfig & { timeout: number };
  recommendations: string[];
}> {
  const persisted = await getPersistedCustomSettings();
  const config: CustomProviderConfig & { timeout: number } = {
    baseUrl: persisted.baseUrl,
    apiKey: persisted.apiKey,
    model: persisted.model,
    timeout: getCustomTimeoutMs(),
  };
  if (!persisted.baseUrl) {
    log.info('custom.not_configured', { reason: 'no_base_url' });
    return {
      available: false,
      isAvailable: false,
      provider: 'custom',
      reason: 'Custom endpoint base URL not configured',
      config,
      recommendations: ['Set the custom endpoint base URL in Settings → AI Configuration'],
    };
  }
  return {
    available: true,
    isAvailable: true,
    provider: 'custom',
    reason: 'Custom endpoint configured',
    config,
    recommendations: [],
  };
}

export interface CustomMessage {
  role: string;
  content: unknown;
}

export interface CustomExecuteOptions {
  model?: string;
  image?: string;
  imageBase64?: string;
  temperature?: number;
  timeout?: number;
}

function buildMessages(messages: CustomMessage[], imageUrl: string | undefined): CustomMessage[] {
  if (!imageUrl || messages.length === 0) return messages;
  const mapped = messages.map((m) => ({ role: m.role, content: m.content }));
  const last = mapped[mapped.length - 1];
  const imagePart = { type: 'image_url', image_url: { url: imageUrl } };
  if (Array.isArray(last.content)) {
    last.content = [...last.content, imagePart];
  } else {
    const parts: unknown[] = [];
    if (typeof last.content === 'string' && last.content.trim()) {
      parts.push({ type: 'text', text: last.content });
    }
    parts.push(imagePart);
    last.content = parts;
  }
  return mapped;
}

function extractContent(data: unknown): string {
  const content = (data as any)?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part: any) => part?.type === 'text' && typeof part?.text === 'string')
      .map((part: any) => part.text)
      .join('');
  }
  return '';
}

export async function executeWithCustom(
  messages: CustomMessage[],
  options: CustomExecuteOptions = {},
): Promise<{ content: string; provider: string; model: string }> {
  const persisted = await getPersistedCustomSettings();
  if (!persisted.baseUrl) {
    throw new Error('Custom endpoint base URL not configured');
  }
  const model = cleanText(options.model) || persisted.model;
  if (!model) {
    throw new Error('Custom endpoint model not configured');
  }

  const rawImage = options.image || options.imageBase64;
  const imageUrl = rawImage ? normalizeCustomImage(rawImage) : undefined;
  if (rawImage && !imageUrl) {
    throw new Error('Image data is empty');
  }

  const body: Record<string, unknown> = {
    model,
    messages: buildMessages(messages, imageUrl),
    max_tokens: 1024,
    temperature: typeof options.temperature === 'number' ? options.temperature : 0.7,
  };

  const timeoutMs = options.timeout && options.timeout > 0 ? options.timeout : getCustomTimeoutMs();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${persisted.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(persisted.apiKey ? { Authorization: `Bearer ${persisted.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Custom endpoint API error ${response.status}: ${errorText}`);
    }

    const data = await response.json().catch(() => null);
    const content = extractContent(data);
    if (!content.trim()) {
      throw new Error('Custom endpoint returned an empty response');
    }
    return { content, provider: 'custom', model };
  } finally {
    clearTimeout(timeout);
  }
}
