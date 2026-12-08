// Snapshot endpoints, called only by the GitHub Actions snapshot workflow
// with the shared SNAPSHOT_SECRET.
//
//   GET  snapshotList?mode=pending|all|repin  -> { submissions: [{ id, repoUrl, sha? }] }
//        sha: archive exactly this commit (one a chair approved during the
//        showcase freeze, see showcase.ts), not the repository's HEAD.
//        mode=repin lists only those.
//   POST ingestSnapshot { action: 'result' | 'uploaded' | 'uploadFailed', ... }
//
// Data written:
//   submissions/{id}.snapshot          latest snapshot run (status, SHA, archive)
//   submissions/{id}.pinnedSha         first archived SHA: the reference commit.
//                                      Never moved by a later run; re-pinning is
//                                      a chair action (approveVersion in
//                                      showcase.ts), which sets repin until
//                                      that commit is archived.
//   submissions/{id}/runs/snapshot-{runId}   run history, one doc per run
//   Storage snapshots/{id}/{sha}.tar.gz      source archive

import { REGION } from './options.js';
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onRequest, type Request } from 'firebase-functions/https';
import { defineSecret } from 'firebase-functions/params';
import type { Response } from 'express';
import { hasBearer } from './auth.js';

export const SNAPSHOT_SECRET = defineSecret('SNAPSHOT_SECRET');

const ID_RE = /^DX-\d{3,}$/;
const SHA_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const STATUSES = new Set(['passed', 'failed', 'errored']);
const MAX_ARCHIVE_BYTES = 2 * 1024 ** 3;

type Snapshot = {
  status: 'passed' | 'failed' | 'errored';
  runId: string;
  stage?: string;
  error?: string;
  note?: string;
  readAt?: string;
  attempts?: number;
  sha?: string;
  archivedSha?: string;
  branch?: string;
  normalisedUrl?: string;
  archive?: { path: string; bytes: number; sha256: string; md5?: string; uploaded: boolean };
};

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** Drop undefined values: Firestore rejects them. */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export function archivePath(id: string, sha: string) {
  return `snapshots/${id}/${sha}.tar.gz`;
}

/** Which submissions a run should cover. */
export function needsSnapshot(
  doc: { pinnedSha?: string; snapshot?: Partial<Snapshot>; repin?: { sha?: string } | null },
  mode: 'pending' | 'all' | 'repin',
) {
  if (doc.repin?.sha) return true;
  if (mode === 'repin') return false;
  if (mode === 'all') return true;
  return !doc.pinnedSha || doc.snapshot?.status !== 'passed' || !doc.snapshot?.archive?.uploaded;
}

function guard(req: Request, res: Response, method: 'GET' | 'POST'): boolean {
  if (req.method !== method) {
    res.status(405).json({ error: 'method not allowed' });
    return false;
  }
  if (!hasBearer(req, SNAPSHOT_SECRET.value())) {
    logger.warn('snapshot endpoint: bad or missing secret');
    res.status(401).json({ error: 'unauthorised' });
    return false;
  }
  return true;
}

export const snapshotList = onRequest({ region: REGION, secrets: [SNAPSHOT_SECRET], invoker: 'public' }, async (req, res) => {
  if (!guard(req, res, 'GET')) return;
  const mode = req.query.mode === 'all' ? 'all' : req.query.mode === 'repin' ? 'repin' : 'pending';
  const snap = await getFirestore().collection('submissions').select('repo_url', 'pinnedSha', 'snapshot', 'withdrawn', 'repin').get();
  const submissions = snap.docs
    .filter((d) => !d.get('withdrawn') && needsSnapshot(d.data(), mode))
    .map((d) => (d.get('repin.sha') ? { id: d.id, repoUrl: String(d.get('repo_url') ?? ''), sha: String(d.get('repin.sha')) } : { id: d.id, repoUrl: String(d.get('repo_url') ?? '') }))
    .sort((a, b) => a.id.localeCompare(b.id));
  logger.info(`snapshotList: ${submissions.length} of ${snap.size} (mode ${mode})`);
  res.json({ submissions });
});

export const ingestSnapshot = onRequest(
  { region: REGION, secrets: [SNAPSHOT_SECRET], invoker: 'public', timeoutSeconds: 120 },
  async (req, res) => {
    if (!guard(req, res, 'POST')) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = String(body.id ?? '');
    const runId = str(body.runId, 100) ?? '';
    if (!ID_RE.test(id) || !/^[\w-]{1,100}$/.test(runId)) {
      res.status(400).json({ error: 'bad id or runId' });
      return;
    }
    const db = getFirestore();
    const subRef = db.doc(`submissions/${id}`);
    const runRef = subRef.collection('runs').doc(`snapshot-${runId}`);

    try {
      switch (body.action) {
        case 'result':
          res.json(await recordResult(db, subRef, runRef, id, runId, body));
          return;
        case 'uploaded':
          res.json(await confirmUpload(db, subRef, runRef, id, body));
          return;
        case 'uploadFailed':
          await db.runTransaction(async (tx) => {
            const sub = await tx.get(subRef);
            if (!sub.exists) return;
            const error = `archive upload failed: ${str(body.error, 500) ?? 'unknown'}`;
            tx.update(runRef, { status: 'errored', stage: 'upload', error });
            if (sub.get('snapshot.runId') === runId) {
              tx.update(subRef, { 'snapshot.status': 'errored', 'snapshot.stage': 'upload', 'snapshot.error': error });
            }
          });
          res.json({ ok: true });
          return;
        default:
          res.status(400).json({ error: 'unknown action' });
      }
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.code).json({ error: err.message });
        return;
      }
      logger.error('ingestSnapshot failed', { id, runId, err: String(err) });
      res.status(500).json({ error: 'internal' });
    }
  },
);

