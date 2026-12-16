// Audit endpoints. Three jobs per submission, each with the usual statuses
// (running, passed, failed, errored) and run history:
//
//   scan  GitHub Actions: gitleaks, OSV-Scanner, Semgrep, licence detection
//         on the pinned archive                       (secret: SNAPSHOT_SECRET)
//   live  GitHub Actions: Playwright on the live app  (secret: SNAPSHOT_SECRET)
//   ai    judgekit-audit on a chair's machine          (secret: AUDIT_SECRET)
//
//   GET  auditQueue?kind=scan|live|ai&mode=pending|all[&ids=DX-001,DX-002]
//   GET  auditArchive?id=DX-001           pinned source archive (scan, ai)
//   POST ingestAudit { action: 'start' | 'result', kind, id, runId, ... }
//   requestAudit (callable, chairs only)  puts jobs back in the queue
//
// Data written:
//   audits/{id}.<kind>                    latest run of each job
//   audits/{id}/runs/{kind}-{runId}       run history
//   packs/{id}.audit                      judge summary from the AI pass
//   Storage audits/{id}/{kind}-{runId}/*  full outputs (scanner JSON, screenshot, ...)
//
// The AI secret lives on chairs' machines, so it opens only the AI queue,
// the archive and AI results. The Actions secret opens scan and live.

import { REGION } from './options.js';
import { webUrl } from './freezeLogic.js';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, onRequest, type Request } from 'firebase-functions/https';
import { defineSecret } from 'firebase-functions/params';
import type { Response } from 'express';
import { readFileSync } from 'node:fs';
import { hasBearer } from './auth.js';
import { assertChair } from './intake.js';
import { SNAPSHOT_SECRET, archivePath } from './snapshot.js';
import {
  AUDIT_KINDS,
  aiFlags,
  cleanLiveSummary,
  deepClean,
  cleanScanSummary,
  judgeSummary,
  liveStatus,
  needsJob,
  scanChecks,
  trimStrings,
  validate,
  type AiReport,
  type AuditKind,
  type JobState,
  type SubCheck,
} from './auditLogic.js';

export const AUDIT_SECRET = defineSecret('AUDIT_SECRET');

const ID_RE = /^DX-\d{3,}$/;
const RUN_RE = /^[\w-]{1,100}$/;
const SCHEMA = JSON.parse(readFileSync(new URL('../schema.json', import.meta.url), 'utf8'));

/** Form answers the AI pass may see: public ones only, never contact or team details. */
export const AI_FORM_FIELDS = [
  'app_name', 'tagline', 'one_liner', 'description', 'audience', 'app_url', 'licence_declared',
  'third_party', 'personal_data', 'accessibility', 'ai_components', 'notes',
] as const;

/** Full outputs each job may upload, with their content types. */
const ARTIFACTS: Record<AuditKind, Record<string, string>> = {
  scan: { 'gitleaks.json': 'application/json', 'osv.json': 'application/json', 'semgrep.json': 'application/json', 'licence.json': 'application/json' },
  live: { 'screenshot.png': 'image/png', 'screenshot-mobile.png': 'image/png', 'requests.json': 'application/json', 'axe.json': 'application/json', 'lighthouse.json': 'application/json', 'headers.json': 'application/json' },
  ai: {},
};
const MAX_ARTIFACT_BYTES = 50 * 1024 ** 2;

const kindOf = (v: unknown): AuditKind | null => (AUDIT_KINDS.includes(v as AuditKind) ? (v as AuditKind) : null);
const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;


/** Which secret a caller presented; the AI secret only opens the AI job. */
function authorised(req: Request, kind: AuditKind | null): boolean {
  if (hasBearer(req, SNAPSHOT_SECRET.value())) return kind !== 'ai';
  if (hasBearer(req, AUDIT_SECRET.value())) return kind === 'ai' || kind === null;
  return false;
}

function deny(res: Response, why: string) {
  logger.warn(`audit endpoint: ${why}`);
  res.status(401).json({ error: 'unauthorised' });
}

class HttpError extends Error {
  constructor(public code: number, message: string) {
    super(message);
  }
}

const OPTS = { region: REGION, secrets: [SNAPSHOT_SECRET, AUDIT_SECRET], invoker: 'public' as const };

