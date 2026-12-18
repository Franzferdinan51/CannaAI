/**
 * Provider connection-test probe for the settings API.
 * Extracted from src/lib/settings-provider-probes.ts (wave 63);
 * behavior is unchanged. settings-provider-probes re-exports
 * testAIConnection so existing callers are unchanged.
 */
import { refreshProviderHealth } from '@/lib/ai-provider-detection';
import { providerAuthStatus } from '@/lib/provider-auth';
import { getLMStudioApiKey } from '@/lib/ai-provider-lmstudio';
import { createTimeoutSignal } from '@/lib/abort-signal';
import {
  LM_STUDIO_CONNECTION_TIMEOUT_MS,
  modelsUrl,
  resolveProviderConfig,
  usableSecret,
} from './settings-provider-shared';

export function determineCapabilities(modelId: string): string[] {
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
