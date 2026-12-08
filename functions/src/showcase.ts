// The public showcase (apps.chidigitalexperience.org): freeze monitoring,
// take-downs and the status feed. Rules in freezeLogic.ts.
//
//   GET  monitorQueue                    accepted apps to check   (SNAPSHOT_SECRET)
//   POST ingestMonitor { id, runId, attempt, ... }  one check     (SNAPSHOT_SECRET)
//        -> { ok, recheck }: recheck asks the runner to load the app again
//   GET  showcaseStatus                  the showcase's status.json (SHOWCASE_SECRET)
//
// Chair callables: startFreeze, endFreeze, openFixWindow, closeFixWindow,
// approveVersion, putBack, setMonitorMode, pullApp, restoreApp.
//
// Data written:
//   config/freeze                        { active, startedAt, startedBy, endsAt, ... }
//   submissions/{id}.freeze              approved version, fix window, hidden (see Freeze)
//   submissions/{id}.pulled              { by, at, note } while a chair has taken it down
//   submissions/{id}.repin               { sha, at }: approved commit still to be archived
//   submissions/{id}/freezeLog/{auto}    every change, with who and why
//   monitor/{id}                         latest check (fingerprint, online, comparison)
//   monitor/{id}/checks/{runId}-{n}      check history
//
// When an app is taken down, put back, or hidden by the monitor, a showcase
// deploy starts at once (GitHub workflow_dispatch with SHOWCASE_DEPLOY_TOKEN,
// a fine-grained token with Actions read/write on the showcase repo only).

import { REGION } from './options.js';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, onRequest } from 'firebase-functions/https';
import { defineSecret } from 'firebase-functions/params';
import { hasBearer } from './auth.js';
import { assertChair } from './intake.js';
import { SNAPSHOT_SECRET } from './snapshot.js';
import {
  applyCheck,
  cleanFingerprint,
  webUrl,
  cleanKeys,
  cleanSha,
  isListed,
  isMonitored,
  isShowcaseApp,
  windowHours,
  type Check,
  type Freeze,
} from './freezeLogic.js';

export const SHOWCASE_SECRET = defineSecret('SHOWCASE_SECRET');
export const SHOWCASE_DEPLOY_TOKEN = defineSecret('SHOWCASE_DEPLOY_TOKEN');

const SHOWCASE_REPO = process.env.JUDGEKIT_SHOWCASE_REPO || 'chidigitalexperience/appstore';
const GITHUB_API = process.env.JUDGEKIT_GITHUB_API || 'https://api.github.com';
export const SHOWCASE_ACTIONS_URL = `https://github.com/${SHOWCASE_REPO}/actions/workflows/deploy.yml`;

const ID_RE = /^DX-\d{3,}$/;
const RUN_RE = /^[\w-]{1,100}$/;
const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const json = (v: unknown) => JSON.stringify(v ?? null);

type FreezeConfig = { active?: boolean; startedAt?: string; startedBy?: string; endsAt?: string | null; endedAt?: string; endedBy?: string };

export function freezeActive(cfg: FreezeConfig | undefined, now = Date.now()) {
  return !!cfg?.active && (!cfg.endsAt || now < Date.parse(cfg.endsAt));
}

/** Firestore rejects undefined anywhere. */
function deepClean<T>(v: T): T {
  if (Array.isArray(v)) return v.filter((x) => x !== undefined).map(deepClean) as T;
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, deepClean(x)])) as T;
  }
  return v;
}

// ---------------------------------------------------------------- deploy

export type DeployResult = { dispatched: boolean; error?: string; actionsUrl: string };

