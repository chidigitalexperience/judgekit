// Judges' copy of walkthrough videos hosted on Google Drive (decided 7 Dec).
// YouTube and Vimeo are embedded in the judge page instead; other hosts stay
// a link.
//
//   GET  videoQueue?mode=pending|all&ids=DX-001,…   Drive entries needing a copy (secret: SNAPSHOT_SECRET)
//   POST ingestVideo {action:'upload'|'done'|'error', …}  the video workflow reports back
//   GET  /videos/{id}/{sha}.mp4|.jpg                served through the Hosting rewrite
//
// The workflow (audit/video.mjs) downloads the file, converts it to H.264
// MP4 (720p, faststart) with a poster frame, and uploads both through
// resumable upload URLs from ingestVideo. The copy is recorded on the
// submission as `video_copy`, which the pack sync passes to judges; it is
// used only while `video_copy.forUrl` matches the team's current video URL.
// Drive videos are already public to anyone with the link, so the copy is
// served without sign-in, like icons, and cached by the Hosting CDN.

import { REGION } from './options.js';
import { getFirestore, type DocumentData } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onRequest } from 'firebase-functions/https';
import { hasBearer } from './auth.js';
import { SNAPSHOT_SECRET } from './snapshot.js';
import { driveId } from './urlChecks.js';

const ID_RE = /^DX-\d{3,}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
/**
 * Largest converted video accepted. Through Hosting the video is sent whole
 * (see `video` below), and a function response is capped at 32 MiB; 5 minutes
 * at 720p is about 10–30 MB. A bigger copy is refused, so judges get the link.
 */
export const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const MAX_POSTER_BYTES = 5 * 1024 * 1024;
/** Most bytes sent in one response: the function limit is 32 MiB, and small parts start playing sooner. */
export const VIDEO_PART = 8 * 1024 * 1024;

export const videoPath = (id: string, sha: string, ext: 'mp4' | 'jpg') => `videos/${id}/${sha}.${ext}`;

/** The Drive video a submission names, if any. */
export function driveVideo(url: unknown): string | null {
  try {
    return driveId(new URL(String(url ?? '').trim()));
  } catch {
    return null;
  }
}

/** Any Google Drive link, file or folder: a chair can copy a folder's video by hand (audit/video.mjs --file). */
export function onDrive(url: unknown): boolean {
  try {
    return new URL(String(url ?? '').trim()).hostname.toLowerCase() === 'drive.google.com';
  } catch {
    return false;
  }
}

/** Whether the video workflow should (re)make this submission's copy. */
export function needsVideoCopy(sub: DocumentData, mode: 'pending' | 'all'): boolean {
  if (!driveVideo(sub.video_url)) return false;
  if (mode === 'all') return true;
  return !sub.video_copy?.sha || sub.video_copy.forUrl !== sub.video_url || sub.video_job?.status === 'errored';
}

/**
 * The byte range to send for a Range header, capped at VIDEO_PART. A request
 * without a Range header gets the first part as well (browsers always send one
 * for media). Returns null for a range that cannot be satisfied.
 */
export function partFor(header: string | undefined, size: number): { start: number; end: number } | null {
  if (size <= 0) return null;
  let start = 0;
  let end = size - 1;
  if (header) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;
    if (m[1] === '') {
      // Suffix range: the last N bytes.
      start = Math.max(0, size - Number(m[2]));
    } else {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
    }
    if (start >= size || start > end) return null;
  }
  return { start, end: Math.min(end, start + VIDEO_PART - 1) };
}

const OPTS = { region: REGION, secrets: [SNAPSHOT_SECRET], invoker: 'public' as const };

export const videoQueue = onRequest(OPTS, async (req, res) => {
  if (req.method !== 'GET') return void res.status(405).json({ error: 'method not allowed' });
  if (!hasBearer(req, SNAPSHOT_SECRET.value())) {
    logger.warn('videoQueue: bad secret');
    return void res.status(401).json({ error: 'unauthorised' });
  }
  const mode = req.query.mode === 'all' ? 'all' : 'pending';
  const ids = String(req.query.ids ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => ID_RE.test(s));
  const docs = (await getFirestore().collection('submissions').get()).docs;
  const items = docs
    .filter((d) => (ids.length ? ids.includes(d.id) && onDrive(d.get('video_url')) : needsVideoCopy(d.data(), mode)))
    .map((d) => ({ id: d.id, url: String(d.get('video_url')) }));
  logger.info(`videoQueue: ${items.length} of ${docs.length} (mode ${ids.length ? 'ids' : mode})`);
  res.json({ items });
});

