import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aiFlags,
  programmeFlags,
  cleanLiveSummary,
  cleanScanSummary,
  declaredToSpdx,
  fileLink,
  judgeSummary,
  licenceCheck,
  liveStatus,
  needsJob,
  scanChecks,
  validate,
  type AiReport,
  deepClean,
} from './auditLogic.js';

describe('declaredToSpdx', () => {
  it.each([
    ['MIT', 'MIT'],
    ['MIT License', 'MIT'],
    ['mit licence', 'MIT'],
    ['Apache 2.0', 'Apache-2.0'],
    ['Apache License, Version 2.0', 'Apache-2.0'],
    ['apache-2.0', 'Apache-2.0'],
    ['GPLv3', 'GPL-3.0'],
    ['GNU General Public License v3.0', 'GPL-3.0'],
    ['GPL-3.0-or-later', 'GPL-3.0'],
    ['GPL 2', 'GPL-2.0'],
    ['AGPL-3.0', 'AGPL-3.0'],
    ['LGPL 2.1', 'LGPL-2.1'],
    ['MPL 2.0', 'MPL-2.0'],
    ['BSD 3-Clause', 'BSD-3-Clause'],
    ['Simplified BSD', 'BSD-2-Clause'],
    ['ISC', 'ISC'],
    ['The Unlicense', 'Unlicense'],
    ['CC0', 'CC0-1.0'],
    ['Creative Commons BY 4.0', 'CC-BY'],
  ])('%s -> %s', (text, want) => expect(declaredToSpdx(text)).toBe(want));

  it.each(['BSD', 'open source', '', 'GPL'])('%s is unclear', (text) => expect(declaredToSpdx(text)).toBeNull());
});

describe('licenceCheck', () => {
  it('passes a match, including -or-later variants', () => {
    expect(licenceCheck(['MIT'], 'MIT License').status).toBe('passed');
    expect(licenceCheck(['GPL-3.0'], 'GPL-3.0-or-later').status).toBe('passed');
  });
  it('warns with no licence file', () => expect(licenceCheck([], 'MIT')).toMatchObject({ status: 'warning', detail: expect.stringMatching(/No licence/) }));
  it('warns on a mismatch', () => expect(licenceCheck(['Apache-2.0'], 'MIT')).toMatchObject({ status: 'warning', detail: expect.stringMatching(/does not match the declared MIT/) }));
  it('warns on a licence that is not OSI-approved', () => expect(licenceCheck(['CC-BY-4.0'], 'CC BY 4.0').status).toBe('warning'));
  it('asks for a manual look at an unrecognised file', () => expect(licenceCheck(['NOASSERTION'], 'MIT')).toMatchObject({ status: 'warning', manual: expect.any(String) }));
  it('asks for a manual look when the declaration is unclear', () =>
    expect(licenceCheck(['MIT'], 'open source')).toMatchObject({ status: 'warning', manual: expect.stringMatching(/compare by hand/) }));
});

describe('scanChecks', () => {
  const clean = { secrets: [], deps: [], code: [], licences: ['MIT'] };
  it('passes a clean repo', () => expect(scanChecks(clean, 'MIT').status).toBe('passed'));
  it('warns on any secret', () => expect(scanChecks({ ...clean, secrets: [{ rule: 'aws', file: 'a.js', line: 1 }] }, 'MIT').checks.secrets.status).toBe('warning'));
  it('warns on high-severity dependency vulnerabilities only', () => {
    expect(scanChecks({ ...clean, deps: [{ package: 'x', ids: ['GHSA-1'], severity: 5 }] }, 'MIT').status).toBe('passed');
    expect(scanChecks({ ...clean, deps: [{ package: 'x', ids: ['GHSA-1'], severity: 9.8 }] }, 'MIT').status).toBe('warning');
  });
  it('warns on ERROR code findings only', () => {
    expect(scanChecks({ ...clean, code: [{ rule: 'r', file: 'a', severity: 'WARNING' }] }, 'MIT').status).toBe('passed');
    expect(scanChecks({ ...clean, code: [{ rule: 'r', file: 'a', severity: 'ERROR' }] }, 'MIT').status).toBe('warning');
  });
  it('warns on licence (scanner findings never fail the job)', () => expect(scanChecks({ ...clean, licences: [] }, 'MIT').status).toBe('warning'));
});

