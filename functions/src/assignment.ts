// Assignment callables (chairs only).
//
//   planAssignment     { pins?, blocks? }   dry run: proposals, unfilled, warnings
//   confirmAssignment  { pairs }            re-checks every pair, then creates tasks
//   cancelTask         { taskId, note? }    withdraws a task and its link
//
// A submission is eligible when it is not withdrawn, has no failed check
// (form, app, icon, video, snapshot) and every hurdle decision is "pass";
// or a chair recorded an override.
//
// Data written:
//   tasks/{taskId}       submissionId, judgeId, state, tokenHash, issuedAt, ...
//   taskLinks/{taskId}   the link itself, chairs only (decided 3 Dec: links stay
//                        available in the admin panel)

import { REGION } from './options.js';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall } from 'firebase-functions/https';
import { createHash, randomBytes } from 'node:crypto';
import { assertChair } from './intake.js';
import { plan, whyNot, type Judge, type Pair, type Sub, type Task } from './assign.js';

export const HURDLES = ['open_source', 'security', 'data_protection'] as const;
export const DEFAULT_SITE = 'https://judge.chidigitalexperience.org';

/** Failed checks block judging until fixed or overridden (decided 3 Dec). Same rule as web/src/admin/hurdles.ts. */
export function blockers(s: FirebaseFirestore.DocumentData): string[] {
  const out: string[] = [];
  const form = s.intake?.form;
  if (form?.status === 'failed') for (const i of form.issues ?? []) if (i.level === 'fail') out.push(String(i.message));
  for (const [name, label] of [['app', 'App'], ['icon', 'Icon'], ['video', 'Video']] as const) {
    const c = s.checks?.[name];
    if (c?.status === 'failed') out.push(`${label}: ${c.detail ?? 'failed'}`);
  }
  if (s.snapshot?.status === 'failed') out.push(`Repository: ${String(s.snapshot.error ?? 'snapshot failed').split('\n')[0]}`);
  return out;
}

export function eligible(s: FirebaseFirestore.DocumentData): boolean {
  if (s.withdrawn) return false;
  if (s.hurdles?.override?.note) return true;
  return blockers(s).length === 0 && HURDLES.every((h) => s.hurdles?.[h]?.decision === 'pass');
}

export const newToken = () => randomBytes(16).toString('base64url'); // 128 bits
export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

const pairs = (v: unknown): Pair[] =>
  (Array.isArray(v) ? v : [])
    .slice(0, 2000)
    .map((p) => ({ submissionId: String(p?.submissionId ?? ''), judgeId: String(p?.judgeId ?? '') }))
    .filter((p) => /^DX-\d{3,}$/.test(p.submissionId) && /^[\w-]{1,64}$/.test(p.judgeId));

async function load() {
  const db = getFirestore();
  const [subs, judges, tasks] = await Promise.all([db.collection('submissions').get(), db.collection('judges').get(), db.collection('tasks').get()]);
  return {
    subs: subs.docs.filter((d) => eligible(d.data())).map((d): Sub => ({ id: d.id, members: d.get('members') ?? [], target: d.get('reviewTarget') === 3 ? 3 : 2 })),
    appNames: new Map(subs.docs.map((d) => [d.id, String(d.get('app_name') ?? '')])),
    ineligible: subs.size - subs.docs.filter((d) => eligible(d.data())).length,
    judges: judges.docs.map((d): Judge => ({
      id: d.id,
      name: d.get('name'),
      tags: d.get('tags') ?? [],
      institution: d.get('institution') ?? '',
      conflicts: d.get('conflicts') ?? [],
      maxLoad: Number.isInteger(d.get('maxLoad')) ? d.get('maxLoad') : 3,
      inactive: d.get('inactive') === true,
    })),
    tasks: tasks.docs.filter((d) => d.get('state') !== 'cancelled').map((d): Task => ({ submissionId: d.get('submissionId'), judgeId: d.get('judgeId'), state: d.get('state') })),
  };
}

