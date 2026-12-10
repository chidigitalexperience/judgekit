// Team result pages: checklist suggestions from the audit, and the
// notification email drafts. The chairs choose and edit what goes on a
// team's checklist; nothing here is added on its own.
import { flagged, type Planned } from './planned';

/** text and why go to the team as written; hint is for the chairs only. */
export type Suggestion = { key: string; text: string; why: string; hint?: string };

type Check = { status?: string; detail?: string } | undefined;
/** A key from the item's own words, so the same finding matches across audit runs. */
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);

const warned = (c: Check) => c?.status === 'warning' || c?.status === 'failed';

const PROGRAMME_OK_SOURCE = ['official_feed'];
const PROGRAMME_OK_UPDATES = ['polls_version', 'refetches_latest', 'fetched_on_load'];
const PDF_OK = ['none', 'links_only'];

/**
 * What the audit found that an accepted team should change, as checklist
 * items for the chairs to add. Same rules as the warnings on the submission
 * page (auditLogic.ts and planned.ts).
 */
export function checklistSuggestions(sub: Record<string, any>, audit: Record<string, any> | null | undefined): Suggestion[] {
  const out: Suggestion[] = [];
  const r = audit?.ai?.report;
  (r?.functional_vs_mocked?.mocked ?? []).forEach((m: string) =>
    out.push({ key: `mocked:${norm(m)}`, text: `Make this work for real: ${m}`, why: 'This is simulated in the prototype. Apps on the showcase must be fully working at CHI.' }),
  );
  (r?.planned_beyond_prototype ?? []).forEach((p: Planned) => {
    if (flagged(p))
      out.push({
        key: `planned:${norm(p.change)}`,
        text: `Update your personal data statement to cover: ${p.change} (adds ${p.data_added.join(', ')})`,
        why: "This planned change adds personal data that your statement does not fully cover.",
      });
  });
  const pd = r?.programme_data;
  if (pd && (!PROGRAMME_OK_SOURCE.includes(pd.source) || !PROGRAMME_OK_UPDATES.includes(pd.updates)))
    out.push({ key: 'programme', text: 'Use the live CHI 2027 programme feed (chidigitalexperience.org/data/chi2027/) and keep it up to date while the app runs.', why: 'The prototype does not load the live programme feed, or does not keep it up to date.', hint: `Programme data: ${pd.source}, updates: ${pd.updates}.` });
  if (pd && !PDF_OK.includes(pd.pdfs?.handling))
    out.push({ key: 'pdfs', text: 'Link to paper PDFs instead of downloading, storing or processing them.', why: 'The prototype downloads, stores or processes paper PDFs.', hint: `Paper PDFs: ${pd.pdfs?.handling}.` });

  const scan = audit?.scan?.checks ?? {};
  if (warned(scan.licence)) out.push({ key: 'licence', text: 'Add an OSI-approved open source licence to your repository.', why: scan.licence?.detail ?? 'No open source licence was found.' });
  if (warned(scan.secrets)) out.push({ key: 'secrets', text: 'Remove keys or secrets from your repository and rotate them.', why: scan.secrets?.detail ?? 'Keys or secrets were found in the repository.' });
  if (warned(scan.deps)) out.push({ key: 'deps', text: 'Update dependencies with high or critical vulnerabilities.', why: scan.deps?.detail ?? 'Some dependencies have known vulnerabilities.' });
  if (warned(scan.code)) out.push({ key: 'code', text: 'Fix the high-severity findings from the code scan.', why: scan.code?.detail ?? 'The code has high-severity findings.' });
  if (warned(sub.checks?.icon)) out.push({ key: 'icon', text: 'Upload a square PNG icon, at least 512 × 512, in the icon section below.', why: sub.checks?.icon?.detail ?? 'The icon does not meet the requirements.' });

  // AI pass: data, keys, reviewer-aimed text, items worth checking.
  (r?.personal_data ?? []).forEach((p: { data: string; declared: string; sent_to?: string[] }) => {
    if (p.declared === 'no')
      out.push({ key: `undeclared:${norm(p.data)}`, text: `Add to your personal data statement: ${p.data}${p.sent_to?.length ? ` (sent to ${p.sent_to.join(', ')})` : ''}, or stop collecting it.`, why: 'The app handles this personal data, but your personal data statement does not mention it.' });
  });
  (r?.ai_components ?? []).forEach((a: { service: string; key_location: string }) => {
    if (a.key_location === 'client')
      out.push({ key: `aikey:${norm(a.service)}`, text: `Move the ${a.service} key out of the app's own code to a server, and rotate it.`, why: 'The key is shipped to the browser or device, where anyone can read it.' });
  });
  if ((r?.injection_attempts ?? []).length)
    out.push({ key: 'injection', text: 'Remove text addressed to AI reviewers from your repository.', why: `${r.injection_attempts.length} place(s) in the repository contain instructions aimed at AI tools.` });
  (r?.worth_checking ?? []).forEach((w: { summary: string; kind?: string }) =>
    out.push({ key: `worth:${norm(w.summary)}`, text: w.summary, why: '', hint: `Worth checking${w.kind ? ` (${w.kind})` : ''}. Reword as a change for the team, or skip it.` }),
  );

  // Live app: trackers, accessibility, security headers.
  const ls = audit?.live?.summary;
  if (ls?.trackers?.length)
    out.push({ key: 'trackers', text: `Remove analytics or tracking (${ls.trackers.join(', ')}), or declare it in your personal data statement and ask attendees first.`, why: 'These are contacted when the app loads.' });
  if (ls?.axe && (ls.axe.critical > 0 || ls.axe.serious > 0)) {
    const ids = (ls.axe.violations ?? []).filter((v: { impact: string }) => v.impact === 'critical' || v.impact === 'serious').map((v: { id: string }) => v.id);
    out.push({ key: 'axe', text: `Fix the critical and serious accessibility issues${ids.length ? `: ${ids.slice(0, 8).join(', ')}` : ''}.`, why: `An accessibility check found ${ls.axe.critical} critical and ${ls.axe.serious} serious issues.` });
  }
  const missingHeaders = Object.entries((ls?.headers ?? {}) as Record<string, boolean>).filter(([, ok]) => !ok).map(([h]) => h);
  if (missingHeaders.includes('https')) out.push({ key: 'https', text: 'Serve the app over HTTPS only.', why: 'The deployed app is not served over HTTPS.' });
  const headers = missingHeaders.filter((h) => h !== 'https');
  if (headers.length) out.push({ key: 'headers', text: `Add these security headers to the deployed app: ${headers.join(', ')}.`, why: 'These are missing from the deployed app.' });

  // Video over 5 minutes.
  const seconds = Number(sub.video_copy?.seconds);
  // Only length warnings: a missing or private video is covered by the links section of the team page.
  if (sub.checks?.video?.status === 'warning' || seconds > 300)
    out.push({ key: 'video', text: 'Keep the updated walkthrough video to 5 minutes or less.', why: sub.checks?.video?.detail ?? `The video is ${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')} long.` });

  // Conditions written during hurdle review.
  for (const [key, label] of HURDLE_LABEL) {
    const note = String(sub.hurdles?.[key]?.note ?? '').trim();
    if (note) out.push({ key: `hurdle-${key}`, text: note, why: '', hint: `Note from hurdle review (${label}, ${sub.hurdles[key].decision ?? 'no decision'}). Reword as a change for the team, or skip it.` });
  }
  const override = String(sub.hurdles?.override?.note ?? '').trim();
  if (override) out.push({ key: 'hurdle-override', text: override, why: '', hint: 'Override note from hurdle review. Reword as a change for the team, or skip it.' });
  // The same finding can come from two places (e.g. two mocked items reading alike): keep the first.
  const seen = new Set<string>();
  return out.filter((x) => !seen.has(x.key) && seen.add(x.key));
}

