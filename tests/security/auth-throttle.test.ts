/** @jest-environment node */

import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

jest.mock('next/server', () => {
  const makeHeaders = () => {
    const map = new Map<string, string>();
    return {
      set(k: string, v: string) { map.set(k.toLowerCase(), v); },
      get(k: string) { return map.get(k.toLowerCase()) ?? null; },
      delete(k: string) { map.delete(k.toLowerCase()); },
    };
  };
  return {
    NextResponse: {
      next: () => ({ headers: makeHeaders(), status: 200 }),
      json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => {
        const headers = makeHeaders();
        for (const [k, v] of Object.entries(init?.headers ?? {})) headers.set(k, v);
        return { body, status: init?.status ?? 200, headers };
      },
    },
  };
});

import { proxy } from '@/proxy';
import { apiAuthLimiter } from '@/lib/auth-rate-limit';

function req(method: string, pathname: string, headers: Record<string, string> = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    nextUrl: { pathname },
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
  } as never;
}

describe('API auth throttling and constant-time token gate', () => {
  const originalToken = process.env.CANNAAI_API_TOKEN;

  beforeEach(() => {
    process.env.CANNAAI_API_TOKEN = 'correct-token';
    apiAuthLimiter.reset();
  });

  afterEach(() => {
    if (originalToken === undefined) delete process.env.CANNAAI_API_TOKEN;
    else process.env.CANNAAI_API_TOKEN = originalToken;
    apiAuthLimiter.reset();
  });

  test('blocks a client after repeated failed token attempts with 429 + Retry-After', () => {
    const ip = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < 10; i += 1) {
      const res = proxy(req('POST', '/api/settings', ip)) as unknown as { status: number };
      expect(res.status).toBe(401);
    }
    // 11th attempt — even with the right token — is rate limited.
    const blocked = proxy(req('POST', '/api/settings', { ...ip, 'x-cannaai-api-token': 'correct-token' })) as unknown as {
      status: number; headers: { get(k: string): string | null };
    };
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // A different client is unaffected.
    const other = proxy(req('POST', '/api/settings', { 'x-forwarded-for': '203.0.113.10', 'x-cannaai-api-token': 'correct-token' })) as unknown as { status: number };
    expect(other.status).toBe(200);
  });

  test('a successful token is accepted and does not count as a failure', () => {
    for (let i = 0; i < 5; i += 1) {
      const res = proxy(req('POST', '/api/settings', { authorization: 'Bearer correct-token' })) as unknown as { status: number };
      expect(res.status).toBe(200);
    }
  });

  test('wrong token of a different length is still rejected', () => {
    const res = proxy(req('POST', '/api/settings', { 'x-cannaai-api-token': 'short' })) as unknown as { status: number };
    expect(res.status).toBe(401);
  });
});
