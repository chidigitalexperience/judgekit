import { describe, expect, it } from 'vitest';
import {
  Invalid,
  appStoreUrl,
  checkImage,
  cleanInternal,
  cleanPublic,
  missing,
  planChanges,
  playUrl,
  resultView,
  scoreSummary,
  visible,
  type ReviewDoc,
  type ViewInput,
} from './resultsLogic.js';
import { isMonitored, webUrl } from './freezeLogic.js';

const review = (taskId: string, scores: ReviewDoc['scores'], extra: Partial<ReviewDoc> = {}): ReviewDoc => ({
  taskId,
  status: 'submitted',
  scores,
  recommendation: 'accept',
  readiness: { buildable: 'unlikely', support: 'serious', data: 'no', notes: 'private note' },
  toTeam: `Comment ${taskId}`,
  toChairs: 'CONFIDENTIAL',
  awards: ['ux'],
  concern: { has: true, details: 'SECRET CONCERN' },
  ...extra,
});

const sub = {
  outcome: 'accept',
  team: 'Team A',
  app_name: 'Alpha',
  tagline: 'Find your way',
  members: [{ name: 'Pat', affiliation: 'Uni' }],
  lead_email: 'lead@example.org',
  lead_name: 'Pat Lead',
  app_url: 'https://alpha.example.org/',
  awardShortlist: ['ux'],
  hurdles: { security: { decision: 'pass', note: 'HURDLE NOTE' } },
  checks: { app: { status: 'passed', detail: 'CHECK DETAIL' } },
};

const input = (over: Partial<ViewInput> = {}): ViewInput => ({
  sub,
  result: { published: true },
  reviews: [review('t2', { ux: 4, novelty: 4, access: 4, relevance: 4, tech: 4 }), review('t1', { ux: 5, novelty: 3, access: 5, relevance: 3, tech: 5 }), review('t3', { ux: 1 }, { status: 'draft' })],
  items: [],
  changes: {},
  requests: [],
  config: { released: true },
  freezeActive: false,
  ...over,
});

describe('scoreSummary', () => {
  it('averages submitted reviews only, per criterion and weighted total', () => {
    const s = scoreSummary(input().reviews);
    expect(s.reviews).toBe(2);
    expect(s.criteria.find((c) => c.key === 'ux')!.mean).toBe(4.5);
    expect(s.criteria.find((c) => c.key === 'novelty')!.mean).toBe(3.5);
    // t1: 25+15+25+9+10 = 84; t2: 80 -> 82
    expect(s.total).toBe(82);
    expect(s.comments).toEqual(['Comment t1', 'Comment t2']);
  });
});

describe('resultView', () => {
  it('never carries confidential or internal fields', () => {
    const json = JSON.stringify(resultView(input()));
    for (const secret of ['CONFIDENTIAL', 'SECRET CONCERN', 'private note', 'lead@example.org', 'HURDLE NOTE', 'CHECK DETAIL', 'awardShortlist', 'recommendation', 'judgeId'])
      expect(json).not.toContain(secret);
  });

  it('gives a declined team only the result', () => {
    const v = resultView(input({ sub: { ...sub, outcome: 'decline' } }));
    expect(v.decision).toBe('decline');
    expect('accepted' in v).toBe(false);
  });

  it('shows pending values to the team and the approved value alongside', () => {
    const v = resultView(input({ changes: { tagline: { field: 'tagline', value: 'New line', status: 'pending', at: 'x' } } }));
    if (!('accepted' in v)) throw new Error('expected accepted');
    expect(v.accepted.fields.tagline).toMatchObject({ value: 'New line', approved: 'Find your way', status: 'pending' });
    expect(v.accepted.fields.production_url.value).toBe('https://alpha.example.org/');
    expect(v.accepted.sections.find((s) => s.key === 'app')!.pending).toBe(true);
  });

  it('offers update windows only to apps on the web', () => {
    const v = resultView(input({ changes: { delivery: { field: 'delivery', value: 'store', status: 'approved', at: 'x' } }, sub: { ...sub, delivery: 'store' } }));
    if (!('accepted' in v)) throw new Error('expected accepted');
    expect(v.accepted.windows).toBe(false);
  });
});

