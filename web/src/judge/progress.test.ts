import { describe, expect, it } from 'vitest';
import { progress } from './progress';

const empty = { scores: {}, recommendation: null, readiness: { buildable: null, support: null, data: null }, toTeam: '' };

describe('review progress', () => {
  it('counts ten questions on an empty review', () => {
    const p = progress(empty);
    expect([p.done, p.total]).toEqual([0, 10]);
    expect(p.missing[0].id).toBe('q-ux');
  });
  it('counts answers and treats blank comments as missing', () => {
    const p = progress({ ...empty, scores: { ux: 4, novelty: 3 }, recommendation: 'accept', readiness: { buildable: 'yes', support: null, data: null }, toTeam: '   ' });
    expect(p.done).toBe(4);
    expect(p.missing.map((m) => m.id)).toContain('to-team');
  });
  it('puts the overall recommendation last', () => {
    expect(progress(empty).missing.at(-1)?.id).toBe('q-recommendation');
  });
});