export const planAssignment = onCall({ region: REGION }, async (req) => {
  await assertChair(req);
  const { subs, ineligible, judges, tasks } = await load();
  const r = plan(subs, judges, tasks, pairs(req.data?.pins), pairs(req.data?.blocks));
  return { ...r, eligible: subs.length, ineligible };
});

export const confirmAssignment = onCall({ region: REGION, timeoutSeconds: 120 }, async (req) => {
  const chair = await assertChair(req);
  const wanted = pairs(req.data?.pairs);
  const pinned = new Set(pairs(req.data?.pinned).map((p) => `${p.submissionId}|${p.judgeId}`));
  if (!wanted.length) throw new HttpsError('invalid-argument', 'No pairings to confirm');
  const db = getFirestore();
  const site = String((await db.doc('config/judging').get()).get('siteUrl') || DEFAULT_SITE).replace(/\/$/, '');

  // Re-check every pair against the current state: the dry run may be stale.
  const { subs, judges, tasks, appNames } = await load();
  const load_ = new Map<string, number>();
  for (const t of tasks) if (t.state !== 'returned') load_.set(t.judgeId, (load_.get(t.judgeId) ?? 0) + 1);
  const ctx = { tasks: [...tasks], blocks: new Set<string>(), load: load_ };
  const refused: (Pair & { why: string })[] = [];
  const ok: Pair[] = [];
  for (const p of wanted) {
    const s = subs.find((x) => x.id === p.submissionId);
    const j = judges.find((x) => x.id === p.judgeId);
    const why = !s ? 'submission not eligible' : !j ? 'no such judge' : whyNot(j, s, ctx, { pinned: pinned.has(`${p.submissionId}|${p.judgeId}`) });
    if (why) {
      refused.push({ ...p, why });
      continue;
    }
    ok.push(p);
    ctx.tasks.push({ ...p, state: 'open' });
    load_.set(p.judgeId, (load_.get(p.judgeId) ?? 0) + 1);
  }

  const batch = db.batch();
  const created: string[] = [];
  for (const p of ok) {
    const ref = db.collection('tasks').doc();
    const token = newToken();
    batch.set(ref, { ...p, appName: appNames.get(p.submissionId) ?? '', state: 'open', tokenHash: tokenHash(token), issuedAt: FieldValue.serverTimestamp(), issuedBy: chair, lastOpenedAt: null });
    batch.set(db.doc(`taskLinks/${ref.id}`), { ...p, token, url: `${site}/t/${token}`, createdAt: FieldValue.serverTimestamp() });
    created.push(ref.id);
  }
  await batch.commit();
  logger.info(`confirmAssignment by ${chair}: ${created.length} task(s), ${refused.length} refused`);
  return { created: created.length, refused };
});

export const cancelTask = onCall({ region: REGION }, async (req) => {
  const chair = await assertChair(req);
  const taskId = String(req.data?.taskId ?? '');
  if (!/^[\w-]{1,64}$/.test(taskId)) throw new HttpsError('invalid-argument', 'bad task');
  const db = getFirestore();
  await db.runTransaction(async (tx) => {
    const ref = db.doc(`tasks/${taskId}`);
    const t = await tx.get(ref);
    if (!t.exists) throw new HttpsError('not-found', 'No such task');
    if (t.get('state') === 'submitted') throw new HttpsError('failed-precondition', 'Already submitted; reopen the review instead');
    tx.update(ref, { state: 'cancelled', tokenHash: FieldValue.delete(), cancelledBy: chair, cancelledAt: FieldValue.serverTimestamp(), cancelNote: String(req.data?.note ?? '').slice(0, 500) });
    tx.delete(db.doc(`taskLinks/${taskId}`));
  });
  logger.info(`cancelTask ${taskId} by ${chair}`);
  return { ok: true };
});
