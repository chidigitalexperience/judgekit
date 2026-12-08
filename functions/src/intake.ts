// Intake: URL checks on each submission, and the judge-facing pack.
//
//   onSubmissionWritten  (Firestore trigger)
//       - keeps packs/{id} in step with the judge-facing fields
//       - runs the URL checks whose inputs changed (all of them on create)
//   rerunChecks          (callable, chairs only)
//       { ids?: string[], checks?: CheckName[], onlyErrored?: boolean }
//
// Each check writes submissions/{id}.checks.<name> =
//   { status: running|passed|warning|failed|errored, detail, manual?, data?, ranAt, attempts, runId, trigger }
// and one history doc per run in submissions/{id}/runs.
// An errored check retries once on its own; an error never counts as a failure.

import { REGION } from './options.js';
import { webUrl } from './freezeLogic.js';
import { getFirestore, FieldValue, type DocumentData } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { createHash } from 'node:crypto';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { onDocumentWritten } from 'firebase-functions/firestore';
import { randomUUID } from 'node:crypto';
import { safeFetch } from './safeFetch.js';
import { CHECK_NAMES, ICON_TYPES, checkApp, checkIcon, checkVideo, withWarning, type CheckName, type CheckResult, type Fetcher } from './urlChecks.js';

/** Inputs each check depends on: a change to any of these re-runs it. */
export const CHECK_INPUTS: Record<CheckName, string[]> = {
  // The approved production URL (team result pages) replaces the prototype's; store-only apps have no web app to load.
  app: ['app_url', 'production_url', 'delivery'],
  // icon_file: an uploaded icon replaces the repository's; going back to it re-copies the repository icon.
  icon: ['icon_url', 'repo_url', 'icon_file'],
  video: ['video_url'],
};

/**
 * Fields copied to packs/{id}. Judges read packs, so this list is the whole
 * of what they see from the form: never contact details, COI details,
 * declarations or the repository link.
 */
export const PACK_FIELDS = [
  'team',
  'members',
  'country',
  'app_name',
  'icon_url',
  'icon_copy',
  'tagline',
  'one_liner',
  'description',
  'audience',
  'app_url',
  'video_url',
  // Our copy of a Drive video ({ sha, seconds, forUrl, … }); judges play it only while forUrl is still video_url.
  'video_copy',
  'personal_data',
  'accessibility',
  'ai_components',
  'notes',
] as const;

const RETRY_DELAY_MS = Number(process.env.JUDGEKIT_RETRY_DELAY_MS ?? 5000);

function fetcher(): Fetcher {
  const allowPrivate = process.env.FUNCTIONS_EMULATOR === 'true' && process.env.JUDGEKIT_ALLOW_PRIVATE_FETCH === 'true';
  return (url, opts) => safeFetch(url, { ...opts, allowPrivate });
}

function runOne(name: CheckName, sub: DocumentData, get: Fetcher): Promise<CheckResult> {
  const s = (k: string) => String(sub[k] ?? '');
  switch (name) {
    case 'app': {
      if (sub.delivery === 'store') return Promise.resolve({ status: 'passed', detail: 'Store app: no web version to load. Store apps get the code checks only.' });
      return checkApp(webUrl(sub) ?? '', get);
    }
    case 'icon':
      return checkIcon(s('icon_url'), s('repo_url'), get);
    case 'video':
      return checkVideo(s('video_url'), get);
  }
}

export async function runCheck(id: string, name: CheckName, trigger: string, get: Fetcher = fetcher()) {
  const db = getFirestore();
  const ref = db.doc(`submissions/${id}`);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const runId = randomUUID();
  await ref.update({ [`checks.${name}`]: { status: 'running', startedAt: new Date().toISOString(), runId, trigger } });

  let attempts = 1;
  let result: CheckResult;
  try {
    result = await runOne(name, snap.data()!, get);
    if (result.status === 'errored') {
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      attempts = 2;
      result = await runOne(name, snap.data()!, get);
    }
    result = withWarning(result);
  } catch (err) {
    result = { status: 'errored', detail: `Check crashed: ${String(err)}` };
  }

  // Icon: keep our own copy for judges (the team's host may be blocked in
  // China). An errored run leaves the previous copy alone.
  // An icon the team uploaded on its results page (approved by a chair)
  // replaces the repository icon: the check still runs, but keeps that copy.
  let iconCopy: { sha: string; type: string } | null | undefined;
  if (name === 'icon' && result.status !== 'errored' && !snap.get('icon_file')) {
    try {
      iconCopy = result.copy ? await saveIcon(id, result.copy.body, ICON_TYPES[result.copy.type]) : null;
    } catch (err) {
      logger.error(`icon copy ${id}: ${String(err)}`);
    }
  }

  const record = {
    status: result.status,
    detail: result.detail.slice(0, 500),
    ...(result.manual ? { manual: result.manual } : {}),
    ...(result.data ? { data: result.data } : {}),
    ranAt: new Date().toISOString(),
    attempts,
    runId,
    trigger,
  };
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists) return;
    tx.set(ref.collection('runs').doc(`check-${name}-${runId}`), { kind: 'check', name, ...record, at: FieldValue.serverTimestamp() });
    // Only overwrite if no newer run of this check has started since.
    if (cur.get(`checks.${name}.runId`) === runId) {
      tx.update(ref, { [`checks.${name}`]: record, ...(iconCopy !== undefined ? { icon_copy: iconCopy } : {}) });
    }
  });
  logger.info(`check ${id}/${name}: ${result.status}${attempts > 1 ? ' (retried)' : ''}`);
  return record;
}

