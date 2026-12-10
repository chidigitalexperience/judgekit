// The team page (/r/<token>): each decided entry's lead gets one link, with
// no sign-in, for the result and (if accepted) everything needed before the
// app goes on the showcase. Rules in resultsLogic.ts.
//
// Team endpoints, reached at judge.chidigitalexperience.org/api/* (Hosting
// rewrites; no Google domain in the page). Every call carries the token.
//   openResult    { token }                         the page; changes only lastOpenedAt
//   saveDetails   { token, section, values }        public sections -> changes; internal -> details
//   uploadImage   { token, kind, data (base64) }    -> { file } to use in saveDetails('images')
//   markItem      { token, itemId, note?, link? }   a checklist item is done
//   requestWindow { token, reason, hours }          ask for a fix window during the freeze
//   teamFile      GET /team-files/{id}/{kind}/{sha}.{ext}   uploaded images
//
// Chair callables: createResultLinks, reviewChange, answerWindow. Chairs
// publish pages, edit settings and checklist items, and confirm or return
// items directly in Firestore (rules allow it).
//
// Data written:
//   results/{id}                 tokenHash, published, original, details, lastOpenedAt
//   results/{id}/changes/{field} the latest proposal per public field
//   results/{id}/items/{itemId}  checklist (chairs write the text; teams mark done)
//   results/{id}/requests/{auto} update-window requests
//   resultLinks/{id}             the link itself, chairs only
//   Storage team/{id}/{kind}/{sha16}.{ext}

import { REGION } from './options.js';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/https';
import { createHash } from 'node:crypto';
import { imageSize } from 'image-size';
import { DEFAULT_SITE, newToken, tokenHash } from './assignment.js';
import { assertChair, saveIcon } from './intake.js';
import { limit } from './limit.js';
import { isMonitored } from './freezeLogic.js';
import { freezeActive, openWindow } from './showcase.js';
import {
  FILE_RE,
  Invalid,
  MAX_IMAGE_BYTES,
  MAX_PENDING_REQUESTS,
  PUBLIC_FIELDS,
  SECTIONS,
  approvedValue,
  canMarkDone,
  checkImage,
  cleanInternal,
  cleanPublic,
  isAccepted,
  isPublicSection,
  originalOf,
  planChanges,
  requestHours,
  resultView,
  visible,
  type Change,
  type ImageKind,
  type Item,
  type PublicField,
  type ResultsConfig,
  type ReviewDoc,
  type Section,
  type WindowRequest,
} from './resultsLogic.js';

const TOKEN_RE = /^[\w-]{22}$/;
const ID_RE = /^DX-\d{3,}$/;
const TEAM = { region: REGION, cors: true, maxInstances: 20 };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Turn a validation error into a message for the team. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Invalid) throw new HttpsError('invalid-argument', err.message);
    throw err;
  }
}

async function byToken(req: CallableRequest, max = 30) {
  limit(req, max);
  const token = String((req.data as { token?: unknown })?.token ?? '');
  if (!TOKEN_RE.test(token)) throw new HttpsError('not-found', 'Check that you opened the whole link from your email: some mail apps break long links.');
  const found = await getFirestore().collection('results').where('tokenHash', '==', tokenHash(token)).limit(1).get();
  if (found.empty) throw new HttpsError('not-found', 'This link is no longer active. Reply to the email it came in and the chairs will send a new one.');
  return found.docs[0];
}

