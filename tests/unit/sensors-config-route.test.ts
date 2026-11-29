/** @jest-environment node */

// Route tests for POST /api/sensors/config (wave 28) — the last
// untested route in the sensors cluster. The UI posts sensor
// definitions here; /api/sensors itself stays the readings ingest
// contract. Pattern follows tests/unit/analytics-records-route.test.ts;
// the logger mock is a plain function (wave 14 lesson).

const mockPrisma = {
  sensor: { create: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));

jest.mock('@/lib/logger', () => ({
  getLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { POST } from '@/app/api/sensors/config/route';

const post = (payload: unknown) =>
  POST(
    new Request('http://localhost/api/sensors/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.sensor.create.mockImplementation(async ({ data }: any) => ({ id: 'sensor-1', ...data }));
});

describe('POST /api/sensors/config', () => {
  it('creates a sensor, trimming name/type and defaulting enabled on', async () => {
    const response = await post({ name: '  Tent probe  ', type: ' temperature ' });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data).toEqual({ id: 'sensor-1', name: 'Tent probe', type: 'temperature', enabled: true });
    expect(mockPrisma.sensor.create).toHaveBeenCalledWith({
      data: { name: 'Tent probe', type: 'temperature', enabled: true },
    });
  });

  it('keeps an explicit enabled:false and a trimmed locationId', async () => {
    const response = await post({ name: 'Probe', type: 'humidity', enabled: false, locationId: ' room-9 ' });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.data.enabled).toBe(false);
    expect(body.data.locationId).toBe('room-9');
  });

  it('passes a calibration object through', async () => {
    await post({ name: 'Probe', type: 'temperature', calibration: { offset: -1.5 } });
    expect(mockPrisma.sensor.create.mock.calls[0][0].data.calibration).toEqual({ offset: -1.5 });
  });

  it('omits a blank locationId and a non-object calibration instead of storing them', async () => {
    await post({ name: 'Probe', type: 'temperature', locationId: '   ', calibration: [1, 2] });
    const data = mockPrisma.sensor.create.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('locationId');
    expect(data).not.toHaveProperty('calibration');
  });

  it('rejects a missing or blank name with 400 and writes nothing', async () => {
    for (const payload of [{ type: 'temperature' }, { name: '   ', type: 'temperature' }, { name: 42, type: 'temperature' }]) {
      const response = await post(payload);
      const body = await response.json();
      expect(response.status).toBe(400);
      expect(body).toEqual({ success: false, error: 'Sensor name and type are required' });
    }
    expect(mockPrisma.sensor.create).not.toHaveBeenCalled();
  });

  it('rejects a missing type with 400 and writes nothing', async () => {
    const response = await post({ name: 'Probe' });
    expect(response.status).toBe(400);
    expect(mockPrisma.sensor.create).not.toHaveBeenCalled();
  });

  it('returns 500 JSON when the create fails', async () => {
    mockPrisma.sensor.create.mockRejectedValue(new Error('db down'));

    const response = await post({ name: 'Probe', type: 'temperature' });
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: 'Failed to create sensor configuration' });
  });
});
