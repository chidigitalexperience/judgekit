// End-to-end check of intake against the emulators:
//   npm run test:intake-e2e
// A local HTTP server stands in for teams' sites (the emulator-only
// functions/.env.local lets the fetch guard reach 127.0.0.1). Seeds
// submissions, waits for the trigger's checks, then checks packs, targeted
// re-runs on edit, the chairs-only rerunChecks callable and pack deletion.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };

// --- stand-in team sites
let flaky = 0;
const server = createServer((req, res) => {
  if (req.url === '/flaky') return flaky++ === 0 ? res.writeHead(503).end() : res.writeHead(200).end('ok now');
  if (req.url === '/down') return res.writeHead(503).end();
  if (req.url === '/app') return res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>App</h1>');
  if (req.url === '/locked') return res.writeHead(302, { location: '/login?next=/locked' }).end();
  if (req.url?.startsWith('/login')) return res.writeHead(200).end('<form><input type="password"></form>');
  if (req.url === '/video') return res.writeHead(200).end('video page');
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(8765, '127.0.0.1', r));
const SITE = 'http://127.0.0.1:8765';

// --- Firestore REST helpers
const enc = (v) =>
  typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) =>
  'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, dec(x)])) : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(dec) : 'integerValue' in v ? Number(v.integerValue) : 'nullValue' in v ? null : Object.values(v)[0];

