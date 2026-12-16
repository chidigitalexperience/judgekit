// Chair tool: the app showcase filled with real submissions, for chairs only.
// Served at judge.chidigitalexperience.org/preview/ by the showcasePreview
// function (functions/src/preview.ts), which lets in signed-in chairs only.
//
//   node scripts/showcase-preview.mjs all       export, build, check, upload
//   node scripts/showcase-preview.mjs export    write <showcase>/preview/ only
//   node scripts/showcase-preview.mjs upload    upload <showcase>/dist/ only
//   options: --showcase <path>  the app-showcase folder (default ../../app-showcase)
//            --accepted         accepted entries only (default: every entry not withdrawn)
//
// Uses your gcloud application-default credentials, like set-icons.mjs, and
// macOS `sips` for icons and posters. Real data is written only to the
// showcase's git-ignored preview/ (checked before writing), its build output,
// and Storage showcase-preview/. The log shows entry IDs and counts only:
// never paste it with names added.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { deflateSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { included, mapEntry } from './showcase-preview/map.mjs';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { imageSize } = require('image-size');

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i > 0 ? args[i + 1] : undefined;
};
if (!['all', 'export', 'upload'].includes(cmd)) {
  console.error('usage: node scripts/showcase-preview.mjs all|export|upload [--showcase <path>] [--accepted]');
  process.exit(1);
}
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SHOWCASE = resolve(opt('--showcase') ?? join(HERE, '../../../app-showcase'));
const OUT = join(SHOWCASE, 'preview');
const DIST = join(SHOWCASE, 'dist');
const PREFIX = 'showcase-preview/';
const MIN_ICON = 512;
const MAX_SHOT = 1280; // px, longest side
const MAX_SHOT_PNG = 300 * 1024; // bytes; larger PNG screenshots become JPEG

initializeApp({ projectId: 'judgekit', storageBucket: 'judgekit.firebasestorage.app' });
const db = getFirestore();
const bucket = getStorage().bucket();
const tmp = mkdtempSync(join(tmpdir(), 'showcase-preview-'));

const sips = (...a) => execFileSync('sips', a, { stdio: 'ignore' });

/** Refuse to write real data anywhere git could pick it up. */
function assertIgnored() {
  if (!existsSync(join(SHOWCASE, 'schema', 'apps.schema.json'))) throw new Error(`Not the app-showcase folder: ${SHOWCASE}`);
  const r = spawnSync('git', ['-C', SHOWCASE, 'check-ignore', '-q', 'preview/apps.json']);
  if (r.status !== 0) throw new Error(`preview/ is not git-ignored in ${SHOWCASE}. Add /preview/ to its .gitignore first.`);
}

