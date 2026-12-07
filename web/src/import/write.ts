import {
  arrayUnion,
  collection,
  doc,
  getDocs,
  runTransaction,
  serverTimestamp,
  type Firestore,
} from 'firebase/firestore';
import type { Existing, PlanItem } from './plan';

export async function loadExisting(db: Firestore): Promise<Existing[]> {
  const snap = await getDocs(collection(db, 'submissions'));
  return snap.docs.map((d) => ({
    id: d.id,
    form_id: String(d.get('form_id') ?? ''),
    form_ids: d.get('form_ids') ?? undefined,
    repo_url: String(d.get('repo_url') ?? ''),
    team: String(d.get('team') ?? ''),
    fingerprint: d.get('fingerprint') ?? undefined,
    issues: d.get('intake.form.issues') ?? undefined,
  }));
}

export const formatId = (n: number) => `DX-${String(n).padStart(3, '0')}`;

export type Action =
  | { op: 'create'; item: PlanItem; alsoFormIds: string[] }
  | { op: 'update'; item: PlanItem; targetId: string; alsoFormIds: string[] }
  | { op: 'skip'; item: PlanItem; reason: string };

/**
 * Turn the plan plus the chair's choices into actions. `declined` holds the
 * rows of resubmissions the chair un-ticked: they (and the rows they would
 * have replaced in this upload) are imported as separate submissions.
 */
export function resolveActions(plan: PlanItem[], declined: Set<number>): Action[] {
  const byRow = new Map(plan.map((p) => [p.row, p]));
  const actions: Action[] = [];
  for (const item of plan) {
    switch (item.kind) {
      case 'unchanged':
        actions.push({ op: 'skip', item, reason: 'already imported, unchanged' });
        break;
      case 'changed':
        actions.push({ op: 'update', item, targetId: item.targetId!, alsoFormIds: [] });
        break;
      case 'new':
        actions.push({ op: 'create', item, alsoFormIds: [] });
        break;
      case 'resubmission': {
        if (declined.has(item.row)) {
          actions.push({ op: 'create', item, alsoFormIds: [] });
          break;
        }
        const older = (item.relatedRows ?? []).map((r) => byRow.get(r)!.entry.form_id);
        actions.push(
          item.targetId
            ? { op: 'update', item, targetId: item.targetId, alsoFormIds: older }
            : { op: 'create', item, alsoFormIds: older },
        );
        break;
      }
      case 'superseded': {
        const keeper = item.relatedRows?.length ? byRow.get(item.relatedRows[0]) : undefined;
        if (keeper && declined.has(keeper.row)) actions.push({ op: 'create', item, alsoFormIds: [] });
        else actions.push({ op: 'skip', item, reason: 'replaced by a later response' });
        break;
      }
    }
  }
  return actions;
}

function docFields(item: PlanItem) {
  const fails = item.issues.filter((i) => i.level === 'fail');
  return {
    ...item.entry,
    fingerprint: item.fingerprint,
    flags: { coi: item.entry.coi_declared },
    intake: {
      form: {
        status: fails.length ? 'failed' : item.issues.length ? 'warning' : 'passed',
        issues: item.issues,
        ranAt: new Date().toISOString(),
      },
    },
    updatedAt: serverTimestamp(),
  };
}

/**
 * Write all actions in one transaction, allocating DX IDs from
 * meta/counters so two chairs importing at once cannot collide.
 * Never touches snapshot, pin or later-milestone fields on existing docs.
 */
export async function applyActions(db: Firestore, actions: Action[]): Promise<{ created: string[]; updated: string[] }> {
  const counterRef = doc(db, 'meta/counters');
  return runTransaction(db, async (tx) => {
    const counter = await tx.get(counterRef);
    let next = (counter.exists() ? Number(counter.get('submissions') ?? 0) : 0) + 1;
    const created: string[] = [];
    const updated: string[] = [];
    for (const a of actions) {
      if (a.op === 'create') {
        const id = formatId(next++);
        tx.set(doc(db, 'submissions', id), {
          ...docFields(a.item),
          form_ids: [a.item.entry.form_id, ...a.alsoFormIds],
          importedAt: serverTimestamp(),
        });
        created.push(id);
      } else if (a.op === 'update') {
        tx.set(
          doc(db, 'submissions', a.targetId),
          { ...docFields(a.item), form_ids: arrayUnion(a.item.entry.form_id, ...a.alsoFormIds) },
          { merge: true },
        );
        updated.push(a.targetId);
      }
    }
    tx.set(counterRef, { submissions: next - 1 }, { merge: true });
    return { created, updated };
  });
}
