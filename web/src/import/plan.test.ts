import { describe, expect, it } from 'vitest';
import { checkEntry, excelDateToIso, mapExport, parseMembers, type Entry } from './mapExport';
import { fingerprint, planImport, type Existing } from './plan';

const H = {
  id: 'ID', start: 'Start time', done: 'Completion time', team: 'Team Name', lead: 'Lead contact name',
  email: 'Lead contact email', members: 'Team Members', app: 'App Name', tagline: 'Tagline',
  repo: 'URL of your public git repository', ip: 'Intellectual property', dp: 'Data protection',
};

function row(over: Record<string, unknown> = {}) {
  return {
    [H.id]: 2, [H.start]: 46354.58, [H.done]: 46354.61, [H.team]: 'Team Alpha', [H.lead]: 'Pat Testperson',
    [H.email]: 'PAT@example.invalid', [H.members]: 'Pat Testperson - Test University\nSam Testperson',
    [H.app]: 'Alpha App', [H.tagline]: 'Short.', [H.repo]: 'https://github.com/test-org/alpha-app',
    [H.ip]: 'We confirm', [H.dp]: 'We commit', ...over,
  };
}

describe('mapExport', () => {
  it('maps by header text whatever the column order, and lists missing headers', () => {
    const r = row();
    const reversed = Object.fromEntries(Object.entries(r).reverse());
    const out = mapExport([reversed]);
    expect(out.entries[0].entry).toMatchObject({ form_id: '2', team: 'Team Alpha', lead_email: 'pat@example.invalid' });
    expect(out.missingHeaders).toContain('Walkthrough video link');
  });

  it('tolerates spacing and case differences in headers', () => {
    const out = mapExport([{ ...row(), 'team  name ': 'X', [H.team]: undefined }]);
    expect(out.entries[0].entry.team).toBe('X');
  });

  it('drops a row with no team name as a test response', () => {
    const out = mapExport([row({ [H.team]: '' }), row({ [H.id]: 3 })]);
    expect(out.dropped).toEqual([{ row: 2, reason: 'No team name: test response' }]);
    expect(out.entries.map((e) => e.row)).toEqual([3]);
  });
});

describe('field parsing', () => {
  it('converts Excel serial dates to UTC', () => {
    expect(excelDateToIso(46346.375)).toBe('2026-11-20T09:00:00.000Z');
    expect(excelDateToIso('')).toBeNull();
  });

  it('splits members on hyphen, en dash or em dash; affiliation optional', () => {
    expect(parseMembers('A - Uni\nB — Inst\nC – Lab\nD\n')).toEqual([
      { name: 'A', affiliation: 'Uni' },
      { name: 'B', affiliation: 'Inst' },
      { name: 'C', affiliation: 'Lab' },
      { name: 'D', affiliation: null },
    ]);
  });

  it('keeps hyphenated names whole', () => {
    expect(parseMembers('Mary-Jane Doe - Uni')).toEqual([{ name: 'Mary-Jane Doe', affiliation: 'Uni' }]);
  });
});

describe('checkEntry', () => {
  const base = mapExport([row()]).entries[0].entry;
  it('passes a clean entry', () => {
    expect(checkEntry(base)).toEqual([]);
  });
  it('fails a bad email; flags an over-length tagline, late completion and a COI', () => {
    const e: Entry = { ...base, tagline: 'x'.repeat(81), lead_email: 'nope', completed: '2026-12-05T12:00:00.000Z', coi_declared: true };
    const issues = checkEntry(e);
    expect(issues.map((i) => [i.field, i.level])).toEqual([
      ['lead_email', 'fail'],
      ['tagline', 'flag'],
      ['completed', 'flag'],
      ['coi_declared', 'flag'],
    ]);
  });
  it('accepts a completion exactly at the deadline', () => {
    expect(checkEntry({ ...base, completed: '2026-12-05T11:59:00.000Z' })).toEqual([]);
  });
});

