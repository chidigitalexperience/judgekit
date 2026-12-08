// Pure logic for the showcase freeze and take-downs, kept apart from the
// endpoints so it can be unit tested.
//
// During the freeze each accepted app has an approved version (baseline):
// a fingerprint of the deployed app (hashes of the page's own HTML, scripts,
// styles and wasm, the site it ends up on, its trackers) and the repository
// commit. The monitor checks each app every 30 minutes. A deployed change
// that a second load confirms hides the app, unless a chair has opened a fix
// window for it; then it waits for the chair's approval. A repository-only
// change is flagged, not hidden.
//
// Separately, a chair can pull any accepted app from the showcase at any
// time (submissions/{id}.pulled). An app is listed only if it is neither
// pulled nor hidden.

export type Asset = { key: string; sha256: string };

/** What the monitor saw of the deployed app. `key` is "<type> <path without query>". */
export type Fingerprint = {
  finalHost: string;
  assets: Asset[];
  thirdParty: string[];
  trackers: string[];
};

/** One monitor result, as stored in monitor/{id} and monitor/{id}/checks. */
export type Check = {
  runId: string;
  attempt: 1 | 2;
  at: string;
  online: boolean;
  httpStatus?: number;
  error?: string;
  fingerprint: Fingerprint | null;
  /** Asset keys whose hash differed between two loads a minute apart (second attempt only). */
  unstable?: string[];
  headSha: string | null;
};

export type Baseline = {
  fingerprint: Fingerprint;
  unstable: string[];
  sha: string | null;
  runId: string;
  approvedBy: string;
  approvedAt: string;
  note?: string;
};

export type HideReason = 'unapproved-change' | 'window-expired';

export type Freeze = {
  /** full: a deployed change hides the app. repo: only the repository commit is compared (apps whose files change on every load). */
  mode?: 'full' | 'repo';
  baseline?: Baseline | null;
  /** Set by Start freeze: the next confirmed check becomes the baseline. */
  awaitingBaseline?: boolean;
  window?: { until: string; by: string; openedAt: string; note?: string } | null;
  /** A change seen inside a fix window, waiting for a chair. */
  pending?: { runId: string; at: string } | null;
  hidden?: { reason: HideReason; at: string; by: string; changes?: string[] } | null;
  last?: {
    runId: string;
    attempt: number;
    at: string;
    online: boolean;
    deployed: 'same' | 'changed' | 'unknown';
    repo: 'same' | 'changed' | 'unknown';
    changes: string[];
    info: string[];
  };
};

export type Pulled = { by: string; at: string; note: string } | null | undefined;

// ---------------------------------------------------------------- input

const HOST_RE = /^[a-z0-9.-]{1,200}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const KEY_RE = /^(document|script|stylesheet|wasm|serviceworker) \/[^\s]{0,400}$/;

const hosts = (v: unknown) =>
  [...new Set((Array.isArray(v) ? v : []).map((h) => String(h).toLowerCase()).filter((h) => HOST_RE.test(h)))].sort().slice(0, 200);

/** Validate a fingerprint from the monitor runner; null if it is not one. */
export function cleanFingerprint(raw: unknown): Fingerprint | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const finalHost = String(r.finalHost ?? '').toLowerCase();
  if (!HOST_RE.test(finalHost)) return null;
  const seen = new Set<string>();
  const assets: Asset[] = [];
  for (const a of Array.isArray(r.assets) ? r.assets : []) {
    const key = String((a as Asset)?.key ?? '');
    const sha256 = String((a as Asset)?.sha256 ?? '');
    if (!KEY_RE.test(key) || !SHA256_RE.test(sha256) || seen.has(key)) continue;
    seen.add(key);
    assets.push({ key, sha256 });
    if (assets.length >= 300) break;
  }
  assets.sort((a, b) => a.key.localeCompare(b.key));
  return { finalHost, assets, thirdParty: hosts(r.thirdParty), trackers: hosts(r.trackers) };
}

