#!/usr/bin/env node
// Showcase monitor (GitHub Actions, every 30 minutes while the showcase is
// up): for each accepted app, load it once in Chromium and fingerprint it
// (SHA-256 of the HTML, scripts, styles and wasm it loads from its own site,
// plus the site it ends on, its third-party hosts and trackers), and read
// its repository's HEAD commit. ingestMonitor compares with the approved
// version (functions/src/freezeLogic.ts) and may ask for a second load: then
// the runner loads the app again a minute later, and files that differ
// between the two loads are reported as "unstable" (they change on every
// load, so they are not compared).
//
// This runs in a PUBLIC repository's Actions: logs show submission IDs and
// counts only, never app URLs, hosts or what changed.
//
// Env: JUDGEKIT_FUNCTIONS_URL, SNAPSHOT_SECRET
//      MONITOR_RECHECK_MS        wait before the second load (default 60000)
//      MONITOR_CONCURRENCY       apps loaded at once (default 3)
//      LIVE_ALLOW_PRIVATE=true   allow private addresses (local testing only)

import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { api as client, pool, run, runId as makeRunId, scrub } from './lib.mjs';
import { assertPublicUrl, isTracker, siteOf } from './hosts.mjs';
import { GIT_SAFE, gitEnv, normaliseRepoUrl, parseLsRemote } from '../snapshot/lib.mjs';

let API;
const RUN_ID = makeRunId('monitor');
const RECHECK_MS = Number(process.env.MONITOR_RECHECK_MS ?? 60_000);
const CONCURRENCY = Number(process.env.MONITOR_CONCURRENCY ?? 3) || 3;
const ALLOW_PRIVATE = process.env.LIVE_ALLOW_PRIVATE === 'true' && process.env.GITHUB_ACTIONS !== 'true';
const TYPES = new Set(['document', 'script', 'stylesheet']);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** Which fingerprinted kind a response is, or null. Exported for tests. */
export function assetKind(resourceType, contentType = '') {
  if (TYPES.has(resourceType)) return resourceType;
  if (/application\/wasm/i.test(contentType)) return 'wasm';
  return null;
}