/** Start the showcase deploy workflow so a take-down reaches the site in minutes. */
export async function dispatchDeploy(why: string): Promise<DeployResult> {
  const token = (SHOWCASE_DEPLOY_TOKEN.value() ?? '').trim();
  const out = { actionsUrl: SHOWCASE_ACTIONS_URL };
  if (!token || token === 'none') return { ...out, dispatched: false, error: 'No deploy token is set (SHOWCASE_DEPLOY_TOKEN).' };
  try {
    const r = await fetch(`${GITHUB_API}/repos/${SHOWCASE_REPO}/actions/workflows/deploy.yml/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': 'judgekit',
      },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 204) {
      logger.info(`showcase deploy started (${why})`);
      return { ...out, dispatched: true };
    }
    const error = `GitHub answered HTTP ${r.status}`;
    logger.warn(`showcase deploy not started (${why}): ${error}`);
    return { ...out, dispatched: false, error };
  } catch (err) {
    logger.warn(`showcase deploy not started (${why}): ${String(err)}`);
    return { ...out, dispatched: false, error: 'Could not reach GitHub.' };
  }
}

// ---------------------------------------------------------------- runner endpoints

const RUNNER = { region: REGION, secrets: [SNAPSHOT_SECRET, SHOWCASE_DEPLOY_TOKEN], invoker: 'public' as const };

export const monitorQueue = onRequest(RUNNER, async (req, res) => {
  if (req.method !== 'GET') return void res.status(405).json({ error: 'method not allowed' });
  if (!hasBearer(req, SNAPSHOT_SECRET.value())) return void res.status(401).json({ error: 'unauthorised' });
  const subs = await getFirestore().collection('submissions').select('outcome', 'withdrawn', 'delivery', 'app_url', 'production_url', 'repo_url').get();
  const items = subs.docs
    .filter((d) => isMonitored(d.data()) && webUrl(d.data()))
    .map((d) => ({ id: d.id, appUrl: webUrl(d.data())!, repoUrl: d.get('repo_url') ? String(d.get('repo_url')) : null }))
    .sort((a, b) => a.id.localeCompare(b.id));
  logger.info(`monitorQueue: ${items.length} app(s)`);
  res.json({ items });
});

export const ingestMonitor = onRequest({ ...RUNNER, timeoutSeconds: 60 }, async (req, res) => {
  if (req.method !== 'POST') return void res.status(405).json({ error: 'method not allowed' });
  if (!hasBearer(req, SNAPSHOT_SECRET.value())) return void res.status(401).json({ error: 'unauthorised' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = String(body.id ?? '');
  const runId = String(body.runId ?? '');
  const attempt = body.attempt === 2 ? 2 : 1;
  if (!ID_RE.test(id) || !RUN_RE.test(runId)) return void res.status(400).json({ error: 'bad id or runId' });

  const fingerprint = cleanFingerprint(body.fingerprint);
  const check: Check = deepClean({
    runId,
    attempt,
    at: new Date().toISOString(),
    online: body.online === true && !!fingerprint,
    httpStatus: Number.isInteger(body.httpStatus) ? (body.httpStatus as number) : undefined,
    error: str(body.error, 300),
    fingerprint,
    unstable: attempt === 2 ? cleanKeys(body.unstable) : undefined,
    headSha: cleanSha(body.headSha),
  });

  const db = getFirestore();
  const subRef = db.doc(`submissions/${id}`);
  const monRef = db.doc(`monitor/${id}`);
  let outcome: ReturnType<typeof applyCheck> | null = null;
  let pulled = false;
  try {
    await db.runTransaction(async (tx) => {
      const [sub, mon, cfg] = await Promise.all([tx.get(subRef), tx.get(monRef), tx.get(db.doc('config/freeze'))]);
      if (!sub.exists) throw Object.assign(new Error('no such submission'), { code: 404 });
      pulled = !!sub.get('pulled');
      const stored = (sub.get('freeze') ?? {}) as Freeze;
      outcome = applyCheck({ ...stored, last: mon.get('last') }, check, freezeActive(cfg.data() as FreezeConfig), Date.now());
      const { last, ...decisions } = outcome.freeze;
      tx.set(monRef, deepClean({ id, ...check, last }));
      tx.set(monRef.collection('checks').doc(`${runId}-${attempt}`), deepClean({ ...check, last }));
      // Write the submission only when a decision changed: each write fires the intake trigger.
      if (json(decisions) !== json(stored)) tx.update(subRef, { freeze: deepClean(decisions) });
      for (const e of outcome.events) tx.create(subRef.collection('freezeLog').doc(), { ...e, by: 'monitor', at: check.at, runId });
    });
  } catch (err) {
    if ((err as { code?: number }).code === 404) return void res.status(404).json({ error: 'no such submission' });
    logger.error('ingestMonitor failed', { id, runId, err: String(err) });
    return void res.status(500).json({ error: 'internal' });
  }
  const o = outcome!;
  logger.info(`monitor ${id}: ${check.online ? 'online' : 'offline'}, deployed ${o.freeze.last?.deployed}, repo ${o.freeze.last?.repo}${o.hiddenNow ? ', HIDDEN' : ''}`);
  if (o.hiddenNow && !pulled) await dispatchDeploy(`${id} hidden by the monitor`);
  res.json({ ok: true, recheck: o.recheck, hidden: o.hiddenNow });
});

// ---------------------------------------------------------------- status feed

/**
 * The showcase's status.json: for each accepted app, whether it loaded at
 * the last check and whether it is listed. Nothing else: no reasons, no
 * fingerprints. Matches app-showcase/schema/status.schema.json.
 */
export const showcaseStatus = onRequest({ region: REGION, secrets: [SHOWCASE_SECRET], invoker: 'public' }, async (req, res) => {
  if (req.method !== 'GET') return void res.status(405).json({ error: 'method not allowed' });
  if (!hasBearer(req, SHOWCASE_SECRET.value())) return void res.status(401).json({ error: 'unauthorised' });
  const db = getFirestore();
  const [subs, mons] = await Promise.all([
    db.collection('submissions').select('outcome', 'withdrawn', 'delivery', 'pulled', 'freeze.hidden').get(),
    db.collection('monitor').select('online', 'at').get(),
  ]);
  const mon = new Map(mons.docs.map((d) => [d.id, d.data() as { online?: boolean; at?: string }]));
  const apps: Record<string, { online: boolean | null; listed: boolean }> = {};
  let latest: string | null = null;
  for (const d of subs.docs.sort((a, b) => a.id.localeCompare(b.id))) {
    const s = d.data();
    if (!isShowcaseApp(s)) continue;
    const m = mon.get(d.id);
    if (m?.at && (!latest || m.at > latest)) latest = m.at;
    // Store-only apps are not checked: online is null (status.schema.json allows it).
    apps[d.id] = { online: isMonitored(s) ? m?.online !== false : null, listed: isListed(s) };
  }
  res.set('cache-control', 'no-store').json({ generatedAt: latest, apps });
});

// ---------------------------------------------------------------- chair actions

const CHAIR = { region: REGION, secrets: [SHOWCASE_DEPLOY_TOKEN] };

function idOf(data: unknown) {
  const id = String((data as { id?: unknown })?.id ?? '');
  if (!ID_RE.test(id)) throw new HttpsError('invalid-argument', 'Bad entry ID');
  return id;
}
const noteOf = (data: unknown, required = false) => {
  const note = (str((data as { note?: unknown })?.note, 1000) ?? '').trim();
  if (required && !note) throw new HttpsError('invalid-argument', 'Say why: the note is required');
  return note;
};

/** Run a change to one accepted entry's freeze state in a transaction, with a log line. */
async function change(
  id: string,
  chair: string,
  event: string,
  note: string,
  fn: (
    sub: FirebaseFirestore.DocumentData,
    freeze: Freeze,
    tx: FirebaseFirestore.Transaction,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>,
) {
  const db = getFirestore();
  const ref = db.doc(`submissions/${id}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const sub = snap.data();
    if (!sub) throw new HttpsError('not-found', 'No such entry');
    if (!isShowcaseApp(sub)) throw new HttpsError('failed-precondition', 'Only accepted entries are on the showcase');
    const wasListed = isListed(sub);
    const update = await fn(sub, (sub.freeze ?? {}) as Freeze, tx);
    tx.update(ref, deepClean(update));
    tx.create(ref.collection('freezeLog').doc(), { event, note, by: chair, at: new Date().toISOString() });
    const after = { pulled: 'pulled' in update ? update.pulled : sub.pulled, freeze: 'freeze' in update ? update.freeze : sub.freeze } as Parameters<typeof isListed>[0];
    return { wasListed, listed: isListed(after) };
  });
}

