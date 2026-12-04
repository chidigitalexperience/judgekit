// End-to-end check of assignment against the emulators:
//   npm run test:assign-e2e
// Seeds submissions with hurdle decisions and a roster, then runs the dry
// run, confirm (tasks + links), the stale-pair re-check and cancel.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };

const enc = (v) =>
  v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) =>
  'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, dec(x)])) : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(dec) : 'integerValue' in v ? Number(v.integerValue) : 'nullValue' in v ? null : Object.values(v)[0];
async function put(path, obj) {
  const r = await fetch(`${FS}/${path}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
  assert.equal(r.status, 200, await r.text());
}
const list = async (path) => ((await (await fetch(`${FS}/${path}?pageSize=300`, { headers: owner })).json()).documents ?? []).map((d) => ({ id: d.name.split('/').pop(), ...dec({ mapValue: d }) }));
const get = async (path) => {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  return r.status === 404 ? null : dec({ mapValue: await r.json() });
};
async function googleToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: email, email, email_verified: true })}.`;
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postBody: `id_token=${jwt}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) });
  return (await r.json()).idToken;
}
const call = async (name, data, token) =>
  (await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ data }) })).json();

/** Intake checks fail on these test entries (no URLs). Wait until every trigger has finished, then mark the checks passed so assignment sees no failed checks. */
async function passChecks(ids) {
  for (const id of ids) {
    // Watch the runs subcollection, not the submission: polling the submission contends with the checks' transactions in the emulator.
    for (let i = 0; i < 120; i++) {
      const r = await fetch(`${FS}/submissions/${id}/runs?pageSize=50`, { headers: owner });
      const n = ((await r.json()).documents ?? []).length;
      if (n >= 3) break;
      await new Promise((res) => setTimeout(res, 1000));
    }
  }
  const ok = { status: 'passed', detail: 'test' };
  for (const id of ids) {
    let r;
    for (let i = 0; i < 10; i++) {
      // The emulator may still hold a transaction lock on the document: retry.
      r = await fetch(`${FS}/submissions/${id}?updateMask.fieldPaths=checks`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: { checks: enc({ app: ok, icon: ok, video: ok }) } }) });
      if (r.status !== 409) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    assert.equal(r.status, 200, await r.text());
  }
}

const pass = { decision: 'pass' };
const allPass = { open_source: pass, security: pass, data_protection: pass };

await put('config/admins', { emails: ['chair@example.org'] });
await put('config/judging', { siteUrl: 'https://judge.example.org' });
await put('submissions/DX-101', { app_name: 'Alpha App', members: [{ name: 'Pat', affiliation: 'Alpha University' }], hurdles: allPass });
await put('submissions/DX-102', { app_name: 'Beta App', members: [{ name: 'Sam', affiliation: null }], hurdles: allPass, reviewTarget: 3 });
await put('submissions/DX-103', { app_name: 'Gamma App', members: [], hurdles: { override: { note: 'Licence added after deadline; checked' } } });
await put('submissions/DX-104', { app_name: 'Delta App', members: [], hurdles: { ...allPass, security: { decision: 'concern' } } });
await put('submissions/DX-105', { app_name: 'Epsilon App', members: [], hurdles: allPass, snapshot: { status: 'failed', error: 'Repository not found' } });
await passChecks(['DX-101', 'DX-102', 'DX-103', 'DX-104']);
await put('judges/j-tech1', { name: 'Tess Tech', email: 'tess@example.org', tags: ['technical'], institution: 'University of Alpha', conflicts: [], maxLoad: 3 });
await put('judges/j-tech2', { name: 'Theo Tech', email: 'theo@example.org', tags: ['technical'], institution: 'Elsewhere', conflicts: ['DX-103'], maxLoad: 3 });
await put('judges/j-ux1', { name: 'Uma UX', email: 'uma@example.org', tags: ['ux'], institution: 'Design School', conflicts: [], maxLoad: 3 });
await put('judges/j-a11y', { name: 'Ari Access', email: 'ari@example.org', tags: ['accessibility'], institution: 'Access Lab', conflicts: [], maxLoad: 3 });

const chair = await googleToken('chair@example.org');
const other = await googleToken('someone@example.org');

// 1. Chairs only.
assert.equal((await call('planAssignment', {}, other)).error?.status, 'PERMISSION_DENIED');
assert.equal((await call('confirmAssignment', { pairs: [{ submissionId: 'DX-101', judgeId: 'j-ux1' }] }, other)).error?.status, 'PERMISSION_DENIED');
console.log('ok   assignment callables refuse non-chairs');

// 2. Dry run.
const dry = (await call('planAssignment', {}, chair)).result;
assert.equal(dry.eligible, 3);
assert.equal(dry.ineligible, 2);
const by = (id) => dry.proposals.filter((p) => p.submissionId === id).map((p) => p.judgeId).sort();
assert.ok(!by('DX-101').includes('j-tech1'), 'same institution excluded');
assert.ok(!by('DX-103').includes('j-tech2'), 'recorded conflict excluded');
assert.equal(by('DX-102').length, 3, 'target 3');
assert.ok(!dry.proposals.some((p) => p.submissionId === 'DX-104'), 'failed hurdle not assigned');
assert.ok(!dry.proposals.some((p) => p.submissionId === 'DX-105'), 'failed check (snapshot) not assigned');
assert.equal(by('DX-101').length, 2);
assert.ok(by('DX-101').includes('j-tech2'), 'DX-101 gets the only technical judge it may have');
assert.ok((await list('tasks')).length === 0, 'dry run creates nothing');
console.log(`ok   dry run: ${dry.proposals.length} pairings, institution and conflict respected, hurdle-failed entry left out, nothing written`);

// 3. Confirm, including a stale pair that is no longer allowed.
await put('judges/j-ux1', { name: 'Uma UX', email: 'uma@example.org', tags: ['ux'], institution: 'Design School', conflicts: ['DX-102'], maxLoad: 3 });
const conf = (await call('confirmAssignment', { pairs: dry.proposals.map(({ submissionId, judgeId }) => ({ submissionId, judgeId })) }, chair)).result;
const staleRefused = dry.proposals.some((p) => p.submissionId === 'DX-102' && p.judgeId === 'j-ux1');
assert.equal(conf.created, dry.proposals.length - (staleRefused ? 1 : 0));
if (staleRefused) assert.deepEqual(conf.refused, [{ submissionId: 'DX-102', judgeId: 'j-ux1', why: 'conflict recorded' }]);
const tasks = await list('tasks');
const links = await list('taskLinks');
assert.equal(tasks.length, conf.created);
for (const t of tasks) {
  const l = links.find((x) => x.id === t.id);
  assert.ok(l, 'every task has a link');
  assert.match(l.url, /^https:\/\/judge\.example\.org\/t\/[\w-]{22}$/);
  assert.equal(createHash('sha256').update(l.token).digest('hex'), t.tokenHash, 'tokenHash matches the link');
  assert.equal(t.state, 'open');
}
console.log(`ok   confirm created ${conf.created} tasks with links${staleRefused ? '; a pair that became a conflict after the dry run was refused' : ''}`);

// 4. A second dry run only tops up what is missing.
const again = (await call('planAssignment', {}, chair)).result;
// Only DX-102 is short (its refused pair); everything else is already covered.
const gap = staleRefused ? 1 : 0;
assert.ok(again.proposals.every((p) => p.submissionId === 'DX-102'), JSON.stringify(again.proposals));
assert.equal(again.proposals.length + again.unfilled.reduce((n, u) => n + u.missing, 0), gap);
console.log(`ok   second dry run proposes ${again.proposals.length} (only gaps)`);

// 5. Cancel withdraws the task and its link.
const t0 = tasks[0];
assert.deepEqual((await call('cancelTask', { taskId: t0.id }, chair)).result, { ok: true });
assert.equal((await get(`tasks/${t0.id}`)).state, 'cancelled');
assert.equal((await get(`tasks/${t0.id}`)).tokenHash, undefined);
assert.equal(await get(`taskLinks/${t0.id}`), null);
console.log('ok   cancelTask withdraws the task and deletes its link');

console.log('\nall assignment e2e checks passed');