describe('planImport', () => {
  const parse = (...rows: Record<string, unknown>[]) => mapExport(rows).entries;

  it('marks the later of two matching rows as a resubmission and the earlier as superseded', () => {
    const plan = planImport(
      parse(row({ [H.id]: 2, [H.done]: 46354.6 }), row({ [H.id]: 3, [H.team]: 'Team Beta', [H.repo]: 'https://github.com/x/q' }), row({ [H.id]: 4, [H.done]: 46359.9, [H.repo]: 'https://github.com/test-org/alpha-app.git' })),
      [],
    );
    expect(plan.map((p) => [p.entry.form_id, p.kind, p.relatedRows])).toEqual([
      ['2', 'superseded', [4]],
      ['3', 'new', undefined],
      ['4', 'resubmission', [2]],
    ]);
    expect(plan[2].matchedOn).toEqual(['repo', 'team']);
  });

  it('matches existing submissions by response ID, then by repo or team', () => {
    const entries = parse(row({ [H.id]: 2 }), row({ [H.id]: 9, [H.team]: 'Other name', [H.done]: 46360 }));
    const fp = fingerprint(entries[0].entry);
    const existing: Existing[] = [{ id: 'DX-001', form_id: '2', repo_url: 'https://github.com/test-org/alpha-app', team: 'Team Alpha', fingerprint: fp }];
    // Row 9 matches DX-001 on repo, so it is a resubmission and response 2 is now superseded.
    const plan = planImport(entries, existing);
    expect(plan.map((p) => [p.entry.form_id, p.kind, p.targetId])).toEqual([
      ['2', 'superseded', 'DX-001'],
      ['9', 'resubmission', 'DX-001'],
    ]);
  });

  it('re-uploading the same export changes nothing', () => {
    const entries = parse(row({ [H.id]: 2, [H.done]: 46354.6 }), row({ [H.id]: 4, [H.done]: 46359.9, [H.tagline]: 'Longer' }));
    const latest = entries[1].entry;
    const existing: Existing[] = [
      { id: 'DX-001', form_id: '4', form_ids: ['2', '4'], repo_url: latest.repo_url, team: latest.team, fingerprint: fingerprint(latest) },
    ];
    expect(planImport(entries, existing).map((p) => p.kind)).toEqual(['superseded', 'unchanged']);
  });

  it('re-writes an unchanged response whose check results changed', () => {
    const entries = parse(row());
    const e = entries[0].entry;
    const stale = [{ field: 'completed' as const, level: 'fail' as const, message: 'Completed after the deadline' }];
    const existing: Existing[] = [{ id: 'DX-001', form_id: '2', repo_url: e.repo_url, team: e.team, fingerprint: fingerprint(e), issues: stale }];
    expect(planImport(entries, existing)[0]).toMatchObject({ kind: 'changed', targetId: 'DX-001' });
  });

  it('sees an edited response as changed', () => {
    const entries = parse(row({ [H.tagline]: 'Edited' }));
    const existing: Existing[] = [{ id: 'DX-001', form_id: '2', repo_url: '', team: 'Team Alpha', fingerprint: 'old' }];
    expect(planImport(entries, existing)[0]).toMatchObject({ kind: 'changed', targetId: 'DX-001' });
  });
});

import { resolveActions } from './write';

describe('resolveActions', () => {
  const parse = (...rows: Record<string, unknown>[]) => mapExport(rows).entries;
  const alpha = () =>
    planImport(parse(row({ [H.id]: 2, [H.done]: 46354.6 }), row({ [H.id]: 4, [H.done]: 46359.9 })), []);

  it('confirmed resubmission: one new submission carrying both response IDs', () => {
    const acts = resolveActions(alpha(), new Set());
    expect(acts.map((a) => [a.op, a.item.entry.form_id, 'alsoFormIds' in a ? a.alsoFormIds : null])).toEqual([
      ['skip', '2', null],
      ['create', '4', ['2']],
    ]);
  });

  it('declined resubmission: both rows become separate submissions', () => {
    const plan = alpha();
    const acts = resolveActions(plan, new Set([plan[1].row]));
    expect(acts.map((a) => [a.op, a.item.entry.form_id])).toEqual([
      ['create', '2'],
      ['create', '4'],
    ]);
  });
});
