// End-to-end: the showcase freeze, monitor, approvals and take-downs against
// the emulators (auth, functions, firestore), with stand-in apps on a local
// server and a stand-in GitHub API that records deploy requests.
//
//   npm run test:monitor-e2e
//
// Needs in functions/.secret.local (emulator only, git-ignored):
//   SHOWCASE_SECRET=local-showcase-secret
//   SHOWCASE_DEPLOY_TOKEN=local-deploy-token
// and functions/.env.local: JUDGEKIT_GITHUB_API=http://127.0.0.1:5098
// Playwright's Chromium must be installed (cd audit && npx playwright install chromium).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const RUNNER_SECRET = 'local-test-secret';
const STATUS_SECRET = 'local-showcase-secret';
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const ROOT = new URL('..', import.meta.url).pathname;

// --- Firestore REST helpers (as in e2e-audit.mjs)
const enc = (v) =>
  v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) =>
  'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, dec(x)])) : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(dec) : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? Number(v.doubleValue) : 'nullValue' in v ? null : Object.values(v)[0];
async function put(path, obj) {
  const r = await fetch(`${FS}/${path}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
  assert.equal(r.status, 200, await r.text());
}
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  return r.status === 404 ? null : dec({ mapValue: await r.json() });
}
async function list(path) {
  return ((await (await fetch(`${FS}/${path}`, { headers: owner })).json()).documents ?? []).map((d) => dec({ mapValue: d }));
}
async function googleToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: email, email, email_verified: true })}.`;
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${jwt}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }),
  });
  return (await r.json()).idToken;
}
const call = async (name, data, token) =>
  (await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ data }) })).json();
const status = async (secret = STATUS_SECRET) => fetch(`${FN}/showcaseStatus`, { headers: { authorization: `Bearer ${secret}` } });

function monitor() {
  return new Promise((resolve) => {
    const c = spawn('node', [join(ROOT, 'audit', 'monitor.mjs')], {
      env: { ...process.env, JUDGEKIT_FUNCTIONS_URL: FN, SNAPSHOT_SECRET: RUNNER_SECRET, LIVE_ALLOW_PRIVATE: 'true', MONITOR_RECHECK_MS: '300' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => {
      process.stdout.write(out.replace(/^(?=.)/gm, '     | '));
      resolve({ code, out });
    });
  });
}

// --- stand-in apps: /a/ and /b/ change when told to; /c/ changes on every load
const version = { a: 1, b: 1 };
let loads = 0;
const apps = createServer((req, res) => {
  const [, app, file] = req.url.split('/');
  if (app === 'c' && !file) {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<!doctype html><title>C</title><p>Rendered at load ${++loads}</p><script src="/c/app.js"></script>`);
  }
  if (!['a', 'b', 'c'].includes(app)) return res.writeHead(404).end();
  if (!file) {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<!doctype html><title>${app}</title><link rel="stylesheet" href="/${app}/app.css"><script src="/${app}/app.js"></script>`);
  }
  if (file === 'app.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(`console.log(${JSON.stringify(`${app} version ${version[app] ?? 1}`)});`);
  }
  if (file === 'app.css') {
    res.writeHead(200, { 'content-type': 'text/css' });
    return res.end('body { font-family: sans-serif; }');
  }
  res.writeHead(404).end();
});
await new Promise((ok) => apps.listen(0, '127.0.0.1', ok));
const APP = `http://127.0.0.1:${apps.address().port}`;

// --- stand-in GitHub API: records workflow_dispatch calls
const dispatches = [];
const github = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    dispatches.push({ url: req.url, auth: req.headers.authorization, body });
    res.writeHead(204).end();
  });
});
await new Promise((ok) => github.listen(5098, '127.0.0.1', ok));

