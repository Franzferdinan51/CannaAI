/** @jest-environment node */

jest.mock('@/lib/prisma', () => ({
  prisma: {
    automationSetting: {
      findFirst: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({ id: 1 }),
    },
  },
}));

import { getProviderModels, testAIConnection } from '@/lib/settings-provider-probes';

const savedSettings = () => ({
  lmStudio: { url: 'http://localhost:1234', apiKey: 'saved-lm-key', model: '' },
  openRouter: { apiKey: 'saved-or-key', baseUrl: 'https://openrouter.ai/api/v1', model: 'saved-or-model' },
  openai: { apiKey: 'saved-openai-key', baseUrl: 'https://api.openai.com/v1', model: '' },
  gemini: { apiKey: 'saved-gemini-key', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.0-flash-exp' },
  groq: { apiKey: 'saved-groq-key', baseUrl: 'https://api.groq.com/openai/v1', model: '' },
  anthropic: { apiKey: 'saved-anthropic-key', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-20241022' },
});

function mockFetchOk(payload: any = { data: [{ id: 'test-chat-model' }] }) {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('provider probes honor unsaved config overrides (wave 57 #1)', () => {
  test('openrouter getProviderModels uses override apiKey and baseUrl', async () => {
    const fetchMock = mockFetchOk();
    const result = await getProviderModels(savedSettings(), 'openrouter', {
      apiKey: 'unsaved-or-key',
      baseUrl: 'https://proxy.example.test/or/v1',
    });

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example.test/or/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer unsaved-or-key');
  });

  test('openrouter testAIConnection uses override apiKey and baseUrl', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    const result = await testAIConnection(savedSettings(), 'openrouter', {
      apiKey: 'unsaved-or-key',
      baseUrl: 'https://proxy.example.test/or/v1/',
    });

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example.test/or/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer unsaved-or-key');
  });

  test('openai testAIConnection uses override apiKey and baseUrl', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    const result = await testAIConnection(savedSettings(), 'openai', {
      apiKey: 'unsaved-openai-key',
      baseUrl: 'https://proxy.example.test/openai/v1',
    });

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example.test/openai/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer unsaved-openai-key');
  });

  test('gemini getProviderModels normalizes baseUrl without trailing slash', async () => {
    const fetchMock = mockFetchOk({ data: [{ id: 'gemini-test-chat' }] });
    const result = await getProviderModels(savedSettings(), 'gemini', {
      apiKey: 'unsaved-gemini-key',
      baseUrl: 'https://proxy.example.test/gemini-openai',
    });

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example.test/gemini-openai/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer unsaved-gemini-key');
  });

  test('anthropic testAIConnection uses override and probes GET /models without a generative POST', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    const result = await testAIConnection(savedSettings(), 'anthropic', {
      apiKey: 'unsaved-anthropic-key',
      baseUrl: 'https://proxy.example.test/anthropic',
    });

    expect(result.success).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as any[];
    expect(url).toBe('https://proxy.example.test/anthropic/models');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers['x-api-key']).toBe('unsaved-anthropic-key');
  });
});

describe('masked api keys are treated as absent (wave 57 #2)', () => {
  test('openrouter override with masked apiKey falls back to the saved key', async () => {
    const fetchMock = mockFetchOk();
    await getProviderModels(savedSettings(), 'openrouter', { apiKey: 'sk-***1234' });

    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer saved-or-key');
  });

  test('openrouter override with empty apiKey falls back to the saved key', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    await testAIConnection(savedSettings(), 'openrouter', { apiKey: '' });

    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer saved-or-key');
  });

  test('lm-studio masked override apiKey falls back to the saved key, not getLMStudioApiKey', async () => {
    const fetchMock = mockFetchOk({ models: [{ key: 'local-chat-model' }] });
    const result = await getProviderModels(savedSettings(), 'lm-studio', {
      url: 'http://192.168.1.50:1234',
      apiKey: 'abc***xyz9',
    });

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('http://192.168.1.50:1234/api/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer saved-lm-key');
  });

  test('lm-studio testAIConnection masked override falls back to the saved key', async () => {
    const fetchMock = mockFetchOk({ data: [{ id: 'local-chat-model' }] });
    const result = await testAIConnection(savedSettings(), 'lm-studio', {
      url: 'http://192.168.1.50:1234/v1',
      apiKey: 'abc***xyz9',
    });

    expect(result.success).toBe(true);
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer saved-lm-key');
  });
});

describe('gemini/groq model failures are honest (wave 57 #13)', () => {
  test('gemini getProviderModels returns success:false on API failure', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response);
    const result = await getProviderModels(savedSettings(), 'gemini');
    expect(result.success).toBe(false);
    expect(result.models).toEqual([]);
  });

  test('groq getProviderModels returns success:false on API failure', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response);
    const result = await getProviderModels(savedSettings(), 'groq');
    expect(result.success).toBe(false);
    expect(result.models).toEqual([]);
  });
});
