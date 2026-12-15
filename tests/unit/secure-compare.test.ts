/** @jest-environment node */

import { tokensEqual, extractApiToken } from '@/lib/secure-compare';

function headersOf(init: Record<string, string>) {
  const map = new Map(Object.entries(init).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

describe('constant-time token comparison', () => {
  test('matches identical tokens', () => {
    expect(tokensEqual('s3cret-token', 's3cret-token')).toBe(true);
  });

  test('rejects different tokens and length mismatches', () => {
    expect(tokensEqual('s3cret-token', 's3cret-tokeN')).toBe(false);
    expect(tokensEqual('s3cret', 's3cret-token')).toBe(false);
    expect(tokensEqual('', 's3cret-token')).toBe(false);
  });

  test('fails closed when either side is missing or empty', () => {
    expect(tokensEqual(null, 'expected')).toBe(false);
    expect(tokensEqual(undefined, 'expected')).toBe(false);
    expect(tokensEqual('expected', '')).toBe(false);
    expect(tokensEqual('', '')).toBe(false);
  });
});

describe('extractApiToken', () => {
  test('prefers X-CannaAI-API-Token over Authorization', () => {
    expect(extractApiToken(headersOf({
      'x-cannaai-api-token': 'explicit',
      authorization: 'Bearer from-bearer',
    }))).toBe('explicit');
  });

  test('reads bearer tokens', () => {
    expect(extractApiToken(headersOf({ authorization: 'Bearer abc123' }))).toBe('abc123');
  });

  test('ignores non-bearer Authorization and missing headers', () => {
    expect(extractApiToken(headersOf({ authorization: 'Basic dXNlcjpwYXNz' }))).toBe('');
    expect(extractApiToken(headersOf({}))).toBe('');
  });
});