async function load(id: string) {
  const db = getFirestore();
  const ref = db.doc(`results/${id}`);
  const [sub, result, reviews, items, changes, requests, cfg, freeze] = await Promise.all([
    db.doc(`submissions/${id}`).get(),
    ref.get(),
    db.collection('reviews').where('submissionId', '==', id).get(),
    ref.collection('items').get(),
    ref.collection('changes').get(),
    ref.collection('requests').get(),
    db.doc('config/results').get(),
    db.doc('config/freeze').get(),
  ]);
  const s = sub.data() ?? {};
  const r = result.data() ?? {};
  const config = (cfg.data() ?? {}) as ResultsConfig;
  return {
    ref,
    sub: s,
    result: r,
    config,
    frozen: freezeActive(freeze.data()),
    input: {
      sub: s,
      result: r,
      reviews: reviews.docs.map((d) => ({ ...(d.data() as ReviewDoc), taskId: d.id })),
      items: items.docs.map((d) => ({ ...(d.data() as Item), id: d.id })),
      changes: Object.fromEntries(changes.docs.map((d) => [d.id, d.data() as Change])),
      requests: requests.docs.map((d) => ({ ...(d.data() as WindowRequest), id: d.id })),
      config,
      freezeActive: freezeActive(freeze.data()),
    },
  };
}

/** Load for a team call: the page must be released and, for any change, the entry accepted. */
async function forTeam(req: CallableRequest, opts: { accepted?: boolean; max?: number } = {}) {
  const doc = await byToken(req, opts.max);
  const l = await load(doc.id);
  if (!visible(l.config, l.result, l.sub)) throw new HttpsError('failed-precondition', 'Your results are not ready yet. The chairs will email you when they are.');
  if (opts.accepted && !isAccepted(l.sub)) throw new HttpsError('failed-precondition', 'Only accepted entries can do this.');
  return { id: doc.id, ...l };
}

// ---------------------------------------------------------------- team endpoints

export const openResult = onCall(TEAM, async (req) => {
  const doc = await byToken(req);
  // The only write on opening a link (link scanners may trigger it too).
  await doc.ref.update({ lastOpenedAt: FieldValue.serverTimestamp() });
  const l = await load(doc.id);
  if (!visible(l.config, l.result, l.sub)) throw new HttpsError('failed-precondition', 'Your results are not ready yet. The chairs will email you when they are.');
  return { id: doc.id, ...resultView(l.input) };
});

export const saveDetails = onCall(TEAM, (req) =>
  guard(async () => {
    const t = await forTeam(req, { accepted: true });
    const data = (req.data ?? {}) as { section?: unknown; values?: unknown };
    const section = String(data.section) as Section;
    if (!SECTIONS.includes(section)) throw new HttpsError('invalid-argument', 'Unknown section.');
    const values = (data.values && typeof data.values === 'object' ? data.values : {}) as Record<string, unknown>;
    const db = getFirestore();
    const now = new Date().toISOString();

    if (isPublicSection(section)) {
      if (t.frozen) throw new HttpsError('failed-precondition', 'The showcase is frozen for CHI, so its details cannot change now. To fix a bug in your app, request an update window below.');
      const clean = cleanPublic(section, values);
      if (section === 'images') await assertFiles(t.id, clean);
      const { propose, withdraw } = planChanges(t.sub, clean, t.input.changes);
      const batch = db.batch();
      for (const p of propose) batch.set(t.ref.collection('changes').doc(p.field), { field: p.field, value: p.value, status: 'pending', at: now, chairNote: null, by: null, decidedAt: null });
      for (const f of withdraw) batch.delete(t.ref.collection('changes').doc(f));
      if (section === 'team') batch.update(t.ref, { 'details.teamSaved': now });
      await batch.commit();
      logger.info(`saveDetails ${t.id}/${section}: ${propose.length} proposed, ${withdraw.length} withdrawn`);
    } else {
      const clean = cleanInternal(section, values, { questions: t.config.privacyQuestions ?? [], consentVersion: t.config.consentVersion ?? 1, now });
      await t.ref.update({ [`details.${section}`]: clean, [`details.${section}SavedAt`]: now });
      logger.info(`saveDetails ${t.id}/${section}`);
    }
    return { id: t.id, ...resultView((await load(t.id)).input) };
  }),
);

