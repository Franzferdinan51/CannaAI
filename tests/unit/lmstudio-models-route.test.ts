/** @jest-environment node */

const mockFindFirst = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    automationSetting: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
  },
}));

import { GET } from '@/app/api/lmstudio/models/route';

describe('/api/lmstudio/models explicit URL probes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindFirst.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('does not scan the local filesystem when the endpoint is unavailable', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('connection refused'));

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
    ) as any);

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual(expect.objectContaining({
      status: 'unavailable',
      lmStudioRunning: false,
      models: [],
      message: 'LM Studio is not reachable at the configured URL.',
    }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('uses the saved settings key when a URL override carries a masked key (wave 57 pass 3)', async () => {
    const savedLmKey = 'saved-lmstudio-key';
    mockFindFirst.mockResolvedValue({
      config: { lmStudio: { url: 'http://127.0.0.1:1234', apiKey: savedLmKey } },
    });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'authenticated-model' }] }),
    } as Response);

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
      { headers: { 'X-LM-Studio-API-Key': 'sk-***1234' } },
    ) as any);

    expect(result.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:1234/api/v1/models');
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ Authorization: `Bearer ${savedLmKey}` });
  });

  test('uses the saved settings key when a URL override carries no key (wave 57 pass 3)', async () => {
    const savedLmKey = 'saved-lmstudio-key';
    mockFindFirst.mockResolvedValue({
      config: { lmStudio: { url: 'http://127.0.0.1:1234', apiKey: savedLmKey } },
    });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'authenticated-model' }] }),
    } as Response);

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
    ) as any);

    expect(result.status).toBe(200);
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ Authorization: `Bearer ${savedLmKey}` });
  });

  test('preserves native vision capability metadata for Settings', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [{
          key: 'ornith-1.5-35b-a3b',
          type: 'llm',
          capabilities: { vision: true },
        }],
      }),
    } as Response);

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
    ) as any);
    const body = await result.json();

    expect(result.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:1234/api/v1/models');
    expect(body.models[0]).toEqual(expect.objectContaining({
      id: 'ornith-1.5-35b-a3b',
      capabilities: expect.arrayContaining(['vision', 'image-analysis']),
    }));
  });

  test('uses an API key supplied by the Settings probe without putting it in the URL', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'authenticated-model' }] }),
    } as Response);

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
      { headers: { 'X-LM-Studio-API-Key': 'settings-token' } },
    ) as any);

    expect(result.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:1234/api/v1/models');
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ Authorization: 'Bearer settings-token' });
    expect(fetchMock.mock.calls[0][0]).not.toContain('settings-token');
  });

  test('falls back when the native catalog has no chat-capable models', async () => {
    const nativeResponse = new Response(JSON.stringify({ models: [
      { key: 'text-embedding-model', type: 'embedding' },
      { key: 'qwen3-reranker-0.6b', type: 'llm' },
    ] }), { status: 200 });
    const openAIResponse = new Response(JSON.stringify({ data: [{ id: 'chat-model' }] }), { status: 200 });
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(nativeResponse)
      .mockResolvedValueOnce(openAIResponse);

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
    ) as any);

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual(expect.objectContaining({
      source: 'remote-api',
      models: [expect.objectContaining({ id: 'chat-model' })],
    }));
    expect(fetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:1234/v1/models');
  });

  test('does not treat an empty compatibility catalog as a connected provider', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [] }), { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));

    const result = await GET(new Request(
      'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
    ) as any);

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual(expect.objectContaining({
      status: 'unavailable',
      lmStudioRunning: false,
      models: [],
    }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('uses a fallback timeout signal when AbortSignal.timeout is unavailable', async () => {
    const originalTimeout = (AbortSignal as typeof AbortSignal & {
      timeout?: (milliseconds: number) => AbortSignal;
    }).timeout;
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: undefined });
    try {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ models: [{ key: 'local-model', capabilities: { vision: false } }] }),
      } as Response);

      const result = await GET(new Request(
        'http://localhost/api/lmstudio/models?url=http%3A%2F%2F127.0.0.1%3A1234',
      ) as any);

      expect(result.status).toBe(200);
      expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: originalTimeout });
    }
  });
});