async function put(path, obj, mask) {
  const q = mask ? '?' + mask.map((m) => `updateMask.fieldPaths=${m}`).join('&') : '';
  const r = await fetch(`${FS}/${path}${q}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
  assert.equal(r.status, 200, await r.text());
}
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  return r.status === 404 ? null : dec({ mapValue: await r.json() });
}
async function list(path) {
  return ((await (await fetch(`${FS}/${path}`, { headers: owner })).json()).documents ?? []).map((d) => dec({ mapValue: d }));
}
async function waitFor(what, fn, ms = 40_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const settled = (s, names = ['app', 'icon', 'video']) => s?.checks && names.every((n) => s.checks[n] && s.checks[n].status !== 'running');

// --- chair and non-chair ID tokens from the Auth emulator (Google provider)
async function googleToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: email, email, email_verified: true })}.`;
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${jwt}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }),
  });
  const j = await r.json();
  assert.ok(j.idToken, JSON.stringify(j));
  return j.idToken;
}
async function call(name, data, token) {
  const r = await fetch(`${FN}/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ data }),
  });
  return r.json();
}

try {
  await put('config/admins', { emails: ['chair@example.org'] });
  const base = { team: 'Team Alpha', app_name: 'Alpha App', lead_name: 'Pat', lead_email: 'pat@example.invalid', coi_details: 'none', repo_url: 'https://github.com/test-org/alpha-app', tagline: 'Short' };
  await put('submissions/DX-010', { ...base, app_url: `${SITE}/app`, icon_url: 'https://imgur.com/x.png', video_url: `${SITE}/video` });
  await put('submissions/DX-011', { ...base, team: 'Team Beta', app_url: `${SITE}/locked`, icon_url: 'https://imgur.com/y.png', video_url: `${SITE}/nope` });

  // 1. Trigger runs all three checks on create.
  const s10 = await waitFor('DX-010 checks', async () => { const s = await get('submissions/DX-010'); return settled(s) && s; });
  assert.equal(s10.checks.app.status, 'passed');
  assert.equal(s10.checks.icon.status, 'warning');
  assert.match(s10.checks.icon.detail, /not hosted in the team repository/);
  assert.equal(s10.checks.video.status, 'warning');
  assert.match(s10.checks.video.manual, /Unrecognised host/);
  console.log('ok   DX-010: app passed, icon warning (outside repo), video warning (check by hand)');

  const s11 = await waitFor('DX-011 checks', async () => { const s = await get('submissions/DX-011'); return settled(s) && s; });
  assert.equal(s11.checks.app.status, 'failed');
  assert.match(s11.checks.app.detail, /sign-in/);
  assert.equal(s11.checks.video.status, 'failed');
  console.log('ok   DX-011: app failed (redirects to /login), video failed (404)');

  // 2. Run history.
  const runs10 = await list('submissions/DX-010/runs');
  assert.deepEqual(runs10.map((r) => r.name).sort(), ['app', 'icon', 'video']);
  console.log('ok   run history: one run per check');

  // 3. Pack: judge-facing fields only.
  const pack = await waitFor('pack', () => get('packs/DX-010'));
  assert.equal(pack.app_name, 'Alpha App');
  for (const k of ['lead_name', 'lead_email', 'coi_details', 'repo_url']) assert.ok(!(k in pack), `pack must not contain ${k}`);
  console.log('ok   pack written without contact details or repo link');

  // 4. Editing the video link re-runs only the video check.
  await put('submissions/DX-010', { video_url: `${SITE}/gone` }, ['video_url']);
  await waitFor('video re-run', async () => (await list('submissions/DX-010/runs')).length === 4);
  await new Promise((r) => setTimeout(r, 1500)); // give any stray re-runs a chance to show up
  const after = await list('submissions/DX-010/runs');
  assert.deepEqual(after.map((r) => r.name).sort(), ['app', 'icon', 'video', 'video']);
  assert.equal((await get('submissions/DX-010')).checks.video.status, 'failed');
  console.log('ok   changing video_url re-ran only the video check');

  // 5. rerunChecks: chairs only.
  const denied = await call('rerunChecks', { ids: ['DX-010'] }, await googleToken('someone@example.org'));
  assert.equal(denied.error?.status, 'PERMISSION_DENIED', JSON.stringify(denied));
  const anon = await call('rerunChecks', { ids: ['DX-010'] });
  assert.equal(anon.error?.status, 'PERMISSION_DENIED', JSON.stringify(anon));
  console.log('ok   rerunChecks refuses non-chairs and signed-out callers');

  const chair = await googleToken('chair@example.org');
  const one = await call('rerunChecks', { ids: ['DX-010'], checks: ['app'] }, chair);
  assert.deepEqual(one.result, { ran: 1, passed: 1, warning: 0, failed: 0, errored: 0 });
  const errOnly = await call('rerunChecks', { onlyErrored: true }, chair);
  assert.equal(errOnly.result.ran, 0);
  console.log('ok   chair re-ran one check; "re-run all errored" found nothing errored');

  // 5b. A missing pack (entry imported before the trigger existed) is rebuilt
  // on the entry's next write, e.g. a re-run.
  await fetch(`${FS}/packs/DX-010`, { method: 'DELETE', headers: owner });
  await call('rerunChecks', { ids: ['DX-010'], checks: ['app'] }, chair);
  const rebuilt = await waitFor('pack rebuilt', () => get('packs/DX-010'));
  assert.equal(rebuilt.app_name, 'Alpha App');
  console.log('ok   a missing pack is rebuilt on the next re-run');

  // 6. An errored check retries once on its own; a persistent error stays errored.
  await put('submissions/DX-010', { app_url: `${SITE}/flaky` }, ['app_url']);
  const flakyRun = await waitFor('flaky retry', async () => { const s = await get('submissions/DX-010'); return s.checks.app.status !== 'running' && s.checks.app.attempts === 2 ? s : null; });
  assert.equal(flakyRun.checks.app.status, 'passed');
  assert.equal(flakyRun.checks.app.attempts, 2);
  await put('submissions/DX-010', { app_url: `${SITE}/down` }, ['app_url']);
  const down = await waitFor('down', async () => { const s = await get('submissions/DX-010'); return s.checks.app.status === 'errored' ? s : null; });
  assert.equal(down.checks.app.attempts, 2);
  const errRerun = await call('rerunChecks', { onlyErrored: true }, chair);
  assert.equal(errRerun.result.ran, 1);
  console.log('ok   errored check retried once (flaky → passed, down → errored); "re-run all errored" picks it up');

  // 6b. Icons: judges' copy is served from our own domain; raster only.
  const BUCKET = `${PROJECT}.appspot.com`;
  const upload = async (name, type, bytes) => {
    const r = await fetch(`http://127.0.0.1:9199/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': type }, body: bytes });
    assert.equal(r.status, 200, await r.text());
  };
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d4a0d90000000049454e44ae426082', 'hex');
  await upload('icons/DX-010', 'image/png', pngBytes);
  const ic = await fetch(`${FN}/icon/DX-010`);
  assert.equal(ic.status, 200);
  assert.equal(ic.headers.get('content-type'), 'image/png');
  assert.match(ic.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.deepEqual(Buffer.from(await ic.arrayBuffer()), pngBytes);
  await upload('icons/DX-012', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
  assert.equal((await fetch(`${FN}/icon/DX-012`)).status, 404);
  assert.equal((await fetch(`${FN}/icon/DX-999`)).status, 404);
  assert.equal((await fetch(`${FN}/icon/..%2Fsnapshots`)).status, 404);
  console.log('ok   icon copies served as images only (no SVG, nothing outside icons/)');

  // 7. Deleting a submission removes its pack.
  await fetch(`${FS}/submissions/DX-011`, { method: 'DELETE', headers: owner });
  await waitFor('pack deletion', async () => (await get('packs/DX-011')) === null);
  console.log('ok   deleting a submission deletes its pack');

  console.log('\nall intake e2e checks passed');
} finally {
  server.close();
}