/** Every file named in an images save must be one this team uploaded. */
async function assertFiles(id: string, v: Partial<Record<PublicField, unknown>>) {
  const files = [v.icon_file, v.poster_file, ...((v.screenshots as { file: string }[]) ?? []).map((s) => s.file)].filter((f): f is string => typeof f === 'string');
  const bucket = getStorage().bucket();
  for (const f of files) {
    const [exists] = await bucket.file(`team/${id}/${f}`).exists();
    if (!exists) throw new HttpsError('invalid-argument', 'An image is missing: upload it again.');
  }
}

const KINDS: ImageKind[] = ['icon', 'screenshot', 'poster'];
const MAX_FILES = 40;

export const uploadImage = onCall({ ...TEAM, memory: '512MiB' }, (req) =>
  guard(async () => {
    const t = await forTeam(req, { accepted: true, max: 20 });
    if (t.frozen) throw new HttpsError('failed-precondition', 'The showcase is frozen for CHI, so images cannot change now.');
    const data = (req.data ?? {}) as { kind?: unknown; data?: unknown };
    const kind = String(data.kind) as ImageKind;
    if (!KINDS.includes(kind)) throw new HttpsError('invalid-argument', 'Unknown image kind.');
    const b64 = typeof data.data === 'string' ? data.data : '';
    if (b64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) throw new HttpsError('invalid-argument', 'Images can be at most 5 MB.');
    const body = Buffer.from(b64, 'base64');
    let dims: ReturnType<typeof imageSize>;
    try {
      dims = imageSize(new Uint8Array(body));
    } catch {
      throw new HttpsError('invalid-argument', 'That file is not an image we can read. Upload a PNG or JPEG.');
    }
    const { ext, contentType } = checkImage(kind, dims, body.length);
    const bucket = getStorage().bucket();
    const [existing] = await bucket.getFiles({ prefix: `team/${t.id}/`, maxResults: MAX_FILES + 1 });
    if (existing.length >= MAX_FILES) throw new HttpsError('resource-exhausted', 'Too many uploads for this entry. Ask the chairs to clear old ones.');
    const sha = createHash('sha256').update(body).digest('hex').slice(0, 16);
    const file = `${kind}/${sha}.${ext}`;
    await bucket.file(`team/${t.id}/${file}`).save(body, { contentType, resumable: false });
    logger.info(`uploadImage ${t.id}: ${kind}`);
    return { file, width: dims.width, height: dims.height };
  }),
);

export const markItem = onCall(TEAM, (req) =>
  guard(async () => {
    const t = await forTeam(req, { accepted: true });
    const d = (req.data ?? {}) as { itemId?: unknown; note?: unknown; link?: unknown };
    const itemId = String(d.itemId ?? '');
    if (!/^[\w-]{1,64}$/.test(itemId)) throw new HttpsError('invalid-argument', 'Unknown item.');
    const note = str(d.note, 2000);
    const linkRaw = str(d.link, 500);
    let link: string | null = null;
    if (linkRaw) {
      try {
        const u = new URL(linkRaw);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
        link = u.href;
      } catch {
        throw new HttpsError('invalid-argument', 'The link must start with https://');
      }
    }
    const db = getFirestore();
    const ref = t.ref.collection('items').doc(itemId);
    await db.runTransaction(async (tx) => {
      const item = await tx.get(ref);
      if (!item.exists) throw new HttpsError('not-found', 'Unknown item.');
      if (!canMarkDone(item.get('status'))) throw new HttpsError('failed-precondition', 'This item is already marked done.');
      tx.update(ref, { status: 'done', teamNote: note || null, teamLink: link, teamAt: new Date().toISOString() });
    });
    return { id: t.id, ...resultView((await load(t.id)).input) };
  }),
);

