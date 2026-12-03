// Email drafts. The app sends nothing: a chair copies these into Outlook and
// sends them from the competition address.

export type JudgingSettings = { siteUrl: string; deadline: string; guideUrl: string; fromAddress: string; signature: string };
export const DEFAULT_SETTINGS: JudgingSettings = {
  siteUrl: 'https://judge.chidigitalexperience.org',
  deadline: '15 January 2027',
  guideUrl: '',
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
${s.guideUrl ? `\nThe judges' guide explains the criteria and the process: ${s.guideUrl}\n` : ''}
The first screen of each link asks whether you have a conflict of interest with the team. If you do, say so there and we will reassign the entry; you will not see the entry itself.

If you are in mainland China, some links (including YouTube and Google Drive videos) may need a VPN.

Please do not forward this email: the links are personal to you.

With thanks,
${s.signature}`;
  return { subject, body };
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
