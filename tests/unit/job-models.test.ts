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
  resolveChatModel,
  resolveVisionModel,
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
