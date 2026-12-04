// Judge-facing functions, reached through Hosting rewrites at
// judge.chidigitalexperience.org/api/* (no Google domain in the page's calls
// except Firebase Auth and Firestore). No App Check here: token checks and a
// per-instance rate limit instead.
//
//   openTask    { token }                  -> custom token (judgeId claim), gate info,
//                                             the judge's other tasks with their links.
//                                             Changes nothing except lastOpenedAt.
//   startTask   { taskId }    (judge)      "No conflict": opens the pack and the form
//   returnTask  { taskId, note? } (judge)  "I have a conflict": sends the task back
//   submitReview { taskId }   (judge)      validates the draft, locks it, records the total
//
// The weighted total goes to reviewTotals/{taskId} (chairs only): judges can
// read their own review, and must never see the total.

import { REGION } from './options.js';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { tokenHash } from './assignment.js';
import { CRITERIA, reviewProblems, weightedTotal, type Review } from './scoring.js';

const TOKEN_RE = /^[\w-]{22}$/;

// Best-effort rate limit per caller IP, per instance.
const hits = new Map<string, number[]>();
function limit(req: CallableRequest, max = 30, windowMs = 60_000) {
  const ip = String(req.rawRequest.headers['x-forwarded-for'] ?? req.rawRequest.ip ?? '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 10_000) hits.clear();
  if (recent.length > max) throw new HttpsError('resource-exhausted', 'Too many requests. Wait a minute and try again.');
}

function judgeOf(req: CallableRequest): string {
  const j = req.auth?.token?.judgeId;
  if (typeof j !== 'string' || !j) throw new HttpsError('unauthenticated', 'Open your task link again.');
  return j;
}

async function closed() {
  return (await getFirestore().doc('config/judging').get()).get('closed') === true;
}

const JUDGE_OPTS = { region: REGION, cors: true, maxInstances: 20 };

export const openTask = onCall(JUDGE_OPTS, async (req) => {
  limit(req);
  const token = String(req.data?.token ?? '');
  if (!TOKEN_RE.test(token)) throw new HttpsError('not-found', 'Check that you opened the whole link from your email: some mail apps break long links. If it still does not open, reply to that email and the chairs will send a new one.');
  const db = getFirestore();
  const found = await db.collection('tasks').where('tokenHash', '==', tokenHash(token)).limit(1).get();
  if (found.empty) throw new HttpsError('not-found', 'This link is no longer active: it may have been replaced by a newer one. Reply to the email it came in and the chairs will check.');
  const task = found.docs[0];
  const t = task.data();
  if (await closed()) throw new HttpsError('failed-precondition', 'Judging has closed. Thank you for your reviews.');
  if (t.state === 'returned' || t.state === 'cancelled') throw new HttpsError('failed-precondition', 'This task has been sent back to the chairs.');

  // The only write on opening a link (link scanners may trigger it too).
  await task.ref.update({ lastOpenedAt: FieldValue.serverTimestamp() });

  const sub = (await db.doc(`submissions/${t.submissionId}`).get()).data() ?? {};
  const others = await db.collection('tasks').where('judgeId', '==', t.judgeId).get();
  const links = await Promise.all(others.docs.map((d) => db.doc(`taskLinks/${d.id}`).get()));
  const names = await Promise.all(others.docs.map((d) => db.doc(`submissions/${d.get('submissionId')}`).get()));
  const judge = (await db.doc(`judges/${t.judgeId}`).get()).data() ?? {};
  const settings = (await db.doc('config/judging').get()).data() ?? {};
  const customToken = await getAuth().createCustomToken(t.judgeId, { judgeId: t.judgeId });

  return {
    customToken,
    taskId: task.id,
    state: t.state,
    started: Boolean(t.conflictCheck),
    judgeName: judge.name ?? '',
    deadline: settings.deadline ?? '15 January 2027',
    contact: settings.fromAddress ?? 'app@chi2027.acm.org',
    gate: { submissionId: t.submissionId, appName: sub.app_name ?? '', members: sub.members ?? [], country: sub.country ?? '', icon: sub.icon_copy?.sha ?? null },
    tasks: others.docs
      .filter((d) => d.get('state') !== 'cancelled')
      .map((d) => ({
        taskId: d.id,
        submissionId: d.get('submissionId'),
        appName: String(names[others.docs.indexOf(d)]?.get('app_name') ?? ''),
        state: d.get('state'),
        started: Boolean(d.get('conflictCheck')),
        url: links[others.docs.indexOf(d)]?.get('url') ?? null,
      }))
      .sort((a, b) => a.submissionId.localeCompare(b.submissionId)),
  };
});

async function ownTask(req: CallableRequest) {
  limit(req);
  const judgeId = judgeOf(req);
  const taskId = String(req.data?.taskId ?? '');
  if (!/^[\w-]{1,64}$/.test(taskId)) throw new HttpsError('invalid-argument', 'bad task');
  const ref = getFirestore().doc(`tasks/${taskId}`);
  const snap = await ref.get();
  if (!snap.exists || snap.get('judgeId') !== judgeId) throw new HttpsError('permission-denied', 'Not your task.');
  if (await closed()) throw new HttpsError('failed-precondition', 'Judging has closed.');
  return { judgeId, taskId, ref, task: snap.data()! };
}

export const startTask = onCall(JUDGE_OPTS, async (req) => {
  const { judgeId, taskId, ref, task } = await ownTask(req);
  if (task.state !== 'open') throw new HttpsError('failed-precondition', 'This task is no longer open.');
  const db = getFirestore();
  await db.runTransaction(async (tx) => {
    const review = await tx.get(db.doc(`reviews/${taskId}`));
    if (!task.conflictCheck) tx.update(ref, { conflictCheck: { answer: 'none', at: FieldValue.serverTimestamp() } });
    tx.set(db.doc(`packs/${task.submissionId}`), { allowedJudges: FieldValue.arrayUnion(judgeId) }, { merge: true });
    if (!review.exists) {
      tx.set(review.ref, { taskId, judgeId, submissionId: task.submissionId, status: 'draft', scores: {}, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
  });
  return { ok: true };
});

export const returnTask = onCall(JUDGE_OPTS, async (req) => {
  const { judgeId, taskId, ref, task } = await ownTask(req);
  if (task.state !== 'open') throw new HttpsError('failed-precondition', 'Only an open task can be sent back.');
  const note = String(req.data?.note ?? '').slice(0, 2000);
  const db = getFirestore();
  await db.runTransaction(async (tx) => {
    tx.update(ref, { state: 'returned', returnedAt: FieldValue.serverTimestamp(), returnNote: note, tokenHash: FieldValue.delete() });
    tx.update(db.doc(`judges/${judgeId}`), { conflicts: FieldValue.arrayUnion(task.submissionId) });
    tx.set(db.doc(`packs/${task.submissionId}`), { allowedJudges: FieldValue.arrayRemove(judgeId) }, { merge: true });
    tx.delete(db.doc(`reviews/${taskId}`));
    tx.delete(db.doc(`taskLinks/${taskId}`));
  });
  logger.info(`returnTask ${taskId}: conflict recorded`);
  return { ok: true };
});

export const submitReview = onCall(JUDGE_OPTS, async (req) => {
  const { taskId, ref, task } = await ownTask(req);
  if (task.state !== 'open') throw new HttpsError('failed-precondition', 'This task is no longer open.');
  const db = getFirestore();
  const reviewRef = db.doc(`reviews/${taskId}`);
  const review = (await reviewRef.get()).data() as Review | undefined;
  if (!review || review.status !== 'draft') throw new HttpsError('failed-precondition', 'Nothing to submit.');
  const problems = reviewProblems(review);
  if (problems.length) throw new HttpsError('invalid-argument', problems.join(' '));
  const total = weightedTotal(review.scores);
  await db.runTransaction(async (tx) => {
    tx.update(reviewRef, { status: 'submitted', submittedAt: FieldValue.serverTimestamp() });
    tx.update(ref, { state: 'submitted', submittedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`reviewTotals/${taskId}`), { taskId, judgeId: task.judgeId, submissionId: task.submissionId, weightedTotal: total, scores: review.scores, at: Timestamp.now() });
  });
  logger.info(`submitReview ${taskId}`);
  return { ok: true, criteria: CRITERIA.length };
});
