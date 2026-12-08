#!/usr/bin/env node
// Video workflow (GitHub Actions, .github/workflows/video.yml): a copy of
// each walkthrough video hosted on Google Drive, so the judge page can play
// it from our own domain (decided 7 Dec; YouTube and Vimeo are embedded).
//
// For each Drive entry from videoQueue: download the public file, convert it
// in a pinned ffmpeg container (no network, input read-only) to H.264/AAC MP4,
// at most 720p, with faststart so playback starts before the whole file
// arrives, take a poster frame, and upload both through the resumable upload
// URLs ingestVideo hands back.
//
// THIS REPOSITORY IS PUBLIC. Logs show submission IDs, sizes and lengths
// only: never a URL, Drive ID, file name or title.
//
// Env: JUDGEKIT_FUNCTIONS_URL, SNAPSHOT_SECRET, VIDEO_MODE (pending|all),
//      VIDEO_IDS (optional, comma-separated), SCAN_DOCKER=false to use ffmpeg on PATH.
//
// By hand, for a video a chair downloaded (e.g. from a Drive folder link):
//   node audit/video.mjs --file DX-016=/path/to/video.mov [--file …]
// converts and uploads those files instead of downloading.

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pool, run, scrub, uploadArtifacts } from './lib.mjs';

export const FFMPEG_IMAGE = 'judgekit-ffmpeg:1'; // built from audit/docker/ffmpeg.Dockerfile
/** Largest download accepted: Drive walkthroughs are a few hundred MB at most. */
export const MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024 * 1024;
/** Longest video kept: the limit is 5 minutes; anything far past it is cut. */
const MAX_SECONDS = 15 * 60;

/** Drive file ID and resource key from a sharing link, or null. */
export function driveFile(url) {
  try {
    const u = new URL(String(url).trim());
    if (u.hostname.toLowerCase() !== 'drive.google.com') return null;
    const id = u.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] ?? u.searchParams.get('id');
    if (!id || !/^[\w-]+$/.test(id)) return null;
    const key = u.searchParams.get('resourcekey');
    return { id, resourceKey: key && /^[\w-]+$/.test(key) ? key : null };
  } catch {
    return null;
  }
}

/** Download URL for a public Drive file; confirm=t skips the "can't scan for viruses" page for large files. */
export function driveDownloadUrl({ id, resourceKey }) {
  const u = new URL('https://drive.usercontent.google.com/download');
  u.searchParams.set('id', id);
  u.searchParams.set('export', 'download');
  u.searchParams.set('confirm', 't');
  if (resourceKey) u.searchParams.set('resourcekey', resourceKey);
  return u.href;
}

/**
 * ffmpeg arguments, as the container (or a local ffmpeg) sees the paths.
 * The video: first video stream, first audio stream if any, rotated upright
 * (ffmpeg's default), scaled to at most 720 high with even sides, yuv420p so
 * every browser plays it. The poster: one frame from the converted file.
 */
export function ffmpegArgs(input, out) {
  return {
    video: [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-map', '0:v:0', '-map', '0:a:0?', '-t', String(MAX_SECONDS),
      '-vf', "scale=-2:'trunc(min(720,ih)/2)*2',format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-threads', '2',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-movflags', '+faststart', `${out}/video.mp4`,
    ],
    poster: (at) => ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', `${out}/video.mp4`, '-frames:v', '1', '-q:v', '3', `${out}/poster.jpg`],
    // ffmpeg prints the input's details to stderr when given no output.
    probe: ['-nostdin', '-hide_banner', '-i', `${out}/video.mp4`],
  };
}

/** Length and size of the converted video, from ffmpeg's description of it. */
export function parseProbe(stderr) {
  const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr);
  const v = /Stream #\S+.*Video: .*?, (\d{2,5})x(\d{2,5})/.exec(stderr);
  return {
    seconds: d ? Math.round(Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) : null,
    width: v ? Number(v[1]) : null,
    height: v ? Number(v[2]) : null,
  };
}

function ffmpeg(args, { dir, docker }) {
  if (!docker) return run('ffmpeg', args.map((a) => a.replaceAll('/work', dir)), { timeout: 1_200_000 });
  return run('docker', [
    'run', '--rm', '--read-only', '--tmpfs', '/tmp:rw,size=256m', '--network', 'none',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '4g', '--pids-limit', '256',
    ...(process.getuid ? ['--user', `${process.getuid()}:${process.getgid()}`] : []),
    '-v', `${join(dir, 'in')}:/work/in:ro`, '-v', `${join(dir, 'out')}:/work/out`,
    FFMPEG_IMAGE, ...args,
  ], { timeout: 1_200_000 });
}

async function download(url, dest) {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(1_800_000) });
  if (!r.ok) throw new Error(`Drive download refused (HTTP ${r.status})`);
  // Drive answers with a web page, not the file, when the file is not
  // shared with anyone who has the link, or is over its download quota.
  if (/text\/html/i.test(r.headers.get('content-type') ?? '')) throw new Error('Drive sent a web page, not the file: check it is shared with "anyone with the link", or try again later (download quota)');
  let bytes = 0;
  const out = createWriteStream(dest);
  try {
    for await (const c of Readable.fromWeb(r.body)) {
      bytes += c.length;
      if (bytes > MAX_DOWNLOAD_BYTES) throw new Error(`file is over ${MAX_DOWNLOAD_BYTES / 1024 ** 3} GB`);
      if (!out.write(c)) await new Promise((ok) => out.once('drain', ok));
    }
  } finally {
    await new Promise((ok) => out.end(ok));
  }
  if (!bytes) throw new Error('Drive sent an empty file');
  return bytes;
}

