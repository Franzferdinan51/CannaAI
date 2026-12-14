/** @jest-environment node */

const mockFindFirst = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    automationSetting: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
  },
}));

jest.mock('@/lib/ai-provider-hermes', () => ({
  checkHermes: jest.fn().mockResolvedValue({
    isAvailable: false,
    provider: 'hermes',
    reason: 'Hermes is not configured',
  }),
  executeWithHermes: jest.fn().mockRejectedValue(new Error('Hermes unavailable')),
}));

// Mocked so fallback-chain tests that reach OpenClaw fail cleanly
// instead of leaking the real executor's async spawn ENOENT.
jest.mock('@/lib/ai-provider-openclaw', () => ({
  checkOpenClaw: jest.fn().mockResolvedValue({
    isAvailable: false,
    provider: 'openclaw',
    reason: 'OpenClaw unavailable in tests',
  }),
  executeWithOpenClaw: jest.fn().mockRejectedValue(new Error('OpenClaw unavailable')),
}));

import {
  checkCustom,
  executeWithCustom,
  getPersistedCustomSettings,
  resetCustomConfigCache,
} from '@/lib/ai-provider-custom';
import {
  detectAvailableProviders,
  executeAIWithFallback,
  getProviderConfig,
} from '@/lib/ai-provider-detection';
import { resetPersistedJobModelsCache } from '@/lib/job-models';

const CUSTOM_BASE = 'https://custom.example.test/v1';

function storedSettings(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    updatedAt: new Date(),
    config: {
      aiProvider: 'lm-studio',
      custom: { baseUrl: CUSTOM_BASE, apiKey: 'custom-secret', model: 'custom-model-1' },
      jobModels: { chatModel: '', visionModel: '', agentModel: '' },
      ...overrides,
    },
  };
}

