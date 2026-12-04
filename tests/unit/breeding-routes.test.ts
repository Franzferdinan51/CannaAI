/** @jest-environment node */

// Route tests for the breeding cluster (wave 31):
//   GET/POST /api/breeding/crosses
//   GET      /api/breeding/lineage
// Pattern follows tests/unit/notifications-routes.test.ts: prisma is
// fully mocked, logger mocks are plain functions (jest.clearAllMocks
// strips jest.fn factory-mock implementations — wave 14 lesson), and
// mocks are re-seeded in beforeEach. The lineage route is exercised
// through the REAL @/lib/breeding logic (buildLineage/pedigreeString)
// driven only by the mocked prisma loaders.
//
// Honest-behavior notes pinned below:
// - GET /crosses and GET /lineage return a {success:false} 500 JSON
//   envelope on prisma failure (wave 33 try/catch), like POST /crosses.
// - POST /crosses catches everything and returns a generic
//   'Failed to record cross' 500 — the underlying message never leaks.
// - Referenced-id checks run in a fixed order (motherStrain,
//   fatherStrain, motherPlant, fatherPlant, resultingStrain) and the
//   first dangling id wins a 422.

const mockPrisma = {
  strain: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  plant: {
    findUnique: jest.fn(),
  },
  breedingCross: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
  },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

// withRequest is called per POST; return fresh plain jest.fn loggers
// at call time so clearAllMocks cannot strip the implementations.
jest.mock('@/lib/logger', () => ({
  withRequest: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
  getLogger: () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: () => logger,
    };
    return logger;
  },
}));

import { GET as getCrosses, POST as postCross } from '@/app/api/breeding/crosses/route';
import { GET as getLineage } from '@/app/api/breeding/lineage/route';

// ---------------------------------------------------------------------------
// Shared seeds / helpers
// ---------------------------------------------------------------------------

const CROSS_INCLUDE = {
  motherStrain: { select: { id: true, name: true } },
  fatherStrain: { select: { id: true, name: true } },
  resultingStrain: { select: { id: true, name: true } },
  motherPlant: { select: { id: true, name: true } },
  fatherPlant: { select: { id: true, name: true } },
};

const CROSS_ROWS = [
  { id: 'cross-2', name: 'Sunset F2', generation: 'F2' },
  { id: 'cross-1', name: 'Sunset F1', generation: 'F1' },
];

function seedDefaults() {
  mockPrisma.breedingCross.findMany.mockResolvedValue(CROSS_ROWS);
  mockPrisma.strain.findUnique.mockResolvedValue({ id: 'strain-x' });
  mockPrisma.plant.findUnique.mockResolvedValue({ id: 'plant-x' });
  mockPrisma.strain.create.mockImplementation(async ({ data }: any) => ({ id: 'strain-new', ...data }));
  mockPrisma.breedingCross.create.mockImplementation(async ({ data }: any) => ({
    id: 'cross-new',
    ...data,
    crossDate: data.crossDate ?? null,
  }));
  mockPrisma.breedingCross.findFirst.mockResolvedValue(null);
}

beforeEach(() => {
  jest.clearAllMocks();
  seedDefaults();
});