/** Where judges' copy of an entry's icon is kept (served by the icon function). */
export const iconPath = (id: string) => `icons/${id}`;

export async function saveIcon(id: string, body: Buffer, contentType: string) {
  const sha = createHash('sha256').update(body).digest('hex').slice(0, 16);
  await getStorage().bucket().file(iconPath(id)).save(body, { contentType, resumable: false, metadata: { metadata: { sha } } });
  return { sha, type: contentType };
}

export function packFrom(sub: DocumentData): Record<string, unknown> {
  return Object.fromEntries(PACK_FIELDS.map((k) => [k, sub[k] ?? null]));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Which checks a change to the submission should run. */
export function checksToRun(before: DocumentData | undefined, after: DocumentData): CheckName[] {
  if (!before) return [...CHECK_NAMES];
  return CHECK_NAMES.filter((c) => CHECK_INPUTS[c].some((f) => !same(before[f], after[f])));
}

export const onSubmissionWritten = onDocumentWritten(
  { document: 'submissions/{id}', region: REGION, timeoutSeconds: 300, memory: '512MiB' },
  async (event) => {
    const id = event.params.id;
    const db = getFirestore();
    const packRef = db.doc(`packs/${id}`);
    const before = event.data?.before.exists ? event.data.before.data() : undefined;
    const after = event.data?.after.exists ? event.data.after.data() : undefined;

    if (!after) {
      await packRef.delete();
      await getStorage().bucket().file(iconPath(id)).delete({ ignoreNotFound: true });
      await getStorage().bucket().deleteFiles({ prefix: `videos/${id}/` }).catch(() => undefined);
      await db.recursiveDelete(db.doc(`audits/${id}`));
      return;
    }

    // Pack: write only when it differs from what judges currently see (the
    // check results written below also fire this trigger). Comparing with the
    // stored pack, not the previous submission, also repairs a pack that is
    // missing or stale, e.g. for entries imported before this trigger existed.
    const pack = packFrom(after);
    const current = (await packRef.get()).data();
    if (!current || !same(packFrom(current), pack)) {
      await packRef.set({ ...pack, id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }

    const todo = checksToRun(before, after);
    if (todo.length) await Promise.all(todo.map((c) => runCheck(id, c, before ? 'changed' : 'import')));
  },
);

// ---------------------------------------------------------------- re-runs

export async function assertChair(req: CallableRequest) {
  const t = req.auth?.token;
  if (!t || t.firebase?.sign_in_provider !== 'google.com' || t.email_verified !== true || !t.email) {
    throw new HttpsError('permission-denied', 'Chairs only');
  }
  const admins = await getFirestore().doc('config/admins').get();
  const emails: string[] = admins.get('emails') ?? [];
  if (!emails.includes(String(t.email).toLowerCase())) throw new HttpsError('permission-denied', 'Chairs only');
  return String(t.email).toLowerCase();
}

/** Pairs to re-run, given the chair's request and current check states. */
export function planReruns(
  subs: { id: string; checks?: Partial<Record<CheckName, { status?: string }>> }[],
  checks: CheckName[],
  onlyErrored: boolean,
): { id: string; check: CheckName }[] {
  return subs.flatMap((s) =>
    checks
      .filter((c) => !onlyErrored || s.checks?.[c]?.status === 'errored')
      .map((check) => ({ id: s.id, check })),
  );
}

export const rerunChecks = onCall({ region: REGION, timeoutSeconds: 540, memory: '512MiB' }, async (req) => {
  const chair = await assertChair(req);
  const data = (req.data ?? {}) as { ids?: unknown; checks?: unknown; onlyErrored?: unknown };
  const ids = Array.isArray(data.ids) ? data.ids.map(String).filter((x) => /^DX-\d{3,}$/.test(x)) : null;
  const checks = Array.isArray(data.checks)
    ? (data.checks.filter((c) => CHECK_NAMES.includes(c as CheckName)) as CheckName[])
    : CHECK_NAMES;
  const onlyErrored = data.onlyErrored === true;

  const db = getFirestore();
  const docs = ids
    ? (await Promise.all(ids.map((id) => db.doc(`submissions/${id}`).get()))).filter((d) => d.exists)
    : (await db.collection('submissions').get()).docs;
  const todo = planReruns(
    docs.map((d) => ({ id: d.id, checks: d.get('checks') })),
    checks,
    onlyErrored,
  );
  logger.info(`rerunChecks by ${chair}: ${todo.length} check(s)`);

  const get = fetcher();
  const results: Record<string, number> = { passed: 0, warning: 0, failed: 0, errored: 0 };
  // A few at a time, so a bulk re-run does not hammer anyone's site.
  for (let i = 0; i < todo.length; i += 4) {
    const batch = await Promise.all(todo.slice(i, i + 4).map((t) => runCheck(t.id, t.check, `rerun by ${chair}`, get)));
    for (const r of batch) if (r) results[r.status] = (results[r.status] ?? 0) + 1;
  }
  return { ran: todo.length, ...results };
});
