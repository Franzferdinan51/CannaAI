/**
 * Shared provider-config helpers for the settings probes.
 * Extracted from src/lib/settings-provider-probes.ts (wave 63) so the
 * model-catalog probe and the connection-test probe can both use them
 * without an import cycle; behavior is unchanged.
 */
import { isMaskedValue } from '@/lib/settings-security';

// Provider probe ids ('lm-studio', 'openrouter', ...) map to settings keys.
export const PROVIDER_SETTINGS_KEYS: Record<string, string> = {
  'lm-studio': 'lmStudio',
  openrouter: 'openRouter',
  openai: 'openai',
  gemini: 'gemini',
  groq: 'groq',
  anthropic: 'anthropic',
  grok: 'grok',
  openclaw: 'openclaw',
  hermes: 'hermes',
  custom: 'custom',
};

/** A credential is usable only when non-empty and not a masked placeholder. */
export function usableSecret(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && !isMaskedValue(trimmed) ? trimmed : undefined;
}

export function usableText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/**
 * Merge a caller's unsaved card config over the saved settings section.
 * Non-empty override fields win; a masked or empty override apiKey is
 * treated as absent (the card was seeded from a masked GET response), so
 * it falls back to the saved key instead of being sent as a credential.
 */
export function resolveProviderConfig(settings: any, provider: string, configOverride?: Record<string, any>): Record<string, any> {
  const key = PROVIDER_SETTINGS_KEYS[provider] || provider;
  const saved = (settings?.[key] && typeof settings[key] === 'object') ? settings[key] : {};
  const override = configOverride && typeof configOverride === 'object' ? configOverride : {};
  return {
    ...saved,
    ...override,
    apiKey: usableSecret(override.apiKey) || usableSecret(saved.apiKey) || '',
    baseUrl: usableText(override.baseUrl) || usableText(saved.baseUrl) || saved.baseUrl || '',
    url: usableText(override.url) || usableText(saved.url) || saved.url || '',
    model: usableText(override.model) || usableText(saved.model) || saved.model || '',
  };
}

export function modelsUrl(baseUrl: string): string {
  return `${String(baseUrl).replace(/\/+$/, '')}/models`;
}

// LM Studio may be waking a JIT-loaded model or a local vision server while
// answering its catalog probe. Keep the request bounded without converting
// normal local startup latency into a false connection failure.
export const LM_STUDIO_CATALOG_TIMEOUT_MS = 20000;
export const LM_STUDIO_CONNECTION_TIMEOUT_MS = 30000;