async function withDeploy(id: string, r: { wasListed: boolean; listed: boolean }) {
  if (r.wasListed === r.listed) return { ok: true, listed: r.listed, deploy: null };
  return { ok: true, listed: r.listed, deploy: await dispatchDeploy(`${id} ${r.listed ? 'listed' : 'taken down'}`) };
}

export const startFreeze = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const endsAt = str((req.data as { endsAt?: unknown })?.endsAt, 40) ?? null;
  if (endsAt && !(Date.parse(endsAt) > Date.now())) throw new HttpsError('invalid-argument', 'The end must be a date in the future');
  const db = getFirestore();
  const at = new Date().toISOString();
  const subs = await db.collection('submissions').select('outcome', 'withdrawn', 'delivery', 'freeze').get();
  const batch = db.batch();
  let waiting = 0;
  for (const d of subs.docs) {
    if (!isMonitored(d.data()) || d.get('freeze.baseline')) continue;
    batch.update(d.ref, { 'freeze.awaitingBaseline': true });
    batch.create(d.ref.collection('freezeLog').doc(), { event: 'freeze-started', note: 'Freeze started: the next check records the approved version.', by: chair, at });
    waiting++;
  }
  batch.set(db.doc('config/freeze'), { active: true, startedAt: at, startedBy: chair, endsAt, endedAt: FieldValue.delete(), endedBy: FieldValue.delete() }, { merge: true });
  await batch.commit();
  logger.info(`freeze started by ${chair}: ${waiting} app(s) waiting for a baseline`);
  return { ok: true, waiting };
});

