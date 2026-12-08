#!/usr/bin/env node
// Repository snapshot runner.
//
// Pulls the submission list from the app (snapshotList), records each
// repository's HEAD SHA, makes a source archive of that exact commit and posts
// the result to ingestSnapshot, which hands back an upload URL for the archive.
//
// Submission code is only fetched as git objects and archived: nothing is
// checked out, installed or run. Hooks, credential prompts, LFS downloads,
// submodules and non-https transports are all disabled.
//
// This runs in a PUBLIC repository's Actions: logs show submission IDs and
// counts only, never URLs, team names or git output.
//
// Env: JUDGEKIT_FUNCTIONS_URL  e.g. https://europe-west2-<project>.cloudfunctions.net
//      SNAPSHOT_SECRET         shared secret (GitHub secret / Secret Manager)
//      SNAPSHOT_MODE           pending (default: no pinned SHA yet, or last run not passed) | all
//                              | repin (only commits chairs approved during the showcase freeze)
//      SNAPSHOT_CONCURRENCY    default 4

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GIT_SAFE, classifyGitError, gitEnv, normaliseRepoUrl, parseLsRemote, pool, scrubUrls } from './lib.mjs';

const BASE = (process.env.JUDGEKIT_FUNCTIONS_URL ?? '').replace(/\/$/, '');
const SECRET = process.env.SNAPSHOT_SECRET ?? '';
const MODE = ['all', 'repin'].includes(process.env.SNAPSHOT_MODE) ? process.env.SNAPSHOT_MODE : 'pending';
const CONCURRENCY = Number(process.env.SNAPSHOT_CONCURRENCY ?? 4) || 4;
const RUN_ID = process.env.GITHUB_RUN_ID
  ? `gh-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}`
  : `local-${randomUUID()}`;
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true';
const MAX_ARCHIVE_BYTES = 2 * 1024 ** 3;

const TIMEOUT = { lsRemote: 60_000, fetch: 600_000, archive: 300_000 };

// Hardened git (also used by audit/monitor.mjs): see snapshot/lib.mjs.
const GIT_ENV = gitEnv();

function log(msg) {
  // Defence in depth: never print a URL, whatever the caller passed.
  console.log(scrubUrls(msg));
}

/** Run git with a timeout. Never throws; returns code, output and timedOut. */
function git(args, { cwd, timeout }) {
  return new Promise((resolve) => {
    const child = spawn('git', [...GIT_SAFE, ...args], { cwd, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => {
      if (stdout.length < 1_000_000) stdout += d;
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 20_000) stderr += d;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? -1 : code, stdout, stderr, timedOut });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut });
    });
  });
}

async function api(path, body) {
  const res = await fetch(`${BASE}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${SECRET}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${path} returned HTTP ${res.status}`);
  return res.json();
}

/** sha256 (hex) for our records; md5 (base64) to compare with what Storage reports. */
async function hashFile(file) {
  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  for await (const chunk of createReadStream(file)) {
    sha256.update(chunk);
    md5.update(chunk);
  }
  return { sha256: sha256.digest('hex'), md5: md5.digest('base64') };
}

/**
 * Snapshot one repository. Returns a result object; never throws.
 * Errored attempts are retried once, as the spec requires.
 */
async function snapshotRepo(url, workRoot, wantSha) {
  let last;
  for (let attempt = 1; attempt <= 2; attempt++) {
    last = await snapshotOnce(url, workRoot, attempt, wantSha);
    if (last.status !== 'errored') break;
  }
  return last;
}

/**
 * wantSha: archive exactly this commit (one a chair approved), never HEAD.
 */
async function snapshotOnce(url, workRoot, attempt, wantSha) {
  const dir = await mkdtemp(join(workRoot, 'repo-'));
  try {
    const readAt = new Date().toISOString();
    let head;
    if (wantSha) {
      head = { sha: wantSha, branch: null };
    } else {
      const ls = await git(['ls-remote', '--symref', url, 'HEAD'], { cwd: dir, timeout: TIMEOUT.lsRemote });
      if (ls.code !== 0) {
        return { status: classifyGitError(ls.stderr, ls.timedOut), stage: 'ls-remote', error: ls.stderr.trim() || 'timed out', readAt, attempt };
      }
      head = parseLsRemote(ls.stdout);
      if (!head) return { status: 'failed', stage: 'ls-remote', error: 'repository has no HEAD (empty?)', readAt, attempt };
    }

    const repo = join(dir, 'r.git');
    let r = await git(['init', '--bare', '--quiet', repo], { cwd: dir, timeout: 30_000 });
    if (r.code !== 0) return { status: 'errored', stage: 'init', error: r.stderr, readAt, attempt };

    // Fetch exactly the SHA we recorded. If the server will not serve a SHA
    // directly, fall back to HEAD and say so if it has moved since ls-remote.
    let archivedSha = head.sha;
    let note;
    r = await git(['-C', repo, 'fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', url, head.sha], {
      cwd: dir,
      timeout: TIMEOUT.fetch,
    });
    if (r.code !== 0) {
      if (r.timedOut) return { status: 'errored', stage: 'fetch', error: 'timed out', readAt, attempt, sha: head.sha };
      if (wantSha) return { status: 'failed', stage: 'fetch', error: 'the approved commit could not be fetched', readAt, attempt, sha: head.sha };
      r = await git(['-C', repo, 'fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', url, 'HEAD'], {
        cwd: dir,
        timeout: TIMEOUT.fetch,
      });
      if (r.code !== 0) {
        return { status: classifyGitError(r.stderr, r.timedOut), stage: 'fetch', error: r.stderr.trim() || 'timed out', readAt, attempt, sha: head.sha };
      }
      const fh = await git(['-C', repo, 'rev-parse', 'FETCH_HEAD'], { cwd: dir, timeout: 30_000 });
      archivedSha = fh.stdout.trim();
      if (archivedSha !== head.sha) note = `HEAD moved during snapshot: recorded ${head.sha}, archived ${archivedSha}`;
    }

    // Archive the raw blobs exactly as committed: override the repo's own
    // .gitattributes so export-ignore, export-subst and filters cannot drop
    // or alter files. info/attributes takes precedence over in-tree files.
    await writeFile(join(repo, 'info', 'attributes'), '* -export-ignore -export-subst -text -ident -filter\n');
    const archive = join(dir, 'source.tar.gz');
    r = await git(['-C', repo, 'archive', '--format=tar.gz', '--prefix=source/', '-o', archive, archivedSha], {
      cwd: dir,
      timeout: TIMEOUT.archive,
    });
    if (r.code !== 0) return { status: 'errored', stage: 'archive', error: r.stderr.trim() || 'timed out', readAt, attempt, sha: head.sha };

    const { size } = await stat(archive);
    if (size > MAX_ARCHIVE_BYTES) {
      return { status: 'errored', stage: 'archive', error: `archive is ${size} bytes, over the ${MAX_ARCHIVE_BYTES} limit: handle by hand`, readAt, attempt, sha: head.sha };
    }
    return {
      status: 'passed',
      readAt,
      attempt,
      sha: head.sha,
      archivedSha,
      branch: head.branch,
      note,
      archive: { file: archive, bytes: size, ...(await hashFile(archive)) },
    };
  } catch (err) {
    return { status: 'errored', stage: 'runner', error: String(err), attempt };
  }
  // Working directories are removed with workRoot at the end of the run.
}

