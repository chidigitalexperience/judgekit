import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'firebase-functions/https';

/**
 * Check `Authorization: Bearer <secret>` in constant time. Both sides are
 * hashed first so differing lengths do not leak through timing either.
 */
export function hasBearer(req: Request, secret: string): boolean {
  const header = req.get('authorization') ?? '';
  const match = header.match(/^Bearer (.+)$/);
  // Secrets piped in from `openssl rand` keep a trailing newline; ignore it.
  secret = (secret ?? '').trim();
  if (!match || !secret) return false;
  const a = createHash('sha256').update(match[1].trim()).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}
