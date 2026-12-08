// End-to-end check of the snapshot loop against the emulators:
//   npm run test:snapshot-e2e
// Seeds submissions, runs snapshot/run.mjs against the functions emulator,
// then checks Firestore and Storage. Needs network access to github.com.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const BUCKET = `${PROJECT}.appspot.com`;
const SECRET = 'local-test-secret';
const owner = { authorization: 'Bearer owner' };

const seed = {
  'DX-001': 'https://github.com/octocat/Hello-World',
  'DX-002': 'https://github.com/octocat/judgekit-no-such-repo-7f3a',
  'DX-003': 'github.com/octocat/Hello-World',
  'DX-004': 'https://github.com/octocat/Hello-World/tree/master',
};

async function put(id, repoUrl) {
  const r = await fetch(`${FS}/submissions/${id}`, {
    method: 'PATCH',
    headers: { ...owner, 'content-type': 'application/json' },
    body: JSON.stringify({ fields: { repo_url: { stringValue: repoUrl }, team: { stringValue: `Team ${id}` } } }),
  });
  assert.equal(r.status, 200, await r.text());
}

/** Read a doc and turn Firestore REST values into plain JS. */
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  assert.equal(r.status, 200, `${path}: ${r.status}`);
  return plain({ mapValue: await r.json() });
}
function plain(v) {
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, plain(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(plain);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('nullValue' in v) return null;
  return Object.values(v)[0];
}
async function list(path) {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  return (await r.json()).documents ?? [];
}
/** Snapshot runs only: intake checks also write run history for these submissions. */
const snapshotRuns = async (id) => (await list(`submissions/${id}/runs`)).filter((d) => d.name.split('/').pop().startsWith('snapshot-'));

function runSnapshot(mode) {
  return execFileSync('node', ['snapshot/run.mjs'], {
    env: { ...process.env, JUDGEKIT_FUNCTIONS_URL: FN, SNAPSHOT_SECRET: SECRET, SNAPSHOT_MODE: mode },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// 0. The endpoints refuse a wrong secret.
for (const [path, init] of [
  ['snapshotList', {}],
  ['ingestSnapshot', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }],
]) {
  const r = await fetch(`${FN}/${path}`, { ...init, headers: { ...init.headers, authorization: 'Bearer wrong' } });
  assert.equal(r.status, 401, `${path} should refuse a bad secret`);
}
console.log('ok   bad secret refused');

// 1. Seed and run.
for (const [id, url] of Object.entries(seed)) await put(id, url);
let out = runSnapshot('pending');
console.log(out.trim().replace(/^/gm, '     | '));
assert.doesNotMatch(out, /github\.com|https?:\/\//, 'runner log must not contain URLs');
console.log('ok   runner log contains no URLs');

// 2. Firestore results.
const s1 = await get('submissions/DX-001');
assert.equal(s1.snapshot.status, 'passed');
assert.match(s1.pinnedSha, /^[0-9a-f]{40}$/);
assert.equal(s1.snapshot.archive.uploaded, true);
assert.equal(s1.snapshot.branch, 'master');
console.log(`ok   DX-001 passed, pinned ${s1.pinnedSha.slice(0, 7)}, archive uploaded`);

const s2 = await get('submissions/DX-002');
assert.equal(s2.snapshot.status, 'failed');
assert.equal(s2.pinnedSha, undefined);
console.log(`ok   DX-002 failed at ${s2.snapshot.stage} (repo not public / missing)`);

const s3 = await get('submissions/DX-003');
assert.equal(s3.snapshot.status, 'failed');
assert.match(s3.snapshot.error, /invalid repository URL/);
console.log('ok   DX-003 failed: invalid URL');

const s4 = await get('submissions/DX-004');
assert.equal(s4.snapshot.status, 'passed');
assert.equal(s4.pinnedSha, s1.pinnedSha);
assert.match(s4.snapshot.note, /trimmed/);
console.log('ok   DX-004 passed, same SHA as DX-001, URL trim noted');

assert.equal((await snapshotRuns('DX-001')).length, 1);
console.log('ok   run history written');

// 3. Storage holds the archive.
const objs = await (await fetch(`http://127.0.0.1:9199/storage/v1/b/${BUCKET}/o?prefix=snapshots/`)).json();
const names = (objs.items ?? []).map((o) => o.name).sort();
assert.deepEqual(names, [`snapshots/DX-001/${s1.pinnedSha}.tar.gz`, `snapshots/DX-004/${s1.pinnedSha}.tar.gz`]);
console.log(`ok   storage has ${names.length} archives`);

// 4. A pending re-run only picks up the two that did not pass, and the pin never moves.
const listed = await (await fetch(`${FN}/snapshotList?mode=pending`, { headers: { authorization: `Bearer ${SECRET}` } })).json();
assert.deepEqual(listed.submissions.map((s) => s.id), ['DX-002', 'DX-003']);
console.log('ok   pending mode lists only DX-002, DX-003');

out = runSnapshot('all');
const again = await get('submissions/DX-001');
assert.equal(again.pinnedSha, s1.pinnedSha);
assert.equal(again.snapshot.archive.uploaded, true);
assert.equal((await snapshotRuns('DX-001')).length, 2);
console.log('ok   "all" re-run keeps the pin, adds run history, reuses stored archive');

// 5. A commit a chair approved during the showcase freeze (approveVersion re-pins
//    and sets repin): mode repin archives exactly that commit, not HEAD.
const APPROVED = '553c2077f0edc3d5dc5d17262f6aa498e69d6f8e'; // an older commit of octocat/Hello-World
const r5 = await fetch(`${FS}/submissions/DX-004?updateMask.fieldPaths=pinnedSha&updateMask.fieldPaths=repin`, {
  method: 'PATCH',
  headers: { ...owner, 'content-type': 'application/json' },
  body: JSON.stringify({ fields: { pinnedSha: { stringValue: APPROVED }, repin: { mapValue: { fields: { sha: { stringValue: APPROVED } } } } } }),
});
assert.equal(r5.status, 200, await r5.text());
const repinList = await (await fetch(`${FN}/snapshotList?mode=repin`, { headers: { authorization: `Bearer ${SECRET}` } })).json();
assert.deepEqual(repinList.submissions.map((s) => [s.id, s.sha]), [['DX-004', APPROVED]]);
out = runSnapshot('repin');
const s4b = await get('submissions/DX-004');
assert.equal(s4b.snapshot.status, 'passed');
assert.equal(s4b.snapshot.archivedSha, APPROVED);
assert.equal(s4b.pinnedSha, APPROVED);
assert.equal(s4b.repin, undefined);
assert.equal(s4b.snapshot.archive.uploaded, true);
const after5 = await (await fetch(`${FN}/snapshotList?mode=repin`, { headers: { authorization: `Bearer ${SECRET}` } })).json();
assert.deepEqual(after5.submissions, []);
console.log('ok   repin mode archives exactly the approved commit, then clears it');

console.log('\nall snapshot e2e checks passed');