export const cleanSha = (v: unknown) => (typeof v === 'string' && GIT_SHA_RE.test(v) ? v : null);
export const cleanKeys = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((k) => KEY_RE.test(k)).slice(0, 300) : []);

// ---------------------------------------------------------------- compare

export type Diff = {
  deployed: 'same' | 'changed';
  /** Differences that count: each one alone would hide the app. */
  changes: string[];
  /** Differences shown to chairs that never hide an app (new third-party hosts, ignored files). */
  info: string[];
};

/**
 * Compare a fingerprint with the approved one. Files that changed between
 * two loads of the approved version (baseline.unstable) are ignored. New
 * trackers and a different final site count as changes; other new
 * third-party hosts (fonts, CDNs) are information only.
 */
export function compareFingerprint(base: Pick<Baseline, 'fingerprint' | 'unstable'>, cur: Fingerprint, mode: Freeze['mode'] = 'full'): Diff {
  const ignore = new Set(base.unstable ?? []);
  const before = new Map(base.fingerprint.assets.map((a) => [a.key, a.sha256]));
  const after = new Map(cur.assets.map((a) => [a.key, a.sha256]));
  const changes: string[] = [];
  const info: string[] = [];

  if (cur.finalHost !== base.fingerprint.finalHost) changes.push(`opens on a different site: ${cur.finalHost} (was ${base.fingerprint.finalHost})`);
  for (const [key, sha] of after) {
    const was = before.get(key);
    if (was === undefined) (ignore.has(key) ? info : changes).push(`new file: ${key}`);
    else if (was !== sha) (ignore.has(key) ? info : changes).push(`${ignore.has(key) ? 'changed (changes on every load)' : 'changed'}: ${key}`);
  }
  for (const key of before.keys()) if (!after.has(key)) (ignore.has(key) ? info : changes).push(`no longer loaded: ${key}`);

  const oldTrackers = new Set(base.fingerprint.trackers);
  for (const t of cur.trackers) if (!oldTrackers.has(t)) changes.push(`new tracker: ${t}`);
  const oldHosts = new Set(base.fingerprint.thirdParty);
  for (const h of cur.thirdParty) if (!oldHosts.has(h) && !cur.trackers.includes(h)) info.push(`new third-party host: ${h}`);

  if (mode === 'repo') return { deployed: 'same', changes: [], info: [...changes.map((c) => `ignored (repository-only monitoring): ${c}`), ...info] };
  return { deployed: changes.length ? 'changed' : 'same', changes, info };
}

// ---------------------------------------------------------------- state

export type Outcome = {
  freeze: Freeze;
  /** Ask the runner to load the app again in a minute and post attempt 2. */
  recheck: boolean;
  /** Log lines for submissions/{id}/freezeLog. */
  events: { event: string; note: string }[];
  /** The app became hidden with this result: start a showcase deploy. */
  hiddenNow: boolean;
};

/**
 * Apply one monitor result to an app's freeze state. Outside an active
 * freeze only `last` changes (online status for the showcase).
 */
