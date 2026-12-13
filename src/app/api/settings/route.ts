import { NextRequest, NextResponse } from 'next/server';
import { maskSettings, safeMergeSettings } from '@/lib/settings-security';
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
  bailian: {
    apiKey: process.env.ALIBABA_API_KEY || '',
    model: process.env.QWEN_MODEL || 'qwen-vl-max-latest',
    baseUrl: process.env.QWEN_BASE_URL || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'
  },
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
      settings: masked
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

        if (provider === 'lm-studio') {
          settings.lmStudio = safeMergeSettings(settings.lmStudio, config);
        } else if (provider === 'openrouter') {
          settings.openRouter = safeMergeSettings(settings.openRouter, config);
        } else if (provider === 'openai') {
          settings.openai = safeMergeSettings(settings.openai, config);
        } else if (provider === 'gemini') {
          settings.gemini = safeMergeSettings(settings.gemini, config);
        } else if (provider === 'groq') {
          settings.groq = safeMergeSettings(settings.groq, config);
        } else if (provider === 'anthropic') {
          settings.anthropic = safeMergeSettings(settings.anthropic, config);
        } else if (['grok', 'openclaw', 'hermes'].includes(provider)) {
          settings[provider] = safeMergeSettings(settings[provider], config);
        } else {
          return NextResponse.json(
            { error: 'Invalid provider' },
            { status: 400 }
          );
        }

        const providerPersisted = await persistSettings();
        return NextResponse.json({
          success: true,
          message: `${provider} settings updated successfully`,
          settings: maskSettings(settings[provider]),
          persistence: providerPersisted ? 'database' : 'memory'
        });

      case 'switch_provider':
        if (!provider) {
          return NextResponse.json(
            { error: 'Missing provider' },
            { status: 400 }
          );
        }

        if (!['lm-studio', 'openrouter', 'openai', 'gemini', 'groq', 'anthropic', 'grok', 'openclaw', 'hermes'].includes(provider)) {
          return NextResponse.json(
            { error: 'Invalid provider' },
            { status: 400 }
          );
        }

        settings.aiProvider = provider;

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

        const testResult = await testAIConnection(settings, provider, config);
        return NextResponse.json({
          success: testResult.success,
          message: testResult.message,
          details: testResult.details
        });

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
