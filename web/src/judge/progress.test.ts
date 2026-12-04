import { describe, expect, it } from 'vitest';
import { progress } from './progress';

const empty = { scores: {}, recommendation: null, privacy: { match: null, clear: null, fixable: null }, toTeam: '', concern: { has: false, details: '' } };

describe('review progress', () => {
  it('counts ten questions on an empty review', () => {
    const p = progress(empty);
    expect([p.done, p.total]).toEqual([0, 10]);
    expect(p.missing[0].id).toBe('q-ux');
  });
  it('counts answers and treats blank comments as missing', () => {
    const p = progress({ ...empty, scores: { ux: 4, novelty: 3 }, recommendation: 'accept', privacy: { match: 'yes', clear: null, fixable: null }, toTeam: '   ' });
    expect(p.done).toBe(4);
    expect(p.missing.map((m) => m.id)).toContain('to-team');
  });
  it('asks for details once a concern is ticked', () => {
    const p = progress({ ...empty, concern: { has: true, details: '' } });
    expect(p.total).toBe(11);
    expect(p.missing.at(-1)?.id).toBe('concern-details');
  });
});
