// Pure helpers for the snapshot runner. No dependencies, no I/O.

/**
 * Normalise a repository URL from the form. Only public https git URLs are
 * accepted; anything else is reported as invalid rather than fetched.
 * Browser URLs such as github.com/o/r/tree/main are cut back to the repo.
 * @param {string} raw
 * @returns {{ ok: true, url: string, note?: string } | { ok: false, reason: string }}
 */
export function normaliseRepoUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  let u;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: 'not a URL' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not https' };
  if (u.username || u.password) return { ok: false, reason: 'contains credentials' };
  if (!u.hostname.includes('.')) return { ok: false, reason: 'bad host' };

  const parts = u.pathname.split('/').filter(Boolean);
  let note;
  const host = u.hostname.toLowerCase();
  const forgeHosts = ['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'];
  if (forgeHosts.includes(host)) {
    // GitLab uses /-/tree/..., GitHub /tree/..., Bitbucket /src/...
    const cut = parts.findIndex((p) => ['-', 'tree', 'blob', 'src', 'commits', 'issues', 'pulls'].includes(p));
    if (cut !== -1) {
      note = `trimmed "/${parts.slice(cut).join('/')}" from URL; snapshot is of the default branch`;
      parts.length = cut;
    }
    if (host === 'github.com' && parts.length > 2) parts.length = 2;
    if (parts.length < 2) return { ok: false, reason: 'not a repository URL' };
  }
  if (parts.length === 0) return { ok: false, reason: 'not a repository URL' };
  const last = parts.length - 1;
  parts[last] = parts[last].replace(/\.git$/, '');
  const url = `https://${host}${u.port ? `:${u.port}` : ''}/${parts.join('/')}`;
  return note ? { ok: true, url, note } : { ok: true, url };
}

/**
 * Parse `git ls-remote --symref <url> HEAD` output.
 * @param {string} out
 * @returns {{ sha: string, branch: string | null } | null}
 */
export function parseLsRemote(out) {
  let sha = null;
  let branch = null;
  for (const line of String(out).split('\n')) {
    const sym = line.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/);
    if (sym) branch = sym[1];
    const head = line.match(/^([0-9a-f]{40}|[0-9a-f]{64})\s+HEAD$/);
    if (head) sha = head[1];
  }
  return sha ? { sha, branch } : null;
}

/**
 * Decide whether a git failure means the submission failed (repo is not
 * public or does not exist) or the check itself errored (network, timeout).
 * An error never counts as a failure.
 * @param {string} stderr
 * @param {boolean} timedOut
 * @returns {'failed' | 'errored'}
 */
export function classifyGitError(stderr, timedOut) {
  if (timedOut) return 'errored';
  const s = String(stderr);
  if (
    /repository not found|not found|could not read username|authentication failed|terminal prompts disabled|access denied|\b40[13]\b|does not appear to be a git repository|invalid username or password/i.test(
      s,
    )
  ) {
    return 'failed';
  }
  return 'errored';
}

/**
 * Remove anything that looks like a URL from text, so a log line can never
 * reveal a repository.
 * @param {string} text
 */
export function scrubUrls(text) {
  return String(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>');
}

/**
 * Run async work over items with a fixed number in flight.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Environment and -c options for running git on team-supplied URLs: no
 * prompts, credentials, hooks, system or user config, LFS, or protocols
 * other than https.
 */
export function gitEnv(env = process.env) {
  return {
    PATH: env.PATH,
    HOME: env.HOME,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'true',
    SSH_ASKPASS: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_PROTOCOL_FROM_USER: '0',
    LC_ALL: 'C',
  };
}
export const GIT_SAFE = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'credential.helper=',
  '-c', 'protocol.allow=never',
  '-c', 'protocol.https.allow=always',
  '-c', 'core.autocrlf=false',
  '-c', 'fetch.recurseSubmodules=false',
  '-c', 'http.followRedirects=initial',
];
