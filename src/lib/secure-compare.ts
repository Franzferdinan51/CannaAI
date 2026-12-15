import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time comparison for API/socket tokens.
 *
 * Comparing secrets with `===` returns early on the first differing byte and
 * leaks the expected token's length — enough to recover a token byte by byte
 * over a local/LAN connection. Hashing both sides to a fixed 32-byte digest
 * first removes the length signal from `timingSafeEqual`.
 */
export function tokensEqual(supplied: unknown, expected: unknown): boolean {
  if (typeof supplied !== 'string' || typeof expected !== 'string' || expected.length === 0) {
    return false;
  }
  const a = createHash('sha256').update(supplied, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * Extract the caller-supplied token from the header shapes CannaAI accepts:
 * `X-CannaAI-API-Token: <token>` or `Authorization: Bearer <token>`.
 * The explicit header wins if both are present.
 */
export function extractApiToken(headers: { get(name: string): string | null }): string {
  const explicit = headers.get('x-cannaai-api-token');
  if (explicit) return explicit;
  const authorization = headers.get('authorization') ?? '';
  return authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
}