async function sha256(file) {
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c);
  return h.digest('hex');
}

/** One entry: download, convert, upload. Returns a line for the log. */
export async function copyVideo(item, { post, docker, localFile }) {
  const file = localFile ? null : driveFile(item.url);
  if (!localFile && !file) throw new Error('not a Google Drive file link (a folder? download the video and use --file)');
  const dir = await mkdtemp(join(tmpdir(), 'jk-video-'));
  try {
    await mkdir(join(dir, 'in'));
    await mkdir(join(dir, 'out'));
    let inBytes;
    if (localFile) {
      await copyFile(localFile, join(dir, 'in', 'source'));
      inBytes = (await stat(localFile)).size;
    } else {
      inBytes = await download(driveDownloadUrl(file), join(dir, 'in', 'source'));
    }
    const args = ffmpegArgs('/work/in/source', '/work/out');
    const conv = await ffmpeg(args.video, { dir, docker });
    if (conv.code !== 0) throw new Error(`could not convert the video (ffmpeg exit ${conv.code}${conv.timedOut ? ', timed out' : ''}): ${conv.stderr.trim().split('\n').pop() ?? ''}`);
    const probe = parseProbe((await ffmpeg(args.probe, { dir, docker })).stderr);
    const at = probe.seconds && probe.seconds > 6 ? 3 : 0;
    const poster = await ffmpeg(args.poster(at), { dir, docker });
    if (poster.code !== 0) throw new Error(`could not take a poster frame (ffmpeg exit ${poster.code})`);

    const mp4 = join(dir, 'out', 'video.mp4');
    const jpg = join(dir, 'out', 'poster.jpg');
    const meta = { id: item.id, forUrl: item.url, sha256: await sha256(mp4), bytes: (await stat(mp4)).size, posterBytes: (await stat(jpg)).size, ...probe };
    const { uploads } = await post({ action: 'upload', ...meta });
    const failed = await uploadArtifacts(uploads, { 'video.mp4': mp4, 'poster.jpg': jpg });
    if (failed.length) throw new Error(`upload failed: ${failed.join(', ')}`);
    await post({ action: 'done', ...meta });
    const len = probe.seconds == null ? 'length unknown' : `${Math.floor(probe.seconds / 60)}:${String(probe.seconds % 60).padStart(2, '0')}`;
    return `copied (${(inBytes / 1048576).toFixed(1)} MB in, ${(meta.bytes / 1048576).toFixed(1)} MB out, ${len}, ${probe.width}x${probe.height})`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function client(base, secret) {
  if (!base || !secret) throw new Error('JUDGEKIT_FUNCTIONS_URL and SNAPSHOT_SECRET must be set');
  base = base.replace(/\/$/, '');
  const headers = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
  const call = async (path, init) => {
    const r = await fetch(`${base}/${path}`, { ...init, headers, signal: AbortSignal.timeout(120_000) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  return {
    queue: (mode, ids) => call(`videoQueue?mode=${mode}${ids ? `&ids=${encodeURIComponent(ids)}` : ''}`, { method: 'GET' }),
    post: (body) => call('ingestVideo', { method: 'POST', body: JSON.stringify(body) }),
  };
}

async function main() {
  const api = client(process.env.JUDGEKIT_FUNCTIONS_URL, process.env.SNAPSHOT_SECRET);
  const local = new Map();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i] === '--file' ? /^(DX-\d{3,})=(.+)$/.exec(argv[++i] ?? '') : null;
    if (!m) throw new Error('usage: node audit/video.mjs [--file DX-001=/path/to/video …]');
    local.set(m[1], m[2]);
  }
  const mode = process.env.VIDEO_MODE === 'all' ? 'all' : 'pending';
  const ids = local.size ? [...local.keys()].join(',') : process.env.VIDEO_IDS?.trim() || undefined;
  const docker = process.env.SCAN_DOCKER !== 'false';
  const { items } = await api.queue(mode, ids);
  for (const id of local.keys()) if (!items.some((it) => it.id === id)) console.log(`${id}: skipped (no such entry, or its video link is not on Google Drive)`);
  console.log(`video run: ${items.length} Drive video(s) to copy (${ids ? 'by ID' : `mode ${mode}`})`);
  const tally = {};
  await pool(items, 2, async (item) => {
    let status = 'copied';
    try {
      console.log(`${item.id}: ${await copyVideo(item, { post: api.post, docker, localFile: local.get(item.id) })}`);
    } catch (err) {
      status = 'errored';
      const msg = scrub(err.message).slice(0, 300);
      console.log(`${item.id}: errored (${msg})`);
      await api.post({ action: 'error', id: item.id, error: msg }).catch(() => undefined);
    }
    tally[status] = (tally[status] ?? 0) + 1;
  });
  console.log(`done: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing to do'}`);
  if (tally.errored) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
