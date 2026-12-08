import { describe, expect, it } from 'vitest';
import { checklistSuggestions, compareRecheck, resultEmail, runState } from './results';

// Synthetic audit data only (never values from the real export).
const audit = {
  ai: {
    report: {
      functional_vs_mocked: { working: ['map'], mocked: ['Sign-in with ACM account'] },
      planned_beyond_prototype: [
        { change: 'Friend finder', source: 'README', data_added: ['location'], kept_where: 'team_server', shared_with: [], covered_by_statement: 'no' },
        { change: 'Dark mode', source: 'README', data_added: [], kept_where: 'device', shared_with: [], covered_by_statement: 'yes' },
      ],
      programme_data: { source: 'hard_coded', updates: 'bundled_at_build', pdfs: { handling: 'links_only' } },
    },
  },
  scan: { checks: { licence: { status: 'warning', detail: 'No licence found' }, secrets: { status: 'passed' }, deps: { status: 'warning', detail: '2 high' }, code: { status: 'passed' } } },
};

describe('checklistSuggestions', () => {
  it('turns audit warnings into items, and leaves passes alone', () => {
    const s = checklistSuggestions({ checks: { icon: { status: 'warning', detail: 'Icon is 256×256' } } }, audit);
    expect(s.map((x) => x.key)).toEqual(['mocked:sign in with acm account', 'planned:friend finder', 'programme', 'licence', 'deps', 'icon']);
    expect(s[0].text).toContain('Sign-in with ACM account');
    expect(s[1].text).toContain('Friend finder');
  });

  it('covers the other AI, live-app, video and hurdle flags, whatever the hurdle decision', () => {
    const full = {
      ai: {
        report: {
          personal_data: [{ data: 'email address', declared: 'no', sent_to: ['Firebase'] }, { data: 'saved talks', declared: 'yes', sent_to: [] }],
          ai_components: [{ service: 'OpenAI', key_location: 'client' }, { service: 'Gemini', key_location: 'server' }],
          injection_attempts: [{ file: 'README.md' }],
          worth_checking: [{ summary: 'Uploads go to a public bucket', kind: 'security' }],
        },
      },
      live: { summary: { trackers: ['google-analytics.com'], axe: { critical: 1, serious: 2, violations: [{ id: 'color-contrast', impact: 'serious' }, { id: 'region', impact: 'moderate' }] }, headers: { https: true, 'content-security-policy': false, 'x-frame-options': true } } },
    };
    const sub = {
      checks: { video: { status: 'warning', detail: 'Video is 6:10 (max 5:00)' } },
      hurdles: { security: { decision: 'pass', note: 'Rotate the leaked key before CHI' }, open_source: { decision: 'pass' }, override: { note: 'Allowed despite late repo' } },
    };
    const s = checklistSuggestions(sub, full);
    expect(s.map((x) => x.key)).toEqual(['undeclared:email address', 'aikey:openai', 'injection', 'worth:uploads go to a public bucket', 'trackers', 'axe', 'headers', 'video', 'hurdle-security', 'hurdle-override']);
    expect(s.find((x) => x.key === 'axe')!.text).toContain('color-contrast');
    expect(s.find((x) => x.key === 'axe')!.text).not.toContain('region');
    expect(s.find((x) => x.key === 'headers')!.text).toContain('content-security-policy');
    expect(s.find((x) => x.key === 'hurdle-security')!.text).toBe('Rotate the leaked key before CHI');
  });

  it('flags a copied video over 5 minutes even without a check warning', () => {
    expect(checklistSuggestions({ video_copy: { seconds: 330 } }, {}).map((x) => x.key)).toEqual(['video']);
    expect(checklistSuggestions({ video_copy: { seconds: 290 } }, {})).toEqual([]);
  });

  it('does not call a missing video too long', () => {
    expect(checklistSuggestions({ checks: { video: { status: 'failed', detail: 'No video URL given' } } }, {})).toEqual([]);
  });

  it('suggests nothing without an audit', () => {
    expect(checklistSuggestions({}, undefined)).toEqual([]);
  });
});

