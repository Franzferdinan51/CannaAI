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
  custom: { displayName: 'Custom endpoint', baseUrl: 'https://custom.example.test/v1', apiKey: 'saved-custom-key', model: 'saved-custom-model' },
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('anthropic test falls back when /models is unimplemented (wave 57 pass 3)', () => {
  const anthropicOverride = {
    apiKey: 'unsaved-anthropic-key',
    baseUrl: 'https://proxy.example.test/anthropic',
    model: 'claude-test-model',
  };

  test('/models 200 succeeds with no POST fallback', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    const result = await testAIConnection(savedSettings(), 'anthropic', anthropicOverride);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1] as any).method).toBe('GET');
  });

  test('/models 404 falls back to POST /messages and its success decides', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);
    const result = await testAIConnection(savedSettings(), 'anthropic', anthropicOverride);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [fallbackUrl, fallbackInit] = fetchMock.mock.calls[1] as any[];
    expect(fallbackUrl).toBe('https://proxy.example.test/anthropic/messages');
    expect(fallbackInit.method).toBe('POST');
    expect(fallbackInit.headers['x-api-key']).toBe('unsaved-anthropic-key');
    const body = JSON.parse(fallbackInit.body);
    expect(body.model).toBe('claude-test-model');
    expect(body.max_tokens).toBe(1);
    expect(body.messages).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  test('/models 405 falls back to POST /messages', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 405, json: async () => ({}) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);
    const result = await testAIConnection(savedSettings(), 'anthropic', anthropicOverride);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://proxy.example.test/anthropic/messages');
  });

  test('/models 404 with a failing fallback POST reports failure', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) } as Response)
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) } as Response);
    const result = await testAIConnection(savedSettings(), 'anthropic', anthropicOverride);

    expect(result.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('/models 401 is a real failure with no fallback POST', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValue({ ok: false, status: 401, json: async () => ({}) } as Response);
    const result = await testAIConnection(savedSettings(), 'anthropic', anthropicOverride);

    expect(result.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1] as any).method).toBe('GET');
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

describe('custom OpenAI-compatible provider probes (wave 59)', () => {
  test('getProviderModels lists GET {baseUrl}/models with the saved key', async () => {
    const fetchMock = mockFetchOk({ data: [{ id: 'custom-model-a' }, { id: 'custom-model-b' }] });
    const result = await getProviderModels(savedSettings(), 'custom');

    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://custom.example.test/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer ' + 'saved-custom-key');
    expect(result.models.map((m: any) => m.id)).toEqual(['custom-model-a', 'custom-model-b']);
    expect(result.models[0]).toEqual(expect.objectContaining({ provider: 'custom' }));
  });

  test('testAIConnection honors unsaved baseUrl and apiKey overrides', async () => {
    const fetchMock = mockFetchOk({ data: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }] });
    const result = await testAIConnection(savedSettings(), 'custom', {
      baseUrl: 'https://proxy.example.test/custom/v1/',
      apiKey: 'unsaved-custom-key',
    });

    expect(result.success).toBe(true);
    expect(result.details.availableModels).toBe(3);
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example.test/custom/v1/models');
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer ' + 'unsaved-custom-key');
  });

  test('masked override apiKey falls back to the saved key, never sent masked', async () => {
    const fetchMock = mockFetchOk({ data: [] });
    await testAIConnection(savedSettings(), 'custom', { apiKey: 'sk-***1234' });

    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBe('Bearer ' + 'saved-custom-key');
  });

  test('no apiKey configured still probes (keyless local endpoint)', async () => {
    const fetchMock = mockFetchOk({ data: [{ id: 'local-model' }] });
    const settings = savedSettings();
    settings.custom = { displayName: 'Local', baseUrl: 'http://localhost:9999/v1', apiKey: '', model: '' };
    const result = await getProviderModels(settings, 'custom');

    expect(result.success).toBe(true);
    expect((fetchMock.mock.calls[0][1] as any).headers.Authorization).toBeUndefined();
  });

  test('missing baseUrl fails honestly without fetching', async () => {
    const fetchMock = mockFetchOk();
    const settings = savedSettings();
    settings.custom = { displayName: 'Custom endpoint', baseUrl: '', apiKey: '', model: '' };
    const result = await testAIConnection(settings, 'custom');

    expect(result.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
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
