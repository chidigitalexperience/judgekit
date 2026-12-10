// Sample data for working on the team result page locally:
//   npm run demo:results
// Starts the emulators (run by the npm script), loads made-up entries (an
// accepted web app with a checklist, an accepted store app and a declined
// entry), releases and publishes their pages, and prints the links. Then the
// npm script starts the web dev server, so edits to TeamPage.tsx reload.
// Everything here is invented: no real submission data.
//
// Needs functions/.secret.local as for the e2e tests (emulator only).

const PROJECT = 'demo-judgekit';
const FS = `http://127.0.0.1:8080/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${PROJECT}/europe-west2`;
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const WEB = 'http://localhost:5173';
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };

const enc = (v) =>
  v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) =>
  'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, dec(x)])) : 'arrayValue' in v ? (v.arrayValue.values ?? []).map(dec) : 'integerValue' in v ? Number(v.integerValue) : 'nullValue' in v ? null : Object.values(v)[0];

async function write(path, obj, mask) {
  const q = mask ? '?' + Object.keys(obj).map((k) => `updateMask.fieldPaths=${k}`).join('&') : '';
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${FS}/${path}${q}`, { method: 'PATCH', headers: owner, body: JSON.stringify({ fields: enc(obj).mapValue.fields }) });
    if (r.status === 200) return;
    if (r.status !== 409) throw new Error(`${path}: ${await r.text()}`);
    await new Promise((res) => setTimeout(res, 500)); // the intake trigger may hold a lock
  }
  throw new Error(`could not write ${path}`);
}
const put = (path, obj) => write(path, obj, false);
const patch = (path, obj) => write(path, obj, true);
const list = async (path) => ((await (await fetch(`${FS}/${path}?pageSize=300`, { headers: owner })).json()).documents ?? []).map((d) => ({ id: d.name.split('/').pop(), ...dec({ mapValue: d }) }));

async function googleToken(email) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'none' })}.${b64({ sub: email, email, email_verified: true })}.`;
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postBody: `id_token=${jwt}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) });
  return (await r.json()).idToken;
}
async function call(name, data, token) {
  const r = await (await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ data }) })).json();
  if (r.error) throw new Error(`${name}: ${r.error.message}`);
  return r.result;
}

// ---------------------------------------------------------------- made-up entries

await put('config/admins', { emails: ['chair@example.org'] });
await put('config/judging', { siteUrl: WEB });
await put('config/results', {
  released: true,
  due: '2027-03-26',
  freezeStartsAt: '2027-05-08',
  freezeEndsAt: '2027-05-15',
  contact: 'digital@example.org',
  consentVersion: 1,
  privacyQuestions: [
    { id: 'q1', text: 'Where is attendee data stored, and in which country?' },
    { id: 'q2', text: 'Who on your team can see attendee data?' },
  ],
});

const members = [
  { name: 'Sam Rivera', affiliation: 'Example University' },
  { name: 'Alex Chen', affiliation: 'Example University' },
  { name: 'Jo Okafor', affiliation: 'Sample Labs' },
];
const common = { country: 'UK', members, lead_name: 'Sam Rivera', lead_email: 'lead@example.org', licence_declared: 'MIT', video_url: 'https://video.example.org/walkthrough' };

await put('submissions/DX-901', {
  ...common,
  team: 'Wayfinders',
  app_name: 'Hallway',
  tagline: 'Find your next session in seconds',
  one_liner: 'A schedule and venue map that works offline.',
  description: 'Hallway shows the CHI programme as a personal schedule, with an indoor map of the venue and reminders before each session.',
  app_url: 'https://hallway.example.org/',
  repo_url: 'https://github.com/example/hallway',
  outcome: 'accept',
});
await put('submissions/DX-902', {
  ...common,
  team: 'Pocket Crew',
  app_name: 'Pocket CHI',
  tagline: 'The conference in your pocket',
  one_liner: 'A native app for browsing papers and meeting people.',
  description: 'Pocket CHI is an iOS and Android app for browsing papers, saving favourites and swapping contact cards.',
  app_url: 'https://pocket.example.org/',
  repo_url: 'https://github.com/example/pocket-chi',
  outcome: 'accept',
});
await put('submissions/DX-903', {
  ...common,
  team: 'Late Starters',
  app_name: 'Queue Buddy',
  tagline: 'Never wait in line',
  one_liner: 'Shows how busy each room is.',
  description: 'Queue Buddy estimates room occupancy from check-ins.',
  app_url: 'https://queue.example.org/',
  repo_url: 'https://github.com/example/queue-buddy',
  outcome: 'decline',
});

const reviews = [
  ['demo-t1', 'DX-901', { ux: 5, novelty: 4, access: 4, relevance: 5, tech: 4 }, 'A clear, fast schedule. The offline map is a real help in a busy venue.'],
  ['demo-t2', 'DX-901', { ux: 4, novelty: 3, access: 3, relevance: 5, tech: 4 }, 'Good work. Colour contrast on the map labels needs attention.'],
  ['demo-t3', 'DX-902', { ux: 4, novelty: 4, access: 4, relevance: 4, tech: 3 }, 'Nice paper browser. Contact swapping needs a clear consent step.'],
  ['demo-t4', 'DX-903', { ux: 2, novelty: 3, access: 2, relevance: 3, tech: 2 }, 'An interesting idea, but the prototype is at an early stage.'],
];
for (const [t, sid, scores, toTeam] of reviews)
  await put(`reviews/${t}`, { taskId: t, judgeId: 'demo-judge', submissionId: sid, status: 'submitted', scores, toTeam, toChairs: 'Chairs only: not shown to teams.', recommendation: 'accept' });

// An audit for the accepted web app, so the chairs' side has suggestions.
await put('audits/DX-901', {
  scan: { status: 'warning', checks: { licence: { status: 'passed' }, secrets: { status: 'passed' }, deps: { status: 'warning', detail: '2 high-severity vulnerabilities' }, code: { status: 'passed' } } },
  ai: { status: 'warning', report: { functional_vs_mocked: { working: ['schedule'], mocked: ['Room busyness is random data'] }, programme_data: { source: 'hard_coded', updates: 'bundled_at_build', pdfs: { handling: 'links_only' } } } },
});

const chair = await googleToken('chair@example.org');
await call('createResultLinks', {}, chair);
for (const id of ['DX-901', 'DX-902', 'DX-903']) await patch(`results/${id}`, { published: true });

// A few checklist items on the accepted web app.
const items = [
  ['Use the live CHI 2027 programme feed and keep it up to date while the app runs.', 'The prototype does not load the live programme feed, or does not keep it up to date.', 'audit:programme'],
  ['Make room busyness work for real, or remove it.', 'This is simulated in the prototype. Apps on the showcase must be fully working at CHI.', 'audit:mocked:room busyness is random data'],
  ['Fix the colour contrast of the map labels.', null, 'chairs'],
];
for (const [n, [text, why, source]] of items.entries())
  await put(`results/DX-901/items/demo-${n + 1}`, { text, why, source, order: n + 1, status: 'open', createdBy: 'chair@example.org' });

const links = await list('resultLinks');
const url = (id) => links.find((l) => l.id === id)?.url;
console.log(`
Team pages (made-up entries):
  Accepted web app:   ${url('DX-901')}
  Accepted store app: ${url('DX-902')}
  Declined:           ${url('DX-903')}

Chairs' side: ${WEB}/admin/results  (sign in, pick chair@example.org)
Emulator UI:  http://127.0.0.1:4000
Edits to web/src/results/TeamPage.tsx reload in the browser. Stop with Ctrl-C.
`);
