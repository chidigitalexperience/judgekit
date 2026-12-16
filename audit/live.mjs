#!/usr/bin/env node
// Live-app job (GitHub Actions): Playwright opens each submission's app URL,
// records every network request, runs axe-core and Lighthouse, checks
// security headers and takes a desktop screenshot, plus a full-screen phone
// screenshot (iPhone 15 size, 1179×2556) that the showcase can use.
//
// This runs in a PUBLIC repository's Actions: logs show submission IDs and
// counts only, never app URLs or hosts.
//
// Env: JUDGEKIT_FUNCTIONS_URL, SNAPSHOT_SECRET
//      AUDIT_MODE   pending (default) | all
//      AUDIT_IDS    optional comma-separated IDs (overrides mode)
//      LIVE_SKIP_LIGHTHOUSE=true  skip Lighthouse (local testing)
//      LIVE_ALLOW_PRIVATE=true    allow private addresses (local testing only)

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { api as client, artifactList, logUrl, runId as makeRunId, scrub, uploadArtifacts } from './lib.mjs';
import { assertPublicUrl, isTracker, siteOf } from './hosts.mjs';

const API = client(process.env.JUDGEKIT_FUNCTIONS_URL, process.env.SNAPSHOT_SECRET);
const MODE = process.env.AUDIT_MODE === 'all' ? 'all' : 'pending';
const IDS = process.env.AUDIT_IDS?.trim() || undefined;
const RUN_ID = makeRunId();
const SKIP_LH = process.env.LIVE_SKIP_LIGHTHOUSE === 'true';
const ALLOW_PRIVATE = process.env.LIVE_ALLOW_PRIVATE === 'true' && process.env.GITHUB_ACTIONS !== 'true';
const PORT = 9222;
const HEADERS = ['strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy'];

const assertPublic = (url) => assertPublicUrl(url, ALLOW_PRIVATE);

// iPhone 15 with the whole screen as viewport (no Safari bars), so the image
// matches a phone screenshot a team would upload.
const PHONE = { ...devices['iPhone 15'], viewport: { width: 393, height: 852 } };
delete PHONE.defaultBrowserType;

/** Full-screen phone screenshot of the app's first screen. Throws on failure. */
async function phoneShot(browser, url, path) {
  await assertPublic(url);
  const context = await browser.newContext({ ...PHONE, ignoreHTTPSErrors: false });
  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 45_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(1500); // let entry animations and fonts settle
    await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
  } finally {
    await context.close().catch(() => {});
  }
}

async function lighthouse(url) {
  const { default: lh } = await import('lighthouse');
  const r = await lh(url, { port: PORT, output: 'json', logLevel: 'silent', onlyCategories: ['performance', 'accessibility', 'best-practices'] });
  const c = r?.lhr?.categories ?? {};
  return { report: r?.report, scores: { performance: c.performance?.score, accessibility: c.accessibility?.score, bestPractices: c['best-practices']?.score } };
}

