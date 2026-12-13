import { refreshProviderHealth } from '@/lib/ai-provider-detection';
import { providerAuthStatus } from '@/lib/provider-auth';
import { getLMStudioApiKey } from '@/lib/ai-provider-lmstudio';
import { createTimeoutSignal } from '@/lib/abort-signal';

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
      const lmStudioConfig = configOverride && typeof configOverride === 'object'
        ? configOverride
        : settings.lmStudio;
      const baseUrl = String(lmStudioConfig.url || 'http://localhost:1234')
        .replace(/\/(?:api\/)?v1\/?$/i, '')
        .replace(/\/api\/?$/i, '')
        .replace(/\/$/, '');
      const apiKey = lmStudioConfig.apiKey || getLMStudioApiKey();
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
      // Get OpenRouter models
      if (!settings.openRouter.apiKey) {
        return {
          success: false,
          message: 'OpenRouter API key required',
          models: []
        };
      }

      const response = await fetch(`${settings.openRouter.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.openRouter.apiKey}`,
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
      // Get OpenAI-compatible models
      if (!settings.openai.apiKey) {
        return {
          success: false,
          message: 'API key required',
          models: []
        };
      }

      const response = await fetch(`${settings.openai.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.openai.apiKey}`,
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
      // Get Google Gemini models
      if (!settings.gemini.apiKey) {
        return {
          success: false,
          message: 'Gemini API key required',
          models: []
        };
      }

      // Gemini uses OpenAI-compatible API
      const response = await fetch(`${settings.gemini.baseUrl}models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.gemini.apiKey}`,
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
        // Return known models even if API fails
        return {
          success: true,
          message: 'Using default Gemini models',
          models: [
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
          ]
        };
      }
    } else if (provider === 'groq') {
      // Get Groq models
      if (!settings.groq.apiKey) {
        return {
          success: false,
          message: 'Groq API key required',
          models: []
        };
      }

      // Groq uses OpenAI-compatible API
      const response = await fetch(`${settings.groq.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.groq.apiKey}`,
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
        // Return known models even if API fails
        return {
          success: true,
          message: 'Using default Groq models',
          models: [
            {
              id: 'llama-3.3-70b-versatile',
              name: 'Llama 3.3 70B Versatile',
              provider: 'groq',
              capabilities: ['text-generation', 'long-context'],
              contextLength: 32768
            },
            {
              id: 'mixtral-8x7b-32768',
              name: 'Mixtral 8x7B',
              provider: 'groq',
              capabilities: ['text-generation', 'long-context'],
              contextLength: 32768
            },
            {
              id: 'llama-3.1-70b-versatile',
              name: 'Llama 3.1 70B Versatile',
              provider: 'groq',
              capabilities: ['text-generation', 'long-context'],
              contextLength: 131072
            }
          ]
        };
      }
    } else if (provider === 'anthropic') {
      // Get Anthropic Claude models
      if (!settings.anthropic.apiKey) {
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
      const lmStudioConfig = configOverride && typeof configOverride === 'object'
        ? { ...settings.lmStudio, ...configOverride }
        : settings.lmStudio;
      const baseUrl = String(lmStudioConfig.url || 'http://localhost:1234')
        .replace(/\/(?:api\/)?v1\/?$/i, '')
        .replace(/\/api\/?$/i, '')
        .replace(/\/$/, '');
      const apiKey = lmStudioConfig.apiKey || getLMStudioApiKey();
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
      // Test OpenRouter connection
      if (!settings.openRouter.apiKey) {
        return {
          success: false,
          message: 'OpenRouter API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(`${settings.openRouter.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.openRouter.apiKey}`,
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
      // Test OpenAI-compatible connection
      if (!settings.openai.apiKey) {
        return {
          success: false,
          message: 'API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(`${settings.openai.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.openai.apiKey}`,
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
      // Test Gemini connection
      if (!settings.gemini.apiKey) {
        return {
          success: false,
          message: 'Gemini API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(`${settings.gemini.baseUrl}models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.gemini.apiKey}`,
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
      // Test Groq connection
      if (!settings.groq.apiKey) {
        return {
          success: false,
          message: 'Groq API key required',
          details: { error: 'Missing API key' }
        };
      }

      const response = await fetch(`${settings.groq.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${settings.groq.apiKey}`,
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
    } else if (provider === 'anthropic') {
      // Test Anthropic connection
      if (!settings.anthropic.apiKey) {
        return {
          success: false,
          message: 'Anthropic API key required',
          details: { error: 'Missing API key' }
        };
      }

      // Test with a minimal request to Anthropic API
      const response = await fetch(`${settings.anthropic.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': settings.anthropic.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: settings.anthropic.model,
          max_tokens: 10,
          messages: [
            { role: 'user', content: 'Hello' }
          ]
        }),
        signal: createTimeoutSignal(10000)
      });

      if (response.ok) {
        return {
          success: true,
          message: 'Anthropic connection successful',
          details: {
            model: settings.anthropic.model,
            note: 'Anthropic uses custom API format (not OpenAI-compatible)'
          }
        };
      } else {
        return {
          success: false,
          message: 'Anthropic connection failed',
          details: { status: response.status, statusText: response.statusText }
        };
      }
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