export const requestWindow = onCall(TEAM, (req) =>
  guard(async () => {
    const t = await forTeam(req, { accepted: true });
    if (!isMonitored(t.sub)) throw new HttpsError('failed-precondition', 'Store-only apps are not monitored, so no update window is needed. Tell the chairs before releasing any significant change.');
    if (!t.frozen) throw new HttpsError('failed-precondition', 'The freeze has not started: you can update your app without a window until then.');
    const d = (req.data ?? {}) as { reason?: unknown; hours?: unknown };
    const reason = str(d.reason, 2000);
    if (!reason) throw new HttpsError('invalid-argument', 'Say what you need to fix.');
    const hours = requestHours(d.hours);
    if (t.input.requests.filter((r) => r.status === 'pending').length >= MAX_PENDING_REQUESTS) throw new HttpsError('resource-exhausted', 'You already have requests waiting for the chairs.');
    await t.ref.collection('requests').add({ reason, hours, at: new Date().toISOString(), status: 'pending', chairNote: null, by: null, until: null });
    logger.info(`requestWindow ${t.id}`);
    return { id: t.id, ...resultView((await load(t.id)).input) };
  }),
);

/** Uploaded images, for the team page and the chairs' review. Content-addressed, so cacheable. */
export const teamFile = onRequest({ region: REGION, maxInstances: 10, memory: '256MiB' }, async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.status(405).end();
  const parts = req.path.split('/').filter(Boolean);
  const [id, kind, name] = parts.slice(-3);
  const file = `${kind}/${name}`;
  if (!ID_RE.test(id ?? '') || !FILE_RE.test(file)) return void res.status(404).end();
  const f = getStorage().bucket().file(`team/${id}/${file}`);
  const [exists] = await f.exists();
  if (!exists) return void res.set('Cache-Control', 'no-store').status(404).end();
  const [body] = await f.download();
  res.set({
    'Content-Type': name.endsWith('.png') ? 'image/png' : 'image/jpeg',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  });
  res.status(200).send(req.method === 'HEAD' ? undefined : body);
});

// ---------------------------------------------------------------- chairs

const CHAIR = { region: REGION, timeoutSeconds: 120 };
const idOf = (data: unknown) => {
  const id = String((data as { id?: unknown })?.id ?? '');
  if (!ID_RE.test(id)) throw new HttpsError('invalid-argument', 'Bad entry ID');
  return id;
};

/** A link for every decided entry that has none yet. Existing links are kept. */
export const createResultLinks = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const db = getFirestore();
  const site = String((await db.doc('config/judging').get()).get('siteUrl') || DEFAULT_SITE).replace(/\/$/, '');
  const [subs, results] = await Promise.all([db.collection('submissions').get(), db.collection('results').select('tokenHash').get()]);
  const has = new Set(results.docs.filter((d) => d.get('tokenHash')).map((d) => d.id));
  const batch = db.batch();
  let created = 0;
  for (const s of subs.docs) {
    const o = s.get('outcome');
    if ((o !== 'accept' && o !== 'decline') || s.get('withdrawn') || has.has(s.id)) continue;
    const token = newToken();
    batch.set(db.doc(`results/${s.id}`), { tokenHash: tokenHash(token), published: false, original: originalOf(s.data()), createdAt: FieldValue.serverTimestamp(), createdBy: chair, lastOpenedAt: null }, { merge: true });
    batch.set(db.doc(`resultLinks/${s.id}`), { token, url: `${site}/r/${token}`, createdAt: FieldValue.serverTimestamp() });
    created++;
  }
  await batch.commit();
  logger.info(`createResultLinks by ${chair}: ${created}`);
  return { created };
});

/** Fields whose approval changes what the monitor fingerprints. */
const MONITORED_FIELDS: PublicField[] = ['delivery', 'production_url', 'icon_file'];

