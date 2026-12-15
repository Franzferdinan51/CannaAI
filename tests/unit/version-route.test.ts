/** @jest-environment node */

import { describe, test, expect } from '@jest/globals';
import { GET } from '@/app/api/version/route';

describe('/api/version build info', () => {
  test('returns git build info without blocking and without throwing', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.name).toBe('CannaAI');
    expect(body.node).toBe(process.versions.node);
    expect(body.build).toEqual(expect.objectContaining({
      sha: expect.any(String),
      longSha: expect.any(String),
      branch: expect.any(String),
      builtAt: expect.any(String),
    }));
    expect(body.build.sha).toMatch(/^[0-9a-f]{7,}$/);
  });

  test('serves the cached snapshot on the second call (same builtAt)', async () => {
    const first = await (await GET()).json();
    const second = await (await GET()).json();
    expect(second.build.builtAt).toBe(first.build.builtAt);
    expect(second.build.sha).toBe(first.build.sha);
  });
});
