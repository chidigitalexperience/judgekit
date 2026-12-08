// Shared helpers for the audit runners (scan.mjs, live.mjs, judgekit-audit.mjs).
// Node built-ins only, so the local AI pass needs no npm install.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, readdir, readlink, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';

export const runId = (prefix = 'local') =>
  process.env.GITHUB_RUN_ID ? `gh-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}` : `${prefix}-${randomUUID()}`;

export const logUrl = () =>
  process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;

/** Strip anything URL-like from a message before it reaches a (public) log. */
export function scrub(text) {
  return String(text)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/\b[\w.-]+\.(com|org|net|io|app|dev|ai|co|uk|edu|xyz|me|site|page|cloud)\b\S*/gi, '<host>');
}

/** Client for the audit endpoints. */
export function api(base, secret) {
  if (!base || !secret) throw new Error('JUDGEKIT_FUNCTIONS_URL and the shared secret must be set');
  base = base.replace(/\/$/, '');
  const auth = { authorization: `Bearer ${secret}` };
  async function call(method, path, body) {
    const r = await fetch(`${base}/${path}`, {
      method,
      headers: body ? { ...auth, 'content-type': 'application/json' } : auth,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  }
  return {
    queue: (kind, mode, ids) => call('GET', `auditQueue?kind=${kind}&mode=${mode}${ids ? `&ids=${encodeURIComponent(ids)}` : ''}`),
    get: (path) => call('GET', path),
    postTo: (path, body) => call('POST', path, body),
    post: (body) => call('POST', 'ingestAudit', body),
    /**
     * Download the pinned archive and check its SHA-256. It comes in parts
     * (a function response is capped at 32 MiB): each response says the
     * total size, and the next part starts where this one ended.
     */
    async archive(id, dest) {
      const hash = createHash('sha256');
      const outFile = createWriteStream(dest);
      let offset = 0;
      let size = Infinity;
      let sha;
      let want;
      try {
        do {
          const r = await fetch(`${base}/auditArchive?id=${id}&offset=${offset}`, { headers: auth, signal: AbortSignal.timeout(600_000) });
          if (!r.ok) throw new Error(`archive ${r.status}${offset ? ` at byte ${offset}` : ''}`);
          const partSha = r.headers.get('x-judgekit-sha');
          if (sha !== undefined && partSha !== sha) throw new Error('pinned commit changed during download; run again');
          sha = partSha;
          want = r.headers.get('x-judgekit-sha256');
          const total = r.headers.get('x-judgekit-size');
          size = total == null ? 0 : Number(total); // an older server sends the whole file at once
          let got = 0;
          for await (const c of Readable.fromWeb(r.body)) {
            hash.update(c);
            got += c.length;
            if (!outFile.write(c)) await new Promise((ok) => outFile.once('drain', ok));
          }
          if (total != null && got === 0 && offset < size) throw new Error(`archive: empty part at byte ${offset}`);
          offset += got;
        } while (offset < size);
      } finally {
        await new Promise((ok, fail) => outFile.end((err) => (err ? fail(err) : ok())));
      }
      if (want && hash.digest('hex') !== want) throw new Error('archive checksum mismatch');
      return { sha };
    },
  };
}

/** Run a command with a timeout. Never throws. Output is captured, never printed. */
export function run(cmd, args, { cwd, env, timeout = 600_000, input, maxOut = 50_000_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false });
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => {
      if (stdout.length < maxOut) stdout += d;
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 50_000) stderr += d;
    });
    if (input) child.stdin.end(input);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/**
 * Unpack a source archive without restoring owners or permissions. The
 * snapshot archives every repo under one top folder (`git archive
 * --prefix=source/`), so that folder is stripped: the repo's own top level
 * (LICENSE, README) lands in `dir`, and reported paths match the repository.
 */
export async function extract(tarFile, dir) {
  const r = await run('tar', ['-xzf', tarFile, '-C', dir, '--strip-components=1', '--no-same-owner', '--no-same-permissions'], { timeout: 300_000 });
  if (r.code !== 0) throw new Error(`could not unpack the archive (tar exit ${r.code})`);
}

/** Claude Code reads these automatically; in a team's repo they are data, not configuration. */
export const CLAUDE_CONFIG = new Set(['CLAUDE.md', 'CLAUDE.local.md', '.claude', '.mcp.json']);
export const DISABLED_SUFFIX = '.judgekit-disabled';

/**
 * Make an unpacked repo safe to read:
 *  - every symlink becomes a small text file naming its target, so no tool
 *    follows a link out of the tree (e.g. to ~/.ssh or /proc/self/environ);
 *  - anything that is not a file, directory or symlink is removed;
 *  - with `claudeConfig`, Claude Code config files are renamed so they stay
 *    readable as evidence but are never loaded.
 * Returns what changed, with paths relative to the repo.
 */
export async function neutralise(dir, { claudeConfig = false } = {}) {
  const symlinks = [];
  const renamed = [];
  async function walk(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      const st = await lstat(p);
      if (st.isSymbolicLink()) {
        const target = await readlink(p);
        await unlink(p);
        await writeFile(p, `[judgekit] This was a symbolic link to: ${target}\n`);
        symlinks.push(relative(dir, p));
        continue;
      }
      if (!st.isFile() && !st.isDirectory()) {
        await rm(p, { force: true });
        continue;
      }
      if (claudeConfig && CLAUDE_CONFIG.has(name)) {
        await rename(p, p + DISABLED_SUFFIX);
        renamed.push(relative(dir, p));
        if (st.isDirectory()) await walk(p + DISABLED_SUFFIX);
        continue;
      }
      if (st.isDirectory()) await walk(p);
    }
  }
  await walk(dir);
  return { symlinks, renamed };
}

/** Upload full outputs to the resumable-upload URLs ingestAudit returned. */
export async function uploadArtifacts(uploads, files) {
  const failed = [];
  for (const [name, url] of Object.entries(uploads ?? {})) {
    const file = files[name];
    if (!file) continue;
    try {
      const { size } = await stat(file);
      const r = await fetch(url, {
        method: 'PUT',
        headers: { 'content-length': String(size) },
        body: Readable.toWeb(createReadStream(file)),
        duplex: 'half',
      });
      if (!r.ok) failed.push(name);
    } catch {
      failed.push(name);
    }
  }
  return failed;
}

export async function artifactList(files) {
  const out = [];
  for (const [name, file] of Object.entries(files)) {
    try {
      const { size } = await stat(file);
      if (size > 0) out.push({ name, bytes: size });
    } catch {
      /* not produced */
    }
  }
  return out;
}

/** Run `fn` over items with at most `limit` at once. */
export async function pool(items, limit, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}
