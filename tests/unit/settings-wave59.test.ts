/** @jest-environment node */

const mockFindFirst = jest.fn();
const mockUpsert = jest.fn();
const mockTestAIConnection = jest.fn();
const mockGetProviderModels = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    automationSetting: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      upsert: (...args: unknown[]) => mockUpsert(...args),
    },
  },
}));

jest.mock('@/lib/settings-provider-probes', () => ({
  testAIConnection: (...args: unknown[]) => mockTestAIConnection(...args),
  getProviderModels: (...args: unknown[]) => mockGetProviderModels(...args),
}));

jest.mock('@/lib/lmstudio-status', () => ({
  getLiveLmStudioStatus: jest.fn().mockResolvedValue({}),
}));

import { GET, POST } from '@/app/api/settings/route';
import { getPersistedJobModels, resetPersistedJobModelsCache } from '@/lib/job-models';

function post(body: Record<string, unknown>) {
  return POST(new Request('http://localhost/api/settings', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }) as any);
}

describe('/api/settings wave 59: custom provider, providerHealth, jobModels', () => {
  let probeEvents: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    probeEvents = [];
    mockFindFirst.mockResolvedValue({ id: 7, config: { aiProvider: 'lm-studio' }, updatedAt: new Date() });
    mockUpsert.mockResolvedValue({ id: 7 });
    mockTestAIConnection.mockImplementation(async (_settings: unknown, provider: string) => {
      probeEvents.push(`start:${provider}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      probeEvents.push(`end:${provider}`);
      return {
        success: provider !== 'groq',
        message: `${provider} probe`,
        details: { availableModels: provider === 'custom' ? 3 : 2 },
      };
    });
    mockGetProviderModels.mockResolvedValue({ success: true, message: 'ok', models: [] });
  });

  test('update_provider persists the custom section under the custom settings key', async () => {
    const response = await post({
      action: 'update_provider',
      provider: 'custom',
      config: {
        displayName: 'My endpoint',
        baseUrl: 'https://endpoint.example.test/v1',
        apiKey: 'custom-live-secret',
        model: 'custom-model-1',
      },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.persistence).toBe('database');
    expect(body.settings).toEqual(expect.objectContaining({
      displayName: 'My endpoint',
      baseUrl: 'https://endpoint.example.test/v1',
      apiKey: 'cus***cret',
      model: 'custom-model-1',
    }));
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {
        config: expect.objectContaining({
          custom: expect.objectContaining({
            displayName: 'My endpoint',
            baseUrl: 'https://endpoint.example.test/v1',
            apiKey: 'custom-live-secret',
          }),
        }),
      },
    }));
  });

  test('switch_provider accepts custom as the active provider', async () => {
    const response = await post({ action: 'switch_provider', provider: 'custom' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.currentProvider).toBe('custom');
  });

  test('test_connection records providerHealth and persists it in the settings blob', async () => {
    const response = await post({ action: 'test_connection', provider: 'custom' });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.health).toEqual(expect.objectContaining({
      status: 'connected',
      latencyMs: expect.any(Number),
      modelCount: 3,
      testedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    }));
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {
        config: expect.objectContaining({
          providerHealth: expect.objectContaining({
            custom: expect.objectContaining({ status: 'connected', modelCount: 3 }),
          }),
        }),
      },
    }));

    // And it comes back on a settings fetch (survives reload).
    const getBody = await (await GET()).json();
    expect(getBody.settings.providerHealth.custom).toEqual(expect.objectContaining({
      status: 'connected',
      modelCount: 3,
    }));
    expect(getBody.settings.custom.baseUrl).toBe('https://endpoint.example.test/v1');
  });

  test('test_all_providers runs configured probes sequentially and persists every result', async () => {
    const response = await post({ action: 'test_all_providers' });
    const body = await response.json();

    expect(response.status).toBe(200);
    // Custom (configured above), LM Studio, and the managed-auth agents are
    // probed; order in the blob follows the provider map. No overlaps:
    // every start is closed by its end before the next start.
    expect(Object.keys(body.results)).toEqual(expect.arrayContaining(['custom', 'lm-studio', 'grok', 'openclaw', 'hermes']));
    for (let i = 0; i < probeEvents.length; i += 2) {
      expect(probeEvents[i]).toMatch(/^start:/);
      expect(probeEvents[i + 1]).toBe(`end:${probeEvents[i].slice('start:'.length)}`);
    }
    expect(body.providerHealth.custom.status).toBe('connected');
    expect(body.providerHealth['lm-studio']).toEqual(expect.objectContaining({ status: 'connected' }));
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {
        config: expect.objectContaining({
          providerHealth: expect.objectContaining({
            custom: expect.objectContaining({ status: 'connected' }),
          }),
        }),
      },
    }));
  });

  test('update_job_models persists picks and reports the effective vision source', async () => {
    const response = await post({
      action: 'update_job_models',
      config: { chatModel: 'chat-pick', visionModel: 'vision-pick', agentModel: 'agent-pick' },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.jobModels).toEqual({ chatModel: 'chat-pick', visionModel: 'vision-pick', agentModel: 'agent-pick' });
    expect(body.effectiveVisionModel).toEqual({ model: 'vision-pick', source: 'settings' });
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {
        config: expect.objectContaining({
          jobModels: { chatModel: 'chat-pick', visionModel: 'vision-pick', agentModel: 'agent-pick' },
        }),
      },
    }));

    // Clearing the vision pick falls back to the env pin, source and all.
    const priorVision = process.env.LM_STUDIO_VISION_MODEL;
    process.env.LM_STUDIO_VISION_MODEL = 'env-vision-model';
    try {
      const cleared = await (await post({
        action: 'update_job_models',
        config: { visionModel: '' },
      })).json();
      expect(cleared.jobModels.visionModel).toBe('');
      expect(cleared.effectiveVisionModel).toEqual({ model: 'env-vision-model', source: 'env' });
    } finally {
      if (priorVision === undefined) delete process.env.LM_STUDIO_VISION_MODEL;
      else process.env.LM_STUDIO_VISION_MODEL = priorVision;
    }
  });

  test('GET reports the effective vision model with its source', async () => {
    const body = await (await GET()).json();
    expect(body.effectiveVisionModel).toEqual(expect.objectContaining({ source: expect.any(String) }));
    expect(body.settings.jobModels).toEqual(expect.objectContaining({ chatModel: 'chat-pick' }));
  });
  test('failed update_job_models save keeps the new picks visible to runtime resolution', async () => {
    // Database still holds the old (empty) picks; the upsert now fails,
    // so the save is memory-only.
    resetPersistedJobModelsCache();
    mockFindFirst.mockResolvedValue({ id: 7, config: { aiProvider: 'lm-studio', jobModels: { chatModel: '', visionModel: '', agentModel: '' } }, updatedAt: new Date() });
    mockUpsert.mockRejectedValueOnce(new Error('database unavailable'));

    const response = await post({
      action: 'update_job_models',
      config: { chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.persistence).toBe('memory');
    expect(body.jobModels).toEqual({ chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' });

    // Analyze/chat/health read through getPersistedJobModels: the new
    // picks must survive even though the database write failed.
    const findFirstCalls = mockFindFirst.mock.calls.length;
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent',
    });
    expect(mockFindFirst.mock.calls.length).toBe(findFirstCalls);

    // Pass 3: the memory-only picks must also survive past the normal
    // 30s cache TTL instead of expiring back into the stale DB value.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600_000);
    try {
      await expect(getPersistedJobModels()).resolves.toEqual({
        chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent',
      });
      expect(mockFindFirst.mock.calls.length).toBe(findFirstCalls);
    } finally {
      nowSpy.mockRestore();
    }

    // A later successful save clears the override: normal DB-backed
    // behavior resumes and the newly persisted picks are what reads see.
    mockUpsert.mockResolvedValueOnce({ id: 7 });
    mockFindFirst.mockResolvedValue({
      id: 7,
      config: { aiProvider: 'lm-studio', jobModels: { chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' } },
      updatedAt: new Date(),
    });
    const saved = await post({
      action: 'update_job_models',
      config: { chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' },
    });
    expect((await saved.json()).persistence).toBe('database');
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent',
    });
  });

});
