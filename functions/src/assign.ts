// Judge assignment: pure planning logic, unit tested.
//
// Hard rules: no recorded conflict (including a task the judge sent back),
// no shared institution with any team member's affiliation (best effort on
// free text), no judge over their maximum load, no judge twice on one
// submission. Chairs can pin a pairing (overrides institution and load, never
// a recorded conflict) or block one.
// Soft goals, in order: even load (no judge gets a second task while another
// has none), then one technical and one UX or accessibility judge per submission.

export type Judge = { id: string; name?: string; tags: string[]; institution?: string; conflicts?: string[]; maxLoad: number; inactive?: boolean };
export type Sub = { id: string; members?: { name: string; affiliation: string | null }[]; target: number };
export type Task = { submissionId: string; judgeId: string; state: 'open' | 'submitted' | 'returned' };
export type Pair = { submissionId: string; judgeId: string };
export type Proposal = Pair & { pinned?: boolean; warnings?: string[] };

const STOP = new Set(['the', 'of', 'at', 'and', 'for', 'in', 'de', 'la', 'le', 'du', 'des', 'der', 'und', 'di', 'university', 'universite', 'universitat', 'universidad', 'universita', 'univ', 'college', 'institute', 'school', 'department', 'dept', 'faculty', 'inc', 'ltd', 'llc', 'gmbh', 'lab', 'labs', 'laboratory', 'research', 'centre', 'center', 'group']);
const SMALL = new Set(['the', 'of', 'at', 'and', 'for', 'in', 'de']);

