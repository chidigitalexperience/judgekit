// Scores view logic (spec §10): per-judge normalisation, ranking, discussion
// flags and the feedback export. Computed on the page, never stored.

export type ReviewIn = {
  taskId: string;
  submissionId: string;
  judgeId: string;
  total: number; // weighted total out of 100 (reviewTotals)
  recommendation?: string | null;
  readiness?: { buildable?: string | null; support?: string | null; data?: string | null } | null;
  awards?: string[];
};

export type ScoreSettings = { spreadThreshold: number; cutLine: number; cutBand: number; rankShift: number };
export const DEFAULT_SCORE_SETTINGS: ScoreSettings = { spreadThreshold: 20, cutLine: 60, cutBand: 5, rankShift: 3 };

export type Flag = 'judge_effect' | 'spread' | 'near_cut' | 'readiness_doubt' | 'data_concern' | 'mixed' | 'missing_reviews' | 'single_review_judge';
export const FLAG_LABEL: Record<Flag, string> = {
  judge_effect: 'Rank depends on which judges it drew',
  spread: 'Judges disagree',
  near_cut: 'Near the cut line',
  readiness_doubt: 'Judge doubts it can be ready or run at CHI',
  data_concern: 'Judge finds its use of personal data inappropriate',
  mixed: 'Accept and decline both recommended',
  missing_reviews: 'Reviews missing',
  single_review_judge: 'A judge with only one review (not normalised)',
};

export type JudgeStats = { judgeId: string; n: number; mean: number; sd: number };

/** Mean and population SD of each judge's totals. */
export function judgeStats(reviews: ReviewIn[]): Map<string, JudgeStats> {
  const by = new Map<string, number[]>();
  for (const r of reviews) by.set(r.judgeId, [...(by.get(r.judgeId) ?? []), r.total]);
  const out = new Map<string, JudgeStats>();
  for (const [judgeId, xs] of by) {
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    out.set(judgeId, { judgeId, n: xs.length, mean, sd });
  }
  return out;
}

/** z-score of a total within its judge's reviews; 0 when the judge has one review or gave every entry the same total. */
export function zScore(r: ReviewIn, stats: Map<string, JudgeStats>): number {
  const s = stats.get(r.judgeId);
  if (!s || s.n < 2 || s.sd === 0) return 0;
  return (r.total - s.mean) / s.sd;
}

export type Row = {
  submissionId: string;
  reviews: (ReviewIn & { z: number })[];
  target: number;
  meanRaw: number | null;
  meanZ: number | null;
  spread: number | null;
  recommendations: Record<string, number>;
  nominations: Record<string, number>;
  flags: Flag[];
  rank: number | null;
  /** Places the entry would move up (positive) or down once each judge's habits are allowed for. */
  shift: number | null;
};

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * One row per submission, ranked by mean raw total (ties: normalised). Only
 * entries with all their reviews are ranked; the rest come last, unranked
 * (partly reviewed before unreviewed). The normalised score is used only to
 * flag entries whose rank moves by rankShift places or more once each judge's
 * habits (harsh or generous) are allowed for.
 */
export function scoreRows(subs: { id: string; target: number }[], reviews: ReviewIn[], s: ScoreSettings): Row[] {
  const stats = judgeStats(reviews);
  const rows: Row[] = subs.map((sub) => {
    const rs = reviews.filter((r) => r.submissionId === sub.id).map((r) => ({ ...r, z: round2(zScore(r, stats)) }));
    const totals = rs.map((r) => r.total);
    const meanRaw = rs.length ? round1(totals.reduce((a, b) => a + b, 0) / rs.length) : null;
    const meanZ = rs.length ? round2(rs.reduce((a, r) => a + r.z, 0) / rs.length) : null;
    const spread = rs.length > 1 ? round1(Math.max(...totals) - Math.min(...totals)) : null;
    const recommendations: Record<string, number> = {};
    const nominations: Record<string, number> = {};
    for (const r of rs) {
      if (r.recommendation) recommendations[r.recommendation] = (recommendations[r.recommendation] ?? 0) + 1;
      for (const a of r.awards ?? []) nominations[a] = (nominations[a] ?? 0) + 1;
    }
    const flags: Flag[] = [];
    if (rs.length < sub.target) flags.push('missing_reviews');
    if (spread !== null && spread > s.spreadThreshold) flags.push('spread');
    if (meanRaw !== null && Math.abs(meanRaw - s.cutLine) <= s.cutBand) flags.push('near_cut');
    if (rs.some((r) => r.readiness?.buildable === 'unlikely' || r.readiness?.support === 'serious')) flags.push('readiness_doubt');
    if (rs.some((r) => r.readiness?.data === 'no')) flags.push('data_concern');
    if (recommendations.accept && recommendations.decline) flags.push('mixed');
    if (rs.some((r) => (stats.get(r.judgeId)?.n ?? 0) < 2)) flags.push('single_review_judge');
    return { submissionId: sub.id, reviews: rs, target: sub.target, meanRaw, meanZ, spread, recommendations, nominations, flags, rank: null, shift: null };
  });
  const by = (main: (r: Row) => number, tie: (r: Row) => number) => (a: Row, b: Row) =>
    main(b) - main(a) || tie(b) - tie(a) || a.submissionId.localeCompare(b.submissionId);
  const order = by((r) => r.meanRaw!, (r) => r.meanZ!);
  const complete = (r: Row) => r.reviews.length >= r.target;
  const ranked = rows.filter(complete).sort(order);
  ranked.forEach((r, i) => (r.rank = i + 1));
  [...ranked].sort(by((r) => r.meanZ!, (r) => r.meanRaw!)).forEach((r, i) => {
    r.shift = r.rank! - (i + 1);
    if (Math.abs(r.shift) >= s.rankShift) r.flags.unshift('judge_effect');
  });
  const partial = rows.filter((r) => !complete(r) && r.reviews.length).sort(order);
  const none = rows.filter((r) => !r.reviews.length).sort((a, b) => a.submissionId.localeCompare(b.submissionId));
  return [...ranked, ...partial, ...none];
}

// ---- Feedback export ----

export const OUTCOMES = [
  ['accept', 'Accept'],
  ['decline', 'Decline'],
] as const;

export type FeedbackIn = {
  submissionId: string;
  team: string;
  appName: string;
  leadName: string;
  leadEmail: string;
  outcome: string | null;
  awards: string[];
  comments: string[]; // comments for the team, one per submitted review
};

const AWARD_NAME: Record<string, string> = { ux: 'Best user experience', innovative: 'Most innovative', inclusion: 'Best for inclusion and accessibility' };

/** A CSV cell: quoted, and a leading = + - @ (spreadsheet formula) neutralised. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function feedbackCsv(rows: FeedbackIn[]): string {
  const head = ['submission_id', 'team', 'app_name', 'lead_name', 'lead_email', 'decision', 'award_shortlist', 'reviews', 'feedback'];
  const lines = rows.map((r) =>
    [
      r.submissionId,
      r.team,
      r.appName,
      r.leadName,
      r.leadEmail,
      r.outcome ?? '',
      r.awards.map((a) => AWARD_NAME[a] ?? a).join('; '),
      String(r.comments.length),
      r.comments.map((c, i) => `Reviewer ${i + 1}:\n${c.trim()}`).join('\n\n'),
    ]
      .map(csvCell)
      .join(','),
  );
  // BOM so Excel opens UTF-8 names correctly.
  return '﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n';
}