describe('resultEmail', () => {
  const s = { siteUrl: 'https://judge.example.org', fromAddress: 'a@b', signature: 'The chairs', due: '26 March 2027' };
  it('carries the link and the due date for accepted teams', () => {
    const e = resultEmail('accept', 'Pat Lead', 'Alpha', 'https://judge.example.org/r/abc', s);
    expect(e.subject).toContain('accepted');
    expect(e.body).toContain('Dear Pat,');
    expect(e.body).toContain('https://judge.example.org/r/abc');
    expect(e.body).toContain('26 March 2027');
  });
  it('never states scores in the email', () => {
    expect(resultEmail('decline', 'Pat', 'Alpha', 'u', s).body).not.toMatch(/\d+ ?\/ ?100/);
  });
});

describe('compareRecheck', () => {
  const at = '2027-03-01T10:00:00.000Z';
  const later = '2027-03-01T12:00:00.000Z';
  const recheck = {
    at,
    fromSha: 'old',
    prototype: { scan: audit.scan, ai: audit.ai, live: { summary: { headers: { https: true, 'x-frame-options': false } } }, checks: {}, hurdles: { security: { decision: 'pass', note: 'Rotate the key' } } },
  };
  const items = [
    { id: 'a', source: 'audit:licence' },
    { id: 'b', source: 'audit:deps' },
    { id: 'c', source: 'audit:mocked:sign in with acm account' },
    { id: 'd', source: 'audit:hurdle-security' },
    { id: 'e', source: 'chairs' },
    { id: 'f', source: 'audit:headers' },
    { id: 'g', source: 'builtin:team' },
  ];

  it('waits until each run is newer than the re-check and on the new pin', () => {
    const sub = { pinnedSha: 'new' };
    const r = compareRecheck(sub, { scan: { ...audit.scan, ranAt: later, sha: 'old', status: 'warning' }, ai: { ...audit.ai, ranAt: '2027-02-01T00:00:00Z', sha: 'old' } }, recheck, items);
    expect(r.runs).toEqual({ scan: 'waiting', ai: 'waiting', live: 'waiting' });
    expect(r.badges.a.state).toBe('waiting');
    expect(r.badges.d.state).toBe('chair');
    expect(r.badges.e.state).toBe('chair');
    expect(r.badges.g).toBeUndefined();
    expect(r.fresh).toEqual([]);
  });

  it('marks items still flagged or gone, and lists new flags only', () => {
    const now = {
      scan: { status: 'warning', sha: 'new', ranAt: later, checks: { licence: { status: 'passed' }, deps: { status: 'warning', detail: '1 high' }, secrets: { status: 'warning', detail: 'API key in config.js' } } },
      ai: { status: 'warning', sha: 'new', ranAt: later, report: { functional_vs_mocked: { mocked: ['Push notifications'] } } },
      live: { status: 'passed', ranAt: later, summary: { headers: { https: true, 'x-frame-options': true } } },
    };
    const r = compareRecheck({ pinnedSha: 'new' }, now, recheck, items);
    expect(r.runs).toEqual({ scan: 'done', ai: 'done', live: 'done' });
    expect(r.badges.a).toEqual({ state: 'gone', label: 'No longer flagged' });
    expect(r.badges.b.state).toBe('still');
    expect(r.badges.c.state).toBe('gone');
    expect(r.badges.c.label).toContain('wording');
    expect(r.badges.f.state).toBe('gone');
    expect(r.fresh.map((s) => s.key)).toEqual(['mocked:push notifications', 'secrets']);
  });

  it('does not count an errored run as done', () => {
    expect(runState('scan', { status: 'errored', ranAt: later, sha: 'new' }, recheck, 'new')).toBe('errored');
    expect(runState('live', { status: 'passed', ranAt: later }, recheck, undefined)).toBe('done');
  });
});
