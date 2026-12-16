/** @jest-environment node */

const mockPrisma = {
  plant: { findUnique: jest.fn() },
  plantAnalysis: { create: jest.fn(), findMany: jest.fn() },
};
const mockLand = jest.fn();

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/seed-data', () => ({ ensureSeedData: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/analysis-landing', () => ({ landAnalysisOnPlant: mockLand }));

import { POST as postAnalysis } from '@/app/api/plants/[id]/analyses/route';

function postRequest(body: unknown, raw?: string) {
  return new Request('http://localhost/api/plants/plant-1/analyses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw !== undefined ? raw : JSON.stringify(body),
  }) as any;
}
const ctx = { params: Promise.resolve({ id: 'plant-1' }) };

describe('POST /api/plants/[id]/analyses (external scan landing)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLand.mockResolvedValue(undefined);
  });

  test('400 on invalid JSON, writes nothing', async () => {
    const res = await postAnalysis(postRequest(null, '{not json'), ctx);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ success: false, error: 'Invalid JSON body' });
    expect(mockPrisma.plantAnalysis.create).not.toHaveBeenCalled();
  });

  test('400 on a non-object body', async () => {
    const res = await postAnalysis(postRequest([1, 2, 3]), ctx);
    expect(res.status).toBe(400);
    expect(mockPrisma.plantAnalysis.create).not.toHaveBeenCalled();
  });

  test('400 when neither diagnosis nor healthScore is provided', async () => {
    const res = await postAnalysis(postRequest({ provider: 'hermes-agent' }), ctx);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'Provide at least a diagnosis or a healthScore (0-100)',
    });
    expect(mockPrisma.plant.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.plantAnalysis.create).not.toHaveBeenCalled();
  });

  test('404 for a missing plant, writes nothing', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue(null);
    const res = await postAnalysis(postRequest({ diagnosis: 'Looks healthy', healthScore: 90 }), ctx);
    expect(res.status).toBe(404);
    expect(mockPrisma.plantAnalysis.create).not.toHaveBeenCalled();
    expect(mockLand).not.toHaveBeenCalled();
  });

  test('201 happy path: archives the scan and lands it with confidence normalized to 0-1', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue({ id: 'plant-1' });
    mockPrisma.plantAnalysis.create.mockResolvedValue({ id: 'analysis-9' });

    const res = await postAnalysis(
      postRequest({
        diagnosis: '  Mild lower-canopy yellowing  ',
        healthScore: 82,
        confidence: 85,
        urgency: 'low',
        issues: [{ type: 'nutrient', name: 'Early nitrogen fade', severity: 'low', description: 'Oldest leaves pale', confidence: 0.7 }, 42, 'plain note'],
        recommendations: ['Check runoff pH', ''],
        scanId: 'scan-1',
      }),
      ctx,
    );

    expect(res.status).toBe(201);
    const createArg = mockPrisma.plantAnalysis.create.mock.calls[0][0];
    expect(createArg.data.plantId).toBe('plant-1');
    expect(createArg.data.provider).toBe('hermes-agent');
    expect(createArg.data.result).toEqual(expect.objectContaining({
      source: 'hermes_agent_scan',
      diagnosis: 'Mild lower-canopy yellowing',
      healthScore: 82,
      confidence: 85,
      scanId: 'scan-1',
    }));
    // The non-object/non-string issue entry is dropped; the rest survive sanitized.
    expect(createArg.data.result.detectedIssues).toHaveLength(2);
    expect(createArg.data.result.recommendations).toEqual(['Check runoff pH']);

    expect(mockLand).toHaveBeenCalledWith(expect.objectContaining({
      plantId: 'plant-1',
      analysisId: 'analysis-9',
      source: 'hermes_agent_scan',
      healthScore: 82,
      confidence: 0.85,
    }));
  });

  test('healthScore is clamped to 0-100 and a score-only body is accepted', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue({ id: 'plant-1' });
    mockPrisma.plantAnalysis.create.mockResolvedValue({ id: 'analysis-10' });

    const res = await postAnalysis(postRequest({ healthScore: 140 }), ctx);
    expect(res.status).toBe(201);
    const createArg = mockPrisma.plantAnalysis.create.mock.calls[0][0];
    expect(createArg.data.result.healthScore).toBe(100);
    expect(createArg.data.result.diagnosis).toBe('');
    expect(mockLand).toHaveBeenCalledWith(expect.objectContaining({ healthScore: 100 }));
  });

  test('500 envelope when the archive write fails', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue({ id: 'plant-1' });
    mockPrisma.plantAnalysis.create.mockRejectedValue(new Error('db gone'));

    const res = await postAnalysis(postRequest({ diagnosis: 'x', healthScore: 50 }), ctx);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ success: false, error: 'Failed to record analysis' });
    expect(mockLand).not.toHaveBeenCalled();
  });
});
