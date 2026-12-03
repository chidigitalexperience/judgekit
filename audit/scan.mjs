#!/usr/bin/env node
// Scanner job (GitHub Actions): gitleaks, OSV-Scanner, Semgrep and licence
// detection over each submission's pinned source archive.
//
// The team's code is only read: nothing is installed, built or run. Symlinks
// are replaced with text files before any scanner sees the tree.
//
// This runs in a PUBLIC repository's Actions: logs show submission IDs and
// counts only. Scanner output (which can contain file names and, for gitleaks,
// redacted secrets) goes to the app and to private Storage, never to the log.
//
// Env: JUDGEKIT_FUNCTIONS_URL, SNAPSHOT_SECRET
//      AUDIT_MODE         pending (default) | all
//      AUDIT_IDS          optional comma-separated IDs (overrides mode)
//      SCAN_CONCURRENCY   default 2
//      SEMGREP_CONFIG     default p/default
//      SCAN_DOCKER        default true: run each scanner in a pinned container
//                         (see tools.mjs); false = use binaries on PATH

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api as client, artifactList, extract, logUrl, neutralise, pool, run, runId as makeRunId, scrub, uploadArtifacts } from './lib.mjs';
import { parseGitleaks, parseLicensee, parseOsv, parseSemgrep } from './parse.mjs';
import { scannerCommands } from './tools.mjs';

const API = client(process.env.JUDGEKIT_FUNCTIONS_URL, process.env.SNAPSHOT_SECRET);
const MODE = process.env.AUDIT_MODE === 'all' ? 'all' : 'pending';
const IDS = process.env.AUDIT_IDS?.trim() || undefined;
const CONCURRENCY = Number(process.env.SCAN_CONCURRENCY ?? 2) || 2;
const RUN_ID = makeRunId();
const SEMGREP_CONFIG = process.env.SEMGREP_CONFIG || 'p/default';
const DOCKER = process.env.SCAN_DOCKER !== 'false';

// Scanners get a minimal environment: no secrets, no tokens.
const ENV = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C.UTF-8', SEMGREP_SEND_METRICS: 'off' };

const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));

async function scanners(repo, out) {
  const files = {
    'gitleaks.json': join(out, 'gitleaks.json'),
    'osv.json': join(out, 'osv.json'),
    'semgrep.json': join(out, 'semgrep.json'),
    'licence.json': join(out, 'licence.json'),
  };
  const errors = [];
  const summary = { secrets: [], deps: [], code: [], licences: [], licenceFiles: [] };

  const { cmds, prefix } = scannerCommands({
    repo,
    out,
    docker: DOCKER,
    semgrepConfig: SEMGREP_CONFIG,
    uid: process.getuid?.(),
    gid: process.getgid?.(),
  });
  const exec = (c, extra = {}) => run(c.cmd, c.args, { env: ENV, timeout: c.timeout, ...extra });
  const [gl, osv, sg, lic] = await Promise.all([exec(cmds.gitleaks), exec(cmds.osv), exec(cmds.semgrep), exec(cmds.licensee, { maxOut: 5_000_000 })]);

  try {
    if (gl.code !== 0) throw new Error(`exit ${gl.code}${gl.timedOut ? ' (timed out)' : ''}`);
    summary.secrets = parseGitleaks(await readJson(files['gitleaks.json']), prefix);
  } catch (err) {
    errors.push(`gitleaks: ${err.message}`);
  }
  try {
    // 0 = nothing found, 1 = vulnerabilities found, 128 = no lockfiles to scan.
    if (osv.code === 128) summary.deps = [];
    else if (osv.code !== 0 && osv.code !== 1) throw new Error(`exit ${osv.code}${osv.timedOut ? ' (timed out)' : ''}`);
    else summary.deps = parseOsv(await readJson(files['osv.json']));
  } catch (err) {
    errors.push(`osv-scanner: ${err.message}`);
  }
  try {
    if (sg.code !== 0 && sg.code !== 1) throw new Error(`exit ${sg.code}${sg.timedOut ? ' (timed out)' : ''}`);
    summary.code = parseSemgrep(await readJson(files['semgrep.json']), prefix);
  } catch (err) {
    errors.push(`semgrep: ${err.message}`);
  }
  try {
    if (lic.code !== 0 && !lic.stdout.trim().startsWith('{')) throw new Error(`exit ${lic.code}`);
    const parsed = parseLicensee(JSON.parse(lic.stdout));
    summary.licences = parsed.licences;
    summary.licenceFiles = parsed.files;
    await writeFile(files['licence.json'], lic.stdout);
  } catch (err) {
    errors.push(`licence detection: ${err.message}`);
  }
  return { summary: { ...summary, errors }, errors, files };
}

async function scanOnce(item, attempt) {
  const work = await mkdtemp(join(tmpdir(), 'jk-scan-'));
  try {
    const repo = join(work, 'repo');
    const out = join(work, 'out');
    await mkdir(repo);
    await mkdir(out);
    await API.archive(item.id, join(work, 'src.tar.gz'));
    await extract(join(work, 'src.tar.gz'), repo);
    await rm(join(work, 'src.tar.gz'));
    await neutralise(repo);
    const { summary, errors, files } = await scanners(repo, out);
    if (errors.length) return { status: 'errored', error: errors.join('; '), attempt };
    const artifacts = await artifactList(files);
    const res = await API.post({ action: 'result', kind: 'scan', id: item.id, runId: RUN_ID, sha: item.sha, attempts: attempt, logUrl: logUrl(), trigger: 'workflow', summary, artifacts });
    const failedUploads = await uploadArtifacts(res.uploads, files);
    return { status: res.status, counts: summary, failedUploads };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function scanItem(item) {
  try {
    await API.post({ action: 'start', kind: 'scan', id: item.id, runId: RUN_ID, sha: item.sha });
    let r;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        r = await scanOnce(item, attempt);
      } catch (err) {
        r = { status: 'errored', error: err.message, attempt };
      }
      if (r.status !== 'errored') break;
    }
    if (r.status === 'errored') {
      await API.post({ action: 'result', kind: 'scan', id: item.id, runId: RUN_ID, status: 'errored', error: r.error, attempts: r.attempt, logUrl: logUrl(), trigger: 'workflow' });
      console.log(`${item.id}: errored (${scrub(r.error).slice(0, 200)})`);
      return 'errored';
    }
    const c = r.counts;
    console.log(`${item.id}: ${r.status} (secrets ${c.secrets.length}, vulnerable deps ${c.deps.length}, code findings ${c.code.length}, licences ${c.licences.length})${r.failedUploads.length ? ` [${r.failedUploads.length} output upload(s) failed]` : ''}`);
    return r.status;
  } catch (err) {
    console.log(`${item.id}: could not report (${scrub(err.message).slice(0, 200)})`);
    return 'errored';
  }
}

const { items } = await API.queue('scan', MODE, IDS);
console.log(`scan run ${RUN_ID}: ${items.length} submission(s) to scan (${IDS ? 'by ID' : `mode ${MODE}`})`);
const tally = {};
await pool(items, CONCURRENCY, async (item) => {
  const s = await scanItem(item);
  tally[s] = (tally[s] ?? 0) + 1;
});
console.log(`done: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing to do'}`);
if (tally.errored) process.exitCode = 1;