const post = (payload: unknown) =>
  postCross(
    new Request('http://localhost/api/breeding/crosses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }) as any,
  );

const lineageReq = (qs: string) =>
  getLineage({ nextUrl: new URL(`http://localhost/api/breeding/lineage${qs}`) } as any);

function expectSecurityHeaders(response: any) {
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('x-frame-options')).toBe('DENY');
  expect(response.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
}

// Lineage fixtures: strains keyed by id, crosses keyed by resultingStrainId.
const STRAINS: Record<string, { id: string; name: string }> = {
  'strain-mom': { id: 'strain-mom', name: 'Alpha Mom' },
  'strain-dad': { id: 'strain-dad', name: 'Beta Dad' },
  'strain-child': { id: 'strain-child', name: 'Child Line' },
  'strain-grand': { id: 'strain-grand', name: 'Grand Line' },
};

const CROSS_BY_RESULT: Record<string, any> = {
  'strain-child': {
    id: 'cross-child',
    name: 'Alpha x Beta',
    generation: 'F1',
    crossDate: new Date('2026-10-01T00:00:00.000Z'),
    seedsHarvested: 42,
    notes: 'first run',
    fatherDescription: null,
    motherStrain: { id: 'strain-mom', name: 'Alpha Mom' },
    fatherStrain: { id: 'strain-dad', name: 'Beta Dad' },
  },
  'strain-grand': {
    id: 'cross-grand',
    name: 'Child bx',
    generation: null,
    crossDate: null,
    seedsHarvested: null,
    notes: null,
    fatherDescription: 'outside pollen donor',
    motherStrain: { id: 'strain-child', name: 'Child Line' },
    fatherStrain: null,
  },
};

function seedLineage() {
  mockPrisma.strain.findUnique.mockImplementation(async ({ where }: any) => STRAINS[where.id] ?? null);
  mockPrisma.breedingCross.findFirst.mockImplementation(
    async ({ where }: any) => CROSS_BY_RESULT[where.resultingStrainId] ?? null,
  );
}

// ---------------------------------------------------------------------------
// GET /api/breeding/crosses
// ---------------------------------------------------------------------------

describe('GET /api/breeding/crosses', () => {
  it('lists crosses newest-first with the full relation include', async () => {
    const response = await getCrosses();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, crosses: CROSS_ROWS });
    expect(mockPrisma.breedingCross.findMany).toHaveBeenCalledWith({
      orderBy: { crossDate: 'desc' },
      include: CROSS_INCLUDE,
    });
    expectSecurityHeaders(response);
  });

  it('returns an empty list honestly', async () => {
    mockPrisma.breedingCross.findMany.mockResolvedValue([]);

    const response = await getCrosses();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, crosses: [] });
  });

  it('returns a 500 JSON envelope on a prisma failure instead of rejecting', async () => {
    mockPrisma.breedingCross.findMany.mockRejectedValue(new Error('cross db down'));

    const response = await getCrosses();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to list crosses' });
    expectSecurityHeaders(response);
  });
});

// ---------------------------------------------------------------------------
// POST /api/breeding/crosses
// ---------------------------------------------------------------------------

