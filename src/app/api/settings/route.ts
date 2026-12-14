import { NextRequest, NextResponse } from 'next/server';
import { isMaskedValue, maskSettings, safeMergeSettings } from '@/lib/settings-security';
import { normalizeJobModels, resetPersistedJobModelsCache, seedPersistedJobModelsCache, resolveVisionModel } from '@/lib/job-models';
import { primeCustomConfigCache } from '@/lib/ai-provider-custom';
import { prisma } from '@/lib/prisma';
import { getLiveLmStudioStatus } from '@/lib/lmstudio-status';
import { markUnprobedProviders } from '@/lib/provider-status';
import { getProviderModels, testAIConnection } from '@/lib/settings-provider-probes';
import { getLogger } from '@/lib/logger';

// Export configuration for dual-mode compatibility
export const dynamic = 'auto';
export const revalidate = false;

/**
 * Default Settings Configuration
 *
 * Environment Variables Supported:
 * - GEMINI_API_KEY, GEMINI_MODEL, GEMINI_BASE_URL
 * - GROQ_API_KEY, GROQ_MODEL, GROQ_BASE_URL
 * - ANTHROPIC_API_KEY, ANTHROPIC_MODEL, ANTHROPIC_BASE_URL
 * - OPENROUTER_API_KEY, OPENROUTER_MODEL
 * - LM_STUDIO_URL
 *
 * Custom Base URLs allow using proxy services like:
 * - https://ai.gigamind.dev/claude-code (Claude via GigaMind)
 * - https://api.z.ai/api/anthropic (Claude via Z.AI)
 */

// Default settings
const defaultSettings = {
  // Keep the settings UI aligned with the runtime chain: LM Studio is the
  // local-first provider, while OpenClaw/Hermes remain agent fallbacks.
  aiProvider: 'lm-studio',
  lmStudio: {
    url: 'http://localhost:1234',
    apiKey: '',
    // Resolve the model currently loaded in LM Studio at request time.
    model: ''
  },
  openRouter: {
    apiKey: process.env.OPENROUTER_API_KEY || '',
    model: 'nvidia/nemotron-nano-12b-v2-vl:free',  // FREE backup model
    baseUrl: 'https://openrouter.ai/api/v1'
  },
  openai: {
    apiKey: '',
    model: '',
    baseUrl: 'https://api.openai.com/v1'
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-2.0-flash-exp',
    baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/'
  },
  groq: {
    apiKey: process.env.GROQ_API_KEY || '',
    model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    baseUrl: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1'
  },
  grok: {
    apiKey: '',
    model: process.env.XAI_MODEL || 'grok-4.20-0309-reasoning',
    baseUrl: 'openclaw://xai',
    managedAuth: true
  },
  openclaw: {
    apiKey: '',
    model: process.env.OPENCLAW_MODEL || '',
    baseUrl: 'openclaw://gateway/acp',
    transport: 'acp',
    managedAuth: true
  },
  hermes: {
    apiKey: '',
    model: process.env.HERMES_MODEL || '',
    baseUrl: process.env.HERMES_API_URL || 'http://127.0.0.1:8642/v1',
    transport: 'hermes-api-server',
    managedAuth: true
  },
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-20241022',
    baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://ai.gigamind.dev/claude-code'
  },
  custom: {
    displayName: 'Custom endpoint',
    baseUrl: '',
    apiKey: '',
    model: ''
  },
  jobModels: {
    chatModel: '',
    visionModel: '',
    agentModel: ''
  },
  providerHealth: {} as Record<string, ProviderHealthEntry>,
  notifications: {
    enabled: true,
    sound: false,
    desktop: true
  },
  units: {
    temperature: 'fahrenheit',
    weight: 'grams'
  }
};

// Provider ids used by the API map to settings-object keys.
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

/** Last connection-test reading per provider, persisted in settings (wave 59). */
interface ProviderHealthEntry {
  status: 'connected' | 'failed';
  latencyMs: number;
  modelCount?: number;
  testedAt: string;
  error?: string;
}

function recordProviderHealth(
  provider: string,
  result: { success: boolean; message?: string; details?: Record<string, any> },
  latencyMs: number,
): ProviderHealthEntry {
  const modelCount = typeof result.details?.availableModels === 'number'
    ? result.details.availableModels
    : undefined;
  const entry: ProviderHealthEntry = {
    status: result.success ? 'connected' : 'failed',
    latencyMs,
    ...(modelCount !== undefined ? { modelCount } : {}),
    testedAt: new Date().toISOString(),
    ...(!result.success
      ? { error: String(result.details?.error || result.message || 'Connection test failed') }
      : {}),
  };
  settings.providerHealth = {
    ...(settings.providerHealth && typeof settings.providerHealth === 'object' ? settings.providerHealth : {}),
    [provider]: entry,
  };
  return entry;
}

/**
 * Is a provider configured enough to be worth a connection test?
 * LM Studio and the managed-auth agents are always probed (their probe
 * decides); cloud providers need a real key; custom needs a base URL.
 */