export const auditQueue = onRequest(OPTS, async (req, res) => {
  const kind = kindOf(req.query.kind);
  if (req.method !== 'GET') return void res.status(405).json({ error: 'method not allowed' });
  if (!kind) return void res.status(400).json({ error: 'kind must be scan, live or ai' });
  if (!authorised(req, kind)) return deny(res, `queue ${kind}: bad secret`);
  const mode = req.query.mode === 'all' ? 'all' : 'pending';
  const ids = typeof req.query.ids === 'string' && req.query.ids ? new Set(req.query.ids.split(',').filter((x) => ID_RE.test(x))) : null;

  const db = getFirestore();
  const [subs, audits] = await Promise.all([db.collection('submissions').get(), db.collection('audits').select(kind).get()]);
  const jobs = new Map(audits.docs.map((d) => [d.id, d.get(kind) as JobState | undefined]));

  const items = [];
  for (const d of subs.docs) {
    const s = d.data();
    if (s.withdrawn || (ids && !ids.has(d.id))) continue;
    const pinned = s.pinnedSha as string | undefined;
    // Live checks load the web app the showcase opens (the approved production URL once there is one); store-only apps have none.
    if (kind === 'live' ? !webUrl(s) : !pinned) continue;
    if (!needsJob(kind, jobs.get(d.id), pinned, ids ? 'all' : mode)) continue;
    if (kind === 'scan') items.push({ id: d.id, sha: pinned });
    if (kind === 'live') items.push({ id: d.id, appUrl: webUrl(s)! });
    if (kind === 'ai') {
      const audit = (await db.doc(`audits/${d.id}`).get()).data() ?? {};
      items.push({
        id: d.id,
        sha: pinned,
        form: Object.fromEntries(AI_FORM_FIELDS.map((k) => [k, s[k] ?? null])),
        scan: audit.scan?.summary ?? null,
        live: audit.live?.summary ?? null,
      });
    }
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  logger.info(`auditQueue ${kind}: ${items.length} of ${subs.size} (mode ${ids ? 'ids' : mode})`);
  res.json({ items });
});

/** Largest part of an archive sent in one response (the limit is 32 MiB). */
export const ARCHIVE_PART = 24 * 1024 * 1024;

export const auditArchive = onRequest({ ...OPTS, timeoutSeconds: 300 }, async (req, res) => {
  if (req.method !== 'GET') return void res.status(405).json({ error: 'method not allowed' });
  if (!authorised(req, null)) return deny(res, 'archive: bad secret');
  const id = String(req.query.id ?? '');
  if (!ID_RE.test(id)) return void res.status(400).json({ error: 'bad id' });
  const sha = (await getFirestore().doc(`submissions/${id}`).get()).get('pinnedSha');
  if (!sha) return void res.status(404).json({ error: 'not pinned' });
  const file = getStorage().bucket().file(archivePath(id, sha));
  const [meta] = await file.getMetadata().catch(() => [null]);
  if (!meta) return void res.status(404).json({ error: 'archive missing' });
  // A function response is capped at 32 MiB, so the archive is served in
  // parts: ?offset=N returns up to ARCHIVE_PART bytes from N, and
  // x-judgekit-size says how many bytes there are in all.
  const size = Number(meta.size);
  const offset = Number(req.query.offset ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || (offset > 0 && offset >= size)) return void res.status(416).json({ error: 'bad offset' });
  const end = Math.min(size, offset + ARCHIVE_PART); // exclusive
  res.set({
    'content-type': 'application/gzip',
    'content-length': String(end - offset),
    'x-judgekit-size': String(size),
    'x-judgekit-offset': String(offset),
    'x-judgekit-sha': sha,
    'x-judgekit-sha256': meta.metadata?.sha256 ?? '',
  });
  if (end === offset) return void res.end();
  await new Promise<void>((resolve) => {
    file
      .createReadStream({ start: offset, end: end - 1 })
      .on('error', (err) => {
        logger.error('archive stream failed', { id, err: String(err) });
        res.destroy();
        resolve();
      })
      .on('end', resolve)
      .pipe(res);
  });
});

export const ingestAudit = onRequest({ ...OPTS, timeoutSeconds: 120 }, async (req, res) => {
  if (req.method !== 'POST') return void res.status(405).json({ error: 'method not allowed' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const kind = kindOf(body.kind);
  if (!kind) return void res.status(400).json({ error: 'bad kind' });
  if (!authorised(req, kind)) return deny(res, `ingest ${kind}: bad secret`);
  const id = String(body.id ?? '');
  const runId = String(body.runId ?? '');
  if (!ID_RE.test(id) || !RUN_RE.test(runId)) return void res.status(400).json({ error: 'bad id or runId' });

  try {
    if (body.action === 'start') return void res.json(await start(kind, id, runId, body));
    if (body.action === 'result') return void res.json(await result(kind, id, runId, body));
    res.status(400).json({ error: 'unknown action' });
  } catch (err) {
    if (err instanceof HttpError) return void res.status(err.code).json({ error: err.message });
    logger.error('ingestAudit failed', { id, kind, runId, err: String(err) });
    res.status(500).json({ error: 'internal' });
  }
});

async function start(kind: AuditKind, id: string, runId: string, body: Record<string, unknown>) {
  const db = getFirestore();
  const sub = await db.doc(`submissions/${id}`).get();
  if (!sub.exists) throw new HttpError(404, 'no such submission');
  const sha = kind === 'live' ? undefined : (sub.get('pinnedSha') as string | undefined);
  if (kind !== 'live' && !sha) throw new HttpError(409, 'not pinned');
  if (sha && body.sha && body.sha !== sha) throw new HttpError(409, 'pinned commit changed');
  await db.doc(`audits/${id}`).set(
    { id, [kind]: clean({ status: 'running', runId, sha, startedAt: new Date().toISOString(), wanted: false }) },
    { mergeFields: ['id', kind] },
  );
  return { ok: true, sha: sha ?? null };
}

async function result(kind: AuditKind, id: string, runId: string, body: Record<string, unknown>) {
  const db = getFirestore();
  const auditRef = db.doc(`audits/${id}`);
  const sub = (await db.doc(`submissions/${id}`).get()).data();
  if (!sub) throw new HttpError(404, 'no such submission');
  const current = (await auditRef.get()).get(kind) as (JobState & { runId?: string }) | undefined;
  const sha = current?.runId === runId ? current.sha : str(body.sha, 64);

  const errored = body.status === 'errored';
  let record: Record<string, unknown> = {
    runId,
    sha,
    ranAt: new Date().toISOString(),
    attempts: typeof body.attempts === 'number' ? body.attempts : 1,
    trigger: str(body.trigger, 40),
    logUrl: str(body.logUrl, 300),
  };
  let pack: Record<string, unknown> | undefined;
  let livePack: Record<string, unknown> | undefined;

  if (errored) {
    record = { ...record, status: 'errored', error: str(body.error, 1000) ?? 'unknown error' };
  } else if (kind === 'scan') {
    const summary = cleanScanSummary(body.summary);
    const { status, checks } = scanChecks(summary, sub.licence_declared);
    // Say what each problem is, not just which scanner found it.
    const problems = (Object.values(checks) as SubCheck[]).filter((c) => c.status !== 'passed').map((c) => [c.detail, c.manual].filter(Boolean).join(' '));
    record = { ...record, status, summary, checks, detail: problems.length ? problems.join(' ') : 'No concerns.' };
  } else if (kind === 'live') {
    const summary = cleanLiveSummary(body.summary);
    record = { ...record, summary, ...liveStatus(summary) };
    pack = undefined;
    livePack = { thirdParty: summary.thirdParty, trackers: summary.trackers, at: new Date().toISOString() };
  } else {
    const report = trimStrings(body.report) as AiReport;
    const errors = validate(report, SCHEMA);
    if (errors.length) {
      record = { ...record, status: 'errored', error: `AI output did not match the schema: ${errors.slice(0, 5).join('; ')}` };
    } else {
      const flags = aiFlags(report);
      const usage = body.usage as Record<string, unknown> | undefined;
      record = {
        ...record,
        // Never a failure: anything flagged is a warning for a chair to read.
        status: Object.values(flags).some((n) => n > 0) ? 'warning' : 'passed',
        report,
        flags,
        usage: usage ? clean({ costUsd: Number(usage.costUsd) || undefined, turns: Number(usage.turns) || undefined, model: str(usage.model, 100) }) : undefined,
        detail: [
          flags.worthChecking ? `${flags.worthChecking} worth checking` : 'nothing worth checking',
          flags.undeclaredData ? `${flags.undeclaredData} undeclared data` : '',
          flags.clientKeys ? `${flags.clientKeys} client-side AI key` : '',
          flags.plannedData ? `${flags.plannedData} planned change(s) adding personal data not in the team's statement` : '',
          flags.injection ? `${flags.injection} text aimed at AI reviewers` : '',
          flags.programme ? 'programme data not from the official feed or not kept up to date' : '',
          flags.pdfs ? `paper PDFs: ${report.programme_data?.pdfs.handling}` : '',
        ].filter(Boolean).join(' · ') + '.',
      };
      if (sha && sha === sub.pinnedSha) pack = { ...judgeSummary(report, sha, sub.repo_url), updatedAt: new Date().toISOString() };
    }
  }

  // Upload URLs for full outputs, only for names this job may send.
  const uploads: Record<string, string> = {};
  const artifacts: Record<string, string> = {};
  for (const a of Array.isArray(body.artifacts) ? body.artifacts.slice(0, 10) : []) {
    const name = String(a?.name ?? '');
    const type = ARTIFACTS[kind][name];
    const bytes = Number(a?.bytes);
    if (!type || !Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_ARTIFACT_BYTES) continue;
    const path = `audits/${id}/${kind}-${runId}/${name}`;
    const [url] = await getStorage().bucket().file(path).createResumableUpload({ metadata: { contentType: type, metadata: { submission: id, runId } } });
    uploads[name] = url;
    artifacts[name.replace('.', '_')] = path;
  }
  if (Object.keys(artifacts).length) record.artifacts = artifacts;
  record = deepClean(record);
  if (pack) pack = deepClean(pack);
  if (livePack) livePack = deepClean(livePack);

  await db.runTransaction(async (tx) => {
    const audit = await tx.get(auditRef);
    tx.set(auditRef.collection('runs').doc(`${kind}-${runId}`), { kind, ...record, at: FieldValue.serverTimestamp() });
    // A result from an older run never overwrites a newer one.
    const live = audit.get(kind) as { runId?: string; status?: string } | undefined;
    if (!live || live.runId === runId || live.status !== 'running') {
      tx.set(auditRef, { id, [kind]: { ...record, wanted: false } }, { mergeFields: ['id', kind] });
      if (pack) tx.set(db.doc(`packs/${id}`), { audit: pack }, { merge: true });
      if (livePack) tx.set(db.doc(`packs/${id}`), { live: livePack }, { merge: true });
    }
  });
  logger.info(`audit ${kind} ${id}: ${record.status}`);
  return { ok: true, status: record.status, uploads };
}

/** Chairs: put jobs back in the queue for the next workflow run or local AI pass. */
export const requestAudit = onCall({ region: REGION }, async (req) => {
  const chair = await assertChair(req);
  const data = (req.data ?? {}) as { ids?: unknown; kinds?: unknown; onlyErrored?: unknown };
  const kinds = Array.isArray(data.kinds) ? (data.kinds.map(kindOf).filter(Boolean) as AuditKind[]) : AUDIT_KINDS;
  if (!kinds.length) throw new HttpsError('invalid-argument', 'No audit jobs named');
  const ids = Array.isArray(data.ids) ? data.ids.map(String).filter((x) => ID_RE.test(x)) : null;
  const db = getFirestore();
  const targets = ids ?? (await db.collection('submissions').select().get()).docs.map((d) => d.id);
  const audits = new Map((await Promise.all(targets.map((id) => db.doc(`audits/${id}`).get()))).map((d) => [d.id, d.data() ?? {}]));
  let queued = 0;
  const batch = db.batch();
  for (const id of targets) {
    const a = audits.get(id)!;
    const update: Record<string, unknown> = {};
    for (const k of kinds) {
      if (data.onlyErrored === true && a[k]?.status !== 'errored') continue;
      update[k] = { ...(a[k] ?? {}), wanted: true, requestedBy: chair, requestedAt: new Date().toISOString() };
      queued++;
    }
    if (Object.keys(update).length) batch.set(db.doc(`audits/${id}`), { id, ...update }, { merge: true });
  }
  await batch.commit();
  logger.info(`requestAudit by ${chair}: ${queued} job(s)`);
  return { queued };
});

/** Chairs: read one full audit output (screenshot, scanner JSON). Storage stays closed to clients. */
export const auditArtifact = onCall({ region: REGION, memory: '512MiB' }, async (req) => {
  await assertChair(req);
  const path = String((req.data as { path?: unknown })?.path ?? '');
  if (!/^audits\/DX-\d{3,}\/(scan|live|ai)-[\w-]{1,100}\/[\w.-]{1,40}$/.test(path)) throw new HttpsError('invalid-argument', 'bad path');
  const file = getStorage().bucket().file(path);
  const [meta] = await file.getMetadata().catch(() => [null]);
  if (!meta) throw new HttpsError('not-found', 'Not uploaded');
  if (Number(meta.size) > 20 * 1024 ** 2) throw new HttpsError('failed-precondition', 'Too large to show here');
  const [buf] = await file.download();
  return { contentType: meta.contentType ?? 'application/octet-stream', base64: buf.toString('base64') };
});
