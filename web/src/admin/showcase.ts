// What the Showcase page shows for each accepted app: one state, worst first,
// and whether the monitor's checks are recent. Rules for the states live in
// functions/src/freezeLogic.ts; this only reads what they wrote.

import type { DocumentData } from 'firebase/firestore';
import type { Mark } from './marks';

export type ShowcaseState =
  | 'pulled'
  | 'hidden'
  | 'awaiting'
  | 'window'
  | 'no-baseline'
  | 'waiting-baseline'
  | 'offline'
  | 'repo-changed'
  | 'ok'
  | 'unchecked';

export const STATE: Record<ShowcaseState, { label: string; mark: Mark; order: number }> = {
  pulled: { label: 'Taken down by a chair', mark: 'failed', order: 0 },
  hidden: { label: 'Hidden: changed without approval', mark: 'failed', order: 1 },
  awaiting: { label: 'Change waiting for approval', mark: 'warning', order: 2 },
  'no-baseline': { label: 'No approved version', mark: 'warning', order: 3 },
  offline: { label: 'Not loading', mark: 'warning', order: 4 },
  window: { label: 'Fix window open', mark: 'info', order: 5 },
  'repo-changed': { label: 'New commit, app unchanged', mark: 'info', order: 6 },
  'waiting-baseline': { label: 'Approved version at next check', mark: 'queued', order: 7 },
  unchecked: { label: 'Not checked yet', mark: 'none', order: 8 },
  ok: { label: 'Listed, matches approved version', mark: 'passed', order: 9 },
};

/** Monitor runs every 30 minutes; a check older than this means it has stopped. */
export const STALE_MINUTES = 65;

export const isShowcaseApp = (s: DocumentData) => s.outcome === 'accept' && !s.withdrawn;

export function freezeActive(cfg: DocumentData | null | undefined, now = Date.now()) {
  return !!cfg?.active && (!cfg.endsAt || now < Date.parse(cfg.endsAt));
}

export function showcaseState(sub: DocumentData, mon: DocumentData | undefined, active: boolean, now = Date.now()): ShowcaseState {
  const f = sub.freeze ?? {};
  if (sub.pulled) return 'pulled';
  if (f.hidden) return 'hidden';
  const windowOpen = !!f.window && now < Date.parse(f.window.until);
  if (f.pending || (windowOpen && mon?.last?.deployed === 'changed')) return 'awaiting';
  if (active && !f.baseline) return f.awaitingBaseline ? 'waiting-baseline' : 'no-baseline';
  if (mon && mon.online === false) return 'offline';
  if (windowOpen) return 'window';
  if (!mon) return 'unchecked';
  if (repoChanged(sub, mon)) return 'repo-changed';
  return 'ok';
}

/** The repository has a commit that is not the approved one (compared with the current approval, not the one at the last check). */
export function repoChanged(sub: DocumentData, mon: DocumentData | undefined) {
  const approved = sub.freeze?.baseline?.sha;
  return !!(approved && mon?.headSha && mon.headSha !== approved);
}

/** The last check's list of changes, unless a chair approved a version since (then it is out of date). */
export function currentChanges(sub: DocumentData, mon: DocumentData | undefined): { changes: string[]; info: string[] } {
  const approvedAt = sub.freeze?.baseline?.approvedAt;
  if (!mon?.last || (approvedAt && mon.last.at < approvedAt)) return { changes: [], info: [] };
  return { changes: mon.last.changes ?? [], info: mon.last.info ?? [] };
}

/** Minutes since a check, or null if there was none. */
export function minutesSince(iso: string | undefined, now = Date.now()) {
  return iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : null;
}

export function ago(mins: number | null) {
  if (mins == null) return 'never';
  if (mins < 1) return 'just now';
  if (mins < 120) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** The most recent check across all apps. */
export function latestCheck(mons: DocumentData[]) {
  return mons.reduce<string | undefined>((max, m) => (m.at && (!max || m.at > max) ? m.at : max), undefined);
}