async function uploadArchive(uploadUrl, file, bytes) {
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/gzip', 'content-length': String(bytes) },
    body: await readFile(file),
    signal: AbortSignal.timeout(900_000),
  });
  if (!res.ok) throw new Error(`upload returned HTTP ${res.status}`);
}

async function main() {
  if (!BASE || !SECRET) {
    console.error('JUDGEKIT_FUNCTIONS_URL and SNAPSHOT_SECRET must be set.');
    process.exit(2);
  }
  const { submissions } = await api(`snapshotList?mode=${MODE}`);
  // Mask every URL in the Actions log, in case anything slips past scrubUrls.
  if (IN_ACTIONS) for (const s of submissions) if (s.repoUrl) console.log(`::add-mask::${s.repoUrl}`);
  log(`run ${RUN_ID}: ${submissions.length} submission(s) to snapshot (mode ${MODE})`);

  const workRoot = await mkdtemp(join(process.env.RUNNER_TEMP ?? tmpdir(), 'judgekit-snapshot-'));
  // Several submissions can share a repository (resubmissions): snapshot each URL once.
  const byUrl = new Map();
  const counts = { passed: 0, failed: 0, errored: 0, invalid: 0 };

  try {
    await pool(submissions, CONCURRENCY, async (s) => {
      const norm = normaliseRepoUrl(s.repoUrl);
      if (!norm.ok) {
        counts.invalid++;
        log(`${s.id}: failed (invalid URL: ${norm.reason})`);
        await api('ingestSnapshot', {
          action: 'result', runId: RUN_ID, id: s.id, status: 'failed', stage: 'url',
          error: `invalid repository URL: ${norm.reason}`, readAt: new Date().toISOString(),
        });
        return;
      }
      // Several submissions can share a repository: one snapshot per URL and commit.
      const key = `${norm.url}@${s.sha ?? 'HEAD'}`;
      if (!byUrl.has(key)) byUrl.set(key, snapshotRepo(norm.url, workRoot, s.sha));
      const result = await byUrl.get(key);
      counts[result.status]++;

      const note = [norm.note, result.note].filter(Boolean).join('; ') || undefined;
      const reply = await api('ingestSnapshot', {
        action: 'result', runId: RUN_ID, id: s.id, status: result.status, stage: result.stage,
        error: result.error, readAt: result.readAt, attempts: result.attempt,
        sha: result.sha, archivedSha: result.archivedSha, branch: result.branch, normalisedUrl: norm.url, note,
        archive: result.archive ? { bytes: result.archive.bytes, sha256: result.archive.sha256, md5: result.archive.md5 } : undefined,
      });

      if (result.status === 'passed' && reply.uploadUrl) {
        try {
          await uploadArchive(reply.uploadUrl, result.archive.file, result.archive.bytes);
          await api('ingestSnapshot', { action: 'uploaded', runId: RUN_ID, id: s.id, sha: result.archivedSha });
          log(`${s.id}: passed (${result.attempt > 1 ? 'after retry, ' : ''}archive ${result.archive.bytes} bytes)`);
        } catch (err) {
          counts.passed--;
          counts.errored++;
          log(`${s.id}: SHA recorded but archive upload errored (${scrubUrls(String(err))})`);
          await api('ingestSnapshot', { action: 'uploadFailed', runId: RUN_ID, id: s.id, error: scrubUrls(String(err)) }).catch(() => {});
        }
      } else {
        log(`${s.id}: ${result.status}${result.stage ? ` at ${result.stage}` : ''}${result.attempt > 1 ? ' (retried)' : ''}`);
      }
    });
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }

  log(`done: ${counts.passed} passed, ${counts.failed} failed, ${counts.errored} errored, ${counts.invalid} invalid URL`);
  // A failed repo is a result, not a runner problem. Only errors fail the job,
  // so the run shows red when something needs a re-run.
  if (counts.errored > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`snapshot runner stopped: ${scrubUrls(String(err))}`);
  process.exit(1);
});
