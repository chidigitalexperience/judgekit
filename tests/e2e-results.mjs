// End-to-end check of the team result pages against the emulators:
//   npm run test:results-e2e
// Links, release, the declined and accepted views, internal and public
// saves, chair review, uploads, checklist items, the freeze and update
// windows, and store-only apps leaving the monitor.
//
// Needs in functions/.secret.local (emulator only, git-ignored):
//   SNAPSHOT_SECRET=local-test-secret, SHOWCASE_SECRET=local-showcase-secret

import assert from 'node:assert/strict';

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };

const enc = (v) =>
  v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) =>
  'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, dec(x)])) : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(dec) : 'integerValue' in v ? Number(v.integerValue) : 'nullValue' in v ? null : Object.values(v)[0];
async function put(path, obj) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${FS}/${path}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
    if (r.status === 200) return;
    // The intake trigger may hold a transaction lock on a submission: retry.
    if (r.status !== 409) assert.fail(await r.text());
    await new Promise((res) => setTimeout(res, 500));
  }
  assert.fail(`could not write ${path}`);
}
async function patch(path, obj) {
  const mask = Object.keys(obj).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${FS}/${path}?${mask}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
    if (r.status === 200) return;
    if (r.status !== 409) assert.fail(await r.text());
    await new Promise((res) => setTimeout(res, 500));
  }
}
const get = async (path) => {
  const r = await fetch(`${FS}/${path}`, { headers: owner });
  return r.status === 404 ? null : dec({ mapValue: await r.json() });
};
const list = async (path) => ((await (await fetch(`${FS}/${path}?pageSize=300`, { headers: owner })).json()).documents ?? []).map((d) => ({ id: d.name.split('/').pop(), ...dec({ mapValue: d }) }));
async function googleToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: email, email, email_verified: true })}.`;
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postBody: `id_token=${jwt}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) });
  return (await r.json()).idToken;
}
const call = async (name, data, token) => (await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ data }) })).json();
const ok = (r) => {
  assert.ok(!r.error, JSON.stringify(r.error));
  return r.result;
};
const refused = (r, re) => {
  assert.ok(r.error, `expected an error, got ${JSON.stringify(r.result)?.slice(0, 200)}`);
  if (re) assert.match(r.error.message, re);
};

/** The smallest PNG image-size accepts: signature + IHDR (CRC unchecked). */
function png(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  return b.toString('base64');
}

// ---------------------------------------------------------------- set-up (synthetic entries only)

await put('config/admins', { emails: ['chair@example.org'] });
await put('config/judging', { siteUrl: 'https://judge.example.org' });
await put('config/results', { released: false, consentText: 'Consent v1', consentVersion: 1, privacyQuestions: [{ id: 'q1', text: 'Where is data kept?' }] });
const base = { members: [{ name: 'Pat', affiliation: 'Uni' }], country: 'UK', lead_name: 'Pat Lead', lead_email: 'lead@example.org', awardShortlist: ['ux'] };
await put('submissions/DX-301', { ...base, team: 'Team Accept', app_name: 'Accept App', tagline: 'Old line', outcome: 'accept' });
await put('submissions/DX-302', { ...base, team: 'Team Decline', app_name: 'Decline App', outcome: 'decline' });
await put('submissions/DX-303', { ...base, team: 'Team Store', app_name: 'Store App', outcome: 'accept', app_url: 'https://store-proto.example.org/' });
await put('submissions/DX-304', { ...base, team: 'Team Undecided', app_name: 'Undecided App' });
for (const [t, sid, scores, toTeam] of [
  ['t1', 'DX-301', { ux: 5, novelty: 4, access: 4, relevance: 3, tech: 5 }, 'Lovely map.'],
  ['t2', 'DX-301', { ux: 3, novelty: 4, access: 2, relevance: 5, tech: 3 }, 'Needs contrast work.'],
  ['t3', 'DX-302', { ux: 2, novelty: 2, access: 2, relevance: 2, tech: 2 }, 'Early stage.'],
])
  await put(`reviews/${t}`, { taskId: t, judgeId: 'j-1', submissionId: sid, status: 'submitted', scores, toTeam, toChairs: 'CONFIDENTIAL', recommendation: 'accept', concern: { has: true, details: 'SECRET' } });