/** Fingerprint from collected responses: same-site files only, first one per key. Exported for tests. */
export function buildFingerprint(finalHost, responses, hosts) {
  const site = siteOf(finalHost);
  const seen = new Set();
  const assets = [];
  for (const r of responses) {
    if (!r || siteOf(r.host) !== site) continue;
    const key = `${r.kind} ${r.path.slice(0, 400)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    assets.push({ key, sha256: r.sha256 });
  }
  assets.sort((a, b) => a.key.localeCompare(b.key));
  const all = [...new Set(hosts)].sort();
  return {
    finalHost,
    assets,
    thirdParty: all.filter((h) => siteOf(h) !== site),
    trackers: all.filter(isTracker),
  };
}

/** Keys whose hash differs between two loads. Exported for tests. */
export function unstableKeys(a, b) {
  const first = new Map(a.assets.map((x) => [x.key, x.sha256]));
  return b.assets.filter((x) => first.has(x.key) && first.get(x.key) !== x.sha256).map((x) => x.key);
}

async function load(browser, appUrl) {
  await assertPublicUrl(appUrl, ALLOW_PRIVATE);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const hosts = [];
    const pending = [];
    page.on('request', (req) => {
      try {
        if (hosts.length < 2000) hosts.push(new URL(req.url()).hostname.toLowerCase());
      } catch {
        /* data: and the like */
      }
    });
    page.on('response', (res) => {
      const kind = assetKind(res.request().resourceType(), res.headers()['content-type']);
      if (!kind || pending.length >= 500) return;
      let u;
      try {
        u = new URL(res.url());
      } catch {
        return;
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
      pending.push(
        res
          .body()
          .then((b) => ({ kind, host: u.hostname.toLowerCase(), path: u.pathname, sha256: sha256(b) }))
          .catch(() => null), // redirects have no body
      );
    });
    let response;
    try {
      response = await page.goto(appUrl, { waitUntil: 'load', timeout: 45_000 });
    } catch (err) {
      return { online: false, fingerprint: null, error: /timeout/i.test(err.message) ? 'did not finish loading within 45 s' : 'could not be opened' };
    }
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const httpStatus = response?.status();
    // An error page is an outage, not a new version: never fingerprint it.
    if (!httpStatus || httpStatus >= 400) return { online: false, httpStatus, fingerprint: null, error: `HTTP ${httpStatus ?? 'no response'}` };
    const finalHost = new URL(page.url()).hostname.toLowerCase();
    const responses = await Promise.all(pending);
    return { online: true, httpStatus, fingerprint: buildFingerprint(finalHost, responses, hosts) };
  } finally {
    await context.close().catch(() => {});
  }
}

const heads = new Map();
/** The repository's HEAD commit, or null. One lookup per repository per run. */
function headOf(repoUrl) {
  const norm = repoUrl ? normaliseRepoUrl(repoUrl) : { ok: false };
  if (!norm.ok) return Promise.resolve(null);
  if (!heads.has(norm.url)) {
    heads.set(
      norm.url,
      run('git', [...GIT_SAFE, 'ls-remote', '--symref', norm.url, 'HEAD'], { timeout: 60_000, env: gitEnv() }).then((r) => (r.code === 0 ? parseLsRemote(r.stdout)?.sha ?? null : null)),
    );
  }
  return heads.get(norm.url);
}

async function check(browser, item, attempt, first) {
  let r;
  try {
    r = await load(browser, item.appUrl);
  } catch (err) {
    r = { online: false, fingerprint: null, error: scrub(err.message).slice(0, 200) };
  }
  const headSha = await headOf(item.repoUrl);
  const body = { id: item.id, runId: RUN_ID, attempt, online: r.online, httpStatus: r.httpStatus, error: r.error, fingerprint: r.fingerprint, headSha };
  if (attempt === 2 && first?.fingerprint && r.fingerprint) body.unstable = unstableKeys(first.fingerprint, r.fingerprint);
  const reply = await API.postTo('ingestMonitor', body);
  return { ...r, reply };
}

async function main() {
  API = client(process.env.JUDGEKIT_FUNCTIONS_URL, process.env.SNAPSHOT_SECRET);
  const { items } = await API.get('monitorQueue');
  console.log(`monitor run ${RUN_ID}: ${items.length} app(s)`);
  if (!items.length) return;
  const tally = { online: 0, offline: 0, rechecked: 0, hidden: 0, errored: 0 };
  const firsts = new Map();
  const browser = await chromium.launch();
  try {
    await pool(items, CONCURRENCY, async (item) => {
      try {
        const r = await check(browser, item, 1);
        firsts.set(item.id, r);
        tally[r.online ? 'online' : 'offline']++;
      } catch (err) {
        tally.errored++;
        console.log(`${item.id}: could not report (${scrub(err.message).slice(0, 200)})`);
      }
    });
    const again = items.filter((i) => firsts.get(i.id)?.reply?.recheck);
    if (again.length) {
      console.log(`${again.length} app(s) to load again in ${Math.round(RECHECK_MS / 1000)} s`);
      await new Promise((ok) => setTimeout(ok, RECHECK_MS));
      await pool(again, CONCURRENCY, async (item) => {
        try {
          const r = await check(browser, item, 2, firsts.get(item.id));
          tally.rechecked++;
          if (r.reply?.hidden) {
            tally.hidden++;
            console.log(`${item.id}: hidden from the showcase (changed without approval). See /admin/showcase.`);
          }
        } catch (err) {
          tally.errored++;
          console.log(`${item.id}: could not report the second load (${scrub(err.message).slice(0, 200)})`);
        }
      });
    }
  } finally {
    await browser.close();
  }
  console.log(`done: ${Object.entries(tally).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  // A red run makes GitHub email whoever watches the workflow.
  if (tally.hidden || tally.errored) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