describe('visible', () => {
  it('needs the release switch, the page published and a decision', () => {
    expect(visible({ released: true }, { published: true }, sub)).toBe(true);
    expect(visible({ released: false }, { published: true }, sub)).toBe(false);
    expect(visible({ released: true }, { published: false }, sub)).toBe(false);
    expect(visible({ released: true }, { published: true }, { ...sub, outcome: null })).toBe(false);
    expect(visible({ released: true }, { published: true }, { ...sub, withdrawn: true })).toBe(false);
  });
});

describe('cleanPublic', () => {
  it('checks lengths and words', () => {
    expect(() => cleanPublic('app', { app_name: 'x'.repeat(61) })).toThrow(Invalid);
    expect(() => cleanPublic('app', { app_name: 'A', description: 'word '.repeat(501) })).toThrow(/500 words/);
    expect(cleanPublic('app', { app_name: ' A ', tagline: '' })).toMatchObject({ app_name: 'A', tagline: null });
  });

  it('accepts public store listings only', () => {
    expect(appStoreUrl('https://apps.apple.com/gb/app/x/id1')).toBe('https://apps.apple.com/gb/app/x/id1');
    expect(() => appStoreUrl('https://testflight.apple.com/join/abc')).toThrow(/TestFlight/);
    expect(playUrl('https://play.google.com/store/apps/details?id=a.b')).toContain('play.google.com');
    expect(() => playUrl('https://play.google.com/apps/testing/a.b')).toThrow(/test tracks/);
  });

  it('keeps only the links that fit how attendees get the app', () => {
    const v = cleanPublic('links', { delivery: 'store', production_url: 'https://x.example/', app_store_url: 'https://apps.apple.com/app/id1' });
    expect(v).toMatchObject({ delivery: 'store', production_url: null, app_store_url: 'https://apps.apple.com/app/id1' });
    expect(() => cleanPublic('links', { delivery: 'web', production_url: 'http://x.example/' })).toThrow(/https/);
    expect(() => cleanPublic('links', {})).toThrow(/how attendees/);
  });

  it('needs the "asked each person" tick and https profile links', () => {
    const members = [{ name: 'Pat', affiliation: 'Uni', profileUrl: 'https://orcid.org/0000', show: true }];
    expect(() => cleanPublic('team', { team_members: members })).toThrow(/asked each person/);
    expect(() => cleanPublic('team', { askedEach: true, team_members: [{ ...members[0], profileUrl: 'javascript:alert(1)' }] })).toThrow(Invalid);
    expect(() => cleanPublic('team', { askedEach: true, team_members: [] })).toThrow(/at least one/);
    expect(cleanPublic('team', { askedEach: true, team_members: [{ name: 'Kim' }] })).toEqual({ team_members: [{ name: 'Kim', affiliation: null, profileUrl: null, show: false }] });
  });

  it('refuses image references that are not uploads', () => {
    expect(() => cleanPublic('images', { icon_file: '../../etc/passwd' })).toThrow(Invalid);
    expect(() => cleanPublic('images', { screenshots: [{ file: 'icon/0123456789abcdef.png', alt: 'x' }] })).toThrow(Invalid);
    expect(() => cleanPublic('images', { screenshots: [{ file: 'screenshot/0123456789abcdef.png', alt: '' }] })).toThrow(/alt text/);
  });
});

describe('planChanges', () => {
  it('proposes changed fields, ignores unchanged, withdraws a reverted proposal', () => {
    const r = planChanges(sub, { app_name: 'Alpha', tagline: 'Find your way', one_liner: 'New' }, { tagline: { field: 'tagline', value: 'Other', status: 'returned', at: 'x' } });
    expect(r.propose).toEqual([{ field: 'one_liner', value: 'New' }]);
    expect(r.withdraw).toEqual(['tagline']);
  });

  it('does not re-propose an identical pending change', () => {
    const r = planChanges(sub, { one_liner: 'New' }, { one_liner: { field: 'one_liner', value: 'New', status: 'pending', at: 'x' } });
    expect(r.propose).toEqual([]);
  });
});

