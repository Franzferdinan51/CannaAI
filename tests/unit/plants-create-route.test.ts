/** @jest-environment node */

const mockPrisma = {
  plant: { create: jest.fn(), update: jest.fn(), delete: jest.fn(), findUnique: jest.fn() },
  strain: { findUnique: jest.fn() },
  room: { findUnique: jest.fn(), findMany: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/seed-data', () => ({ ensureSeedData: jest.fn() }));

import { POST } from '@/app/api/plants/route';

describe('POST /api/plants', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.room.findUnique.mockResolvedValue(null);
    mockPrisma.room.findMany.mockResolvedValue([]);
    mockPrisma.plant.create.mockImplementation(async ({ data }: any) => ({
      id: 'plant-1',
      ...data,
      images: data.images || [],
    }));
  });

  test('accepts a JSON body and keeps the supplied fields', async () => {
    const response = await POST(new Request('http://localhost/api/plants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Sativa One', stage: 'flowering', notes: 'tall', age: 4 }),
    }) as any);

    expect(response.status).toBe(201);
    expect(mockPrisma.plant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Sativa One',
        stage: 'flowering',
        notes: 'tall',
        age: 4,
      }),
    }));
    const json = await response.json();
    expect(json.data.name).toBe('Sativa One');
  });

  test('still accepts multipart form data', async () => {
    const form = new FormData();
    form.append('name', 'Form Plant');
    form.append('stage', 'vegetative');

    const response = await POST(new Request('http://localhost/api/plants', {
      method: 'POST',
      body: form,
    }) as any);

    expect(response.status).toBe(201);
    expect(mockPrisma.plant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'Form Plant', stage: 'vegetative' }),
    }));
  });
});
