import { refreshProviderHealth } from '@/lib/ai-provider-detection';
import { providerAuthStatus } from '@/lib/provider-auth';
import { getLMStudioApiKey } from '@/lib/ai-provider-lmstudio';
import { createTimeoutSignal } from '@/lib/abort-signal';
import { isMaskedValue } from '@/lib/settings-security';

// Provider probe ids ('lm-studio', 'openrouter', ...) map to settings keys.
const PROVIDER_SETTINGS_KEYS: Record<string, string> = {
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
function usableSecret(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && !isMaskedValue(trimmed) ? trimmed : undefined;
}

function usableText(value: unknown): string | undefined {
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
function resolveProviderConfig(settings: any, provider: string, configOverride?: Record<string, any>): Record<string, any> {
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

function modelsUrl(baseUrl: string): string {
  return `${String(baseUrl).replace(/\/+$/, '')}/models`;
}

// LM Studio may be waking a JIT-loaded model or a local vision server while
// answering its catalog probe. Keep the request bounded without converting
// normal local startup latency into a false connection failure.
const LM_STUDIO_CATALOG_TIMEOUT_MS = 20000;
const LM_STUDIO_CONNECTION_TIMEOUT_MS = 30000;

/**
 * Provider model-catalog and connection probes for the settings API.
 * Extracted from src/app/api/settings/route.ts (wave 55) — the route's
 * mutable settings object is passed in explicitly; behavior is unchanged.
 */

export async function getProviderModels(settings: any, provider: string, configOverride?: Record<string, any>) {
  try {
    if (['grok', 'openclaw', 'hermes'].includes(provider)) {
      const auth = await providerAuthStatus(provider as 'grok' | 'openclaw' | 'hermes');
      const statuses = await refreshProviderHealth();
      const target = provider === 'grok' ? statuses.find((item) => item.name === 'openclaw') : statuses.find((item) => item.name === provider);
      const authenticated = provider === 'openclaw' ? true : auth.authenticated;
      return {
        success: Boolean(target?.health.status === 'healthy' && authenticated),
        message: target?.health.status === 'healthy' && authenticated ? `${provider} is connected and authenticated` : `${provider} is not authenticated or unavailable`,
        models: target?.health.status === 'healthy' ? [{
          id: provider === 'grok' ? 'grok-managed-by-openclaw' : `${provider}-active`,
          name: provider === 'grok' ? 'Grok (OpenClaw OAuth)' : `${provider} active model`,
          provider,
          capabilities: ['text-generation', 'long-context']
        }] : []
      };
    }
    if (provider === 'lm-studio') {
      // Get LM Studio models - doesn't need API key
      const lmStudioConfig = resolveProviderConfig(settings, 'lm-studio', configOverride);
      const baseUrl = String(lmStudioConfig.url || 'http://localhost:1234')
        .replace(/\/(?:api\/)?v1\/?$/i, '')
        .replace(/\/api\/?$/i, '')
        .replace(/\/$/, '');
      const apiKey = usableSecret(lmStudioConfig.apiKey) || getLMStudioApiKey();
      let data: any = null;
      // Prefer the native catalog because it includes vision capabilities,
      // loaded-instance state, display names, and context limits. Fall back
      // to the OpenAI-compatible catalog for older LM Studio releases.
      for (const endpoint of [`${baseUrl}/api/v1/models`, `${baseUrl}/v1/models`]) {
        try {
          const response = await fetch(endpoint, {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
            },
            signal: createTimeoutSignal(LM_STUDIO_CATALOG_TIMEOUT_MS)
          });
          if (response.ok) {
            data = await response.json();
            break;
          }
        } catch {
          // Try the native catalog after the OpenAI-compatible endpoint.
        }
      }

      if (data) {
        const models = (Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [])
          .filter((model: any) => {
            const id = String(model?.id || model?.key || '').trim().toLowerCase();
            return Boolean(id) &&
              model?.type !== 'embedding' &&
              model?.type !== 'reranker' &&
              !id.includes('embedding') &&
              !id.includes('reranker') &&
              !id.includes('embed-') &&
              !id.endsWith('-embed');
          });

        // Format models for frontend
        const formattedModels = models.map((model: any) => {
          const id = model.id || model.key;
          return {
            id,
            name: model.display_name || model.name || id,
            provider: 'lm-studio',
            capabilities: [
              ...determineCapabilities(id),
              ...(model.capabilities?.vision === true ? ['vision', 'image-analysis'] : []),
            ].filter((capability, index, all) => all.indexOf(capability) === index),
            contextLength: model.context_length || model.max_context_length || 4096,
            size: model.size || model.size_bytes || 'Unknown'
          };
        });

        return {
          success: true,
          message: `Found ${models.length} LM Studio models`,
          models: formattedModels
        };
      } else {
        return {
          success: false,
          message: 'LM Studio not responding',
          models: []
        };
      }
    } else if (provider === 'openrouter') {
      const cfg = resolveProviderConfig(settings, 'openrouter', configOverride);
      // Get OpenRouter models
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'OpenRouter API key required',
          models: []
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'http://localhost:3000',
          'X-Title': 'CannaAI Pro'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json();
        const models = data.data || [];

        // Filter for good models
        const filteredModels = models
          .filter((model: any) => {
            return model.id.includes('chat') ||
                   model.id.includes('instruct') ||
                   model.id.includes('vision') ||
                   model.id.includes('vila') ||
                   model.id.includes('llava');
          })
          .slice(0, 20) // Limit to top 20
          .map((model: any) => ({
            id: model.id,
            name: `${model.name} (${model.id.split(':')[0]})`,
            provider: 'openrouter',
            capabilities: determineCapabilities(model.id),
            contextLength: model.context_length,
            pricing: model.pricing
          }));

        return {
          success: true,
          message: `Found ${filteredModels.length} OpenRouter models`,
          models: filteredModels
        };
      } else {
        return {
          success: false,
          message: 'OpenRouter API error',
          models: []
        };
      }
    } else if (provider === 'openai') {
      const cfg = resolveProviderConfig(settings, 'openai', configOverride);
      // Get OpenAI-compatible models
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'API key required',
          models: []
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json();
        const models = data.data || [];

        // Filter for suitable models
        const filteredModels = models
          .filter((model: any) => {
            return model.id.includes('gpt') ||
                   model.id.includes('chat') ||
                   model.id.includes('instruct') ||
                   model.id.includes('turbo');
          })
          .slice(0, 20)
          .map((model: any) => ({
            id: model.id,
            name: model.id,
            provider: 'openai',
            capabilities: determineCapabilities(model.id),
            contextLength: model.context_length || 4096
          }));

        return {
          success: true,
          message: `Found ${filteredModels.length} OpenAI-compatible models`,
          models: filteredModels
        };
      } else {
        return {
          success: false,
          message: 'OpenAI-compatible API error',
          models: []
        };
      }
    } else if (provider === 'gemini') {
      const cfg = resolveProviderConfig(settings, 'gemini', configOverride);
      // Get Google Gemini models
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Gemini API key required',
          models: []
        };
      }

      // Gemini uses OpenAI-compatible API
      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json();
        const models = data.data || [];

        const filteredModels = models
          .filter((model: any) => model.id.includes('gemini'))
          .map((model: any) => ({
            id: model.id,
            name: model.id,
            provider: 'gemini',
            capabilities: determineCapabilities(model.id),
            contextLength: model.context_length || 32768
          }));

        // Add well-known models if not in response
        const knownModels = [
          {
            id: 'gemini-2.0-flash-exp',
            name: 'Gemini 2.0 Flash (Experimental)',
            provider: 'gemini',
            capabilities: ['text-generation', 'vision', 'long-context'],
            contextLength: 1000000
          },
          {
            id: 'gemini-1.5-pro',
            name: 'Gemini 1.5 Pro',
            provider: 'gemini',
            capabilities: ['text-generation', 'vision', 'long-context'],
            contextLength: 2000000
          },
          {
            id: 'gemini-1.5-flash',
            name: 'Gemini 1.5 Flash',
            provider: 'gemini',
            capabilities: ['text-generation', 'vision', 'long-context'],
            contextLength: 1000000
          }
        ];

        const allModels = [...filteredModels];
        knownModels.forEach(known => {
          if (!allModels.find(m => m.id === known.id)) {
            allModels.push(known);
          }
        });

        return {
          success: true,
          message: `Found ${allModels.length} Gemini models`,
          models: allModels
        };
      } else {
        return {
          success: false,
          message: 'Gemini API error',
          models: []
        };
      }
    } else if (provider === 'groq') {
      const cfg = resolveProviderConfig(settings, 'groq', configOverride);
      // Get Groq models
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Groq API key required',
          models: []
        };
      }

      // Groq uses OpenAI-compatible API
      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json();
        const models = data.data || [];

        const filteredModels = models
          .filter((model: any) => {
            return model.id.includes('llama') ||
                   model.id.includes('mixtral') ||
                   model.id.includes('gemma');
          })
          .map((model: any) => ({
            id: model.id,
            name: model.id,
            provider: 'groq',
            capabilities: determineCapabilities(model.id),
            contextLength: model.context_length || 8192
          }));

        return {
          success: true,
          message: `Found ${filteredModels.length} Groq models`,
          models: filteredModels
        };
      } else {
        return {
          success: false,
          message: 'Groq API error',
          models: []
        };
      }
    } else if (provider === 'custom') {
      const cfg = resolveProviderConfig(settings, 'custom', configOverride);
      // Custom OpenAI-compatible endpoint: GET {baseUrl}/models. The key is
      // optional (local endpoints often have none); when present it is sent
      // as a bearer token, and a masked override never reaches the wire
      // (resolveProviderConfig applies the wave 57 rules).
      if (!cfg.baseUrl) {
        return {
          success: false,
          message: 'Custom endpoint base URL required',
          models: []
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { 'Authorization': `Bearer ${cfg.apiKey}` } : {})
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        const models = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];

        return {
          success: true,
          message: `Found ${models.length} custom endpoint models`,
          models: models
            .filter((model: any) => model && typeof model.id === 'string' && model.id)
            .map((model: any) => ({
              id: model.id,
              name: model.name || model.id,
              provider: 'custom',
              capabilities: determineCapabilities(model.id),
              contextLength: model.context_length || 4096
            }))
        };
      } else {
        return {
          success: false,
          message: 'Custom endpoint API error',
          models: []
        };
      }
    } else if (provider === 'anthropic') {
      const cfg = resolveProviderConfig(settings, 'anthropic', configOverride);
      // Get Anthropic Claude models
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Anthropic API key required',
          models: []
        };
      }

      // Anthropic doesn't have a models endpoint, return known models
      return {
        success: true,
        message: 'Anthropic Claude models',
        models: [
          {
            id: 'claude-3-5-sonnet-20241022',
            name: 'Claude 3.5 Sonnet',
            provider: 'anthropic',
            capabilities: ['text-generation', 'vision', 'long-context', 'analysis'],
            contextLength: 200000
          },
          {
            id: 'claude-3-5-haiku-20241022',
            name: 'Claude 3.5 Haiku',
            provider: 'anthropic',
            capabilities: ['text-generation', 'vision', 'long-context'],
            contextLength: 200000
          },
          {
            id: 'claude-3-opus-20240229',
            name: 'Claude 3 Opus',
            provider: 'anthropic',
            capabilities: ['text-generation', 'vision', 'long-context', 'analysis'],
            contextLength: 200000
          },
          {
            id: 'claude-3-sonnet-20240229',
            name: 'Claude 3 Sonnet',
            provider: 'anthropic',
            capabilities: ['text-generation', 'vision', 'long-context'],
            contextLength: 200000
          }
        ]
      };
    }

    return {
      success: false,
      message: 'Unknown provider',
      models: []
    };
  } catch (error) {
    return {
      success: false,
      message: 'Failed to get models',
      models: [],
      error: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

function determineCapabilities(modelId: string): string[] {
  const capabilities = ['text-generation'];
  const id = modelId.toLowerCase();

  if (id.includes('vision') ||
      id.includes('vila') ||
      id.includes('llava') ||
      id.includes('multimodal')) {
    capabilities.push('vision');
    capabilities.push('image-analysis');
  }

  if (id.includes('plant') ||
      id.includes('agriculture') ||
      id.includes('botany')) {
    capabilities.push('plant-analysis');
    capabilities.push('classification');
  }

  if (id.includes('code') || id.includes('codellama')) {
    capabilities.push('code-generation');
  }

  if (id.includes('long') ||
      id.includes('32k') ||
      id.includes('16k') ||
      id.includes('8k')) {
    capabilities.push('long-context');
  }

  return capabilities;
}

export async function testAIConnection(settings: any, provider: string, configOverride?: Record<string, any>) {
  try {
    if (['grok', 'openclaw', 'hermes'].includes(provider)) {
      const auth = await providerAuthStatus(provider as 'grok' | 'openclaw' | 'hermes');
      const statuses = await refreshProviderHealth();
      const target = provider === 'grok' ? statuses.find((item) => item.name === 'openclaw') : statuses.find((item) => item.name === provider);
      const healthy = target?.health.status === 'healthy' && (provider === 'openclaw' || auth.authenticated);
      return {
        success: healthy,
        message: healthy ? `${provider} is connected through its native agent bridge` : `${provider} needs native OAuth login or is unavailable`,
        details: { managedAuth: true, authenticated: auth.authenticated, authSource: auth.source, provider: target?.name || provider, status: target?.health.status || 'unhealthy', next: healthy ? undefined : 'Use Connect OAuth in Settings, then Check.' }
      };
    }
    if (provider === 'lm-studio') {
      // LM Studio may require its local bearer token (newer LM Studio
      // versions do), so use the same authenticated probe as model discovery.
      const lmStudioConfig = resolveProviderConfig(settings, 'lm-studio', configOverride);
      const baseUrl = String(lmStudioConfig.url || 'http://localhost:1234')
        .replace(/\/(?:api\/)?v1\/?$/i, '')
        .replace(/\/api\/?$/i, '')
        .replace(/\/$/, '');
      const apiKey = usableSecret(lmStudioConfig.apiKey) || getLMStudioApiKey();
      let response: Response | null = null;
      for (const endpoint of [`${baseUrl}/v1/models`, `${baseUrl}/api/v1/models`]) {
        try {
          const candidate = await fetch(endpoint, {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
            },
            // A large local model can take several seconds to answer its
            // catalog probe while it is loading. Keep each attempt bounded,
            // then try the alternate LM Studio endpoint layout.
            signal: createTimeoutSignal(LM_STUDIO_CONNECTION_TIMEOUT_MS)
          });
          response = candidate;
          if (candidate.ok) break;
        } catch {
          // Try the alternate endpoint before reporting the provider offline.
        }
      }

      if (response?.ok) {
        const models = await response.json();
        const modelList = Array.isArray(models.data)
          ? models.data
          : Array.isArray(models.models)
            ? models.models
            : [];
        return {
          success: true,
          message: 'LM Studio connection successful',
          details: { availableModels: modelList.length }
        };
      } else {
        return {
          success: false,
          message: 'LM Studio connection failed',
          details: {
            status: response?.status,
            statusText: response?.statusText,
            error: response ? undefined : 'LM Studio did not respond on either supported models endpoint'
          }
        };
      }
    } else if (provider === 'openrouter') {
      const cfg = resolveProviderConfig(settings, 'openrouter', configOverride);
      // Test OpenRouter connection
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'OpenRouter API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'http://localhost:3000',
          'X-Title': 'CannaAI Pro'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const models = await response.json();
        return {
          success: true,
          message: 'OpenRouter connection successful',
          details: { availableModels: models.data?.length || 0 }
        };
      } else {
        return {
          success: false,
          message: 'OpenRouter connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
    } else if (provider === 'openai') {
      const cfg = resolveProviderConfig(settings, 'openai', configOverride);
      // Test OpenAI-compatible connection
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const models = await response.json();
        return {
          success: true,
          message: 'OpenAI-compatible connection successful',
          details: { availableModels: models.data?.length || 0 }
        };
      } else {
        return {
          success: false,
          message: 'OpenAI-compatible connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
    } else if (provider === 'gemini') {
      const cfg = resolveProviderConfig(settings, 'gemini', configOverride);
      // Test Gemini connection
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Gemini API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const models = await response.json();
        return {
          success: true,
          message: 'Gemini connection successful',
          details: {
            availableModels: models.data?.length || 3,
            note: 'Gemini uses OpenAI-compatible API format'
          }
        };
      } else {
        return {
          success: false,
          message: 'Gemini connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
    } else if (provider === 'groq') {
      const cfg = resolveProviderConfig(settings, 'groq', configOverride);
      // Test Groq connection
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Groq API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const models = await response.json();
        return {
          success: true,
          message: 'Groq connection successful',
          details: {
            availableModels: models.data?.length || 3,
            note: 'Groq uses OpenAI-compatible API with fast inference'
          }
        };
      } else {
        return {
          success: false,
          message: 'Groq connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
    } else if (provider === 'custom') {
      const cfg = resolveProviderConfig(settings, 'custom', configOverride);
      // Test custom OpenAI-compatible endpoint via its model catalog. No
      // API key is required (local endpoints); a configured key is sent,
      // and masked/empty overrides fall back to the saved key.
      if (!cfg.baseUrl) {
        return {
          success: false,
          message: 'Custom endpoint base URL required',
          details: { error: 'Missing base URL' }
        };
      }

      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { 'Authorization': `Bearer ${cfg.apiKey}` } : {})
        },
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        const modelList = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
        return {
          success: true,
          message: 'Custom endpoint connection successful',
          details: { availableModels: modelList.length }
        };
      } else {
        return {
          success: false,
          message: 'Custom endpoint connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
    } else if (provider === 'anthropic') {
      const cfg = resolveProviderConfig(settings, 'anthropic', configOverride);
      // Test Anthropic connection
      if (!cfg.apiKey) {
        return {
          success: false,
          message: 'Anthropic API key required',
          details: { error: 'Missing API key' }
        };
      }

      // Non-generative probe first: list models instead of spending a
      // completion. Some configured baseUrls are Claude Code proxies that
      // implement /messages without exposing /models, so a 404/405 there
      // means "route not implemented" (inconclusive), not a dead provider —
      // fall back to the minimal POST /messages probe and judge by it.
      // Auth failures (401/403) from /models are real failures: no fallback.
      const headers = {
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      };
      const response = await fetch(modelsUrl(cfg.baseUrl), {
        method: 'GET',
        headers,
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        return {
          success: true,
          message: 'Anthropic connection successful',
          details: {
            model: cfg.model,
            note: 'Anthropic uses custom API format (not OpenAI-compatible)'
          }
        };
      }

      if (response.status === 404 || response.status === 405) {
        const messagesUrl = `${String(cfg.baseUrl).replace(/\/+$/, '')}/messages`;
        const fallback = await fetch(messagesUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 1,
            messages: [
              { role: 'user', content: 'Hi' }
            ]
          }),
          signal: createTimeoutSignal(10000)
        });

        if (fallback.ok) {
          return {
            success: true,
            message: 'Anthropic connection successful',
            details: {
              model: cfg.model,
              note: 'Anthropic uses custom API format (not OpenAI-compatible)'
            }
          };
        }
        return {
          success: false,
          message: 'Anthropic connection failed',
          details: { status: fallback.status, statusText: fallback.statusText }
        };
      }

      return {
        success: false,
        message: 'Anthropic connection failed',
        details: { status: response.status, statusText: response.statusText }
      };
    }

    return {
      success: false,
      message: 'Unknown provider',
      details: {}
    };
  } catch (error) {
    return {
      success: false,
      message: 'Connection test failed',
      details: { error: error instanceof Error ? error.message : 'Unknown error' }
    };
  }
}