describe('cleanInternal', () => {
  const ctx = { questions: [{ id: 'q1', text: 'Where is data kept?' }], consentVersion: 2, now: '2027-02-01T00:00:00Z' };
  it('needs every privacy answer and confirmation; consent flow only when collecting attendee data', () => {
    expect(() => cleanInternal('privacy', { answers: {}, collectsAttendeeData: false, retention: true, security: true }, ctx)).toThrow(/question 1/);
    expect(() => cleanInternal('privacy', { answers: { q1: 'Phone' }, collectsAttendeeData: true, retention: true, security: true }, ctx)).toThrow(/consent/);
    expect(cleanInternal('privacy', { answers: { q1: 'Phone' }, collectsAttendeeData: false, retention: true, security: true }, ctx)).toMatchObject({ consentFlow: null });
  });

  it('records consent against the current text only', () => {
    const ok = { agree: true, version: 2, leadName: 'Pat', demo: 'yes', walkthrough: true, retrospective: true, disclose: true };
    expect(cleanInternal('consent', ok, ctx)).toMatchObject({ version: 2, agreedAt: ctx.now, leadName: 'Pat' });
    expect(() => cleanInternal('consent', { ...ok, version: 1 }, ctx)).toThrow(/changed/);
    expect(() => cleanInternal('consent', { ...ok, disclose: false }, ctx)).toThrow(/commitments/);
  });

  it('validates contacts', () => {
    expect(() => cleanInternal('running', { updates: 'polls', scaling: 'cdn', incident: { name: 'A', email: 'nope' }, backup: { name: 'B', email: 'b@x.org' } }, ctx)).toThrow(/email/);
  });
});

describe('missing', () => {
  it('asks a store app for a store link, a web app for its address', () => {
    const cur = (vals: Record<string, unknown>) => (f: string) => vals[f] ?? null;
    const ctx = { hasIcon: true, consentVersion: 1 };
    expect(missing('links', cur({ delivery: 'store', video_url: 'https://v' }) as never, {}, ctx)).toEqual(['Add an App Store or Google Play link.']);
    expect(missing('links', cur({ delivery: 'web', video_url: 'https://v' }) as never, {}, ctx)).toEqual(['Add the production web address.']);
    expect(missing('images', cur({ screenshots: [{}] }) as never, {}, ctx)).toEqual(['Add 2 more screenshots (3 to 5).']);
  });
});

describe('checkImage', () => {
  it('icons: square PNG at least 512', () => {
    expect(checkImage('icon', { type: 'png', width: 1024, height: 1024 }, 1000).ext).toBe('png');
    expect(() => checkImage('icon', { type: 'png', width: 1024, height: 1000 }, 1000)).toThrow(/square/);
    expect(() => checkImage('icon', { type: 'jpg', width: 1024, height: 1024 }, 1000)).toThrow(/PNG/);
    expect(() => checkImage('icon', { type: 'png', width: 256, height: 256 }, 1000)).toThrow(/512/);
  });
  it('screenshots portrait, posters landscape, nothing over 5 MB, no SVG', () => {
    expect(checkImage('screenshot', { type: 'jpg', width: 1170, height: 2532 }, 1000).contentType).toBe('image/jpeg');
    expect(() => checkImage('screenshot', { type: 'png', width: 2532, height: 1170 }, 1000)).toThrow(/portrait/);
    expect(() => checkImage('poster', { type: 'png', width: 600, height: 900 }, 1000)).toThrow(/landscape/);
    expect(() => checkImage('poster', { type: 'png', width: 1920, height: 1080 }, 6 * 1024 * 1024)).toThrow(/5 MB/);
    expect(() => checkImage('screenshot', { type: 'svg', width: 400, height: 800 }, 1000)).toThrow(/PNG or JPEG/);
  });
});

describe('store-only apps and the monitor', () => {
  it('are on the showcase but not monitored', () => {
    expect(isMonitored({ outcome: 'accept', delivery: 'store' })).toBe(false);
    expect(isMonitored({ outcome: 'accept', delivery: 'both' })).toBe(true);
    expect(isMonitored({ outcome: 'accept' })).toBe(true);
  });
  it('open the approved production address, else the prototype', () => {
    expect(webUrl({ app_url: 'https://proto/', production_url: 'https://prod/' })).toBe('https://prod/');
    expect(webUrl({ app_url: 'https://proto/' })).toBe('https://proto/');
    expect(webUrl({ app_url: 'https://proto/', delivery: 'store' })).toBeNull();
  });
});
