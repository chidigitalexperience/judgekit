// What a review still needs before it can be submitted. Mirrors reviewProblems()
// in functions/src/scoring.ts, one item per question so each can be linked to.
import { CRITERIA, PRIVACY } from './rubric';

export type DraftLike = {
  scores: Record<string, number | null | undefined>;
  recommendation: string | null;
  privacy: Record<string, string | null | undefined>;
  toTeam: string;
  concern: { has: boolean; details: string };
};

export type Item = { id: string; label: string; done: boolean };

export function progress(d: DraftLike): { items: Item[]; done: number; total: number; missing: Item[] } {
  const items: Item[] = [
    ...CRITERIA.map((c) => ({ id: `q-${c.key}`, label: c.label, done: Number.isInteger(d.scores[c.key]) })),
    { id: 'q-recommendation', label: 'Overall recommendation', done: !!d.recommendation },
    ...PRIVACY.map((g) => ({ id: `q-privacy-${g.key}`, label: `Personal data: ${g.label}`, done: !!d.privacy[g.key] })),
    { id: 'to-team', label: 'Comments for the team', done: d.toTeam.trim() !== '' },
  ];
  if (d.concern.has) items.push({ id: 'concern-details', label: 'Your open source or security concern', done: d.concern.details.trim() !== '' });
  const missing = items.filter((i) => !i.done);
  return { items, done: items.length - missing.length, total: items.length, missing };
}
