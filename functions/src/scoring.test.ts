import { describe, expect, it } from 'vitest';
import { reviewProblems, weightedTotal, type Review } from './scoring.js';

const full: Review = {
  status: 'draft',
  scores: { ux: 5, novelty: 4, access: 3, relevance: 2, tech: 1 },
  recommendation: 'accept',
  privacy: { match: 'yes', clear: 'partly', fixable: 'with_work', notes: '' },
  toTeam: 'Good work.',
  concern: { has: false, details: '' },
};

describe('weightedTotal', () => {
  it('weights 25/25/25/15/10 out of 100', () => {
    expect(weightedTotal({ ux: 5, novelty: 5, access: 5, relevance: 5, tech: 5 })).toBe(100);
    expect(weightedTotal({ ux: 1, novelty: 1, access: 1, relevance: 1, tech: 1 })).toBe(20);
    // 25 + 20 + 15 + 6 + 2
    expect(weightedTotal(full.scores)).toBe(68);
  });
});

describe('reviewProblems', () => {
  it('accepts a complete review', () => {
    expect(reviewProblems(full)).toEqual([]);
  });
  it('lists what is missing', () => {
    const p = reviewProblems({ status: 'draft', scores: { ux: 3, tech: 7 } });
    expect(p).toContain('Score every criterion (4 missing).');
    expect(p).toContain('Choose an overall recommendation.');
    expect(p).toContain('Answer the three personal data questions.');
    expect(p).toContain('Add comments for the team.');
  });
  it('rejects unknown answers and empty concerns', () => {
    expect(reviewProblems({ ...full, privacy: { ...full.privacy, fixable: 'maybe' } })).toEqual(['Answer the three personal data questions.']);
    expect(reviewProblems({ ...full, toTeam: '   ' })).toEqual(['Add comments for the team.']);
    expect(reviewProblems({ ...full, concern: { has: true, details: '' } })).toEqual(['Describe your open source or security concern.']);
  });
});
