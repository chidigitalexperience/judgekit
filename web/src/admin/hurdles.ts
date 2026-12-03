// Hurdle suggestions from the audit, and eligibility from chairs' decisions.
// The suggestion only pre-fills the review; a chair records the decision.

import type { DocumentData } from 'firebase/firestore';

export const HURDLES = [
  { key: 'open_source', label: 'Open source' },
  { key: 'security', label: 'Security' },
  { key: 'data_protection', label: 'Data protection' },
] as const;
export type HurdleKey = (typeof HURDLES)[number]['key'];

/** Decision values. Only "pass" counts for assignment; the list can grow (pending decision on richer outcomes). */
export const DECISIONS = ['pass', 'concern', 'fail'] as const;

export type Suggestion = { status: 'pass' | 'concern' | 'pending'; reasons: string[] };

export function suggest(audit: DocumentData | undefined): Record<HurdleKey, Suggestion> {
  const scan = audit?.scan;
  const ai = audit?.ai?.report && ['passed', 'warning'].includes(audit.ai.status) ? audit.ai.report : undefined;
  const live = audit?.live?.summary;
  const out = {} as Record<HurdleKey, Suggestion>;

  // Open source: the licence check.
  const lic = scan?.checks?.licence;
  out.open_source = !lic
    ? { status: 'pending', reasons: ['Scanners have not run.'] }
    : lic.status === 'failed' || lic.status === 'warning'
      ? { status: 'concern', reasons: [lic.detail] }
      : lic.manual
        ? { status: 'concern', reasons: [`${lic.detail} ${lic.manual}`] }
        : { status: 'pass', reasons: [lic.detail] };

  // Security: scanners plus anything the AI pass flagged.
  const sec: string[] = [];
  if (scan?.checks) for (const k of ['secrets', 'deps', 'code'] as const) if (['failed', 'warning'].includes(scan.checks[k]?.status)) sec.push(scan.checks[k].detail);
  for (const w of ai?.worth_checking ?? []) if (w.kind === 'exposed_secret' || w.kind === 'security') sec.push(`AI pass: ${w.summary}`);
  for (const a of ai?.ai_components ?? []) if (a.key_location === 'client') sec.push(`AI pass: API key for ${a.service} is in client-side code.`);
  out.security = sec.length ? { status: 'concern', reasons: sec } : !scan?.checks ? { status: 'pending', reasons: ['Scanners have not run.'] } : { status: 'pass', reasons: ['No scanner or AI pass concerns.'] };

  // Data protection: undeclared data, declaration mismatches, trackers.
  const dp: string[] = [];
  for (const p of ai?.personal_data ?? []) if (p.declared === 'no') dp.push(`Undeclared: ${p.data} (${String(p.kept_where).replace('_', ' ')}${p.sent_to?.length ? `, sent to ${p.sent_to.join(', ')}` : ''}).`);
  for (const w of ai?.worth_checking ?? []) if (w.kind === 'declaration_mismatch') dp.push(`AI pass: ${w.summary}`);
  if (live?.trackers?.length) dp.push(`Live app loads analytics or trackers: ${live.trackers.join(', ')}.`);
  out.data_protection = dp.length ? { status: 'concern', reasons: dp } : !ai ? { status: 'pending', reasons: ['AI pass has not run.'] } : { status: 'pass', reasons: ['Audit matches the declaration.'] };
  return out;
}

/** Same rule as functions/src/assignment.ts. */
export function eligible(s: DocumentData): boolean {
  if (s.withdrawn) return false;
  if (s.hurdles?.override?.note) return true;
  return HURDLES.every((h) => s.hurdles?.[h.key]?.decision === 'pass');
}