try {
  await put('config/admins', { emails: ['chair@example.org'] });
  await put('submissions/DX-901', { app_name: 'Alpha', outcome: 'accept', app_url: `${APP}/a/`, lead_name: 'Ada Example', lead_email: 'ada@example.org' });
  await put('submissions/DX-902', { app_name: 'Beta', outcome: 'accept', app_url: `${APP}/b/` });
  await put('submissions/DX-903', { app_name: 'Gamma', outcome: 'accept', app_url: `${APP}/c/` });
  await put('submissions/DX-904', { app_name: 'Declined', outcome: 'decline', app_url: `${APP}/a/` });
  const chair = await googleToken('chair@example.org');

  // 0. The status feed needs its own secret; it lists accepted apps only.
  assert.equal((await status('wrong')).status, 401);
  let s = await (await status()).json();
  assert.deepEqual(Object.keys(s.apps), ['DX-901', 'DX-902', 'DX-903']);
  assert.equal(s.generatedAt, null);
  assert.ok(Object.values(s.apps).every((a) => a.online && a.listed));
  console.log('ok   status feed: secret required, accepted apps only, all listed');

  // 1. Before the freeze, the monitor only records online status.
  let r = await monitor();
  assert.equal(r.code, 0);
  assert.equal((await get('submissions/DX-901')).freeze, undefined);
  assert.equal((await get('monitor/DX-901')).online, true);
  console.log('ok   before the freeze: checks recorded, nothing approved or hidden');

  // 2. Start the freeze: the next run records approved versions, with a second load.
  const started = await call('startFreeze', { endsAt: '2099-01-01T00:00:00Z' }, chair);
  assert.equal(started.result.waiting, 3, JSON.stringify(started));
  r = await monitor();
  assert.equal(r.code, 0);
  assert.match(r.out, /3 app\(s\) to load again/);
  const a1 = (await get('submissions/DX-901')).freeze;
  assert.ok(a1.baseline.fingerprint.assets.some((x) => x.key === 'script /a/app.js'));
  assert.deepEqual((await get('submissions/DX-903')).freeze.baseline.unstable, ['document /c/']);
  console.log('ok   freeze start: approved versions recorded; a page that changes on every load is ignored');

  // 3. Nothing changed: nothing happens, and C (changes on every load) is not hidden.
  r = await monitor();
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /load again/);
  console.log('ok   unchanged apps are left alone');

  // 4. A changes without approval: hidden, deploy started, run goes red.
  version.a = 2;
  r = await monitor();
  assert.equal(r.code, 1);
  assert.match(r.out, /DX-901: hidden from the showcase/);
  assert.doesNotMatch(r.out, /127\.0\.0\.1|app\.js/); // public log: IDs and counts only
  const hidden = (await get('submissions/DX-901')).freeze.hidden;
  assert.equal(hidden.reason, 'unapproved-change');
  assert.deepEqual(hidden.changes, ['changed: script /a/app.js']);
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].url, '/repos/chidigitalexperience/appstore/actions/workflows/deploy.yml/dispatches');
  assert.equal(dispatches[0].auth, 'Bearer local-deploy-token');
  s = await (await status()).json();
  assert.equal(s.apps['DX-901'].listed, false);
  assert.ok(s.generatedAt);
  console.log('ok   unapproved change: hidden, deploy started, status feed says listed: false');

  // 5. Putting it back while it still differs is refused; approving lists it again.
  const refused = await call('putBack', { id: 'DX-901', note: 'try' }, chair);
  assert.equal(refused.error?.status, 'FAILED_PRECONDITION');
  const approved = await call('approveVersion', { id: 'DX-901', note: 'Bug fix agreed by email' }, chair);
  assert.equal(approved.result.listed, true);
  assert.equal(approved.result.deploy.dispatched, true);
  assert.equal(dispatches.length, 2);
  assert.equal((await get('submissions/DX-901')).freeze.hidden, null);
  r = await monitor();
  assert.equal(r.code, 0);
  console.log('ok   approve: new approved version, listed again, deploy started; next run is quiet');

  // 6. Fix window: B changes inside it and waits for approval, not hidden.
  const opened = await call('openFixWindow', { id: 'DX-902', hours: 2, note: 'Crash on the schedule page' }, chair);
  assert.ok(opened.result.until);
  version.b = 2;
  r = await monitor();
  assert.equal(r.code, 0);
  let b = (await get('submissions/DX-902')).freeze;
  assert.equal(b.hidden, undefined);
  assert.ok(b.pending);
  await call('approveVersion', { id: 'DX-902', note: 'Fix checked' }, chair);
  b = (await get('submissions/DX-902')).freeze;
  assert.equal(b.pending, null);
  assert.equal(b.window, null);
  assert.equal(dispatches.length, 2); // B was never unlisted: no deploy needed
  console.log('ok   fix window: change waits for approval; approval closes the window');

  // 7. Chairs take an app down and put it back, with a reason; both start a deploy.
  const noNote = await call('pullApp', { id: 'DX-903' }, chair);
  assert.equal(noNote.error?.status, 'INVALID_ARGUMENT');
  const pulled = await call('pullApp', { id: 'DX-903', note: 'Reported: shows other attendees’ names' }, chair);
  assert.equal(pulled.result.listed, false);
  assert.equal(dispatches.length, 3);
  assert.equal((await (await status()).json()).apps['DX-903'].listed, false);
  // Approving a version never puts back an app a chair took down.
  await call('approveVersion', { id: 'DX-903', note: 'Unrelated approval' }, chair);
  assert.equal((await (await status()).json()).apps['DX-903'].listed, false);
  const restored = await call('restoreApp', { id: 'DX-903', note: 'Team fixed the problem' }, chair);
  assert.equal(restored.result.listed, true);
  assert.equal(dispatches.length, 4);
  const log = await list('submissions/DX-903/freezeLog');
  assert.ok(log.some((l) => l.event === 'pulled' && l.by === 'chair@example.org'));
  assert.ok(log.some((l) => l.event === 'restored'));
  console.log('ok   take down / put back: reason required, logged, deploy started, approval does not undo a take-down');

  // 8. Declined entries and non-chairs are refused.
  const declined = await call('pullApp', { id: 'DX-904', note: 'x' }, chair);
  assert.equal(declined.error?.status, 'FAILED_PRECONDITION');
  const stranger = await call('pullApp', { id: 'DX-901', note: 'x' }, await googleToken('someone@example.org'));
  assert.equal(stranger.error?.status, 'PERMISSION_DENIED');
  console.log('ok   only chairs, only accepted entries');

  console.log('\nAll monitor e2e checks passed.');
} finally {
  apps.close();
  github.close();
}