/** A plain 512 px PNG in the brand navy, for entries with no usable icon. */
function placeholderPng() {
  const size = MIN_ICON;
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([0x29, 0x42, 0x70], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function fromStorage(path) {
  const f = bucket.file(path);
  const [exists] = await f.exists();
  return exists ? (await f.download())[0] : null;
}

async function fromYouTube(videoId) {
  for (const name of ['maxresdefault', 'hqdefault']) {
    const r = await fetch(`https://i.ytimg.com/vi/${videoId}/${name}.jpg`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (r?.ok) return { body: Buffer.from(await r.arrayBuffer()), letterboxed: name === 'hqdefault' };
  }
  return null;
}

/** Square PNG of at least 512 px ({ body, changed }), or null if the image cannot be read. */
function fixIcon(body, key) {
  const src = join(tmp, `${key}-src`);
  const png = join(tmp, `${key}.png`);
  writeFileSync(src, body);
  try {
    sips('-s', 'format', 'png', src, '--out', png);
    let { width: w, height: h, type } = imageSize(body);
    let changed = type !== 'png';
    if (w !== h) {
      changed = true;
      const m = Math.max(w, h);
      sips('--padToHeightWidth', String(m), String(m), '--padColor', 'FFFFFF', png);
      w = h = m;
    }
    if (w < MIN_ICON) {
      changed = true;
      sips('-z', String(MIN_ICON), String(MIN_ICON), png);
    }
    return { body: readFileSync(png), changed };
  } catch {
    return null;
  }
}

/**
 * Screenshot at most 1280 px tall (thumbnails are ~152 CSS px wide, so this
 * covers 3x screens). A PNG still over 300 KB becomes JPEG q80, and `file`
 * then ends .jpg. Returns null if the image cannot be read.
 */
function fixShot(body, key, file) {
  const ext = extname(file).slice(1);
  const out = join(tmp, `${key}.${ext}`);
  writeFileSync(out, body);
  try {
    const { width: w, height: h } = imageSize(body);
    if (Math.max(w, h) > MAX_SHOT) sips('-Z', String(MAX_SHOT), out);
    const result = readFileSync(out);
    if (ext === 'png' && result.length > MAX_SHOT_PNG) {
      const jpg = join(tmp, `${key}.jpg`);
      sips('-s', 'format', 'jpeg', '-s', 'formatOptions', '80', out, '--out', jpg);
      return { body: readFileSync(jpg), file: file.replace(/\.png$/, '.jpg') };
    }
    return { body: result, file };
  } catch {
    return null;
  }
}

/** JPEG poster; YouTube's 4:3 fallback is cropped to 16:9. */
function fixPoster(body, key, letterboxed) {
  const src = join(tmp, `${key}-src`);
  const jpg = join(tmp, `${key}.jpg`);
  writeFileSync(src, body);
  try {
    sips('-s', 'format', 'jpeg', src, '--out', jpg);
    if (letterboxed) {
      const { width: w } = imageSize(readFileSync(jpg));
      sips('-c', String(Math.round((w * 9) / 16)), String(w), jpg);
    }
    return readFileSync(jpg);
  } catch {
    return null;
  }
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

async function exportPreview() {
  assertIgnored();
  const acceptedOnly = args.includes('--accepted');
  const subs = (await db.collection('submissions').get()).docs.filter((d) => /^DX-\d{3}$/.test(d.id) && included(d.data(), acceptedOnly));
  const audits = new Map((await Promise.all(subs.map((d) => db.doc(`audits/${d.id}`).get()))).map((a) => [a.id, a.data() ?? {}]));

  rmSync(OUT, { recursive: true, force: true });
  for (const d of ['icons', 'posters', 'shots']) mkdirSync(join(OUT, 'media', d), { recursive: true });

  const skipped = [];
  const notes = new Map();
  const counts = { placeholderIcon: [], fixedIcon: [], noPoster: [], missingShot: [] };
  const apps = [];

  await pool(subs.sort((a, b) => a.id.localeCompare(b.id)), 6, async (d) => {
    const r = mapEntry(d.id, d.data(), audits.get(d.id));
    if (r.skip) return void skipped.push(`${d.id} (${r.skip})`);
    const { entry, media } = r;
    if (r.notes.length) notes.set(d.id, r.notes);
    for (const [file, src] of Object.entries(media)) {
      const key = file.replace(/\W/g, '_');
      let body = null;
      if (src.kind === 'icon') {
        const raw = src.from === 'storage' ? await fromStorage(src.path) : null;
        const fixed = raw && fixIcon(raw, key);
        body = fixed?.body ?? null;
        if (fixed?.changed) counts.fixedIcon.push(d.id);
        if (!body) {
          body = placeholderPng();
          counts.placeholderIcon.push(d.id);
        }
      } else if (src.kind === 'poster') {
        const got = src.from === 'youtube' ? await fromYouTube(src.videoId) : { body: await fromStorage(src.path), letterboxed: false };
        body = got?.body && fixPoster(got.body, key, got.letterboxed);
        if (!body) {
          entry.video.poster = null;
          counts.noPoster.push(d.id);
          continue;
        }
      } else {
        const raw = await fromStorage(src.path);
        const shot = raw && fixShot(raw, key, file);
        body = shot?.body ?? null;
        if (shot && shot.file !== file) {
          entry.screenshots = entry.screenshots.map((s) => (s.src === file ? { ...s, src: shot.file } : s));
          writeFileSync(join(OUT, 'media', shot.file), body);
          continue;
        }
        if (!body) {
          entry.screenshots = entry.screenshots.filter((s) => s.src !== file);
          counts.missingShot.push(d.id);
          continue;
        }
      }
      writeFileSync(join(OUT, 'media', file), body);
    }
    if (!entry.video.poster) counts.noPoster.includes(d.id) || counts.noPoster.push(d.id);
    apps.push(entry);
  });

  apps.sort((a, b) => a.id.localeCompare(b.id));
  const file = { schemaVersion: 1, edition: 'chi2027', revision: 1, generatedAt: new Date().toISOString(), awardsAnnounced: false, apps };
  writeFileSync(join(OUT, 'apps.json'), `${JSON.stringify(file, null, 2)}\n`);

  // IDs and counts only.
  const ids = (l) => [...new Set(l)].sort().join(', ') || 'none';
  console.log(`Wrote ${apps.length} entries to ${relative(process.cwd(), OUT) || OUT}/ (${subs.length} ${acceptedOnly ? 'accepted' : 'not withdrawn'}).`);
  console.log(`Left out (${skipped.length}): ${skipped.sort().join('; ') || 'none'}`);
  console.log(`Placeholder icon (${counts.placeholderIcon.length}): ${ids(counts.placeholderIcon)}`);
  console.log(`Icon padded, scaled or converted (${new Set(counts.fixedIcon).size}): ${ids(counts.fixedIcon)}`);
  console.log(`No poster (${new Set(counts.noPoster).size}): ${ids(counts.noPoster)}`);
  if (counts.missingShot.length) console.log(`Screenshot file missing: ${ids(counts.missingShot)}`);
  const fixups = [...notes].sort(([a], [b]) => a.localeCompare(b)).map(([id, n]) => `${id}: ${n.join(', ')}`);
  console.log(`Text fix-ups (${fixups.length}):${fixups.length ? `\n  ${fixups.join('\n  ')}` : ' none'}`);
}

function build() {
  const env = { ...process.env, DATA_DIR: 'preview', SHOWCASE_BASE: '/preview/', SHOWCASE_SITE: 'https://judge.chidigitalexperience.org' };
  for (const script of ['build', 'check:dist']) {
    const r = spawnSync('npm', ['run', script], { cwd: SHOWCASE, env, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`npm run ${script} failed in ${SHOWCASE}`);
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

async function upload() {
  const apps = JSON.parse(readFileSync(join(DIST, 'data', 'apps.json'), 'utf8')).apps;
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  if (!html.includes('/preview/_astro/') && !html.includes('href="/preview/')) throw new Error('dist/ was not built for /preview/. Run with "all", or build with SHOWCASE_BASE=/preview/.');
  if (apps.some((a) => /^DX-9\d\d$/.test(a.id))) throw new Error('dist/ holds the made-up entries, not the preview export.');

  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f !== 'CNAME') files.push(relative(DIST, p).split('\\').join('/'));
    }
  };
  walk(DIST);
  await pool(files, 8, (rel) =>
    bucket.file(PREFIX + rel).save(readFileSync(join(DIST, rel)), {
      resumable: false,
      contentType: TYPES[extname(rel).toLowerCase()] ?? 'application/octet-stream',
      metadata: { cacheControl: 'private, no-store' },
    }),
  );
  const keep = new Set(files.map((f) => PREFIX + f));
  const [existing] = await bucket.getFiles({ prefix: PREFIX });
  const stale = existing.filter((f) => !keep.has(f.name));
  await pool(stale, 8, (f) => f.delete({ ignoreNotFound: true }));
  await db.doc('config/preview').set({ uploadedAt: new Date().toISOString(), entries: apps.length, files: files.length });
  console.log(`Uploaded ${files.length} files (${apps.length} entries) to Storage ${PREFIX}; removed ${stale.length} old files.`);
  console.log('Open it from /admin/showcase, or https://judge.chidigitalexperience.org/preview/');
}

try {
  if (cmd === 'export' || cmd === 'all') await exportPreview();
  if (cmd === 'all') build();
  if (cmd === 'upload' || cmd === 'all') await upload();
} catch (err) {
  console.error(String(err?.message ?? err));
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
