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

  it('ranks by raw total, unreviewed last', () => {
    const rs = [r('A', 'harsh', 50), r('B', 'harsh', 30), r('B', 'kind', 70), r('A', 'kind', 72)];
    const rows = scoreRows(subs, rs, DEFAULT_SCORE_SETTINGS);
    expect(rows.map((x) => [x.submissionId, x.rank])).toEqual([['A', 1], ['B', 2], ['C', null]]);
    expect(rows[0].meanRaw).toBe(61);
    expect(rows[0].meanZ).toBe(1);
    expect(rows[0].shift).toBe(0);
  });

  it('flags entries whose rank depends on which judges they drew', () => {
    // E drew two harsh judges; once their habits are allowed for it moves from fifth to second.
    const many = ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({ id, target: 2 }));
    const rs = [
      r('A', 'k1', 80), r('A', 'k2', 80), r('B', 'k1', 78), r('B', 'k2', 78), r('C', 'k1', 76), r('C', 'k2', 76), r('D', 'k1', 74), r('D', 'k2', 74),
      r('E', 'h1', 60), r('E', 'h2', 60), r('F', 'h1', 40), r('F', 'h2', 40),
    ];
    const rows = Object.fromEntries(scoreRows(many, rs, DEFAULT_SCORE_SETTINGS).map((x) => [x.submissionId, x]));
    expect(rows.E.rank).toBe(5);
    expect(rows.E.shift).toBe(3);
    expect(rows.E.flags).toContain('judge_effect');
    expect(rows.A.flags).not.toContain('judge_effect');
  });

  it('ranks only entries with all their reviews', () => {
    const rows = scoreRows(subs, [r('A', 'j', 90), r('B', 'j', 50), r('B', 'k', 60)], DEFAULT_SCORE_SETTINGS);
    expect(rows.map((x) => [x.submissionId, x.rank])).toEqual([['B', 1], ['A', null], ['C', null]]);
  });

  it('flags what needs discussion', () => {
    const rs = [
      r('A', 'j1', 90, { recommendation: 'accept' }),
      r('A', 'j2', 50, { recommendation: 'decline', readiness: { buildable: 'unlikely', support: 'minor', data: 'no' } }),
      r('B', 'j1', 62, { recommendation: 'accept' }),
      r('B', 'j2', 60, { recommendation: 'borderline' }),
      r('C', 'j1', 80),
    ];
    const rows = Object.fromEntries(scoreRows(subs, rs, DEFAULT_SCORE_SETTINGS).map((x) => [x.submissionId, x]));
    expect(rows.A.flags).toEqual(expect.arrayContaining(['spread', 'readiness_doubt', 'data_concern', 'mixed']));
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