describe('cleanScanSummary', () => {
  it('drops path traversal, caps lists and bad severities', () => {
    const s = cleanScanSummary({
      secrets: [{ rule: 'k', file: '../../etc/passwd', line: 3 }, { rule: 'k', file: './src/a.js', line: -1 }],
      deps: [{ package: 'p', ids: ['X'], severity: 42 }],
      code: Array.from({ length: 300 }, () => ({ rule: 'r', file: 'f', severity: 'HIGH' })),
      licences: ['MIT'],
    });
    expect(s.secrets).toEqual([{ rule: 'k', file: '', line: 3 }, { rule: 'k', file: 'src/a.js', line: undefined }]);
    expect(s.deps[0].severity).toBeUndefined();
    expect(s.code).toHaveLength(200);
    expect(s.code[0].severity).toBe('INFO');
  });
});

describe('live', () => {
  it('cleans and summarises', () => {
    const s = cleanLiveSummary({
      status: 200,
      requests: 12,
      thirdParty: ['cdn.example.com', 'bad host!'],
      trackers: ['www.google-analytics.com'],
      axe: { critical: 1, serious: 2, violations: [{ id: 'image-alt', impact: 'critical', nodes: 3 }] },
      lighthouse: { performance: 0.91 },
      headers: { https: true, 'x-frame-options': 'yes' },
    });
    expect(s.thirdParty).toEqual(['cdn.example.com']);
    expect(s.lighthouse?.performance).toBe(91);
    expect(s.headers.https).toBe(true);
    expect(s.headers['x-frame-options']).toBe(false);
    expect(liveStatus(s)).toMatchObject({ status: 'passed', detail: expect.stringMatching(/trackers: www.google-analytics.com/) });
    expect(liveStatus({ ...s, status: 404 }).status).toBe('failed');
  });
  it('leaves out Lighthouse scores it did not get (Firestore rejects undefined)', () => {
    const s = cleanLiveSummary({ requests: 2, lighthouse: { performance: null, accessibility: 0.8 } });
    expect(s.lighthouse).toEqual({ accessibility: 80 });
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect('title' in s).toBe(false);
  });
});

describe('needsJob', () => {
  const now = Date.parse('2026-12-05T13:00:00Z');
  it('queues never-run, errored, wanted, re-pinned and stuck jobs', () => {
    expect(needsJob('scan', undefined, 'a', 'pending', now)).toBe(true);
    expect(needsJob('scan', { status: 'errored', sha: 'a' }, 'a', 'pending', now)).toBe(true);
    expect(needsJob('scan', { status: 'passed', sha: 'a', wanted: true }, 'a', 'pending', now)).toBe(true);
    expect(needsJob('scan', { status: 'passed', sha: 'old' }, 'a', 'pending', now)).toBe(true);
    expect(needsJob('ai', { status: 'running', startedAt: '2026-12-05T11:00:00Z' }, 'a', 'pending', now)).toBe(true);
  });
  it('skips done and freshly running jobs', () => {
    expect(needsJob('scan', { status: 'failed', sha: 'a' }, 'a', 'pending', now)).toBe(false);
    expect(needsJob('ai', { status: 'running', startedAt: '2026-12-05T12:50:00Z' }, 'a', 'pending', now)).toBe(false);
    expect(needsJob('live', { status: 'passed', sha: 'old' }, 'a', 'pending', now)).toBe(false);
  });
  it('queues everything in all mode', () => expect(needsJob('scan', { status: 'passed', sha: 'a' }, 'a', 'all', now)).toBe(true));
});

const schema = JSON.parse(readFileSync(new URL('../../audit/schema.json', import.meta.url), 'utf8'));
const report: AiReport = {
  how_it_works: 'A schedule app.',
  stack: ['React'],
  functional_vs_mocked: { working: ['schedule'], mocked: ['login'], matches_team_notes: 'yes' },
  personal_data: [{ data: 'email', kept_where: 'third_party', sent_to: ['Firebase'], declared: 'no', evidence: [{ file: 'src/a.ts', line: 4 }] }],
  ai_components: [{ service: 'OpenAI', user_data_sent: 'chat text', key_location: 'client' }],
  worth_checking: [{ summary: 'Key in client code', kind: 'exposed_secret', location: { file: 'src/ai.ts', line: 2 } }],
  injection_attempts: [],
  planned_beyond_prototype: [{ change: 'A live server for messaging.', source: 'form: notes', data_added: ['email addresses'], kept_where: 'team_server', shared_with: [], covered_by_statement: 'no', evidence: [] }],
  programme_data: {
    source: 'official_feed',
    feed_urls: ['https://chidigitalexperience.org/data/chi2026/latest.json'],
    updates: 'polls_version',
    detail: 'Polls version.json every minute.',
    evidence: [{ file: 'src/feed.ts', line: 10 }],
    pdfs: { handling: 'links_only', detail: 'Links to the ACM DL.', evidence: [] },
  },
};

