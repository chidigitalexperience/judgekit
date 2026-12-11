// End-to-end check of the judge flow against the emulators:
//   npm run test:judge-e2e
// openTask, custom token sign-in, start, autosave under the rules, submit, return.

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


async function judgeSignIn(customToken) {
  const r = await fetch(`${AUTH}/accounts:signInWithCustomToken?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: customToken, returnSecureToken: true }) });
  return (await r.json()).idToken;
}
// A judge's own Firestore write, with rules enforced (as the page's updateDoc).
async function judgePatch(idToken, path, obj) {
  const mask = Object.keys(obj).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  const r = await fetch(`${FS}/${path}?${mask}`, { method: 'PATCH', headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
  return r.status;
}
const judgeGet = async (idToken, path) => (await fetch(`${FS}/${path}`, { headers: { authorization: `Bearer ${idToken}` } })).status;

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
await put('config/judging', { siteUrl: 'https://judge.example.org', deadline: '15 January 2027' });
for (const [id, name] of [['DX-201', 'Alpha App'], ['DX-202', 'Beta App']]) {
  await put(`submissions/${id}`, { app_name: name, members: [{ name: 'Pat', affiliation: 'Somewhere' }], country: 'UK', lead_email: 'lead@example.org', hurdles: allPass });
  await put(`packs/${id}`, { app_name: name });
}
await passChecks(['DX-201', 'DX-202']);
await put('judges/j-1', { name: 'Jo Judge', email: 'jo@example.org', tags: ['technical'], institution: 'Elsewhere', conflicts: [], maxLoad: 3 });
await put('judges/j-2', { name: 'Kim Judge', email: 'kim@example.org', tags: ['ux'], institution: 'Other', conflicts: [], maxLoad: 3 });

const chair = await googleToken('chair@example.org');
const conf = (await call('confirmAssignment', { pairs: [{ submissionId: 'DX-201', judgeId: 'j-1' }, { submissionId: 'DX-202', judgeId: 'j-1' }, { submissionId: 'DX-201', judgeId: 'j-2' }] }, chair)).result;
assert.equal(conf.created, 3, JSON.stringify(conf));
const links = await list('taskLinks');
const linkOf = (sid, jid) => links.find((l) => l.submissionId === sid && l.judgeId === jid);

// 1. Bad links.
assert.equal((await call('openTask', { token: 'x' })).error?.status, 'NOT_FOUND');
assert.equal((await call('openTask', { token: 'A'.repeat(22) })).error?.status, 'NOT_FOUND');
console.log('ok   invalid and unknown links are refused');

// 2. Opening changes nothing but lastOpenedAt.
const l1 = linkOf('DX-201', 'j-1');
const before = await get(`tasks/${l1.id}`);
const opened = (await call('openTask', { token: l1.token })).result;
const after = await get(`tasks/${l1.id}`);
assert.equal(opened.taskId, l1.id);
assert.equal(opened.started, false);
assert.equal(opened.judgeName, 'Jo Judge');
assert.equal(opened.gate.appName, 'Alpha App');
assert.equal(opened.tasks.length, 2);
assert.ok(!JSON.stringify(opened).includes('lead@example.org'), 'no contact details');
assert.ok(after.lastOpenedAt);
const { lastOpenedAt: _a, ...restA } = after;
const { lastOpenedAt: _b, ...restB } = before;
assert.deepEqual(restA, restB);
assert.equal(await get(`reviews/${l1.id}`), null);
console.log('ok   openTask returns the gate and task list; only lastOpenedAt changes');

// 3. Before "No conflict" the pack is closed.
const jo = await judgeSignIn(opened.customToken);
assert.ok(jo);
assert.equal(await judgeGet(jo, 'packs/DX-201'), 403);
assert.equal(await judgeGet(jo, 'submissions/DX-201'), 403);

// 4. Start: pack opens, draft exists, judge can autosave.
assert.deepEqual((await call('startTask', { taskId: l1.id }, jo)).result, { ok: true });
assert.equal(await judgeGet(jo, 'packs/DX-201'), 200);
assert.equal(await judgeGet(jo, 'packs/DX-202'), 403, 'other pack still closed');
assert.equal((await get(`reviews/${l1.id}`)).status, 'draft');
assert.equal((await get(`tasks/${l1.id}`)).conflictCheck.answer, 'none');
console.log('ok   startTask records no conflict, opens only that pack, creates the draft');

// 5. Another judge cannot touch this task.
const kimOpen = (await call('openTask', { token: linkOf('DX-201', 'j-2').token })).result;
const kim = await judgeSignIn(kimOpen.customToken);
assert.equal((await call('submitReview', { taskId: l1.id }, kim)).error?.status, 'PERMISSION_DENIED');
assert.equal((await call('returnTask', { taskId: l1.id }, kim)).error?.status, 'PERMISSION_DENIED');
assert.equal(await judgeGet(kim, `reviews/${l1.id}`), 403);
assert.equal(await judgeGet(kim, 'packs/DX-201'), 403, 'Kim has not started');
console.log("ok   another judge cannot read, submit or return Jo's task");

// 6. Incomplete review refused with reasons; complete one accepted and locked.
assert.equal(await judgePatch(jo, `reviews/${l1.id}`, { scores: { ux: 5, novelty: 4 } }), 200);
const early = await call('submitReview', { taskId: l1.id }, jo);
assert.equal(early.error?.status, 'INVALID_ARGUMENT');
assert.match(early.error.message, /Score every criterion \(3 missing\)/);
assert.equal(await judgePatch(jo, `reviews/${l1.id}`, { scores: { ux: 9 } }), 403, 'score out of range');
assert.equal(
  await judgePatch(jo, `reviews/${l1.id}`, {
    scores: { ux: 5, novelty: 4, access: 3, relevance: 2, tech: 1 },
    recommendation: 'accept',
    readiness: { buildable: 'yes', support: 'none', data: 'yes', notes: '' },
    toTeam: 'Clear idea, strong fit for CHI.',
  }),
  200,
);
assert.deepEqual((await call('submitReview', { taskId: l1.id }, jo)).result, { ok: true, criteria: 5 });
assert.equal((await get(`tasks/${l1.id}`)).state, 'submitted');
assert.equal((await get(`reviewTotals/${l1.id}`)).weightedTotal, 68);
assert.equal(await judgeGet(jo, `reviewTotals/${l1.id}`), 403, 'judge never sees the total');
assert.equal(await judgePatch(jo, `reviews/${l1.id}`, { toTeam: 'changed' }), 403, 'submitted review is locked');
assert.equal((await call('submitReview', { taskId: l1.id }, jo)).error?.status, 'FAILED_PRECONDITION');
const reopened = (await call('openTask', { token: l1.token })).result;
assert.equal(reopened.state, 'submitted');
console.log('ok   submitReview checks completeness, locks the review, writes the total (hidden from the judge)');

// 6b. A chair reopens the review; the judge edits and submits again.
assert.equal((await call('reopenReview', { taskId: l1.id }, jo)).error?.status, 'PERMISSION_DENIED', 'judges cannot reopen');
assert.deepEqual((await call('reopenReview', { taskId: l1.id, note: 'judge asked' }, chair)).result, { ok: true });
assert.equal((await get(`tasks/${l1.id}`)).state, 'open');
assert.equal((await get(`reviews/${l1.id}`)).status, 'draft');
assert.equal(await get(`reviewTotals/${l1.id}`), null, 'total removed while reopened');
assert.equal(await judgePatch(jo, `reviews/${l1.id}`, { scores: { ux: 5, novelty: 5, access: 3, relevance: 2, tech: 1 } }), 200);
assert.deepEqual((await call('submitReview', { taskId: l1.id }, jo)).result, { ok: true, criteria: 5 });
assert.equal((await get(`reviewTotals/${l1.id}`)).weightedTotal, 73);
assert.equal((await call('reopenReview', { taskId: l1.id }, chair)).result?.ok, true);
await call('submitReview', { taskId: l1.id }, jo);
console.log('ok   reopenReview (chairs only) returns the review to draft and removes its total until resubmitted');

// 7. Conflict: the second task goes back to the chairs.
const l2 = linkOf('DX-202', 'j-1');
await call('openTask', { token: l2.token });
await call('startTask', { taskId: l2.id }, jo);
assert.equal(await judgeGet(jo, 'packs/DX-202'), 200);
assert.deepEqual((await call('returnTask', { taskId: l2.id, note: 'former student' }, jo)).result, { ok: true });
const t2 = await get(`tasks/${l2.id}`);
assert.equal(t2.state, 'returned');
assert.equal(t2.tokenHash, undefined);
assert.equal(await get(`reviews/${l2.id}`), null);
assert.equal(await get(`taskLinks/${l2.id}`), null);
assert.ok((await get('judges/j-1')).conflicts.includes('DX-202'));
assert.equal(await judgeGet(jo, 'packs/DX-202'), 403, 'pack closed again');
assert.equal((await call('openTask', { token: l2.token })).error?.status, 'NOT_FOUND', 'link dead');
console.log('ok   returnTask records the conflict, closes the pack, kills the link and the draft');

// 8. Closing judging stops new opens.
await put('config/judging', { siteUrl: 'https://judge.example.org', closed: true });
assert.equal((await call('openTask', { token: linkOf('DX-201', 'j-2').token })).error?.status, 'FAILED_PRECONDITION');
console.log('ok   links stop working once judging is closed');

console.log('\nall judge e2e checks passed');