function isProviderConfigured(provider: string, section: any): boolean {
  if (provider === 'lm-studio') return true;
  if (['grok', 'openclaw', 'hermes'].includes(provider)) return true;
  if (provider === 'custom') {
    return typeof section?.baseUrl === 'string' && section.baseUrl.trim().length > 0;
  }
  const apiKey = typeof section?.apiKey === 'string' ? section.apiKey.trim() : '';
  return apiKey.length > 0 && !isMaskedValue(apiKey);
}

let settings: any = { ...defaultSettings };
let settingsLoaded = false;
let settingsRecordId = 1;
const SETTINGS_DATABASE_TIMEOUT_MS = 2000;

async function withSettingsDatabaseTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Settings database operation timed out after ${SETTINGS_DATABASE_TIMEOUT_MS}ms`)), SETTINGS_DATABASE_TIMEOUT_MS);
      timer.unref?.();
    });
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function loadSettings(): Promise<void> {
  if (settingsLoaded) return;
  try {
    const stored = await withSettingsDatabaseTimeout(
      prisma.automationSetting.findFirst({ orderBy: { updatedAt: 'desc' } }),
    );
    if (stored?.config && typeof stored.config === 'object' && !Array.isArray(stored.config)) {
      settings = safeMergeSettings(defaultSettings, stored.config);
      if (settings.lmStudio?.model === 'llama-3-8b-instruct') {
        settings.lmStudio.model = '';
      }
      settingsRecordId = stored.id;
    }
  } catch (error) {
    // Keep development/static installs usable before the Prisma schema exists.
    getLogger().warn('settings_durable_unavailable', { error: error instanceof Error ? error.message : 'unknown' });
  } finally {
    settingsLoaded = true;
  }
}

async function persistSettings(): Promise<boolean> {
  try {
    await withSettingsDatabaseTimeout(
      prisma.automationSetting.upsert({
        where: { id: settingsRecordId },
        update: { config: settings },
        create: { id: settingsRecordId, config: settings },
      }),
    );
    return true;
  } catch (error) {
    getLogger().warn('settings_persist_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return false;
  }
}

export async function GET() {
  // For static export, provide client-side compatibility response
  const isStaticExport = process.env.BUILD_MODE === 'static';
  if (isStaticExport) {
    return NextResponse.json({
      success: false,
      message: 'This API is handled client-side in static export mode.',
      clientSide: true,
      buildMode: 'static'
    });
  }

  try {
    await loadSettings();
    // Every provider's stored `connected` is a seed-time value, not a
    // live reading. lmStudio gets the live probe overlaid below; the
    // rest are marked not-probed (connected: null) instead of parroting
    // the stored boolean as if it were measured (see
    // @/lib/provider-status).
    const masked = markUnprobedProviders(maskSettings(settings));
    // The stored config's lmStudio.connected is a seed-time value, not a
    // live reading — overlay the live probe so this payload stops
    // reporting "disconnected" while LM Studio is up (see
    // @/lib/lmstudio-status).
    if (masked.lmStudio && typeof masked.lmStudio === 'object' && !Array.isArray(masked.lmStudio)) {
      masked.lmStudio = { ...masked.lmStudio, ...(await getLiveLmStudioStatus()) };
    }
    return NextResponse.json({
      success: true,
      settings: masked,
      // Effective vision pin with its source (wave 59), so the Settings UI
      // can show "from settings" vs "from server env" without guessing.
      effectiveVisionModel: resolveVisionModel(settings),
    });
  } catch (error) {
    getLogger().error('settings_get_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      { error: 'Failed to fetch settings' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  // For static export, provide client-side compatibility response
  const isStaticExport = process.env.BUILD_MODE === 'static';
  if (isStaticExport) {
    return NextResponse.json({
      success: false,
      message: 'This API is handled client-side in static export mode.',
      clientSide: true,
      buildMode: 'static'
    });
  }

  try {
    await loadSettings();
    const body = await request.json();
    const { action, provider, config } = body;

    switch (action) {
      case 'update_provider':
        if (!provider || !config) {
          return NextResponse.json(
            { error: 'Missing provider or config' },
            { status: 400 }
          );
        }

        const settingsKey = PROVIDER_SETTINGS_KEYS[provider];
        if (!settingsKey) {
          return NextResponse.json(
            { error: 'Invalid provider' },
            { status: 400 }
          );
        }

        settings[settingsKey] = safeMergeSettings(settings[settingsKey], config);

        // Keep the runtime custom adapter in step with a memory-only
        // save: prime its cache from the just-saved section so the new
        // endpoint is callable even when the database write failed.
        if (provider === 'custom') {
          primeCustomConfigCache(settings.custom || {}, settings.aiProvider);
        }

        const providerPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: `${provider} settings updated successfully`,
          settings: maskSettings(settings[settingsKey]),
          persistence: providerPersisted ? 'database' : 'memory'
        });

      case 'switch_provider':
        if (!provider) {
          return NextResponse.json(
            { error: 'Missing provider' },
            { status: 400 }
          );
        }

        if (!['lm-studio', 'openrouter', 'openai', 'gemini', 'groq', 'anthropic', 'grok', 'openclaw', 'hermes', 'custom'].includes(provider)) {
          return NextResponse.json(
            { error: 'Invalid provider' },
            { status: 400 }
          );
        }

        settings.aiProvider = provider;

        // A switch to/from the custom endpoint must reach the runtime
        // detection/execution promotion even on a memory-only save.
        primeCustomConfigCache(settings.custom || {}, settings.aiProvider);

        const switchPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: `Switched to ${provider}`,
          currentProvider: settings.aiProvider,
          persistence: switchPersisted ? 'database' : 'memory'
        });

      case 'update_notifications':
        if (!config) {
          return NextResponse.json(
            { error: 'Missing config' },
            { status: 400 }
          );
        }

        settings.notifications = { ...settings.notifications, ...config };

        const notificationPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: 'Notification settings updated',
          notifications: settings.notifications,
          persistence: notificationPersisted ? 'database' : 'memory'
        });

      case 'update_units':
        if (!config) {
          return NextResponse.json(
            { error: 'Missing config' },
            { status: 400 }
          );
        }

        settings.units = { ...settings.units, ...config };

        const unitsPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: 'Unit settings updated',
          units: settings.units,
          persistence: unitsPersisted ? 'database' : 'memory'
        });

      case 'update_section': {
        const allowedSections = ['system', 'display', 'data', 'integrations'] as const;
        if (!allowedSections.includes(config?.section as typeof allowedSections[number]) || !config?.values) {
          return NextResponse.json(
            { error: 'Missing or invalid settings section' },
            { status: 400 }
          );
        }

        const section = config.section as typeof allowedSections[number];
        settings[section] = safeMergeSettings(settings[section] || {}, config.values);
        const sectionPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: `${section} settings updated`,
          settings: maskSettings(settings[section]),
          persistence: sectionPersisted ? 'database' : 'memory'
        });
      }

      case 'test_connection':
        if (!provider) {
          return NextResponse.json(
            { error: 'Missing provider' },
            { status: 400 }
          );
        }

        const testStartedAt = Date.now();
        const testResult = await testAIConnection(settings, provider, config);
        const health = recordProviderHealth(provider, testResult, Date.now() - testStartedAt);
        const healthPersisted = await persistSettings();
        return NextResponse.json({
          success: testResult.success,
          message: testResult.message,
          details: testResult.details,
          health,
          providerHealth: settings.providerHealth,
          persistence: healthPersisted ? 'database' : 'memory'
        });

      case 'test_all_providers': {
        // Sequential, like the serialized saves: one probe at a time so a
        // test-all never stamps every provider at once. Results persist
        // into settings.providerHealth in a single write at the end.
        const results: Record<string, ProviderHealthEntry> = {};
        for (const provider of Object.keys(PROVIDER_SETTINGS_KEYS)) {
          const section = settings[PROVIDER_SETTINGS_KEYS[provider]];
          if (!isProviderConfigured(provider, section)) continue;
          const startedAt = Date.now();
          const result = await testAIConnection(settings, provider);
          results[provider] = recordProviderHealth(provider, result, Date.now() - startedAt);
        }
        const testAllPersisted = await persistSettings();
        return NextResponse.json({
          success: Object.values(results).every((entry) => entry.status === 'connected'),
          results,
          providerHealth: settings.providerHealth,
          persistence: testAllPersisted ? 'database' : 'memory'
        });
      }

      case 'update_job_models': {
        if (!config || typeof config !== 'object') {
          return NextResponse.json(
            { error: 'Missing config' },
            { status: 400 }
          );
        }

        settings.jobModels = normalizeJobModels({
          ...(settings.jobModels && typeof settings.jobModels === 'object' ? settings.jobModels : {}),
          ...config,
        });
        const jobModelsPersisted = await persistSettings();
        // Let analyze/health/chat see the new picks immediately. On a
        // successful persist, reset so the next read reloads them from
        // the database (and any memory-only override is cleared); on
        // a memory-only save, seed the non-expiring override with the
        // in-memory picks instead, or a later reload would discard
        // the edit in favour of the stale database picks.
        if (jobModelsPersisted) {
          resetPersistedJobModelsCache();
        } else {
          seedPersistedJobModelsCache(settings.jobModels);
        }
        return NextResponse.json({
          success: true,
          message: 'Per-job model picks updated',
          jobModels: settings.jobModels,
          effectiveVisionModel: resolveVisionModel(settings),
          persistence: jobModelsPersisted ? 'database' : 'memory'
        });
      }

      case 'get_models':
        // Get models for a specific provider
        if (!provider) {
          return NextResponse.json(
            { error: 'Missing provider' },
            { status: 400 }
          );
        }

        const modelsResult = await getProviderModels(settings, provider, config);
        return NextResponse.json({
          success: modelsResult.success,
          models: modelsResult.models,
          provider: provider,
          count: modelsResult.models.length,
          message: modelsResult.message
        });

      default:
        return NextResponse.json(
          { error: 'Invalid action' },
          { status: 400 }
        );
    }

  } catch (error) {
    getLogger().error('settings_post_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 }
    );
  }
}
