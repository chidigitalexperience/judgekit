import { describe, expect, it } from 'vitest';
import { DEFAULT_SCORE_SETTINGS, csvCell, feedbackCsv, judgeStats, scoreRows, zScore, type ReviewIn } from './scores';

const r = (submissionId: string, judgeId: string, total: number, extra: Partial<ReviewIn> = {}): ReviewIn => ({ taskId: `${submissionId}-${judgeId}`, submissionId, judgeId, total, ...extra });

describe('normalisation', () => {
  it('z-scores within each judge', () => {
    const rs = [r('A', 'harsh', 40), r('B', 'harsh', 60), r('A', 'kind', 80), r('B', 'kind', 100)];
    const st = judgeStats(rs);
    expect(st.get('harsh')).toMatchObject({ n: 2, mean: 50, sd: 10 });
    expect(zScore(rs[1], st)).toBe(1);
    expect(zScore(rs[2], st)).toBe(-1);
  });
  it('gives 0 for a judge with one review or identical totals', () => {
    const rs = [r('A', 'solo', 90), r('A', 'flat', 70), r('B', 'flat', 70)];
    const st = judgeStats(rs);
    expect(zScore(rs[0], st)).toBe(0);
    expect(zScore(rs[1], st)).toBe(0);
  });
});

describe('scoreRows', () => {
  const subs = [{ id: 'A', target: 2 }, { id: 'B', target: 2 }, { id: 'C', target: 2 }];

  it('ranks by normalised score, raw on request, unreviewed last', () => {
    // A harsh judge's top entry beats a kind judge's bottom one once normalised.
    const rs = [r('A', 'harsh', 50), r('B', 'harsh', 30), r('B', 'kind', 70), r('A', 'kind', 72)];
    const rows = scoreRows(subs, rs, DEFAULT_SCORE_SETTINGS);
    expect(rows.map((x) => [x.submissionId, x.rank])).toEqual([['A', 1], ['B', 2], ['C', null]]);
    expect(rows[0].meanRaw).toBe(61);
    expect(rows[0].meanZ).toBe(1);
    expect(scoreRows(subs, [r('A', 'j', 50), r('B', 'j', 50), r('A', 'k', 60), r('B', 'k', 90)], DEFAULT_SCORE_SETTINGS, true)[0].submissionId).toBe('B');
  });

  it('flags what needs discussion', () => {
    const rs = [
      r('A', 'j1', 90, { recommendation: 'accept', concern: true }),
      r('A', 'j2', 50, { recommendation: 'decline', fixable: 'unlikely' }),
      r('B', 'j1', 62, { recommendation: 'accept' }),
      r('B', 'j2', 60, { recommendation: 'borderline' }),
      r('C', 'j1', 80),
    ];
    const rows = Object.fromEntries(scoreRows(subs, rs, DEFAULT_SCORE_SETTINGS).map((x) => [x.submissionId, x]));
    expect(rows.A.flags).toEqual(expect.arrayContaining(['spread', 'concern', 'privacy_unlikely', 'mixed']));
    expect(rows.A.flags).not.toContain('near_cut');
    expect(rows.B.flags).toEqual(['near_cut']);
    expect(rows.C.flags).toEqual(['missing_reviews']);
    expect(rows.A.spread).toBe(40);
  });

  it('counts recommendations and award nominations', () => {
    const rows = scoreRows([{ id: 'A', target: 2 }], [r('A', 'j1', 80, { recommendation: 'accept', awards: ['ux'] }), r('A', 'j2', 82, { recommendation: 'accept', awards: ['ux', 'inclusion'] })], DEFAULT_SCORE_SETTINGS);
    expect(rows[0].recommendations).toEqual({ accept: 2 });
    expect(rows[0].nominations).toEqual({ ux: 2, inclusion: 1 });
  });
});

describe('feedback CSV', () => {
  it('quotes cells and neutralises formulas', () => {
    expect(csvCell('a "b"')).toBe('"a ""b"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-1')).toBe(`"'-1"`);
  });
  it('writes one row per team with numbered reviews', () => {
    const csv = feedbackCsv([{ submissionId: 'DX-001', team: 'T', appName: 'App', leadName: 'L', leadEmail: 'l@x.org', outcome: 'accept', awards: ['ux'], comments: ['Great.', ' Fix the map. '] }]);
    const [head, row] = csv.replace('﻿', '').trim().split('\r\n');
    expect(head).toBe('submission_id,team,app_name,lead_name,lead_email,decision,award_shortlist,reviews,feedback');
    expect(row).toContain('"accept","Best user experience","2","Reviewer 1:\nGreat.\n\nReviewer 2:\nFix the map."');
  });
});