export const ingestVideo = onRequest({ ...OPTS, timeoutSeconds: 120 }, async (req, res) => {
  if (req.method !== 'POST') return void res.status(405).json({ error: 'method not allowed' });
  if (!hasBearer(req, SNAPSHOT_SECRET.value())) {
    logger.warn('ingestVideo: bad secret');
    return void res.status(401).json({ error: 'unauthorised' });
  }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const id = String(b.id ?? '');
  if (!ID_RE.test(id)) return void res.status(400).json({ error: 'bad id' });
  const db = getFirestore();
  const ref = db.doc(`submissions/${id}`);
  const sub = (await ref.get()).data();
  if (!sub) return void res.status(404).json({ error: 'no such submission' });
  const now = new Date().toISOString();

  if (b.action === 'error') {
    const error = String(b.error ?? 'unknown error').slice(0, 500);
    await ref.update({ video_job: { status: 'errored', detail: error, at: now } });
    logger.info(`video ${id}: errored`);
    return void res.json({ ok: true });
  }

  // Upload and done describe one converted file, made for the URL the team gave.
  const sha = String(b.sha256 ?? '');
  const bytes = Number(b.bytes);
  const posterBytes = Number(b.posterBytes);
  if (!SHA_RE.test(sha) || !Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_VIDEO_BYTES) return void res.status(400).json({ error: 'bad file' });
  if (!Number.isInteger(posterBytes) || posterBytes <= 0 || posterBytes > MAX_POSTER_BYTES) return void res.status(400).json({ error: 'bad poster' });
  if (b.forUrl !== sub.video_url) return void res.status(409).json({ error: 'video URL changed; run again' });
  const bucket = getStorage().bucket();
  const mp4 = bucket.file(videoPath(id, sha, 'mp4'));
  const jpg = bucket.file(videoPath(id, sha, 'jpg'));

  if (b.action === 'upload') {
    const [video] = await mp4.createResumableUpload({ metadata: { contentType: 'video/mp4', metadata: { submission: id, sha256: sha } } });
    const [poster] = await jpg.createResumableUpload({ metadata: { contentType: 'image/jpeg', metadata: { submission: id } } });
    await ref.update({ video_job: { status: 'running', at: now } });
    return void res.json({ uploads: { 'video.mp4': video, 'poster.jpg': poster } });
  }

  if (b.action === 'done') {
    const [[vm], [pm]] = await Promise.all([mp4.getMetadata().catch(() => [null]), jpg.getMetadata().catch(() => [null])]);
    if (!vm || Number(vm.size) !== bytes || !pm || Number(pm.size) !== posterBytes) return void res.status(409).json({ error: 'upload missing or incomplete' });
    const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);
    const copy = { sha, bytes, seconds: num(b.seconds), width: num(b.width), height: num(b.height), forUrl: sub.video_url, at: now };
    await ref.update({ video_copy: copy, video_job: { status: 'passed', at: now } });
    // Older copies of this entry's video are no longer served.
    const [old] = await bucket.getFiles({ prefix: `videos/${id}/` });
    await Promise.all(old.filter((f) => !f.name.startsWith(`videos/${id}/${sha}.`)).map((f) => f.delete({ ignoreNotFound: true })));
    logger.info(`video ${id}: copied (${bytes} bytes)`);
    return void res.json({ ok: true });
  }
  res.status(400).json({ error: 'unknown action' });
});

/** Serves the copies at /videos/{id}/{sha}.mp4|.jpg, in parts for the video (Range requests). */
export const video = onRequest({ region: REGION, maxInstances: 20, memory: '256MiB', timeoutSeconds: 60 }, async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.status(405).end();
  const m = /^\/videos\/(DX-\d{3,})\/([0-9a-f]{64})\.(mp4|jpg)$/.exec(req.path);
  if (!m) return void res.set('Cache-Control', 'no-store').status(404).end();
  const [, id, sha, ext] = m;
  const file = getStorage().bucket().file(videoPath(id, sha, ext as 'mp4' | 'jpg'));
  const [meta] = await file.getMetadata().catch(() => [null]);
  if (!meta) return void res.set('Cache-Control', 'no-store').status(404).end();
  const size = Number(meta.size);
  const type = ext === 'mp4' ? 'video/mp4' : 'image/jpeg';
  // Hosting does not pass the Range header on to functions: its CDN fetches
  // the whole file and answers byte ranges itself (Safari needs them to play,
  // every browser to seek). So a request without Range gets the whole file,
  // cacheable for good (the URL holds the file's hash, so it never changes).
  // Direct calls with a Range header still get parts.
  res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes', ETag: `"${sha}"` });

  let start = 0;
  let end = size - 1;
  if (!req.headers.range) {
    if (size > MAX_VIDEO_BYTES + MAX_POSTER_BYTES) return void res.set('Cache-Control', 'no-store').status(404).end();
    res.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
  } else if (ext === 'mp4') {
    res.set('Cache-Control', 'private, max-age=86400');
    const part = partFor(req.headers.range, size);
    if (!part) return void res.set('Content-Range', `bytes */${size}`).status(416).end();
    ({ start, end } = part);
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
  } else if (size > VIDEO_PART) {
    return void res.status(404).end();
  }
  if (!req.headers.range) res.status(200);
  res.set('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD') return void res.end();
  await new Promise<void>((resolve) => {
    file
      .createReadStream({ start, end })
      .on('error', (err) => {
        logger.error('video stream failed', { id, err: String(err) });
        res.destroy();
        resolve();
      })
      .on('end', resolve)
      .pipe(res);
  });
});