describe('POST /api/breeding/crosses', () => {
  it('records a minimal cross via fatherDescription only and returns 201', async () => {
    const response = await post({ name: 'Garage Cross', fatherDescription: 'donor pollen' });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.cross.id).toBe('cross-new');
    expect(body.cross.name).toBe('Garage Cross');
    expectSecurityHeaders(response);
    // No referenced ids -> no existence checks, no strain creation.
    expect(mockPrisma.strain.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.plant.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.strain.create).not.toHaveBeenCalled();
    const arg = mockPrisma.breedingCross.create.mock.calls[0][0];
    expect(arg.include).toEqual(CROSS_INCLUDE);
    expect(arg.data.name).toBe('Garage Cross');
    expect(arg.data.fatherDescription).toBe('donor pollen');
    expect(arg.data.resultingStrainId).toBeUndefined();
    expect(arg.data.crossDate).toBeUndefined();
  });

  it('verifies every referenced id and converts crossDate to a Date', async () => {
    const response = await post({
      name: 'Full Cross',
      generation: 'F1',
      motherStrainId: 'strain-m',
      motherPlantId: 'plant-m',
      fatherStrainId: 'strain-f',
      fatherPlantId: 'plant-f',
      resultingStrainId: 'strain-r',
      crossDate: '2026-11-05T12:00:00.000Z',
      seedsHarvested: 17,
      notes: 'vigorous',
    });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.success).toBe(true);
    expect(mockPrisma.strain.findUnique).toHaveBeenCalledTimes(3);
    expect(mockPrisma.strain.findUnique).toHaveBeenCalledWith({ where: { id: 'strain-m' }, select: { id: true } });
    expect(mockPrisma.strain.findUnique).toHaveBeenCalledWith({ where: { id: 'strain-f' }, select: { id: true } });
    expect(mockPrisma.strain.findUnique).toHaveBeenCalledWith({ where: { id: 'strain-r' }, select: { id: true } });
    expect(mockPrisma.plant.findUnique).toHaveBeenCalledTimes(2);
    expect(mockPrisma.plant.findUnique).toHaveBeenCalledWith({ where: { id: 'plant-m' }, select: { id: true } });
    expect(mockPrisma.plant.findUnique).toHaveBeenCalledWith({ where: { id: 'plant-f' }, select: { id: true } });
    const data = mockPrisma.breedingCross.create.mock.calls[0][0].data;
    expect(data.crossDate).toEqual(new Date('2026-11-05T12:00:00.000Z'));
    expect(data.seedsHarvested).toBe(17);
    expect(data.generation).toBe('F1');
    expect(data.resultingStrainId).toBe('strain-r');
    expect(mockPrisma.strain.create).not.toHaveBeenCalled();
  });

  it('rejects a payload with no recorded parent (refine) with 400 and writes nothing', async () => {
    const response = await post({ name: 'Orphan Cross' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Invalid cross payload');
    expect(Array.isArray(body.details)).toBe(true);
    expect(body.details[0].message).toBe('A cross needs at least one recorded parent (mother or father).');
    expectSecurityHeaders(response);
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });

  it('rejects a missing name with 400', async () => {
    const response = await post({ fatherDescription: 'donor pollen' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe('Invalid cross payload');
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });

  it('rejects an empty name, an over-long generation and negative seeds with 400', async () => {
    for (const payload of [
      { name: '', fatherDescription: 'pollen' },
      { name: 'X', generation: 'g'.repeat(21), fatherDescription: 'pollen' },
      { name: 'X', fatherDescription: 'pollen', seedsHarvested: -1 },
      { name: 'X', fatherDescription: 'pollen', seedsHarvested: 1.5 },
    ]) {
      const response = await post(payload);
      expect(response.status).toBe(400);
    }
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });

  it('rejects a non-datetime crossDate with 400', async () => {
    const response = await post({ name: 'X', fatherDescription: 'pollen', crossDate: '2026-11-05' });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe('Invalid cross payload');
  });

  it('returns 422 naming the field when motherStrainId dangles, and creates nothing', async () => {
    mockPrisma.strain.findUnique.mockResolvedValue(null);

    const response = await post({ name: 'X', motherStrainId: 'ghost' });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toEqual({ success: false, error: 'motherStrainId does not match a known strain' });
    expectSecurityHeaders(response);
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });

  it('returns 422 for a dangling motherPlantId (plant wording)', async () => {
    mockPrisma.plant.findUnique.mockResolvedValue(null);

    const response = await post({ name: 'X', motherPlantId: 'ghost-plant' });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toEqual({ success: false, error: 'motherPlantId does not match a known plant' });
  });

  it('checks the mother strain before the father plant when both dangle', async () => {
    mockPrisma.strain.findUnique.mockResolvedValue(null);
    mockPrisma.plant.findUnique.mockResolvedValue(null);

    const response = await post({ name: 'X', motherStrainId: 'ghost', fatherPlantId: 'ghost-p' });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.error).toBe('motherStrainId does not match a known strain');
    expect(mockPrisma.plant.findUnique).not.toHaveBeenCalled();
  });

  it('returns 422 for a dangling resultingStrainId after the parents check out', async () => {
    mockPrisma.strain.findUnique
      .mockResolvedValueOnce({ id: 'strain-m' })
      .mockResolvedValueOnce(null);

    const response = await post({ name: 'X', motherStrainId: 'strain-m', resultingStrainId: 'ghost-r' });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body).toEqual({ success: false, error: 'resultingStrainId does not match a known strain' });
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });

  it('creates the resulting strain when asked, joining tracked parents in the lineage', async () => {
    const response = await post({
      name: 'New Line',
      motherStrainId: 'strain-m',
      fatherStrainId: 'strain-f',
      createResultingStrain: true,
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.strain.create).toHaveBeenCalledWith({
      data: { name: 'New Line', type: 'hybrid', lineage: 'mother tracked × father tracked' },
    });
    const data = mockPrisma.breedingCross.create.mock.calls[0][0].data;
    expect(data.resultingStrainId).toBe('strain-new');
  });

  it('falls back to fatherDescription in the created strain lineage', async () => {
    const response = await post({
      name: 'Pollen Line',
      fatherDescription: 'mystery donor',
      createResultingStrain: true,
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.strain.create).toHaveBeenCalledWith({
      data: { name: 'Pollen Line', type: 'hybrid', lineage: 'mystery donor' },
    });
  });

  it('leaves lineage undefined when neither parent strain nor a description is tracked', async () => {
    const response = await post({
      name: 'Plant Only Line',
      motherPlantId: 'plant-m',
      createResultingStrain: true,
    });

    expect(response.status).toBe(201);
    const arg = mockPrisma.strain.create.mock.calls[0][0];
    expect(arg.data.name).toBe('Plant Only Line');
    expect(arg.data.type).toBe('hybrid');
    expect(arg.data.lineage).toBeUndefined();
  });

  it('does NOT create a strain when createResultingStrain is omitted (defaults false)', async () => {
    const response = await post({ name: 'Plain', fatherDescription: 'pollen' });

    expect(response.status).toBe(201);
    expect(mockPrisma.strain.create).not.toHaveBeenCalled();
    expect(mockPrisma.breedingCross.create.mock.calls[0][0].data.resultingStrainId).toBeUndefined();
  });

  it('prefers an explicit resultingStrainId over creating a new strain', async () => {
    const response = await post({
      name: 'Linked',
      motherStrainId: 'strain-m',
      resultingStrainId: 'strain-r',
      createResultingStrain: true,
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.strain.create).not.toHaveBeenCalled();
    expect(mockPrisma.breedingCross.create.mock.calls[0][0].data.resultingStrainId).toBe('strain-r');
  });

  it('returns a generic 500 (no leaked message) when the create fails', async () => {
    mockPrisma.breedingCross.create.mockRejectedValue(new Error('cross insert exploded'));

    const response = await post({ name: 'X', fatherDescription: 'pollen' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to record cross' });
    expectSecurityHeaders(response);
  });

  it('returns a generic 500 when an existence check fails', async () => {
    mockPrisma.strain.findUnique.mockRejectedValue(new Error('strain db down'));

    const response = await post({ name: 'X', motherStrainId: 'strain-m' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to record cross' });
    expect(mockPrisma.breedingCross.create).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// GET /api/breeding/lineage
// ---------------------------------------------------------------------------

describe('GET /api/breeding/lineage', () => {
  it('rejects a missing strainId with 400 and touches no tables', async () => {
    const response = await lineageReq('');
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ success: false, error: 'strainId query param is required' });
    expectSecurityHeaders(response);
    expect(mockPrisma.strain.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.breedingCross.findFirst).not.toHaveBeenCalled();
  });

  it('returns 404 when the strain does not exist', async () => {
    seedLineage();

    const response = await lineageReq('?strainId=ghost');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ success: false, error: 'Strain not found' });
    expect(mockPrisma.strain.findUnique).toHaveBeenCalledWith({
      where: { id: 'ghost' },
      select: { id: true, name: true },
    });
    expect(mockPrisma.breedingCross.findFirst).not.toHaveBeenCalled();
  });

  it('returns a bare node and the plain name as pedigree for a founder strain', async () => {
    seedLineage();

    const response = await lineageReq('?strainId=strain-mom');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.lineage).toEqual({
      strain: { id: 'strain-mom', name: 'Alpha Mom' },
      cross: null,
      mother: null,
      father: null,
      fatherDescription: null,
    });
    expect(body.pedigree).toBe('Alpha Mom');
    expect(mockPrisma.breedingCross.findFirst).toHaveBeenCalledWith({
      where: { resultingStrainId: 'strain-mom' },
      orderBy: { crossDate: 'desc' },
      include: {
        motherStrain: { select: { id: true, name: true } },
        fatherStrain: { select: { id: true, name: true } },
      },
    });
    expectSecurityHeaders(response);
  });

  it('builds a one-generation tree with ISO crossDate and a full pedigree string', async () => {
    seedLineage();

    const response = await lineageReq('?strainId=strain-child');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.lineage.strain).toEqual({ id: 'strain-child', name: 'Child Line' });
    expect(body.lineage.cross).toEqual({
      id: 'cross-child',
      name: 'Alpha x Beta',
      generation: 'F1',
      crossDate: '2026-10-01T00:00:00.000Z',
      seedsHarvested: 42,
      notes: 'first run',
    });
    expect(body.lineage.mother.strain.name).toBe('Alpha Mom');
    expect(body.lineage.mother.cross).toBeNull();
    expect(body.lineage.father.strain.name).toBe('Beta Dad');
    expect(body.lineage.fatherDescription).toBeNull();
    expect(body.pedigree).toBe('(Alpha Mom × Beta Dad → Child Line F1)');
  });

  it('recurses into grandparents and uses fatherDescription when no father strain is tracked', async () => {
    seedLineage();

    const response = await lineageReq('?strainId=strain-grand');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.lineage.cross.crossDate).toBeNull();
    expect(body.lineage.father).toBeNull();
    expect(body.lineage.fatherDescription).toBe('outside pollen donor');
    expect(body.lineage.mother.strain.name).toBe('Child Line');
    expect(body.lineage.mother.cross.id).toBe('cross-child');
    expect(body.lineage.mother.mother.strain.name).toBe('Alpha Mom');
    expect(body.pedigree).toBe('((Alpha Mom × Beta Dad → Child Line F1) × outside pollen donor → Grand Line)');
  });

  it('marks a self-cross mother as truncated instead of recursing forever', async () => {
    mockPrisma.strain.findUnique.mockImplementation(async ({ where }: any) => STRAINS[where.id] ?? null);
    mockPrisma.breedingCross.findFirst.mockImplementation(async ({ where }: any) =>
      where.resultingStrainId === 'strain-child'
        ? {
            id: 'cross-self',
            name: 'selfed',
            generation: 'S1',
            crossDate: null,
            seedsHarvested: null,
            notes: null,
            fatherDescription: null,
            motherStrain: { id: 'strain-child', name: 'Child Line' },
            fatherStrain: null,
          }
        : null,
    );

    const response = await lineageReq('?strainId=strain-child');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.lineage.mother).toEqual({
      strain: { id: 'strain-child', name: 'Child Line' },
      cross: null,
      mother: null,
      father: null,
      fatherDescription: null,
      truncated: true,
    });
    expect(body.pedigree).toBe('(Child Line × unknown father → Child Line S1)');
  });

  it('returns a 500 JSON envelope on a strain lookup failure instead of rejecting', async () => {
    mockPrisma.strain.findUnique.mockRejectedValue(new Error('lineage db down'));

    const response = await lineageReq('?strainId=strain-mom');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to build lineage' });
    expectSecurityHeaders(response);
  });

  it('returns a 500 JSON envelope on a cross lookup failure instead of rejecting', async () => {
    seedLineage();
    mockPrisma.breedingCross.findFirst.mockRejectedValue(new Error('cross lookup down'));

    const response = await lineageReq('?strainId=strain-mom');
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to build lineage' });
    expectSecurityHeaders(response);
  });
});