export function applyCheck(prev: Freeze | undefined, check: Check, active: boolean, now = Date.now()): Outcome {
  const f: Freeze = { ...(prev ?? {}) };
  const events: Outcome['events'] = [];
  let recheck = false;
  let hiddenNow = false;

  const windowOpen = !!f.window && now < Date.parse(f.window.until);
  const windowEnded = !!f.window && !windowOpen;

  let diff: Diff | null = null;
  if (check.fingerprint && f.baseline) diff = compareFingerprint(f.baseline, check.fingerprint, f.mode);
  const repo: 'same' | 'changed' | 'unknown' =
    check.headSha && f.baseline?.sha ? (check.headSha === f.baseline.sha ? 'same' : 'changed') : 'unknown';

  f.last = {
    runId: check.runId,
    attempt: check.attempt,
    at: check.at,
    online: check.online,
    deployed: diff ? diff.deployed : 'unknown',
    repo,
    changes: diff?.changes ?? [],
    info: diff?.info ?? [],
  };
  if (!active || !check.fingerprint) return { freeze: f, recheck: false, events, hiddenNow };

  // First check after Start freeze: two loads, then the second becomes the approved version.
  if (!f.baseline) {
    if (!f.awaitingBaseline) return { freeze: f, recheck: false, events, hiddenNow };
    if (check.attempt === 1) return { freeze: f, recheck: true, events, hiddenNow };
    f.baseline = {
      fingerprint: check.fingerprint,
      unstable: check.unstable ?? [],
      sha: check.headSha,
      runId: check.runId,
      approvedBy: 'freeze start',
      approvedAt: check.at,
    };
    f.awaitingBaseline = false;
    f.last = { ...f.last, deployed: 'same', repo: 'same' };
    events.push({ event: 'baseline', note: `Approved version recorded at the start of the freeze (${check.fingerprint.assets.length} files${check.unstable?.length ? `, ${check.unstable.length} that change on every load are ignored` : ''}).` });
    return { freeze: f, recheck: false, events, hiddenNow };
  }

  if (diff!.deployed === 'changed') {
    if (windowOpen) {
      if (!f.pending) events.push({ event: 'change-in-window', note: `Change seen during the fix window: ${diff!.changes.join('; ')}` });
      f.pending = { runId: check.runId, at: check.at };
    } else if (check.attempt === 1) {
      recheck = true;
    } else if (!f.hidden) {
      const reason: HideReason = windowEnded || f.pending ? 'window-expired' : 'unapproved-change';
      f.hidden = { reason, at: check.at, by: 'monitor', changes: diff!.changes.slice(0, 20) };
      f.pending = null;
      hiddenNow = true;
      events.push({
        event: 'hidden',
        note: `${reason === 'window-expired' ? 'Fix window ended without approval' : 'Changed without approval'}: ${diff!.changes.join('; ')}`,
      });
    }
  } else if (f.pending && !windowOpen) {
    // The change went away again before anyone approved it.
    f.pending = null;
  }
  if (windowEnded) {
    events.push({ event: 'window-ended', note: 'Fix window ended.' });
    f.window = null;
  }
  if (repo === 'changed' && prev?.last?.repo !== 'changed') {
    events.push({ event: 'repo-changed', note: `Repository has a new commit (${check.headSha!.slice(0, 7)}) that is not approved.` });
  }
  return { freeze: f, recheck, events, hiddenNow };
}

/** Whether the showcase lists the app. */
export function isListed(sub: { pulled?: Pulled; freeze?: Freeze }) {
  return !sub.pulled && !sub.freeze?.hidden;
}

/** Accepted, not withdrawn: the apps the showcase is about. */
export function isShowcaseApp(sub: { outcome?: unknown; withdrawn?: unknown }) {
  return sub.outcome === 'accept' && !sub.withdrawn;
}

/**
 * Showcase apps the monitor checks: everything except store-only apps
 * (decided 8 Dec: store review is too slow for changes during CHI, so a
 * native app gets the code checks only). An app with both keeps its web
 * version monitored.
 */
export function isMonitored(sub: { outcome?: unknown; withdrawn?: unknown; delivery?: unknown }) {
  return isShowcaseApp(sub) && sub.delivery !== 'store';
}

/** The web address the showcase opens: the approved production URL, else the prototype's. */
export function webUrl(sub: { delivery?: unknown; production_url?: unknown; app_url?: unknown }): string | null {
  if (sub.delivery === 'store') return null;
  const u = sub.production_url || sub.app_url;
  return u ? String(u) : null;
}

/** Fix-window length a chair may ask for, in hours. */
export function windowHours(v: unknown) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0.25 && n <= 24 ? n : 2;
}
