// The chairs' showcase preview against the emulators, through the Hosting
// rewrites: no session -> sign-in redirect; non-chair refused; chair gets a
// session cookie and the files, private and uncached; paths outside the
// preview refused. Invented files only.
//
//   npm run test:preview-e2e

import assert from 'node:assert/strict';
import { request } from 'node:http';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const HOST = 'http://127.0.0.1:5050';
const BUCKET = `${PROJECT}.appspot.com`;
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };

async function setAdmins(emails) {
  const r = await fetch(`${FS}/config/admins`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: { emails: { arrayValue: { values: emails.map((e) => ({ stringValue: e })) } } } }) });
  assert.equal(r.status, 200, await r.text());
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
async function store(name, body, type) {
  const r = await fetch(`http://127.0.0.1:9199/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': type }, body });
  assert.equal(r.status, 200, await r.text());
}
const session = (idToken) => fetch(`${HOST}/api/previewSession`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken }) });
const open = (path, cookie) => fetch(`${HOST}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });

await setAdmins(['chair@example.org']);
await store('showcase-preview/index.html', '<!doctype html><title>Preview home</title>', 'text/html; charset=utf-8');
await store('showcase-preview/apps/dx-001/index.html', '<!doctype html><title>Made-up app</title>', 'text/html; charset=utf-8');
await store('showcase-preview/media/icons/dx-001.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png');
await store('icons/DX-001', Buffer.from([1, 2, 3]), 'image/png');

// No session: sent to sign in, with the page to come back to.
let r = await open('/preview/apps/dx-001/?for=students');
assert.equal(r.status, 302);
assert.equal(r.headers.get('location'), `/admin/showcase?preview=signin&next=${encodeURIComponent('/preview/apps/dx-001/?for=students')}`);
assert.match(r.headers.get('cache-control') ?? '', /private/);
r = await open('/preview/', '__session=forged');
assert.equal(r.status, 302, 'a forged cookie is refused');
console.log('ok: no or bad session -> sign-in redirect');

// Not a chair: no session.
r = await session(await googleToken('judge@example.org'));
assert.equal(r.status, 403);
assert.equal(r.headers.get('set-cookie'), null);
r = await session('not-a-token');
assert.equal(r.status, 401);
r = await fetch(`${HOST}/api/previewSession`);
assert.equal(r.status, 405);
console.log('ok: non-chairs and bad tokens get no session');

// Chair: a cookie scoped to /preview, then the files.
r = await session(await googleToken('chair@example.org'));
assert.equal(r.status, 200, await r.text());
const setCookie = r.headers.get('set-cookie') ?? '';
assert.match(setCookie, /^__session=[^;]+;/);
for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/preview']) assert.ok(setCookie.includes(attr), attr);
const cookie = setCookie.split(';')[0];

r = await open('/preview/', cookie);
assert.equal(r.status, 200);
assert.match(await r.text(), /Preview home/);
assert.match(r.headers.get('content-type') ?? '', /text\/html/);
assert.match(r.headers.get('cache-control') ?? '', /private, no-store/);
assert.match(r.headers.get('x-robots-tag') ?? '', /noindex/);
r = await open('/preview/apps/dx-001/', cookie);
assert.match(await r.text(), /Made-up app/);
r = await open('/preview/media/icons/dx-001.png', cookie);
assert.equal(r.status, 200);
assert.equal(r.headers.get('content-type'), 'image/png');
r = await open('/preview/apps/dx-001', cookie);
assert.equal(r.status, 301);
assert.equal(r.headers.get('location'), '/preview/apps/dx-001/');
r = await open('/preview/apps/dx-999/', cookie);
assert.equal(r.status, 404);
console.log('ok: chair session serves the preview, private and noindex');

// Nothing outside showcase-preview/, even for a chair. Sent raw: fetch would
// tidy ../ and %2e%2e away before the request leaves. Hosting itself resolves
// %2e%2e and ../ before routing, so those reach other public routes (here the
// public icon), never the preview function; the preview never answers 200.
const raw = (path) =>
  new Promise((res, rej) => request(`${HOST}${path}`, { headers: { cookie } }, (m) => (m.resume(), res(m))).on('error', rej).end());
for (const p of ['/preview/..%2Ficons%2FDX-001', '/preview/%2e%2e/icons/DX-001', '/preview/../icons/DX-001', '/preview/.hidden.html']) {
  const m = await raw(p);
  const fromPreview = /private, no-store/.test(m.headers['cache-control'] ?? '');
  assert.ok(!(fromPreview && m.statusCode === 200), `${p}: preview answered ${m.statusCode}`);
}
console.log('ok: paths outside the preview refused');

// Taken off the chairs' list: the session stops working (list cached up to a minute).
await setAdmins(['other@example.org']);
await new Promise((res) => setTimeout(res, 61_000));
r = await open('/preview/', cookie);
assert.equal(r.status, 302);
console.log('ok: removed chair is refused');