/** Approve a team's proposed change (written to submissions/{id}), or send it back with a reason. */
export const reviewChange = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const d = (req.data ?? {}) as { field?: unknown; approve?: unknown; note?: unknown };
  const field = String(d.field) as PublicField;
  if (!PUBLIC_FIELDS.includes(field)) throw new HttpsError('invalid-argument', 'Unknown field');
  const note = str(d.note, 1000);
  const approve = d.approve === true;
  if (!approve && !note) throw new HttpsError('invalid-argument', 'Say why: the team sees this note');
  const db = getFirestore();
  const ref = db.doc(`results/${id}/changes/${field}`);
  const pre = await ref.get();
  if (pre.get('status') !== 'pending') throw new HttpsError('failed-precondition', 'Nothing waiting for review');
  const value = pre.get('value');

  // The icon: copy the upload to where judges' and the showcase's copy lives, before the transaction.
  let iconCopy: { sha: string; type: string } | null = null;
  if (approve && field === 'icon_file' && value) {
    const [body] = await getStorage().bucket().file(`team/${id}/${value}`).download();
    iconCopy = await saveIcon(id, body, 'image/png');
  }

  const subRef = db.doc(`submissions/${id}`);
  let monitored = false;
  await db.runTransaction(async (tx) => {
    const [c, sub] = await Promise.all([tx.get(ref), tx.get(subRef)]);
    if (c.get('status') !== 'pending' || JSON.stringify(c.get('value')) !== JSON.stringify(value)) throw new HttpsError('aborted', 'The team changed this while you were looking: check it again');
    const s = sub.data() ?? {};
    if (!approve) {
      tx.update(ref, { status: 'returned', chairNote: note, by: chair, decidedAt: new Date().toISOString() });
      return;
    }
    const update: Record<string, unknown> = { [field]: value ?? null };
    if (field === 'icon_file' && iconCopy) update.icon_copy = iconCopy;
    if (field === 'repo_url' && value && value !== approvedValue(s, 'repo_url')) {
      // A new repository: the next snapshot run pins its HEAD; scans and the AI pass then run on it.
      update.previousPins = FieldValue.arrayUnion({ repo_url: s.repo_url ?? null, pinnedSha: s.pinnedSha ?? null, at: new Date().toISOString() });
      update.pinnedSha = FieldValue.delete();
      update.snapshot = FieldValue.delete();
      update.repin = FieldValue.delete();
    }
    tx.update(subRef, update);
    tx.update(ref, { status: 'approved', chairNote: note || null, by: chair, decidedAt: new Date().toISOString() });
    monitored = MONITORED_FIELDS.includes(field) && isMonitored({ ...s, ...(field === 'delivery' ? { delivery: value } : {}) }) && !!s.freeze?.baseline;
  });
  logger.info(`reviewChange ${id}/${field}: ${approve ? 'approved' : 'returned'} by ${chair}`);
  // During the freeze the monitor compares against the approved version: a new address or icon needs a new one.
  return { ok: true, needsVersionApproval: approve && monitored };
});

/** Grant a team's update-window request (opens a fix window) or decline it. */
export const answerWindow = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const d = (req.data ?? {}) as { requestId?: unknown; grant?: unknown; hours?: unknown; note?: unknown };
  const requestId = String(d.requestId ?? '');
  if (!/^[\w-]{1,64}$/.test(requestId)) throw new HttpsError('invalid-argument', 'Unknown request');
  const ref = getFirestore().doc(`results/${id}/requests/${requestId}`);
  const r = (await ref.get()).data() as WindowRequest | undefined;
  if (!r || r.status !== 'pending') throw new HttpsError('failed-precondition', 'This request has already been answered');
  const note = str(d.note, 1000);
  if (d.grant === true) {
    const hours = d.hours === undefined ? r.hours : Number(d.hours);
    if (!(hours >= 0.25 && hours <= 24)) throw new HttpsError('invalid-argument', 'Between 15 minutes and 24 hours');
    const until = await openWindow(id, chair, hours, note || `Team request: ${r.reason}`);
    await ref.update({ status: 'granted', chairNote: note || null, by: chair, until, decidedAt: new Date().toISOString() });
    return { ok: true, until };
  }
  if (!note) throw new HttpsError('invalid-argument', 'Say why: the team sees this note');
  await ref.update({ status: 'declined', chairNote: note, by: chair, decidedAt: new Date().toISOString() });
  return { ok: true };
});