async function liveOnce(browser, item, attempt, out) {
  await assertPublic(item.appUrl);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: false });
  const files = {
    'screenshot.png': join(out, 'screenshot.png'),
    'screenshot-mobile.png': join(out, 'screenshot-mobile.png'),
    'requests.json': join(out, 'requests.json'),
    'axe.json': join(out, 'axe.json'),
    'lighthouse.json': join(out, 'lighthouse.json'),
    'headers.json': join(out, 'headers.json'),
  };
  const errors = [];
  try {
    const page = await context.newPage();
    const requests = [];
    page.on('request', (req) => {
      if (requests.length < 5000) requests.push({ url: req.url().slice(0, 1000), method: req.method(), type: req.resourceType() });
    });
    let response;
    try {
      response = await page.goto(item.appUrl, { waitUntil: 'load', timeout: 45_000 });
    } catch (err) {
      return { status: 'errored', error: /timeout/i.test(err.message) ? 'app did not finish loading within 45 s' : 'app could not be opened', attempt };
    }
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const finalUrl = new URL(page.url());
    const site = siteOf(finalUrl.hostname);
    await page.screenshot({ path: files['screenshot.png'] }).catch(() => errors.push('screenshot failed'));

    const hosts = [...new Set(requests.map((r) => { try { return new URL(r.url).hostname; } catch { return ''; } }).filter(Boolean))];
    const thirdParty = hosts.filter((h) => siteOf(h) !== site).sort();
    const headers = response ? await response.allHeaders() : {};
    const headerFlags = { https: finalUrl.protocol === 'https:', ...Object.fromEntries(HEADERS.map((h) => [h, Boolean(headers[h])])) };

    let axe = { critical: 0, serious: 0, moderate: 0, minor: 0, violations: [] };
    try {
      const res = await new AxeBuilder({ page }).analyze();
      await writeFile(files['axe.json'], JSON.stringify(res));
      for (const v of res.violations) axe[v.impact] = (axe[v.impact] ?? 0) + 1;
      axe.violations = res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
    } catch {
      errors.push('axe-core failed');
    }
    const title = (await page.title().catch(() => '')).slice(0, 200);
    await writeFile(files['requests.json'], JSON.stringify(requests));
    await writeFile(files['headers.json'], JSON.stringify({ status: response?.status(), headers }));
    await context.close();

    await phoneShot(browser, item.appUrl, files['screenshot-mobile.png']).catch(() => errors.push('phone screenshot failed'));

    let lighthouseScores;
    if (!SKIP_LH) {
      try {
        const lh = await lighthouse(finalUrl.href);
        lighthouseScores = lh.scores;
        if (lh.report) await writeFile(files['lighthouse.json'], lh.report);
      } catch {
        errors.push('Lighthouse failed');
      }
    }

    const summary = {
      status: response?.status(),
      finalHost: finalUrl.hostname,
      title,
      requests: requests.length,
      thirdParty,
      trackers: hosts.filter(isTracker).sort(),
      axe,
      lighthouse: lighthouseScores,
      headers: headerFlags,
      errors,
    };
    const artifacts = await artifactList(files);
    const res = await API.post({ action: 'result', kind: 'live', id: item.id, runId: RUN_ID, attempts: attempt, logUrl: logUrl(), trigger: 'workflow', summary, artifacts });
    const failedUploads = await uploadArtifacts(res.uploads, files);
    return { status: res.status, summary, failedUploads };
  } finally {
    await context.close().catch(() => {});
  }
}

async function liveItem(browser, item) {
  const out = await mkdtemp(join(tmpdir(), 'jk-live-'));
  try {
    await API.post({ action: 'start', kind: 'live', id: item.id, runId: RUN_ID });
    let r;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        r = await liveOnce(browser, item, attempt, out);
      } catch (err) {
        r = { status: 'errored', error: scrub(err.message).slice(0, 300), attempt };
      }
      if (r.status !== 'errored') break;
    }
    if (r.status === 'errored') {
      await API.post({ action: 'result', kind: 'live', id: item.id, runId: RUN_ID, status: 'errored', error: r.error, attempts: r.attempt, logUrl: logUrl(), trigger: 'workflow' });
      console.log(`${item.id}: errored (${scrub(r.error)})`);
      return 'errored';
    }
    const s = r.summary;
    console.log(`${item.id}: ${r.status} (${s.requests} requests, ${s.thirdParty.length} third-party, ${s.trackers.length} trackers, axe ${s.axe.critical}/${s.axe.serious} critical/serious)`);
    return r.status;
  } catch (err) {
    console.log(`${item.id}: could not report (${scrub(err.message).slice(0, 200)})`);
    return 'errored';
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

const { items } = await API.queue('live', MODE, IDS);
console.log(`live run ${RUN_ID}: ${items.length} app(s) to check (${IDS ? 'by ID' : `mode ${MODE}`})`);
const tally = {};
if (items.length) {
  const browser = await chromium.launch({ args: [`--remote-debugging-port=${PORT}`] });
  try {
    for (const item of items) {
      const s = await liveItem(browser, item);
      tally[s] = (tally[s] ?? 0) + 1;
    }
  } finally {
    await browser.close();
  }
}
console.log(`done: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing to do'}`);
if (tally.errored) process.exitCode = 1;
