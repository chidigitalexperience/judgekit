// Review content, completeness and the weighted total (docs/rubric.md).
// Weights are for the chairs' total only and are never shown to judges.

export const CRITERIA = [
  { key: 'ux', weight: 25 },
  { key: 'novelty', weight: 25 },
  { key: 'access', weight: 25 },
  { key: 'relevance', weight: 15 },
  { key: 'tech', weight: 10 },
] as const;
export type CriterionKey = (typeof CRITERIA)[number]['key'];

export const RECOMMENDATIONS = ['accept', 'borderline', 'decline'] as const;
export const PRIVACY = {
  match: ['yes', 'partly', 'no', 'not_sure'],
  clear: ['yes', 'partly', 'no'],
  fixable: ['yes', 'with_work', 'unlikely'],
} as const;
export const AWARDS = ['ux', 'innovative', 'inclusion'] as const;

export type Review = {
  status: 'draft' | 'submitted';
  scores: Partial<Record<CriterionKey, number>>;
  recommendation?: string | null;
  privacy?: { match?: string | null; clear?: string | null; fixable?: string | null; notes?: string };
  toTeam?: string;
  toChairs?: string;
  awards?: string[];
  concern?: { has?: boolean; details?: string };
};

/** Σ (score / 5 × weight), out of 100, one decimal. */
export function weightedTotal(scores: Review['scores']): number {
  const t = CRITERIA.reduce((sum, c) => sum + ((scores[c.key] ?? 0) / 5) * c.weight, 0);
  return Math.round(t * 10) / 10;
}

/** What is missing before a review can be submitted, in the judge's words. */
export function reviewProblems(r: Review): string[] {
  const out: string[] = [];
  const missing = CRITERIA.filter((c) => !Number.isInteger(r.scores?.[c.key]) || r.scores[c.key]! < 1 || r.scores[c.key]! > 5);
  if (missing.length) out.push(`Score every criterion (${missing.length} missing).`);
  if (!RECOMMENDATIONS.includes(r.recommendation as never)) out.push('Choose an overall recommendation.');
  for (const [k, values] of Object.entries(PRIVACY)) {
    if (!(values as readonly string[]).includes(String(r.privacy?.[k as keyof typeof PRIVACY] ?? ''))) {
      out.push('Answer the three personal data questions.');
      break;
    }
  }
  if (!r.toTeam?.trim()) out.push('Add comments for the team.');
  if (r.concern?.has && !r.concern.details?.trim()) out.push('Describe your open source or security concern.');
  return out;
}