/** What the team sees, for the chairs' preview: no release check, and lastOpenedAt is left alone. */
export const previewResult = onCall(CHAIR, async (req) => {
  await assertChair(req);
  const id = idOf(req.data);
  const l = await load(id);
  if (!l.result.tokenHash) throw new HttpsError('failed-precondition', 'Create the link first');
  return { id, ...resultView(l.input), visible: visible(l.config, l.result, l.sub) };
});

/**
 * Re-check an accepted entry on the team's latest commit. Keeps a copy of
 * the prototype's audit the first time (for "new since the prototype"),
 * unpins the submission so the next snapshot run pins the repository's
 * current HEAD, and asks for the scan, AI pass and live check again. Scan
 * and AI jobs wait in their queues until the new pin exists.
 */
export const recheckEntry = onCall(CHAIR, async (req) => {
  const chair = await assertChair(req);
  const id = idOf(req.data);
  const db = getFirestore();
  const subRef = db.doc(`submissions/${id}`);
  const resRef = db.doc(`results/${id}`);
  const auditRef = db.doc(`audits/${id}`);
  const at = new Date().toISOString();
  const fromSha = await db.runTransaction(async (tx) => {
    const [sub, res, audit] = await Promise.all([tx.get(subRef), tx.get(resRef), tx.get(auditRef)]);
    const s = sub.data();
    if (!s) throw new HttpsError('not-found', 'No such entry');
    if (!isAccepted(s)) throw new HttpsError('failed-precondition', 'Only accepted entries are re-checked');
    if (!res.exists) throw new HttpsError('failed-precondition', 'Create the link first');
    if (!s.pinnedSha) throw new HttpsError('failed-precondition', 'Already waiting for the snapshot to pin the latest commit');
    const a = audit.data() ?? {};
    const r = res.data() ?? {};
    const update: Record<string, unknown> = { 'recheck.at': at, 'recheck.by': chair, 'recheck.fromSha': s.pinnedSha, 'recheck.count': FieldValue.increment(1) };
    // The prototype's audit, kept once: later re-checks compare against it too.
    if (!r.recheck?.prototype)
      update['recheck.prototype'] = {
        sha: s.pinnedSha,
        at,
        scan: a.scan ? { checks: a.scan.checks ?? null, sha: a.scan.sha ?? null, ranAt: a.scan.ranAt ?? null } : null,
        ai: a.ai ? { report: a.ai.report ?? null, sha: a.ai.sha ?? null, ranAt: a.ai.ranAt ?? null } : null,
        live: a.live ? { summary: a.live.summary ?? null, ranAt: a.live.ranAt ?? null } : null,
        checks: s.checks ?? null,
        video_copy: s.video_copy ?? null,
        hurdles: s.hurdles ?? null,
      };
    tx.update(resRef, update);
    tx.update(subRef, {
      previousPins: FieldValue.arrayUnion({ repo_url: s.repo_url ?? null, pinnedSha: s.pinnedSha, at, why: 'recheck' }),
      pinnedSha: FieldValue.delete(),
      snapshot: FieldValue.delete(),
      repin: FieldValue.delete(),
    });
    const wanted = (k: string) => ({ ...(a[k] ?? {}), wanted: true, requestedBy: chair, requestedAt: at });
    tx.set(auditRef, { scan: wanted('scan'), ai: wanted('ai'), live: wanted('live') }, { merge: true });
    return s.pinnedSha as string;
  });
  logger.info(`recheckEntry ${id} by ${chair}: unpinned ${fromSha}`);
  return { ok: true, fromSha, at };
});