describe('custom provider runtime wiring (wave 59 pass 2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetCustomConfigCache();
    resetPersistedJobModelsCache();
    delete process.env.CUSTOM_BASE_URL;
    delete process.env.CUSTOM_API_KEY;
    delete process.env.CUSTOM_MODEL;
    delete process.env.CANNAAI_ALLOW_CLOUD_AI;
    process.env.OPENCLAW_AGENT_COMMAND = '/definitely/missing/cannaai-openclaw-test';
    mockFindFirst.mockResolvedValue(storedSettings());
  });

  describe('checkCustom availability = configured (baseUrl non-empty)', () => {
    test('configured custom endpoint is available', async () => {
      const result = await checkCustom();
      expect(result.isAvailable).toBe(true);
      expect(result.available).toBe(true);
      expect(result.provider).toBe('custom');
      expect(result.config).toEqual(expect.objectContaining({
        baseUrl: CUSTOM_BASE,
        apiKey: 'custom-secret',
        model: 'custom-model-1',
      }));
    });

    test('empty baseUrl is not configured', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        custom: { baseUrl: '', apiKey: '', model: '' },
      }));
      const result = await checkCustom();
      expect(result.isAvailable).toBe(false);
      expect(result.available).toBe(false);
      expect(result.reason).toContain('base URL not configured');
    });
  });

  describe('detection', () => {
    test('unselected configured custom appears in no detection chain; LM Studio stays primary (pass 3 gate)', async () => {
      // storedSettings() defaults to aiProvider 'lm-studio' with a
      // configured custom endpoint: configured but NOT selected.
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'local-chat-model' }] }),
      });

      const result = await detectAvailableProviders();

      expect(result.all.find((r: any) => r.provider === 'custom')).toBeUndefined();
      expect(result.fallback.find((r: any) => r.provider === 'custom')).toBeUndefined();
      expect(result.primary.provider).toBe('lmstudio');
    });

    test('unselected unconfigured custom is absent from detection entirely', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        custom: { baseUrl: '', apiKey: '', model: '' },
      }));
      (global.fetch as jest.Mock).mockRejectedValue(new Error('Connection refused'));

      const result = await detectAvailableProviders();

      expect(result.all.find((r: any) => r.provider === 'custom')).toBeUndefined();
      expect(result.primary.provider).toBe('fallback');
    });

    test('selected but unconfigured custom is reported unavailable, never primary', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        aiProvider: 'custom',
        custom: { baseUrl: '', apiKey: '', model: '' },
      }));
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'local-chat-model' }] }),
      });

      const result = await detectAvailableProviders();

      const custom = result.all.find((r: any) => r.provider === 'custom');
      expect(custom).toEqual(expect.objectContaining({ isAvailable: false }));
      expect(result.primary.provider).toBe('lmstudio');
    });

    test('persisted active custom becomes the detection primary', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({ aiProvider: 'custom' }));
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'local-chat-model' }] }),
      });

      const result = await detectAvailableProviders();

      expect(result.primary.provider).toBe('custom');
      expect(result.primary.isAvailable).toBe(true);
      expect(result.all[0].provider).toBe('custom');
    });
  });

  describe('getProviderConfig', () => {
    test('returns the persisted custom config', async () => {
      await getPersistedCustomSettings();
      const config = getProviderConfig('custom');
      expect(config.baseUrl).toBe(CUSTOM_BASE);
      expect(config.url).toBe(CUSTOM_BASE);
      expect(config.apiKey).toBe('custom-secret');
      expect(config.model).toBe('custom-model-1');
    });
  });

  describe('executeWithCustom request shape', () => {
    test('posts OpenAI-compatible chat completions with the bearer key', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'custom answer' } }] }),
      });

      const result = await executeWithCustom(
        [{ role: 'user', content: 'hello' }],
        {},
      );

      expect(result).toEqual({ content: 'custom answer', provider: 'custom', model: 'custom-model-1' });
      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe(`${CUSTOM_BASE}/chat/completions`);
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer custom-secret');
      const body = JSON.parse(init.body);
      expect(body.model).toBe('custom-model-1');
      expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
    });

    test('omits the Authorization header when no key is configured', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        custom: { baseUrl: CUSTOM_BASE, apiKey: '', model: 'keyless-model' },
      }));
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      });

      await executeWithCustom([{ role: 'user', content: 'hi' }], { model: 'caller-model' });

      const [, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(init.headers.Authorization).toBeUndefined();
      expect(JSON.parse(init.body).model).toBe('caller-model');
    });

    test('vision calls use the OpenAI-style image_url data-URL format', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'a plant' } }] }),
      });

      await executeWithCustom(
        [{ role: 'user', content: 'Inspect this leaf' }],
        { image: 'data:image/png;base64,rawbytes' },
      );

      const [, init] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(init.body);
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'Inspect this leaf' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,rawbytes' } },
      ]);
    });

    test('raw base64 images are wrapped as jpeg data URLs', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      });

      await executeWithCustom([{ role: 'user', content: 'look' }], { imageBase64: 'rawbytes' });

      const [, init] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(init.body);
      expect(body.messages[0].content[1]).toEqual({
        type: 'image_url',
        image_url: { url: 'data:image/jpeg;base64,rawbytes' },
      });
    });

    test('endpoint errors reject so the fallback chain can move on', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => 'boom',
      });

      await expect(executeWithCustom([{ role: 'user', content: 'hi' }], {}))
        .rejects.toThrow('Custom endpoint API error 500');
    });

    test('unconfigured custom fails fast without any fetch', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        custom: { baseUrl: '', apiKey: '', model: '' },
      }));

      await expect(executeWithCustom([{ role: 'user', content: 'hi' }], {}))
        .rejects.toThrow('base URL not configured');
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('fallback chain integration', () => {
    test('persisted active custom is tried first by executeAIWithFallback', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({ aiProvider: 'custom' }));
      (global.fetch as jest.Mock).mockImplementation(async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'custom first' } }] }),
      }));

      const result = await executeAIWithFallback([{ role: 'user', content: 'hi' }]);

      expect(result.provider).toBe('custom');
      expect(result.result).toBe('custom first');
      const firstUrl = (global.fetch as jest.Mock).mock.calls[0][0];
      expect(firstUrl).toBe(`${CUSTOM_BASE}/chat/completions`);
    });

    test('unselected custom is never attempted, even when every local provider fails (pass 3 gate)', async () => {
      // Configured custom endpoint would succeed — but it is NOT the
      // selected provider (storedSettings defaults to lm-studio), and
      // the local-only lock is on. It must receive no traffic at all.
      (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
        if (String(url).startsWith(CUSTOM_BASE)) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: 'custom should not run' } }] }) };
        }
        throw new Error('Connection refused');
      });

      let caught: any;
      try {
        await executeAIWithFallback([{ role: 'user', content: 'hi' }], { image: 'data:image/png;base64,raw' });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeDefined();
      expect(caught.attemptedProviders).not.toContain('custom');
      const urls = (global.fetch as jest.Mock).mock.calls.map((call: any[]) => String(call[0]));
      expect(urls.some((url: string) => url.startsWith(CUSTOM_BASE))).toBe(false);
    });

    test('explicit primaryProvider custom still selects it for that call when unselected persistently', async () => {
      (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
        if (String(url).startsWith(CUSTOM_BASE)) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: 'explicit custom' } }] }) };
        }
        throw new Error('Connection refused');
      });

      const result = await executeAIWithFallback(
        [{ role: 'user', content: 'hi' }],
        { primaryProvider: 'custom' },
      );

      expect(result.provider).toBe('custom');
      expect(result.result).toBe('explicit custom');
      const firstUrl = (global.fetch as jest.Mock).mock.calls[0][0];
      expect(String(firstUrl)).toBe(`${CUSTOM_BASE}/chat/completions`);
    });
  });
});