const HURDLE_LABEL = [
  ['open_source', 'Open source'],
  ['security', 'Security'],
  ['data_protection', 'Data protection'],
] as const;

// ---------------------------------------------------------------- re-check

export type RunKind = 'scan' | 'ai' | 'live';

/** Which audit run each suggestion comes from: 'current' for the submission's own checks (icon, video), 'chair' for hurdle notes. */
export function suggestionRun(key: string): RunKind | 'current' | 'chair' {
  const family = key.split(':')[0];
  if (['mocked', 'planned', 'programme', 'pdfs', 'undeclared', 'aikey', 'injection', 'worth'].includes(family)) return 'ai';
  if (['licence', 'secrets', 'deps', 'code'].includes(family)) return 'scan';
  if (['trackers', 'axe', 'https', 'headers'].includes(family)) return 'live';
  if (family.startsWith('hurdle-')) return 'chair';
  return 'current'; // icon and video: the intake checks, re-run whenever the team changes them
}

/** Per-item findings from the AI pass, matched by their wording: a reworded finding reads as gone. */
const WORDED = ['mocked', 'planned', 'undeclared', 'aikey', 'worth'];

export type Recheck = {
  at: string;
  fromSha: string;
  prototype?: {
    sha?: string;
    scan?: { checks?: unknown } | null;
    ai?: { report?: unknown } | null;
    live?: { summary?: unknown } | null;
    checks?: unknown;
    video_copy?: unknown;
    hurdles?: unknown;
  };
};