function words(s: string) {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Whether two free-text institution names plausibly name the same place. Errs towards "yes". */
export function sameInstitution(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const wa = words(a);
  const wb = words(b);
  const ka = wa.filter((w) => !STOP.has(w));
  const kb = wb.filter((w) => !STOP.has(w));
  // Acronyms: "MIT" vs "Massachusetts Institute of Technology", "UCL" vs "University College London".
  const acronym = (ws: string[]) => ws.filter((w) => !SMALL.has(w)).map((w) => w[0]).join('');
  if (wa.length === 1 && wa[0].length >= 2 && wa[0].length <= 6 && acronym(wb) === wa[0]) return true;
  if (wb.length === 1 && wb[0].length >= 2 && wb[0].length <= 6 && acronym(wa) === wb[0]) return true;
  if (!ka.length || !kb.length) return wa.join(' ') === wb.join(' ');
  const [small, big] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return small.every((w) => big.includes(w));
}

export const isTechnical = (j: Judge) => j.tags.includes('technical');
export const isUx = (j: Judge) => j.tags.includes('ux') || j.tags.includes('accessibility');

type Ctx = { tasks: Task[]; blocks: Set<string>; load: Map<string, number> };
const key = (s: string, j: string) => `${s}|${j}`;

/** Why a judge cannot take a submission, or null if they can. */
export function whyNot(judge: Judge, sub: Sub, ctx: Ctx, { pinned = false } = {}): string | null {
  if (judge.inactive) return 'judge is inactive';
  if (judge.conflicts?.includes(sub.id)) return 'conflict recorded';
  if (ctx.tasks.some((t) => t.submissionId === sub.id && t.judgeId === judge.id && t.state === 'returned')) return 'judge sent this submission back';
  if (ctx.tasks.some((t) => t.submissionId === sub.id && t.judgeId === judge.id && t.state !== 'returned')) return 'already assigned';
  if (ctx.blocks.has(key(sub.id, judge.id))) return 'blocked by a chair';
  if (pinned) return null;
  const clash = sub.members?.find((m) => sameInstitution(m.affiliation, judge.institution));
  if (clash) return `same institution as ${clash.name} (${clash.affiliation})`;
  if ((ctx.load.get(judge.id) ?? 0) >= judge.maxLoad) return 'at maximum load';
  return null;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Propose judges for every submission below its target. Existing open and
 * submitted tasks count towards both the target and the judges' load.
 */
export function plan(subs: Sub[], judges: Judge[], tasks: Task[], pins: Pair[] = [], blocks: Pair[] = []) {
  const live = tasks.filter((t) => t.state !== 'returned');
  const load = new Map<string, number>();
  for (const t of live) load.set(t.judgeId, (load.get(t.judgeId) ?? 0) + 1);
  const ctx: Ctx = { tasks: [...tasks], blocks: new Set(blocks.map((b) => key(b.submissionId, b.judgeId))), load };
  const byId = new Map(judges.map((j) => [j.id, j]));
  const assigned = new Map<string, Judge[]>(subs.map((s) => [s.id, live.filter((t) => t.submissionId === s.id).map((t) => byId.get(t.judgeId)).filter(Boolean) as Judge[]]));
  const proposals: Proposal[] = [];
  const add = (s: Sub, j: Judge, extra: Partial<Proposal> = {}) => {
    proposals.push({ submissionId: s.id, judgeId: j.id, ...extra });
    assigned.get(s.id)!.push(j);
    ctx.tasks.push({ submissionId: s.id, judgeId: j.id, state: 'open' });
    load.set(j.id, (load.get(j.id) ?? 0) + 1);
  };

  // Pins first.
  const pinErrors: { submissionId: string; judgeId: string; why: string }[] = [];
  for (const p of pins) {
    const s = subs.find((x) => x.id === p.submissionId);
    const j = byId.get(p.judgeId);
    if (!s || !j) continue;
    const why = whyNot(j, s, ctx, { pinned: true });
    if (why) {
      pinErrors.push({ ...p, why });
      continue;
    }
    const warnings = [whyNot(j, s, { ...ctx, blocks: new Set() })].filter((w): w is string => !!w);
    add(s, j, { pinned: true, ...(warnings.length ? { warnings } : {}) });
  }

  // Then rounds: each submission still short gets one more judge per round,
  // most constrained submissions first.
  const short = () => subs.filter((s) => assigned.get(s.id)!.length < s.target);
  const candidates = (s: Sub) => judges.filter((j) => !whyNot(j, s, ctx));
  for (let round = 0; round < 5 && short().length; round++) {
    const order = short().sort((a, b) => candidates(a).length - candidates(b).length || a.id.localeCompare(b.id));
    for (const s of order) {
      if (assigned.get(s.id)!.length >= s.target) continue;
      const have = assigned.get(s.id)!;
      const needTech = !have.some(isTechnical);
      const needUx = !have.some(isUx);
      const best = candidates(s)
        .map((j) => ({
          j,
          role: (needTech && isTechnical(j) ? 1 : 0) + (needUx && isUx(j) ? 1 : 0),
          ratio: (load.get(j.id) ?? 0) / Math.max(1, j.maxLoad),
          n: load.get(j.id) ?? 0,
          tie: hash(key(s.id, j.id)),
        }))
        // Spread first (decided 14 Dec): every judge gets one before anyone gets
        // another; the technical/UX mix then picks among the least loaded.
        .sort((a, b) => a.n - b.n || b.role - a.role || a.ratio - b.ratio || a.tie - b.tie)[0];
      if (best) add(s, best.j);
    }
  }

  const unfilled = short().map((s) => {
    const reasons = new Map<string, number>();
    const ruledOut: { judgeId: string; why: string }[] = [];
    for (const j of judges) {
      const why = whyNot(j, s, ctx);
      if (why && why !== 'judge is inactive' && why !== 'already assigned') ruledOut.push({ judgeId: j.id, why });
      if (why) reasons.set(why.startsWith('same institution') ? 'same institution' : why, (reasons.get(why.startsWith('same institution') ? 'same institution' : why) ?? 0) + 1);
    }
    return {
      submissionId: s.id,
      missing: s.target - assigned.get(s.id)!.length,
      why: [...reasons].map(([r, n]) => `${n} ${r}`).join(', ') || 'no judges',
      ruledOut,
    };
  });
  const mix = subs
    .filter((s) => assigned.get(s.id)!.length >= 2)
    .filter((s) => !assigned.get(s.id)!.some(isTechnical) || !assigned.get(s.id)!.some(isUx))
    .map((s) => s.id);
  return { proposals, unfilled, pinErrors, noMix: mix, load: Object.fromEntries(load) };
}
