// What a review still needs before it can be submitted. Mirrors reviewProblems()
// in functions/src/scoring.ts, one item per question so each can be linked to.
import { CRITERIA, READINESS } from './rubric';

export type DraftLike = {
  scores: Record<string, number | null | undefined>;
  recommendation: string | null;
  readiness: Record<string, string | null | undefined>;
  toTeam: string;
};

export type Item = { id: string; label: string; done: boolean };

export function progress(d: DraftLike): { items: Item[]; done: number; total: number; missing: Item[] } {
  const items: Item[] = [
    ...CRITERIA.map((c) => ({ id: `q-${c.key}`, label: c.label, done: Number.isInteger(d.scores[c.key]) })),
    ...READINESS.map((g) => ({ id: `q-readiness-${g.key}`, label: g.label, done: !!d.readiness[g.key] })),
    { id: 'to-team', label: 'Comments for the team', done: d.toTeam.trim() !== '' },
  ];
  items.push({ id: 'q-recommendation', label: 'Overall recommendation', done: !!d.recommendation });
  const missing = items.filter((i) => !i.done);
  return { items, done: items.length - missing.length, total: items.length, missing };
}