export type RunState = 'waiting' | 'running' | 'errored' | 'done';
export type Badge = { state: 'still' | 'gone' | 'waiting' | 'chair'; label: string };

type Job = { status?: string; ranAt?: string; sha?: string; wanted?: boolean } | undefined;

/** Where each run is since the re-check started. Scan and AI must also be on the new pin. */
export function runState(kind: RunKind, job: Job, recheck: Recheck, pinnedSha: string | undefined): RunState {
  if (!job?.ranAt || job.ranAt <= recheck.at) return job?.status === 'running' ? 'running' : 'waiting';
  if (job.status === 'running') return 'running';
  if (job.status === 'errored') return 'errored';
  if (kind !== 'live' && (!pinnedSha || job.sha !== pinnedSha)) return 'waiting';
  return 'done';
}

/**
 * After a re-check: for each audit item on the checklist, whether the new
 * runs still flag it, and the flags the prototype did not have.
 */
export function compareRecheck(
  sub: Record<string, any>,
  audit: Record<string, any> | null | undefined,
  recheck: Recheck,
  items: { id: string; source?: string }[],
) {
  const runs = {
    scan: runState('scan', audit?.scan, recheck, sub.pinnedSha),
    ai: runState('ai', audit?.ai, recheck, sub.pinnedSha),
    live: runState('live', audit?.live, recheck, sub.pinnedSha),
  };
  const ready = (run: ReturnType<typeof suggestionRun>) => run === 'current' || (run !== 'chair' && runs[run] === 'done');
  const now = checklistSuggestions(sub, audit);
  const nowKeys = new Set(now.map((s) => s.key));

  const badges: Record<string, Badge> = {};
  for (const it of items) {
    const src = it.source ?? '';
    if (src === 'chairs') badges[it.id] = { state: 'chair', label: 'Yours to judge' };
    if (!src.startsWith('audit:')) continue;
    const key = src.slice(6);
    const run = suggestionRun(key);
    if (run === 'chair') badges[it.id] = { state: 'chair', label: 'Yours to judge' };
    else if (!ready(run)) badges[it.id] = { state: 'waiting', label: `Waiting for the ${RUN_LABEL[run as RunKind]}` };
    else if (nowKeys.has(key)) badges[it.id] = { state: 'still', label: 'Still flagged' };
    else badges[it.id] = { state: 'gone', label: WORDED.includes(key.split(':')[0]) ? 'Not in the new AI pass (check its wording below)' : 'No longer flagged' };
  }

  const p = recheck.prototype;
  const before = p
    ? new Set(checklistSuggestions({ checks: p.checks, video_copy: p.video_copy, hurdles: p.hurdles }, { scan: p.scan ?? undefined, ai: p.ai ?? undefined, live: p.live ?? undefined }).map((s) => s.key))
    : null;
  const used = new Set(items.map((i) => i.source));
  const fresh = before
    ? now.filter((s) => {
        const run = suggestionRun(s.key);
        return run !== 'chair' && run !== 'current' && ready(run) && !before.has(s.key) && !used.has(`audit:${s.key}`);
      })
    : [];
  return { runs, badges, fresh };
}