const chair = await googleToken('chair@example.org');

// 1. Links: chairs only; one per decided entry; opening before release shows nothing and changes only lastOpenedAt.
refused(await call('createResultLinks', {}), /Chairs only/);
assert.equal(ok(await call('createResultLinks', {}, chair)).created, 3);
assert.equal(ok(await call('createResultLinks', {}, chair)).created, 0, 'existing links are kept');
const links = await list('resultLinks');
const tok = (id) => links.find((l) => l.id === id).token;
assert.equal(links.length, 3);
assert.ok(!links.some((l) => l.id === 'DX-304'));
assert.match(links[0].url, /^https:\/\/judge\.example\.org\/r\//);
refused(await call('openResult', { token: tok('DX-301') }), /not ready/);
const before = await get('results/DX-301');
assert.ok(before.lastOpenedAt, 'lastOpenedAt set');
assert.equal(before.details, undefined);
refused(await call('openResult', { token: 'x'.repeat(22) }), /no longer active/);
console.log('ok   links: chairs only, one per decided entry, nothing before release');

// 2. Release + publish.
await patch('config/results', { released: true });
refused(await call('openResult', { token: tok('DX-301') }), /not ready/);
for (const id of ['DX-301', 'DX-302', 'DX-303']) await patch(`results/${id}`, { published: true });

// 3. Declined view: result only, nothing confidential.
const dv = ok(await call('openResult', { token: tok('DX-302') }));
assert.equal(dv.decision, 'decline');
assert.equal(dv.accepted, undefined);
assert.equal(dv.scores.total, 40);
const dj = JSON.stringify(dv);
for (const s of ['CONFIDENTIAL', 'SECRET', 'lead@example.org', 'awardShortlist', 'j-1']) assert.ok(!dj.includes(s), `leaks ${s}`);
refused(await call('saveDetails', { token: tok('DX-302'), section: 'running', values: {} }), /accepted/);
console.log('ok   declined: decision, scores and comments only');

// 4. Accepted view and internal sections (save directly).
let v = ok(await call('openResult', { token: tok('DX-301') }));
assert.equal(v.decision, 'accept');
assert.equal(v.scores.reviews, 2);
assert.deepEqual(v.scores.comments, ['Lovely map.', 'Needs contrast work.']);
assert.ok(!JSON.stringify(v).includes('CONFIDENTIAL'));
assert.equal(v.accepted.sections.find((s) => s.key === 'running').complete, false);
const running = { updates: 'Polls version.json', scaling: 'Static CDN', incident: { name: 'Ina', email: 'ina@example.org' }, backup: { name: 'Bo', email: 'bo@example.org' } };
refused(await call('saveDetails', { token: tok('DX-301'), section: 'running', values: { ...running, backup: { name: 'Bo', email: 'nope' } } }), /email/);
v = ok(await call('saveDetails', { token: tok('DX-301'), section: 'running', values: running }));
assert.equal(v.accepted.sections.find((s) => s.key === 'running').complete, true);
refused(await call('saveDetails', { token: tok('DX-301'), section: 'consent', values: { agree: true, version: 0, leadName: 'Pat', demo: 'yes', walkthrough: true, retrospective: true, disclose: true } }), /changed/);
v = ok(await call('saveDetails', { token: tok('DX-301'), section: 'consent', values: { agree: true, version: 1, leadName: 'Pat', demo: 'yes', walkthrough: true, retrospective: true, disclose: true } }));
assert.equal(v.accepted.sections.find((s) => s.key === 'consent').complete, true);
console.log('ok   accepted: internal sections save directly and validate');

// 5. Public text: pending -> returned -> re-edited -> approved -> on the submission.
const app = { app_name: 'Accept App', tagline: 'New line', one_liner: 'One line', description: 'All about it.' };
v = ok(await call('saveDetails', { token: tok('DX-301'), section: 'app', values: app }));
assert.equal(v.accepted.fields.tagline.status, 'pending');
assert.equal((await get('submissions/DX-301')).tagline, 'Old line', 'not applied before review');
refused(await call('reviewChange', { id: 'DX-301', field: 'tagline', approve: false }, chair), /Say why/);
ok(await call('reviewChange', { id: 'DX-301', field: 'tagline', approve: false, note: 'Too long for signage' }, chair));
v = ok(await call('openResult', { token: tok('DX-301') }));
assert.equal(v.accepted.fields.tagline.status, 'returned');
assert.equal(v.accepted.fields.tagline.chairNote, 'Too long for signage');
ok(await call('saveDetails', { token: tok('DX-301'), section: 'app', values: { ...app, tagline: 'Short line' } }));
ok(await call('reviewChange', { id: 'DX-301', field: 'tagline', approve: true }, chair));
assert.equal((await get('submissions/DX-301')).tagline, 'Short line');
console.log('ok   public changes: pending, sent back with a reason, approved onto the submission');

// 6. Uploads: square PNG icon only; screenshots portrait; files must be this team's.
refused(await call('uploadImage', { token: tok('DX-301'), kind: 'icon', data: png(600, 500) }), /square/);
refused(await call('uploadImage', { token: tok('DX-301'), kind: 'icon', data: Buffer.from('not an image').toString('base64') }), /image/);
const icon = ok(await call('uploadImage', { token: tok('DX-301'), kind: 'icon', data: png(1024, 1024) })).file;
assert.match(icon, /^icon\/[0-9a-f]{16}\.png$/);
const shots = [];
for (const h of [2000, 2100, 2200]) shots.push({ file: ok(await call('uploadImage', { token: tok('DX-301'), kind: 'screenshot', data: png(1000, h) })).file, alt: `Screen ${h}` });
refused(await call('saveDetails', { token: tok('DX-301'), section: 'images', values: { icon_file: 'icon/0123456789abcdef.png', screenshots: shots } }), /missing/);
v = ok(await call('saveDetails', { token: tok('DX-301'), section: 'images', values: { icon_file: icon, screenshots: shots } }));
assert.equal(v.accepted.sections.find((s) => s.key === 'images').complete, true);
const served = await fetch(`${FN}/teamFile/team-files/DX-301/${icon}`);
assert.equal(served.status, 200);
assert.equal(served.headers.get('content-type'), 'image/png');
assert.equal((await fetch(`${FN}/teamFile/team-files/DX-301/icon/..%2F..%2Fx.png`)).status, 404);
ok(await call('reviewChange', { id: 'DX-301', field: 'icon_file', approve: true }, chair));
const s301 = await get('submissions/DX-301');
assert.equal(s301.icon_file, icon);
assert.ok(s301.icon_copy?.sha, 'icon copied for judges and the showcase');
console.log('ok   images: checks on upload, only own files, approved icon becomes the copy');

// 7. Team members: the "asked each person" tick is required; links https only.
const members = [{ name: 'Pat', affiliation: 'Uni', profileUrl: 'https://orcid.org/0000-0000', show: true }, { name: 'Kim', affiliation: null, profileUrl: null, show: false }];
refused(await call('saveDetails', { token: tok('DX-301'), section: 'team', values: { team_members: members } }), /asked each person/);
refused(await call('saveDetails', { token: tok('DX-301'), section: 'team', values: { askedEach: true, team_members: [{ ...members[0], profileUrl: 'http://x.example' }] } }), /https/);
v = ok(await call('saveDetails', { token: tok('DX-301'), section: 'team', values: { askedEach: true, team_members: members } }));
assert.equal(v.accepted.sections.find((s) => s.key === 'team').complete, true);
ok(await call('reviewChange', { id: 'DX-301', field: 'team_members', approve: true }, chair));
assert.deepEqual((await get('submissions/DX-301')).team_members.map((m) => [m.name, m.show]), [['Pat', true], ['Kim', false]]);
console.log('ok   team: consent tick required, approved list on the submission');

// 8. A chair's checklist item: team marks it done -> chair confirms.
await put('results/DX-301/items/i1', { text: 'Make sign-in work for real', source: 'chairs', order: 1, status: 'open' });
v = ok(await call('markItem', { token: tok('DX-301'), itemId: 'i1', note: 'Done in v2', link: 'https://github.com/x/y/commit/abc' }));
assert.equal(v.accepted.items[0].status, 'done');
refused(await call('markItem', { token: tok('DX-301'), itemId: 'i1', note: 'again' }), /already/);
await put('results/DX-301/items/i2', { text: 'Fix contrast', source: 'chairs', order: 2, status: 'open' });
v = ok(await call('markItem', { token: tok('DX-301'), itemId: 'i2' }));
assert.equal(v.accepted.items.find((i) => i.id === 'i2').status, 'done', 'a note is optional');
await patch('results/DX-301/items/i1', { status: 'confirmed' });
assert.equal(ok(await call('openResult', { token: tok('DX-301') })).accepted.items[0].status, 'confirmed');
console.log('ok   checklist: marked done by the team, confirmed by a chair');

// 9. Freeze: public edits refused; a window request opens a fix window when granted.
await patch('submissions/DX-301', { freeze: { baseline: { sha: null, runId: 'r0' } } });
refused(await call('requestWindow', { token: tok('DX-301'), reason: 'Too early', hours: 1 }), /freeze has not started/);
await put('config/freeze', { active: true, startedAt: new Date().toISOString(), startedBy: 'chair@example.org', endsAt: null });
refused(await call('saveDetails', { token: tok('DX-301'), section: 'app', values: { ...app, tagline: 'Frozen' } }), /frozen/);
refused(await call('uploadImage', { token: tok('DX-301'), kind: 'icon', data: png(1024, 1024) }), /frozen/);
ok(await call('saveDetails', { token: tok('DX-301'), section: 'running', values: running }));
v = ok(await call('requestWindow', { token: tok('DX-301'), reason: 'Crash on the map screen', hours: 2 }));
const req = v.accepted.requests[0];
assert.equal(req.status, 'pending');
ok(await call('answerWindow', { id: 'DX-301', requestId: req.id, grant: true }, chair));
const frozen = await get('submissions/DX-301');
assert.ok(Date.parse(frozen.freeze.window.until) > Date.now(), 'fix window opened');
assert.ok((await list('submissions/DX-301/freezeLog')).some((l) => l.event === 'window-opened'), 'logged');
assert.equal(ok(await call('openResult', { token: tok('DX-301') })).accepted.requests[0].status, 'granted');
await put('config/freeze', { active: false });
console.log('ok   freeze: public edits refused, window request granted as a logged fix window');

// 10. Store-only: test links refused; out of the monitor; no window requests.
const store = { delivery: 'store', app_store_url: 'https://apps.apple.com/gb/app/store-app/id123', play_url: '', repo_url: '', video_url: 'https://video.example.org/w' };
refused(await call('saveDetails', { token: tok('DX-303'), section: 'links', values: { ...store, app_store_url: 'https://testflight.apple.com/join/abc' } }), /TestFlight/);
refused(await call('saveDetails', { token: tok('DX-303'), section: 'links', values: { ...store, play_url: 'https://play.google.com/apps/testing/a.b' } }), /test tracks/);
ok(await call('saveDetails', { token: tok('DX-303'), section: 'links', values: store }));
ok(await call('reviewChange', { id: 'DX-303', field: 'delivery', approve: true }, chair));
ok(await call('reviewChange', { id: 'DX-303', field: 'app_store_url', approve: true }, chair));
ok(await call('reviewChange', { id: 'DX-303', field: 'production_url', approve: true }, chair));
const queue = await (await fetch(`${FN}/monitorQueue`, { headers: { authorization: 'Bearer local-test-secret' } })).json();
assert.ok(!queue.items.some((i) => i.id === 'DX-303'), 'store-only app not monitored');
const status = await (await fetch(`${FN}/showcaseStatus`, { headers: { authorization: 'Bearer local-showcase-secret' } })).json();
assert.equal(status.apps['DX-303'].online, null);
v = ok(await call('openResult', { token: tok('DX-303') }));
assert.equal(v.accepted.windows, false);
refused(await call('requestWindow', { token: tok('DX-303'), reason: 'x', hours: 1 }), /not monitored/);
console.log('ok   store-only: test links refused, not monitored, no update windows');

// 11. Preview: chairs only, no lastOpenedAt change.
const seen = (await get('results/DX-302')).lastOpenedAt;
refused(await call('previewResult', { id: 'DX-302' }), /Chairs only/);
assert.equal(ok(await call('previewResult', { id: 'DX-302' }, chair)).decision, 'decline');
assert.equal((await get('results/DX-302')).lastOpenedAt, seen);
console.log('ok   preview: chairs only, leaves lastOpenedAt alone');

// 12. Re-check on the latest commit: chairs only, accepted only; keeps the prototype's audit once.
await patch('submissions/DX-301', { pinnedSha: 'a'.repeat(40) });
await put('audits/DX-301', { scan: { status: 'warning', sha: 'a'.repeat(40), ranAt: '2026-12-06T00:00:00.000Z', checks: { licence: { status: 'warning', detail: 'No licence' } } } });
refused(await call('recheckEntry', { id: 'DX-301' }), /Chairs only/);
refused(await call('recheckEntry', { id: 'DX-302' }, chair), /accepted/);
ok(await call('recheckEntry', { id: 'DX-301' }, chair));
const r301 = await get('submissions/DX-301');
assert.equal(r301.pinnedSha, undefined, 'unpinned');
assert.ok(r301.previousPins.some((p) => p.pinnedSha === 'a'.repeat(40) && p.why === 'recheck'), 'old pin kept');
let rc = (await get('results/DX-301')).recheck;
assert.equal(rc.prototype.scan.checks.licence.status, 'warning');
assert.equal(rc.fromSha, 'a'.repeat(40));
const a301 = await get('audits/DX-301');
assert.ok(a301.scan.wanted && a301.ai.wanted && a301.live.wanted, 'all three runs asked for');
assert.equal(a301.scan.checks.licence.status, 'warning', 'old result kept until the re-run');
refused(await call('recheckEntry', { id: 'DX-301' }, chair), /Already waiting/);
await patch('submissions/DX-301', { pinnedSha: 'b'.repeat(40) });
await patch('audits/DX-301', { scan: { status: 'passed', sha: 'b'.repeat(40), ranAt: new Date().toISOString(), checks: {} } });
ok(await call('recheckEntry', { id: 'DX-301' }, chair));
rc = (await get('results/DX-301')).recheck;
assert.equal(rc.prototype.sha, 'a'.repeat(40), 'prototype audit kept from the first re-check');
assert.equal(rc.fromSha, 'b'.repeat(40));
assert.equal(rc.count, 2);
const page301 = JSON.stringify(ok(await call('openResult', { token: tok('DX-301') })));
for (const word of ['recheck', 'prototype', 'No licence', 'previousPins']) assert.ok(!page301.includes(word), `team page leaks ${word}`);
console.log('ok   re-check: chairs only, accepted only, old pin and prototype audit kept, runs queued');

console.log('\nresults e2e passed');
