// The chairs' private showcase preview: the app showcase built from real
// submissions (scripts/showcase-preview.mjs), kept in Storage
// showcase-preview/ and served at judge.chidigitalexperience.org/preview/
// to signed-in chairs only. Never link it from anything public.
//
//   POST /api/previewSession { idToken }   chair's ID token -> __session cookie (8 h)
//   GET  /preview/**                       files, for a valid chair session only;
//                                          otherwise a redirect to /admin/showcase to sign in
//
// Responses are `private, no-store`, so the Hosting CDN never keeps a copy.

import { REGION } from './options.js';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onRequest } from 'firebase-functions/https';
import { SESSION_COOKIE, SESSION_HOURS, isChairToken, previewTarget, readCookie, safeNext } from './previewLogic.js';

let adminsCache: { at: number; emails: string[] } | null = null;
async function admins(): Promise<string[]> {
  if (adminsCache && Date.now() - adminsCache.at < 60_000) return adminsCache.emails;
  const emails = ((await getFirestore().doc('config/admins').get()).get('emails') ?? []) as string[];
  adminsCache = { at: Date.now(), emails: emails.map((e) => String(e).toLowerCase()) };
  return adminsCache.emails;
}

const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };

export const previewSession = onRequest({ region: REGION, maxInstances: 5, memory: '256MiB' }, async (req, res) => {
  res.set(PRIVATE);
  if (req.method !== 'POST') return void res.status(405).json({ error: 'method not allowed' });
  const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : '';
  if (!idToken) return void res.status(400).json({ error: 'idToken required' });
  let decoded;
  try {
    decoded = await getAuth().verifyIdToken(idToken, true);
  } catch {
    return void res.status(401).json({ error: 'Sign in again.' });
  }
  const chair = isChairToken(decoded, await admins());
  if (!chair) return void res.status(403).json({ error: 'Chairs only' });
  const expiresIn = SESSION_HOURS * 3600 * 1000;
  const cookie = await getAuth().createSessionCookie(idToken, { expiresIn });
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${cookie}; Max-Age=${expiresIn / 1000}; Path=/preview; HttpOnly; Secure; SameSite=Strict`);
  logger.info('preview session started');
  res.status(200).json({ ok: true });
});

export const showcasePreview = onRequest({ region: REGION, maxInstances: 10, memory: '256MiB' }, async (req, res) => {
  res.set(PRIVATE);
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.status(405).end();
  const q = req.originalUrl.indexOf('?');
  const query = q >= 0 ? req.originalUrl.slice(q) : '';

  const cookie = readCookie(req.get('cookie'));
  let chair: string | null = null;
  if (cookie) {
    try {
      // No revocation check: it is a network call per file, and the cookie
      // lasts 8 hours; the chairs' list is re-checked on every request.
      chair = isChairToken(await getAuth().verifySessionCookie(cookie, false), await admins());
    } catch {
      chair = null;
    }
  }
  if (!chair) {
    const next = safeNext(`${req.path}${query}`);
    return void res.redirect(302, `/admin/showcase?preview=signin&next=${encodeURIComponent(next)}`);
  }

  const target = previewTarget(req.path, query);
  if ('redirect' in target) return void res.redirect(301, target.redirect);
  if ('notFound' in target) return void res.status(404).type('text/plain').send('Not found');
  const file = getStorage().bucket().file(target.object);
  const [meta] = await file.getMetadata().catch(() => [null]);
  if (!meta) return void res.status(404).type('text/plain').send('Not found. Run the preview again (npm run preview:showcase).');
  res.set({ 'Content-Type': String(meta.contentType ?? 'application/octet-stream'), 'X-Content-Type-Options': 'nosniff' });
  if (req.method === 'HEAD') return void res.status(200).end();
  const [body] = await file.download();
  res.status(200).send(body);
});