export const RUN_LABEL: Record<RunKind, string> = { scan: 'code scan', ai: 'AI pass', live: 'live-app check' };

/** Where a suggestion came from, for the chairs. */
export function sourceLabel(key: string) {
  const run = suggestionRun(key);
  return run === 'chair' ? 'hurdle review' : run === 'current' ? 'intake check' : RUN_LABEL[run];
}

export type ResultsSettings = { siteUrl: string; fromAddress: string; signature: string; due: string };

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The notification email: decision and the team's link. The page itself has the scores, comments and next steps. */
export function resultEmail(outcome: 'accept' | 'decline', leadName: string, appName: string, url: string, s: ResultsSettings) {
  const subject = outcome === 'accept' ? `CHI 2027 Digital Experience Competition: ${appName} is provisionally accepted` : `CHI 2027 Digital Experience Competition: the result for ${appName}`;
  const body =
    outcome === 'accept'
      ? `Dear ${first(leadName)},

Congratulations: ${appName} has been provisionally accepted to the CHI 2027 Digital Experience Competition.

Your acceptance is confirmed once you have completed the checklist on your team's page and the chairs have checked it. Until then, your app is not shared with conference attendees.

Your team's page has the judges' scores and comments, the checklist of what we need from you, and the details for the showcase:

${url}

Please complete everything on that page by ${s.due}. The link needs no sign-in and is personal to your team: please share it only with your team members.

If anything is unclear, reply to this email.

With best wishes,
${s.signature}`
      : `Dear ${first(leadName)},

Thank you for entering ${appName} in the CHI 2027 Digital Experience Competition. We are sorry to say that it has not been accepted this year.

The judges' scores and comments are on your team's page:

${url}

The link needs no sign-in and is personal to your team. If you have questions, reply to this email.

With thanks,
${s.signature}`;
  return { subject, body };
}

export const FIELD_LABEL: Record<string, string> = {
  app_name: 'App name',
  tagline: 'Tagline',
  one_liner: 'One-line description',
  description: 'Full description',
  delivery: 'How attendees get it',
  production_url: 'Production web address',
  app_store_url: 'App Store link',
  play_url: 'Google Play link',
  repo_url: 'Repository',
  video_url: 'Walkthrough video',
  icon_file: 'Icon',
  screenshots: 'Screenshots',
  poster_file: 'Video poster',
  team_members: 'Team members',
};

export const DELIVERY_LABEL: Record<string, string> = { web: 'Opens in the browser', store: 'From the App Store or Google Play', both: 'Both' };

export const DEFAULT_CONSENT = `By agreeing, the lead confirms on behalf of every team member that:

- The CHI 2027 chairs may publish the app's name, descriptions, icon, screenshots, video and the team members who chose to be shown, on the showcase (apps.chidigitalexperience.org) and in CHI 2027 materials, until the end of 2027.
- The team owns the rights to everything it submits, or has permission to use it.
- The app handles attendee data as described in the team's personal data statement and the answers on this page.

[Placeholder: replace with the chairs' final consent text before releasing pages.]`;