export const endFreeze = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  await getFirestore().doc('config/freeze').set({ active: false, endedAt: new Date().toISOString(), endedBy: chair }, { merge: true });
  logger.info(`freeze ended by ${chair}`);
  return { ok: true };
});

/** Open a fix window on one app: used by a chair directly, and when granting a team's request (results.ts). */
export async function openWindow(id: string, chair: string, hours: number, note: string) {
  const now = Date.now();
  const until = new Date(now + hours * 3600_000).toISOString();
  await change(id, chair, 'window-opened', `Fix window until ${until}: ${note}`, (sub, f) => {
    if (!isMonitored(sub)) throw new HttpsError('failed-precondition', 'Store-only apps are not monitored, so they have no fix window');
    if (!f.baseline) throw new HttpsError('failed-precondition', 'This app has no approved version yet: approve its current version instead');
    return { freeze: { ...f, window: { until, by: chair, openedAt: new Date(now).toISOString(), note } } };
  });
  return until;
}

export const openFixWindow = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const until = await openWindow(id, chair, windowHours((req.data as { hours?: unknown })?.hours), noteOf(req.data, true));
  return { ok: true, until };
});

export const closeFixWindow = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  await change(id, chair, 'window-closed', noteOf(req.data) || 'Fix window closed.', (_s, f) => ({ freeze: { ...f, window: null } }));
  return { ok: true };
});

/**
 * Approve what the monitor saw last as the new approved version: its
 * fingerprint becomes the baseline, its commit is re-pinned (and queued for
 * archiving, so scans and the AI pass can run on it), and a hidden app is
 * listed again. A pulled app stays pulled.
 */
export const approveVersion = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const note = noteOf(req.data, true);
  const db = getFirestore();
  let repinned: string | null = null;
  const r = await change(id, chair, 'approved', note, async (sub, f, tx) => {
    const check = (await tx.get(db.doc(`monitor/${id}`))).data() as Check | undefined;
    if (!check?.fingerprint) throw new HttpsError('failed-precondition', 'No successful check to approve yet: run the monitor workflow, then try again');
    const at = new Date().toISOString();
    const update: Record<string, unknown> = {
      freeze: {
        ...f,
        baseline: {
          fingerprint: check.fingerprint,
          // A first-attempt check has no second load: keep what was known to change on every load.
          unstable: check.unstable ?? f.baseline?.unstable ?? [],
          sha: check.headSha ?? f.baseline?.sha ?? null,
          runId: check.runId,
          approvedBy: chair,
          approvedAt: at,
          note,
        },
        awaitingBaseline: false,
        window: null,
        pending: null,
        hidden: null,
      },
    };
    if (check.headSha && check.headSha !== sub.pinnedSha) {
      repinned = check.headSha;
      Object.assign(update, { pinnedSha: check.headSha, pinnedAt: at, pinnedRunId: `approved-${check.runId}`, repin: { sha: check.headSha, at } });
    }
    return update;
  });
  if (repinned) logger.info(`approveVersion ${id}: re-pinned`);
  return { ...(await withDeploy(id, r)), repinned };
});

export const putBack = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const note = noteOf(req.data, true);
  const mon = (await getFirestore().doc(`monitor/${id}`).get()).data();
  if (mon?.last?.deployed === 'changed') {
    throw new HttpsError('failed-precondition', 'The app still differs from its approved version, so the next check would hide it again. Approve this version, or ask the team to go back to the approved one.');
  }
  const r = await change(id, chair, 'put-back', note, (_s, f) => {
    if (!f.hidden) throw new HttpsError('failed-precondition', 'The monitor has not hidden this app');
    return { freeze: { ...f, hidden: null, pending: null } };
  });
  return withDeploy(id, r);
});

export const setMonitorMode = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const mode = (req.data as { mode?: unknown })?.mode === 'repo' ? 'repo' : 'full';
  const note = noteOf(req.data, true);
  await change(id, chair, 'mode', `${mode === 'repo' ? 'Repository-only monitoring' : 'Full monitoring'}: ${note}`, (_s, f) => ({ freeze: { ...f, mode } }));
  return { ok: true, mode };
});

export const pullApp = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const note = noteOf(req.data, true);
  const r = await change(id, chair, 'pulled', note, (sub) => {
    if (sub.pulled) throw new HttpsError('failed-precondition', 'Already taken down');
    return { pulled: { by: chair, at: new Date().toISOString(), note } };
  });
  return withDeploy(id, r);
});

export const restoreApp = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const note = noteOf(req.data, true);
  const r = await change(id, chair, 'restored', note, (sub) => {
    if (!sub.pulled) throw new HttpsError('failed-precondition', 'Not taken down');
    return { pulled: null };
  });
  return withDeploy(id, r);
});
