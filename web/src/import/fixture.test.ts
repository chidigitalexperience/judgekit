// The real fixture, through the same path as the Import page.
// fixtures/ is git-ignored (real data): these tests skip when the file is absent.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapExport } from './mapExport';
import { planImport } from './plan';
import { readExport } from './readExport';
import { resolveActions } from './write';

const file = new URL('../../../fixtures/sample-export.xlsx', import.meta.url);
const present = existsSync(file);

describe.skipIf(!present)('fixtures/sample-export.xlsx', async () => {
  if (!present) return;
  const buf = readFileSync(file);
  const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const parsed = mapExport(await readExport(data));
  const plan = planImport(parsed.entries, []);
  const byId = Object.fromEntries(parsed.entries.map((e) => [e.entry.form_id, e]));

  it('finds every expected column', () => {
    expect(parsed.missingHeaders).toEqual([]);
  });

  it('drops the empty test row', () => {
    expect(parsed.dropped).toEqual([{ row: 2, reason: 'No team name: test response' }]);
    expect(Object.keys(byId)).toEqual(['2', '3', '4']);
  });

  it('converts times to UTC and splits members and audience', () => {
    const l = byId['2'].entry;
    expect(l.completed).toMatch(/^2026-11-28T\d\d:\d\d:\d\d\.000Z$/);
    // Hyphen-separated, last member without affiliation.
    expect(l.members.map((m) => m.affiliation !== null)).toEqual([true, true, false]);
    expect(l.audience).toHaveLength(3);
    expect(l.audience[2]).toMatch(/^Other: /);
    // Em-dash separated.
    expect(byId['3'].entry.members[0].affiliation).toBeTruthy();
  });

  it('passes response 2 and fails its resubmission (4) on tagline length', () => {
    expect(byId['2'].issues).toEqual([]);
    expect(byId['4'].issues.map((i) => i.field)).toEqual(['tagline']);
  });

  it('flags the COI declaration on response 3', () => {
    expect(byId['3'].issues).toEqual([{ field: 'coi_declared', level: 'flag', message: 'Team declared a CHI 2027 role' }]);
  });

  it('plans: response 4 resubmits 2 (repo and team), 3 is new', () => {
    expect(plan.map((p) => [p.entry.form_id, p.kind, p.relatedRows, p.matchedOn])).toEqual([
      ['2', 'superseded', [5], ['repo', 'team']],
      ['3', 'new', undefined, undefined],
      ['4', 'resubmission', [3], ['repo', 'team']],
    ]);
  });

  it('confirming gives two submissions; the resubmission carries both response IDs', () => {
    const acts = resolveActions(plan, new Set()).filter((a) => a.op === 'create');
    expect(acts.map((a) => [a.item.entry.form_id, 'alsoFormIds' in a && a.alsoFormIds])).toEqual([
      ['3', []],
      ['4', ['2']],
    ]);
  });
});
