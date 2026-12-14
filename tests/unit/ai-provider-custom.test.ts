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
    test('includes configured custom after the local providers; LM Studio stays primary when not selected', async () => {
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'local-chat-model' }] }),
      });

      const result = await detectAvailableProviders();

      const custom = result.all.find((r: any) => r.provider === 'custom');
      expect(custom).toEqual(expect.objectContaining({ isAvailable: true }));
      expect(result.primary.provider).toBe('lmstudio');
      // Custom sits after lmstudio/openclaw/hermes in the reported order.
      const order = result.all.map((r: any) => r.provider);
      expect(order.indexOf('custom')).toBeGreaterThan(order.indexOf('hermes'));
    });

    test('excludes custom availability when it is not configured', async () => {
      mockFindFirst.mockResolvedValue(storedSettings({
        custom: { baseUrl: '', apiKey: '', model: '' },
      }));
      (global.fetch as jest.Mock).mockRejectedValue(new Error('Connection refused'));

      const result = await detectAvailableProviders();

      const custom = result.all.find((r: any) => r.provider === 'custom');
      expect(custom).toEqual(expect.objectContaining({ isAvailable: false }));
      expect(result.primary.provider).toBe('fallback');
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
  });
});
