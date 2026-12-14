/** @jest-environment node */

const mockDetect = jest.fn();
const mockDescribe = jest.fn();

jest.mock('@/lib/ai-provider-detection', () => ({
  detectAvailableProviders: (...args: unknown[]) => mockDetect(...args),
}));
jest.mock('@/lib/analyze-cache', () => ({
  getAnalyzeCache: () => ({ describe: mockDescribe }),
}));

import { GET } from '@/app/api/health/route';

describe('/api/health', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDescribe.mockReturnValue({ entries: 0, totalBytesApprox: 0, stats: {} });
    mockDetect.mockResolvedValue({
      primary: { provider: 'lmstudio' },
      all: [{ provider: 'lmstudio', isAvailable: true }],
    });
  });

  test('reports provider and cache state without leaving a timeout timer behind', async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.providers).toEqual({ primary: 'lmstudio', available: ['lmstudio'], unavailable: [], count: 1, visionModel: '' });
    expect(body.analyzeCache.entries).toBe(0);
    expect(mockDetect).toHaveBeenCalledWith({ fastLocal: true, localOnly: true });
    expect(mockDetect).toHaveBeenCalledTimes(1);
  });

  test('reports the LM Studio vision pin from the environment', async () => {
    const priorVision = process.env.LM_STUDIO_VISION_MODEL;
    const priorModel = process.env.LM_STUDIO_MODEL;
    process.env.LM_STUDIO_VISION_MODEL = 'vision-pin-test-model';
    try {
      const body = await (await GET()).json();
      expect(body.providers.visionModel).toBe('vision-pin-test-model');
    } finally {
      if (priorVision === undefined) delete process.env.LM_STUDIO_VISION_MODEL;
      else process.env.LM_STUDIO_VISION_MODEL = priorVision;
      if (priorModel === undefined) delete process.env.LM_STUDIO_MODEL;
      else process.env.LM_STUDIO_MODEL = priorModel;
    }
  });
});
