import { describe, expect, it } from 'vitest';
import { checklistSuggestions, resultEmail } from './results';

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
    expect(s.map((x) => x.key)).toEqual(['mocked-0', 'planned-0', 'programme', 'licence', 'deps', 'icon']);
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
    expect(s.map((x) => x.key)).toEqual(['undeclared-0', 'aikey-0', 'injection', 'worth-0', 'trackers', 'axe', 'headers', 'video', 'hurdle-security', 'hurdle-override']);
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
