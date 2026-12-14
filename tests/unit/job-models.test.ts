/** @jest-environment node */

const mockFindFirst = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    automationSetting: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
    },
  },
}));

import {
  getPersistedJobModels,
  normalizeJobModels,
  resetPersistedJobModelsCache,
  resolveAgentModel,
  resolveAnalyzeChatModel,
  resolveAnalyzeVisionModel,
  resolveChatModel,
  resolveVisionModel,
  seedPersistedJobModelsCache,
} from '@/lib/job-models';

describe('vision model resolution (wave 59)', () => {
  const env = { LM_STUDIO_VISION_MODEL: 'env-vision-model', LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv;

  test('settings visionModel wins over both env pins', () => {
    expect(resolveVisionModel({ visionModel: 'settings-vision-model' }, env))
      .toEqual({ model: 'settings-vision-model', source: 'settings' });
  });

  test('accepts a full settings object carrying jobModels', () => {
    expect(resolveVisionModel({ jobModels: { visionModel: 'settings-vision-model' } }, env))
      .toEqual({ model: 'settings-vision-model', source: 'settings' });
  });

  test('no settings pick falls back to LM_STUDIO_VISION_MODEL (pre-wave-59 behavior)', () => {
    expect(resolveVisionModel({ visionModel: '' }, env))
      .toEqual({ model: 'env-vision-model', source: 'env' });
    expect(resolveVisionModel(undefined, env))
      .toEqual({ model: 'env-vision-model', source: 'env' });
    expect(resolveVisionModel({ jobModels: {} }, env))
      .toEqual({ model: 'env-vision-model', source: 'env' });
  });

  test('falls back to LM_STUDIO_MODEL when no vision pin is set', () => {
    expect(resolveVisionModel({}, { LM_STUDIO_MODEL: 'env-model' }))
      .toEqual({ model: 'env-model', source: 'env' });
  });

  test('blank or whitespace settings pick counts as unset', () => {
    expect(resolveVisionModel({ visionModel: '   ' }, env))
      .toEqual({ model: 'env-vision-model', source: 'env' });
  });

  test('nothing configured reports source none', () => {
    expect(resolveVisionModel({}, {})).toEqual({ model: '', source: 'none' });
  });
});

describe('unified analyze vision resolution (wave 59 pass 2)', () => {
  // Precedence: settings pick → env pin → request model → stored model.
  const ctx = { requestModel: 'request-model', storedModel: 'stored-model' };

  test('settings pick + request: pick wins', () => {
    expect(resolveAnalyzeVisionModel(
      { visionModel: 'settings-vision' },
      ctx,
      { LM_STUDIO_VISION_MODEL: 'env-vision' } as NodeJS.ProcessEnv,
    )).toEqual({ model: 'settings-vision', source: 'settings' });
  });

  test('settings pick only', () => {
    expect(resolveAnalyzeVisionModel({ visionModel: 'settings-vision' }, {}, {}))
      .toEqual({ model: 'settings-vision', source: 'settings' });
  });

  test('env pin + stored differing (and a request model): env pin wins', () => {
    expect(resolveAnalyzeVisionModel(
      { visionModel: '' },
      ctx,
      { LM_STUDIO_VISION_MODEL: 'env-vision', LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv,
    )).toEqual({ model: 'env-vision', source: 'env' });
  });

  test('env LM_STUDIO_MODEL fills the pin slot when no vision pin is set', () => {
    expect(resolveAnalyzeVisionModel({}, ctx, { LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv))
      .toEqual({ model: 'env-model', source: 'env' });
  });

  test('request only (no pick, no env): request wins over stored', () => {
    expect(resolveAnalyzeVisionModel({}, ctx, {})).toEqual({ model: 'request-model', source: 'request' });
  });

  test('stored only', () => {
    expect(resolveAnalyzeVisionModel({}, { storedModel: 'stored-model' }, {}))
      .toEqual({ model: 'stored-model', source: 'stored' });
  });

  test('none', () => {
    expect(resolveAnalyzeVisionModel({}, {}, {})).toEqual({ model: '', source: 'none' });
    expect(resolveAnalyzeVisionModel({ visionModel: '  ' }, { requestModel: ' ', storedModel: '' }, {}))
      .toEqual({ model: '', source: 'none' });
  });

  test('health resolution equals analyze resolution when a pick or env pin exists', () => {
    const env = { LM_STUDIO_VISION_MODEL: 'env-vision' } as NodeJS.ProcessEnv;
    const picked = { visionModel: 'settings-vision' };
    expect(resolveVisionModel(picked, env).model)
      .toBe(resolveAnalyzeVisionModel(picked, ctx, env).model);
    expect(resolveVisionModel({}, env).model)
      .toBe(resolveAnalyzeVisionModel({}, ctx, env).model);
    expect(resolveVisionModel({}, { LM_STUDIO_MODEL: 'env-model' }).model)
      .toBe(resolveAnalyzeVisionModel({}, ctx, { LM_STUDIO_MODEL: 'env-model' }).model);
  });
});

describe('unified analyze chat resolution (wave 59 pass 2)', () => {
  const ctx = { requestModel: 'request-model', storedModel: 'stored-model' };

  test('chat pick wins over env pins, request, and stored', () => {
    expect(resolveAnalyzeChatModel(
      { chatModel: 'settings-chat' },
      ctx,
      { LM_STUDIO_TEXT_MODEL: 'env-text', LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv,
    )).toEqual({ model: 'settings-chat', source: 'settings' });
  });

  test('env text pin wins over request and stored', () => {
    expect(resolveAnalyzeChatModel(
      {},
      ctx,
      { LM_STUDIO_TEXT_MODEL: 'env-text', LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv,
    )).toEqual({ model: 'env-text', source: 'env' });
    expect(resolveAnalyzeChatModel({}, ctx, { LM_STUDIO_MODEL: 'env-model' } as NodeJS.ProcessEnv))
      .toEqual({ model: 'env-model', source: 'env' });
  });

  test('request only, stored only, none', () => {
    expect(resolveAnalyzeChatModel({}, ctx, {})).toEqual({ model: 'request-model', source: 'request' });
    expect(resolveAnalyzeChatModel({}, { storedModel: 'stored-model' }, {}))
      .toEqual({ model: 'stored-model', source: 'stored' });
    expect(resolveAnalyzeChatModel({}, {}, {})).toEqual({ model: '', source: 'none' });
  });
});

describe('chat/agent job model resolution (wave 59)', () => {
  test('job pick wins, provider model field is the fallback', () => {
    expect(resolveChatModel({ chatModel: 'chat-pick' }, 'provider-model')).toBe('chat-pick');
    expect(resolveChatModel({ chatModel: '' }, 'provider-model')).toBe('provider-model');
    expect(resolveChatModel({}, 'provider-model')).toBe('provider-model');
    expect(resolveAgentModel({ agentModel: 'agent-pick' }, 'provider-model')).toBe('agent-pick');
    expect(resolveAgentModel({ agentModel: '' }, 'provider-model')).toBe('provider-model');
    expect(resolveAgentModel(undefined, undefined)).toBe('');
  });

  test('normalizeJobModels keeps only the three string picks', () => {
    expect(normalizeJobModels({ chatModel: ' a ', visionModel: 42, extra: 'x' }))
      .toEqual({ chatModel: 'a', visionModel: '', agentModel: '' });
    expect(normalizeJobModels(null)).toEqual({ chatModel: '', visionModel: '', agentModel: '' });
    expect(normalizeJobModels('nope')).toEqual({ chatModel: '', visionModel: '', agentModel: '' });
  });
});

describe('getPersistedJobModels (wave 59)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetPersistedJobModelsCache();
  });

  test('reads jobModels from the stored settings blob', async () => {
    mockFindFirst.mockResolvedValueOnce({
      config: { jobModels: { chatModel: 'c1', visionModel: 'v1', agentModel: 'a1' } },
    });
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'c1', visionModel: 'v1', agentModel: 'a1',
    });
  });

  test('seeded picks are served without a database read (failed-save survival)', async () => {
    seedPersistedJobModelsCache({ chatModel: 'seeded-chat', visionModel: 'seeded-vision', agentModel: '' });
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'seeded-chat', visionModel: 'seeded-vision', agentModel: '',
    });
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  test('memory-only picks survive indefinitely past the 30s TTL (pass 3: no expiry into stale DB)', async () => {
    // Database still holds the old picks the failed save never replaced.
    mockFindFirst.mockResolvedValue({
      config: { jobModels: { chatModel: 'stale-chat', visionModel: 'stale-vision', agentModel: 'stale-agent' } },
    });
    seedPersistedJobModelsCache({ chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' });

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600_000);
    try {
      await expect(getPersistedJobModels()).resolves.toEqual({
        chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent',
      });
      expect(mockFindFirst).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('successful persist (reset) clears the memory-only override; normal DB/TTL behavior resumes', async () => {
    seedPersistedJobModelsCache({ chatModel: 'memory-chat', visionModel: 'memory-vision', agentModel: 'memory-agent' });
    // What the settings route does after a successful persistSettings().
    resetPersistedJobModelsCache();

    mockFindFirst.mockResolvedValueOnce({
      config: { jobModels: { chatModel: 'saved-chat', visionModel: 'saved-vision', agentModel: 'saved-agent' } },
    });
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'saved-chat', visionModel: 'saved-vision', agentModel: 'saved-agent',
    });
    expect(mockFindFirst).toHaveBeenCalledTimes(1);
  });

  test('a newer memory-only seed replaces the previous override', async () => {
    seedPersistedJobModelsCache({ chatModel: 'first-chat', visionModel: '', agentModel: '' });
    seedPersistedJobModelsCache({ chatModel: 'second-chat', visionModel: 'second-vision', agentModel: '' });
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: 'second-chat', visionModel: 'second-vision', agentModel: '',
    });
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  test('missing settings or section yields empty picks, never throws', async () => {
    mockFindFirst.mockResolvedValueOnce(null);
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: '', visionModel: '', agentModel: '',
    });

    resetPersistedJobModelsCache();
    mockFindFirst.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(getPersistedJobModels()).resolves.toEqual({
      chatModel: '', visionModel: '', agentModel: '',
    });
  });
});
