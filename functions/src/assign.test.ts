import { describe, expect, it } from 'vitest';
import { plan, sameInstitution, whyNot, type Judge, type Sub } from './assign.js';

describe('sameInstitution', () => {
  it.each([
    ['University of Oxford', 'Oxford University'],
    ['MIT', 'Massachusetts Institute of Technology'],
    ['UCL', 'University College London'],
    ['Universität Stuttgart', 'University of Stuttgart'],
    ['Newcastle University', 'newcastle university, School of Computing'],
    ['Monash', 'Monash University'],
  ])('%s ~ %s', (a, b) => expect(sameInstitution(a, b)).toBe(true));
  it.each([
    ['University of Oxford', 'University of Cambridge'],
    ['Google', 'Microsoft Research'],
    ['', 'Monash University'],
    ['University', 'Oxford University'],
  ])('%s !~ %s', (a, b) => expect(sameInstitution(a, b)).toBe(false));
});

const J = (id: string, tags: string[], extra: Partial<Judge> = {}): Judge => ({ id, name: id, tags, institution: `Inst ${id}`, maxLoad: 3, ...extra });
const S = (id: string, extra: Partial<Sub> = {}): Sub => ({ id, target: 2, members: [{ name: 'Pat', affiliation: 'Team Uni' }], ...extra });

describe('whyNot', () => {
  const ctx = { tasks: [], blocks: new Set<string>(), load: new Map<string, number>() };
  it('applies the hard rules', () => {
    expect(whyNot(J('a', [], { conflicts: ['DX-001'] }), S('DX-001'), ctx)).toBe('conflict recorded');
    expect(whyNot(J('a', [], { institution: 'Team University' }), S('DX-001'), ctx)).toMatch(/same institution as Pat/);
    expect(whyNot(J('a', [], { maxLoad: 0 }), S('DX-001'), ctx)).toBe('at maximum load');
    expect(whyNot(J('a', []), S('DX-001'), { ...ctx, tasks: [{ submissionId: 'DX-001', judgeId: 'a', state: 'returned' }] })).toBe('judge sent this submission back');
    expect(whyNot(J('a', []), S('DX-001'), ctx)).toBeNull();
  });
  it('lets a pin override institution and load, never a conflict', () => {
    expect(whyNot(J('a', [], { institution: 'Team University', maxLoad: 0 }), S('DX-001'), ctx, { pinned: true })).toBeNull();
    expect(whyNot(J('a', [], { conflicts: ['DX-001'] }), S('DX-001'), ctx, { pinned: true })).toBe('conflict recorded');
  });
});

describe('plan', () => {
  const judges = [J('t1', ['technical']), J('t2', ['technical']), J('u1', ['ux']), J('u2', ['accessibility']), J('o1', ['other'])];
  const subs = ['DX-001', 'DX-002', 'DX-003', 'DX-004'].map((id) => S(id));

  it('fills every target with one technical and one UX/accessibility judge, evenly', () => {
    const r = plan(subs, judges.filter((j) => j.id !== 'o1'), []);
    expect(r.unfilled).toEqual([]);
    expect(r.noMix).toEqual([]);
    expect(r.proposals).toHaveLength(8);
    const loads = Object.values(r.load);
    expect(Math.max(...loads) - Math.min(...loads.filter((n) => n > 0))).toBeLessThanOrEqual(1);
  });

  it('counts existing tasks and replaces a returned one with someone else', () => {
    const r = plan([S('DX-001')], judges, [
      { submissionId: 'DX-001', judgeId: 't1', state: 'submitted' },
      { submissionId: 'DX-001', judgeId: 'u1', state: 'returned' },
    ]);
    expect(r.proposals).toEqual([{ submissionId: 'DX-001', judgeId: 'u2' }]);
  });

  it('honours a target of 3, pins and blocks', () => {
    const r = plan([S('DX-001', { target: 3 })], judges, [], [{ submissionId: 'DX-001', judgeId: 'o1' }], [{ submissionId: 'DX-001', judgeId: 't1' }]);
    expect(r.proposals.map((p) => p.judgeId).sort()).toEqual(['o1', 't2', 'u1'].sort());
    expect(r.proposals.find((p) => p.judgeId === 'o1')?.pinned).toBe(true);
  });

  it('reports what blocked an unfilled submission', () => {
    const r = plan([S('DX-001')], [J('a', ['technical'], { institution: 'Team Uni' }), J('b', ['ux'], { maxLoad: 0 })], []);
    expect(r.unfilled).toMatchObject([{ submissionId: 'DX-001', missing: 2, why: '1 same institution, 1 at maximum load' }]);
    expect(r.unfilled[0].ruledOut.map((x) => x.why)).toEqual(expect.arrayContaining(['at maximum load']));
    expect(r.unfilled[0].ruledOut).toHaveLength(2);
  });

  it('refuses a pin against a recorded conflict', () => {
    const r = plan([S('DX-001')], [J('a', ['technical'], { conflicts: ['DX-001'] })], [], [{ submissionId: 'DX-001', judgeId: 'a' }]);
    expect(r.pinErrors).toEqual([{ submissionId: 'DX-001', judgeId: 'a', why: 'conflict recorded' }]);
  });

  it('gives every judge one task before anyone gets a second', () => {
    const many = [
      ...['a', 'b', 'c', 'd'].map((id) => J(id, ['technical', 'ux'])),
      ...['e', 'f', 'g', 'h', 'i', 'k'].map((id) => J(id, ['technical'])),
      ...['l', 'm', 'n', 'p', 'q', 'r'].map((id) => J(id, ['ux'])),
      J('o', []),
    ];
    const r = plan(['DX-001', 'DX-002', 'DX-003', 'DX-004', 'DX-005', 'DX-006', 'DX-007', 'DX-008'].map((id) => S(id)), many, []);
    expect(r.proposals).toHaveLength(16);
    expect(Object.keys(r.load)).toHaveLength(16);
    expect(Math.max(...Object.values(r.load))).toBe(1);
    const r2 = plan(['DX-001', 'DX-002', 'DX-003', 'DX-004', 'DX-005', 'DX-006', 'DX-007', 'DX-008', 'DX-009'].map((id) => S(id)), many, []);
    expect(Object.keys(r2.load)).toHaveLength(17);
    expect(Math.min(...Object.values(r2.load))).toBe(1);
  });

  it('is deterministic', () => expect(plan(subs, judges, [])).toEqual(plan(subs, judges, [])));
});
