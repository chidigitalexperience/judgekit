// Team result pages: checklist suggestions from the audit, and the
// notification email drafts. The chairs choose and edit what goes on a
// team's checklist; nothing here is added on its own.
import { flagged, type Planned } from './planned';

export type Suggestion = { key: string; text: string; why: string };

type Check = { status?: string; detail?: string } | undefined;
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
  (r?.functional_vs_mocked?.mocked ?? []).forEach((m: string, i: number) =>
    out.push({ key: `mocked-${i}`, text: `Make this work for real: ${m}`, why: 'Simulated in the prototype (AI pass). Accepted apps must be fully working at CHI.' }),
  );
  (r?.planned_beyond_prototype ?? []).forEach((p: Planned, i: number) => {
    if (flagged(p))
      out.push({
        key: `planned-${i}`,
        text: `Update your personal data statement to cover: ${p.change} (adds ${p.data_added.join(', ')})`,
        why: "A planned change adds personal data your statement does not fully cover (AI pass).",
      });
  });
  const pd = r?.programme_data;
  if (pd && (!PROGRAMME_OK_SOURCE.includes(pd.source) || !PROGRAMME_OK_UPDATES.includes(pd.updates)))
    out.push({ key: 'programme', text: 'Use the live CHI 2027 programme feed (chidigitalexperience.org/data/chi2027/) and keep it up to date while the app runs.', why: `Programme data: ${pd.source}, updates: ${pd.updates} (AI pass).` });
  if (pd && !PDF_OK.includes(pd.pdfs?.handling))
    out.push({ key: 'pdfs', text: 'Link to paper PDFs instead of downloading, storing or processing them.', why: `Paper PDFs: ${pd.pdfs?.handling} (AI pass).` });

  const scan = audit?.scan?.checks ?? {};
  if (warned(scan.licence)) out.push({ key: 'licence', text: 'Add an OSI-approved open source licence to your repository.', why: scan.licence?.detail ?? 'Licence check.' });
  if (warned(scan.secrets)) out.push({ key: 'secrets', text: 'Remove keys or secrets from your repository and rotate them.', why: scan.secrets?.detail ?? 'Secrets scan.' });
  if (warned(scan.deps)) out.push({ key: 'deps', text: 'Update dependencies with high or critical vulnerabilities.', why: scan.deps?.detail ?? 'Dependency scan.' });
  if (warned(scan.code)) out.push({ key: 'code', text: 'Fix the high-severity findings from the code scan.', why: scan.code?.detail ?? 'Code scan.' });
  if (warned(sub.checks?.icon)) out.push({ key: 'icon', text: 'Upload a square PNG icon, at least 512 × 512, in the icon section below.', why: sub.checks?.icon?.detail ?? 'Icon check.' });
  return out;
}

export type ResultsSettings = { siteUrl: string; fromAddress: string; signature: string; due: string };

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The notification email: decision and the team's link. The page itself has the scores, comments and next steps. */
export function resultEmail(outcome: 'accept' | 'decline', leadName: string, appName: string, url: string, s: ResultsSettings) {
  const subject = outcome === 'accept' ? `CHI 2027 Digital Experience Competition: ${appName} is accepted` : `CHI 2027 Digital Experience Competition: the result for ${appName}`;
  const body =
    outcome === 'accept'
      ? `Dear ${first(leadName)},

Congratulations: ${appName} has been accepted to the CHI 2027 Digital Experience Competition.

Your team's page has the judges' scores and comments, a checklist of what we need from you, and the details for the showcase:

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
