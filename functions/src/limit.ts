// Best-effort rate limit per caller IP, per instance, for the pages reached
// without a chair sign-in (judge task links, team result links).
import { HttpsError, type CallableRequest } from 'firebase-functions/https';

const hits = new Map<string, number[]>();

export function limit(req: CallableRequest, max = 30, windowMs = 60_000) {
  const ip = String(req.rawRequest.headers['x-forwarded-for'] ?? req.rawRequest.ip ?? '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.clear();
  if (recent.length > max) throw new HttpsError('resource-exhausted', 'Too many requests. Wait a minute and try again.');
}
