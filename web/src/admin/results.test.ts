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
