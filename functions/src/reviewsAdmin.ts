// Chairs' review actions.
//
//   reopenReview { taskId, note? }  a submitted review goes back to draft so the
//                                   judge can change it from the same link; its
//                                   total is removed until they submit again.

import { REGION } from './options.js';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall } from 'firebase-functions/https';
import { assertChair } from './intake.js';

export const reopenReview = onCall({ region: REGION }, async (req) => {
  const chair = await assertChair(req);
  const taskId = String(req.data?.taskId ?? '');
  if (!/^[\w-]{1,64}$/.test(taskId)) throw new HttpsError('invalid-argument', 'bad task');
  const db = getFirestore();
  await db.runTransaction(async (tx) => {
    const taskRef = db.doc(`tasks/${taskId}`);
    const reviewRef = db.doc(`reviews/${taskId}`);
    const [task, review] = await Promise.all([tx.get(taskRef), tx.get(reviewRef)]);
    if (!task.exists || !review.exists) throw new HttpsError('not-found', 'No such review');
    if (task.get('state') !== 'submitted' || review.get('status') !== 'submitted') throw new HttpsError('failed-precondition', 'Only a submitted review can be reopened');
    if (!task.get('tokenHash')) throw new HttpsError('failed-precondition', 'This task has no live link');
    const note = String(req.data?.note ?? '').slice(0, 500);
    tx.update(reviewRef, { status: 'draft', submittedAt: FieldValue.delete(), reopenedBy: chair, reopenedAt: FieldValue.serverTimestamp(), reopenNote: note });
    tx.update(taskRef, { state: 'open', submittedAt: FieldValue.delete() });
    tx.delete(db.doc(`reviewTotals/${taskId}`));
  });
  logger.info(`reopenReview ${taskId} by ${chair}`);
  return { ok: true };
});
