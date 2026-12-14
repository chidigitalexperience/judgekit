// Email drafts. The app sends nothing: a chair copies these into Outlook and
// sends them from the competition address.

import { csvCell } from './scores';

export type JudgingSettings = { siteUrl: string; deadline: string; fromAddress: string; signature: string };
export const DEFAULT_SETTINGS: JudgingSettings = {
  siteUrl: 'https://judge.chidigitalexperience.org',
  deadline: '15 January 2027',
  fromAddress: 'app@chi2027.acm.org',
  signature: 'The CHI 2027 Digital Experience Competition chairs',
};

export type TaskLine = { submissionId: string; appName: string; url: string };

const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const lines = (tasks: TaskLine[]) => tasks.map((t) => `- ${t.submissionId} ${t.appName}: ${t.url}`).join('\n');

export function taskEmail(judgeName: string, tasks: TaskLine[], s: JudgingSettings) {
  const n = tasks.length;
  const subject = `CHI 2027 Digital Experience Competition: your judging task${n === 1 ? '' : 's'}`;
  const body = `Dear ${first(judgeName)},

Thank you for judging the CHI 2027 Digital Experience Competition. You have ${n === 1 ? 'one entry' : `${n} entries`} to review. Each link below is yours alone and opens the entry with its review form:

${lines(tasks)}

Please submit your review${n === 1 ? '' : 's'} by ${s.deadline}. Your work is saved as you go, so you can come back to a link at any time.

Each link's page explains the criteria, what each score means, and how to review the entry.

The first screen of each link asks whether you have a conflict of interest with the team. If you do, say so there and we will reassign the entry; you will not see the entry itself.

If you are in mainland China, some links (including YouTube and Google Drive videos) may need a VPN.

Please do not forward this email: the links are personal to you.

With thanks,
${s.signature}`;
  return { subject, body };
}

export type MergeRow = { name: string; email: string; draft: { subject: string; body: string } };

/**
 * Task emails as one CSV for a Word/Outlook mail merge: one row per judge.
 * Holds every judge's personal links, so it is for the chair's machine only.
 */
export function mergeCsv(rows: MergeRow[]): string {
  const head = ['name', 'first_name', 'email', 'subject', 'body'];
  const lines = rows.map((r) => [r.name, first(r.name), r.email, r.draft.subject, r.draft.body.replace(/\r?\n/g, '\r\n')].map(csvCell).join(','));
  // BOM so Excel opens UTF-8 names correctly.
  return '\ufeff' + [head.join(','), ...lines].join('\r\n') + '\r\n';
}

export function reminderEmail(judgeName: string, open: TaskLine[], s: JudgingSettings) {
  const n = open.length;
  const subject = `Reminder: CHI 2027 Digital Experience Competition review${n === 1 ? '' : 's'} due ${s.deadline}`;
  const body = `Dear ${first(judgeName)},

A friendly reminder that ${n === 1 ? 'one review is' : `${n} reviews are`} still open, due by ${s.deadline}:

${lines(open)}

Your drafts are saved, so each link takes you back to where you left off. If you have a conflict of interest with any of these teams, you can say so from the link.

With thanks,
${s.signature}`;
  return { subject, body };
}

// ---------------------------------------------------------------- showcase

export type ShowcaseEmail = 'window' | 'approved' | 'pulled' | 'hidden' | 'restored';
export const SHOWCASE_EMAILS: { kind: ShowcaseEmail; label: string }[] = [
  { kind: 'window', label: 'Fix window open' },
  { kind: 'approved', label: 'Fix approved' },
  { kind: 'hidden', label: 'App hidden' },
  { kind: 'pulled', label: 'App taken down' },
  { kind: 'restored', label: 'App back on the showcase' },
];

/** Drafts to the team about their app on the showcase. `detail` is the window end or the reason. */
export function showcaseEmail(kind: ShowcaseEmail, leadName: string, app: { id: string; name: string }, detail: string, s: JudgingSettings) {
  const hello = `Dear ${first(leadName || 'team')},`;
  const sign = `With thanks,\n${s.signature}`;
  const ref = `${app.name} (${app.id})`;
  switch (kind) {
    case 'window':
      return {
        subject: `${ref}: you can deploy your fix until ${detail}`,
        body: `${hello}\n\nThank you for telling us about the bug in ${app.name}. You can deploy your fix now, until ${detail}. Please change only what fixes the bug, and push the same code to your public repository.\n\nOnce it is live, we will check the change and approve it. If the fix is not deployed by then, or we do not approve it, the app is taken off the showcase until we have sorted it out together.\n\n${sign}`,
      };
    case 'approved':
      return {
        subject: `${ref}: fix approved`,
        body: `${hello}\n\nWe have checked and approved the new version of ${app.name}. It is the version on the showcase from now on. Please make no further changes without asking us first.\n\n${sign}`,
      };
    case 'hidden':
      return {
        subject: `${ref} is off the showcase: it changed without approval`,
        body: `${hello}\n\nOur checks found that ${app.name} changed without our approval, so it has been taken off the showcase for now.\n\nDuring CHI, apps may change only to fix bugs, and only after we agree. If this was a bug fix, reply with what you changed and why, and we will look at it. Otherwise, please go back to the approved version and tell us when it is live.\n\n${sign}`,
      };
    case 'pulled':
      return {
        subject: `${ref} is off the showcase for now`,
        body: `${hello}\n\nWe have taken ${app.name} off the showcase while we look into a problem:\n\n${detail}\n\nPlease reply so we can sort it out together. Once it is resolved, we will put the app back.\n\n${sign}`,
      };
    case 'restored':
      return {
        subject: `${ref} is back on the showcase`,
        body: `${hello}\n\n${app.name} is back on the showcase. Thank you for your help.\n\n${sign}`,
      };
  }
}