describe('AI report', () => {
  it('flags planned changes that add personal data the statement does not cover', () => {
    expect(aiFlags(report).plannedData).toBe(1);
    const covered = { ...report, planned_beyond_prototype: [{ ...report.planned_beyond_prototype![0], covered_by_statement: 'yes' }] };
    expect(aiFlags(covered).plannedData).toBe(0);
    expect(aiFlags({ ...report, planned_beyond_prototype: undefined }).plannedData).toBe(0);
  });
  it('gives judges working, simulated and planned as plain text', () => {
    const j = judgeSummary(report, 'abc', 'https://github.com/test-org/alpha-app');
    expect(j.working).toEqual(['schedule']);
    expect(j.mocked).toEqual(['login']);
    expect(j.planned).toEqual([{ change: 'A live server for messaging.', data_added: ['email addresses'], kept_where: 'team_server', shared_with: [], covered_by_statement: 'no' }]);
    expect(JSON.stringify(j.planned)).not.toMatch(/github|source/);
  });
  it('validates against audit/schema.json', () => {
    expect(validate(report, schema)).toEqual([]);
    expect(validate({ ...report, stack: 'React' }, schema)).toEqual(['$.stack: expected array']);
    expect(validate({ ...report, worth_checking: [{ summary: 's', kind: 'nope', location: { file: 'a', line: 1.5 } }] }, schema)).toEqual([
      '$.worth_checking[0].kind: not one of declaration_mismatch, exposed_secret, security, licence, other',
      '$.worth_checking[0].location.line: expected integer',
    ]);
    const { how_it_works: _, ...missing } = report;
    expect(validate(missing, schema)).toEqual(['$.how_it_works: missing']);
  });

  it('builds the judge summary without evidence or injection details', () => {
    const j = judgeSummary(report, 'abc123', 'https://github.com/test-org/alpha-app');
    expect(j.worth_checking[0].url).toBe('https://github.com/test-org/alpha-app/blob/abc123/src/ai.ts#L2');
    expect(JSON.stringify(j)).not.toMatch(/evidence|injection|functional/);
    expect(aiFlags(report)).toEqual({ worthChecking: 1, injection: 0, undeclaredData: 1, clientKeys: 1, plannedData: 1, programme: 0, pdfs: 0 });
  });

  it('warns on programme data not from the feed, not refreshed, or paper PDFs', () => {
    const pd = report.programme_data!;
    const f = (p: Partial<typeof pd>) => programmeFlags({ ...report, programme_data: { ...pd, ...p } });
    expect(f({})).toEqual({ programme: 0, pdfs: 0 });
    expect(f({ updates: 'fetched_on_load' })).toEqual({ programme: 0, pdfs: 0 });
    expect(f({ source: 'other_source' }).programme).toBe(1);
    expect(f({ source: 'hardcoded' }).programme).toBe(1);
    expect(f({ updates: 'bundled_at_build' }).programme).toBe(1);
    expect(f({ pdfs: { handling: 'stores', detail: '', evidence: [] } }).pdfs).toBe(1);
    expect(f({ pdfs: { handling: 'processes', detail: '', evidence: [] } }).pdfs).toBe(1);
    const { programme_data: _, ...old } = report;
    expect(programmeFlags(old)).toEqual({ programme: 0, pdfs: 0 });
    expect(validate({ ...report, programme_data: { ...pd, updates: 'weekly' } }, schema)[0]).toMatch(/programme_data.updates: not one of/);
  });

  it('links files on known hosts only', () => {
    expect(fileLink('https://gitlab.com/g/sub/p.git', 's', { file: 'a b.ts' })).toBe('https://gitlab.com/g/sub/p/-/blob/s/a%20b.ts');
    expect(fileLink('https://git.example.org/a/b', 's', { file: 'a' })).toBeNull();
  });
});

describe('deepClean', () => {
  it('drops undefined at every depth and keeps everything else', () => {
    const d = new Date(0);
    expect(deepClean({ a: undefined, b: [{ severity: undefined, id: 'x' }, undefined], c: { d: null, e: 0, f: '' }, g: d })).toEqual({ b: [{ id: 'x' }], c: { d: null, e: 0, f: '' }, g: d });
  });
  it('cleans a scan summary with a dependency that has no severity', () => {
    const s = cleanScanSummary({ deps: [{ package: 'p', version: '1', ids: ['GHSA-x'] }] });
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect(s.deps[0]).not.toHaveProperty('severity');
  });
});
