import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, reminderEmail, taskEmail } from './emails';
import { blockers, eligible, standing, suggest } from './hurdles';
import { normaliseTags, parseRoster } from './roster';

describe('hurdle suggestions', () => {
  it('are pending before the audit', () => {
    const s = suggest(undefined);
    expect([s.open_source.status, s.security.status, s.data_protection.status]).toEqual(['pending', 'pending', 'pending']);
  });
  it('raise concerns from scanners, AI pass and trackers', () => {
    const s = suggest({
      scan: { checks: { licence: { status: 'failed', detail: 'No licence file found in the repository.' }, secrets: { status: 'failed', detail: '1 possible secret in the code.' }, deps: { status: 'passed' }, code: { status: 'passed' } } },
      ai: { status: 'passed', report: { personal_data: [{ data: 'email', declared: 'no', kept_where: 'third_party', sent_to: ['Firebase'] }], worth_checking: [], ai_components: [{ service: 'OpenAI', key_location: 'client' }] } },
      live: { summary: { trackers: ['www.google-analytics.com'] } },
    });
    expect(s.open_source).toEqual({ status: 'concern', reasons: ['No licence file found in the repository.'] });
    expect(s.security.reasons).toEqual(['1 possible secret in the code.', 'AI pass: API key for OpenAI is in client-side code.']);
    expect(s.data_protection.reasons).toEqual(['Undeclared: email (third party, sent to Firebase).', 'Live app loads analytics or trackers: www.google-analytics.com.']);
  });
  it('treats a licence needing a manual look as a concern', () => {
    expect(suggest({ scan: { checks: { licence: { status: 'passed', detail: 'x', manual: 'Read it.' } } } }).open_source.status).toBe('concern');
  });
});

describe('eligibility', () => {
  const pass = { decision: 'pass' };
  it('needs all three passes, or an override with a note', () => {
    expect(eligible({ hurdles: { open_source: pass, security: pass, data_protection: pass } })).toBe(true);
    expect(eligible({ hurdles: { open_source: pass, security: { decision: 'concern' }, data_protection: pass } })).toBe(false);
    expect(eligible({ hurdles: { override: { note: 'Fixed by email' } } })).toBe(true);
    expect(eligible({ hurdles: { override: { note: '' } } })).toBe(false);
    expect(eligible({ withdrawn: true, hurdles: { override: { note: 'x' } } })).toBe(false);
    const all = { open_source: pass, security: pass, data_protection: pass };
    const late = { hurdles: all, intake: { form: { status: 'failed', issues: [{ level: 'fail', message: 'Completed after the deadline' }, { level: 'flag', message: 'Tagline long' }] } } };
    expect(blockers(late)).toEqual(['Completed after the deadline']);
    expect(eligible(late)).toBe(false);
    expect(standing(late)).toBe('blocked');
    expect(standing({ ...late, hurdles: { open_source: pass } })).toBe('decide');
    expect(eligible({ ...late, hurdles: { ...all, override: { note: 'Deadline extension agreed' } } })).toBe(true);
    expect(blockers({ checks: { app: { status: 'failed', detail: 'Redirects to sign-in' }, icon: { status: 'warning' } }, snapshot: { status: 'failed', error: 'Not found\nmore' } })).toEqual(['App: Redirects to sign-in', 'Repository: Not found']);
    expect(standing({ hurdles: { open_source: pass } })).toBe('decide');
    expect(standing({ hurdles: all })).toBe('ready');
    expect(standing({ hurdles: { ...all, security: { decision: 'concern' } } })).toBe('held');
  });
});

describe('roster CSV', () => {
  it('parses rows, skips a header, normalises tags and conflicts', () => {
    const { judges, errors } = parseRoster(`name,email,tags,institution,conflicts,max load
Ada Lovelace,Ada@Example.org,technical;UX/design,"Analytical Engines, Ltd",dx-004; DX-007,4
Grace Hopper,grace@example.org,accessibility,Navy,,
bad row,not-an-email`);
    expect(errors).toEqual(['Line 4: needs a name and a valid email.']);
    expect(judges).toEqual([
      { name: 'Ada Lovelace', email: 'ada@example.org', tags: ['technical', 'ux'], institution: 'Analytical Engines, Ltd', conflicts: ['DX-004', 'DX-007'], maxLoad: 4 },
      { name: 'Grace Hopper', email: 'grace@example.org', tags: ['accessibility'], institution: 'Navy', conflicts: [], maxLoad: 3 },
    ]);
  });
  it('maps tag spellings', () => expect(normaliseTags('Design; a11y | tech; Wizardry')).toEqual(['ux', 'accessibility', 'technical', 'other']));
});

describe('emails', () => {
  const tasks = [
    { submissionId: 'DX-001', appName: 'Alpha App', url: 'https://judge.example/t/abc' },
    { submissionId: 'DX-002', appName: 'Beta App', url: 'https://judge.example/t/def' },
  ];
  it('task email lists each task with its link and the required notes', () => {
    const { subject, body } = taskEmail('Ada Lovelace', tasks, { ...DEFAULT_SETTINGS, guideUrl: 'https://guide.example' });
    expect(subject).toMatch(/your judging tasks$/);
    expect(body).toMatch(/^Dear Ada,/);
    expect(body).toContain('- DX-001 Alpha App: https://judge.example/t/abc');
    expect(body).toContain('by 15 January 2027');
    expect(body).toContain('https://guide.example');
    expect(body).toMatch(/conflict of interest/);
    expect(body).toMatch(/VPN/);
    expect(body).toMatch(/do not forward/);
  });
  it('reminder lists open tasks', () => {
    const { body } = reminderEmail('Grace Hopper', tasks.slice(0, 1), DEFAULT_SETTINGS);
    expect(body).toContain('one review is still open');
    expect(body).toContain('DX-001 Alpha App');
  });
});
