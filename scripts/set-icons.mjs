// Chair tool: give entries an icon by hand, for when the team's icon link was
// not an image (a download button, a page, a 404).
//
//   node scripts/set-icons.mjs <folder> [--dry-run]
//
// The folder holds one image per entry, named by entry ID: DX-019.png,
// DX-023.jpg, ... (png, jpg, jpeg, webp, gif). Non-PNG files are converted to
// PNG with macOS `sips`. Uses your gcloud application-default credentials.
//
// For each entry it does what an approved team upload does:
//   - stores the image as judges' copy (Storage icons/{id}) and sets
//     submissions/{id}.icon_copy, so judges and the admin pages show it;
//   - if the image is a square PNG of at least 512 px (the showcase rule), also
//     stores it as team/{id}/icon/<sha16>.png and sets icon_file, so a later
//     re-run of the icon check keeps this copy and the showcase uses it.
//     Smaller or non-square images get the judges' copy only: a re-run of the
//     icon check would clear it again.

import { readdirSync, readFileSync, mkdtempSync } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { imageSize } = require('image-size');

const [dir, flag] = process.argv.slice(2);
if (!dir) {
  console.error('usage: node scripts/set-icons.mjs <folder> [--dry-run]');
  process.exit(1);
}
const dry = flag === '--dry-run';
const MIN = 512;
const ID_RE = /^DX-\d{3}$/;

initializeApp({ projectId: 'judgekit', storageBucket: 'judgekit.firebasestorage.app' });
const db = getFirestore();
const bucket = getStorage().bucket();
const tmp = mkdtempSync(join(tmpdir(), 'set-icons-'));

function asPng(path) {
  if (extname(path).toLowerCase() === '.png') return readFileSync(path);
  const out = join(tmp, `${basename(path, extname(path))}.png`);
  execFileSync('sips', ['-s', 'format', 'png', path, '--out', out], { stdio: 'ignore' });
  return readFileSync(out);
}

for (const name of readdirSync(dir).sort()) {
  const ext = extname(name).toLowerCase();
  const id = basename(name, extname(name)).toUpperCase();
  if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) continue;
  if (!ID_RE.test(id)) {
    console.log(`skip ${name}: name it by entry ID, e.g. DX-019${ext}`);
    continue;
  }
  const ref = db.doc(`submissions/${id}`);
  const snap = await ref.get();
  if (!snap.exists) {
    console.log(`skip ${name}: no submission ${id}`);
    continue;
  }
  const body = asPng(join(dir, name));
  const { width, height } = imageSize(new Uint8Array(body));
  const sha = createHash('sha256').update(body).digest('hex').slice(0, 16);
  const showcaseOk = width === height && width >= MIN;
  const note = showcaseOk ? 'judges + showcase' : `judges only (${width}x${height}: showcase needs square, >= ${MIN}px)`;
  console.log(`${id} ${snap.get('app_name') ?? ''}: ${width}x${height} -> ${note}${dry ? ' [dry run]' : ''}`);
  if (dry) continue;

  await bucket.file(`icons/${id}`).save(body, { contentType: 'image/png', resumable: false, metadata: { metadata: { sha } } });
  const update = { icon_copy: { sha, type: 'image/png' } };
  if (showcaseOk) {
    const file = `icon/${sha}.png`;
    await bucket.file(`team/${id}/${file}`).save(body, { contentType: 'image/png', resumable: false });
    update.icon_file = file;
  }
  await ref.update(update);
}