class HttpError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

async function recordResult(
  db: Firestore,
  subRef: FirebaseFirestore.DocumentReference,
  runRef: FirebaseFirestore.DocumentReference,
  id: string,
  runId: string,
  body: Record<string, unknown>,
) {
  const status = String(body.status);
  if (!STATUSES.has(status)) throw new HttpError(400, 'bad status');
  const sha = str(body.sha, 64);
  const archivedSha = str(body.archivedSha, 64);
  if ((sha && !SHA_RE.test(sha)) || (archivedSha && !SHA_RE.test(archivedSha))) throw new HttpError(400, 'bad sha');
  if (status === 'passed' && !archivedSha) throw new HttpError(400, 'passed result needs archivedSha');

  const a = body.archive as { bytes?: unknown; sha256?: unknown; md5?: unknown } | undefined;
  let archive: Snapshot['archive'];
  if (status === 'passed') {
    const bytes = Number(a?.bytes);
    const sha256 = str(a?.sha256, 64);
    if (!Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_ARCHIVE_BYTES || !sha256 || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new HttpError(400, 'bad archive');
    }
    archive = clean({ path: archivePath(id, archivedSha!), bytes, sha256, md5: str(a?.md5, 40), uploaded: false });
  }

  const snapshot: Snapshot = clean({
    status: status as Snapshot['status'],
    runId,
    stage: str(body.stage, 40),
    error: str(body.error),
    note: str(body.note, 500),
    readAt: str(body.readAt, 40),
    attempts: typeof body.attempts === 'number' ? body.attempts : undefined,
    sha,
    archivedSha,
    branch: str(body.branch, 200),
    normalisedUrl: str(body.normalisedUrl, 500),
    archive,
  });

  // Skip the upload if this exact archive is already stored (re-runs in "all" mode).
  let alreadyStored = false;
  if (archive) {
    const file = getStorage().bucket().file(archive.path);
    const [exists] = await file.exists();
    if (exists) {
      const [meta] = await file.getMetadata();
      alreadyStored = meta.metadata?.sha256 === archive.sha256 && Number(meta.size) === archive.bytes;
      if (alreadyStored) archive.uploaded = true;
    }
  }

  await db.runTransaction(async (tx) => {
    const sub = await tx.get(subRef);
    if (!sub.exists) throw new HttpError(404, 'no such submission');
    tx.set(runRef, { kind: 'snapshot', ...snapshot, at: FieldValue.serverTimestamp() });
    const update: Record<string, unknown> = { snapshot: { ...snapshot, updatedAt: FieldValue.serverTimestamp() } };
    // The first archived SHA becomes the pin. A later run never moves it.
    if (status === 'passed' && !sub.get('pinnedSha')) {
      update.pinnedSha = archivedSha;
      update.pinnedAt = snapshot.readAt ?? FieldValue.serverTimestamp();
      update.pinnedRunId = runId;
    }
    // A commit a chair approved is now archived.
    if (status === 'passed' && archivedSha && sub.get('repin.sha') === archivedSha) update.repin = FieldValue.delete();
    tx.update(subRef, update);
  });

  if (!archive || alreadyStored) return { ok: true, uploadUrl: null, alreadyStored };

  // A resumable-upload session URL: the runner PUTs the archive to it without
  // any Google credentials. Created with the function's own identity, so no
  // URL-signing permission is needed. Valid for about a week, one object only.
  const [uploadUrl] = await getStorage()
    .bucket()
    .file(archive.path)
    .createResumableUpload({
      metadata: { contentType: 'application/gzip', metadata: { sha256: archive.sha256, submission: id, runId } },
    });
  return { ok: true, uploadUrl };
}

async function confirmUpload(
  db: Firestore,
  subRef: FirebaseFirestore.DocumentReference,
  runRef: FirebaseFirestore.DocumentReference,
  id: string,
  body: Record<string, unknown>,
) {
  const sha = str(body.sha, 64);
  if (!sha || !SHA_RE.test(sha)) throw new HttpError(400, 'bad sha');
  const run = await runRef.get();
  const expected = run.get('archive') as Snapshot['archive'] | undefined;
  if (!run.exists || !expected || run.get('archivedSha') !== sha) throw new HttpError(409, 'no matching result for this run');

  const [meta] = await getStorage().bucket().file(archivePath(id, sha)).getMetadata().catch(() => [null]);
  if (!meta) throw new HttpError(409, 'archive not found in storage');
  if (Number(meta.size) !== expected.bytes) throw new HttpError(409, `archive size mismatch (${meta.size} != ${expected.bytes})`);
  if (expected.md5 && meta.md5Hash && meta.md5Hash !== expected.md5) throw new HttpError(409, 'archive checksum mismatch');

  await db.runTransaction(async (tx) => {
    const sub = await tx.get(subRef);
    tx.update(runRef, { 'archive.uploaded': true });
    if (sub.get('snapshot.runId') === run.get('runId')) tx.update(subRef, { 'snapshot.archive.uploaded': true });
  });
  return { ok: true };
}
