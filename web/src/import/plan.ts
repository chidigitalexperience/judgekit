// Work out what an upload would do before anything is written.
//
// Responses are anonymous, so a resubmission is a new response ID with the
// same repository URL or team name as an earlier one. The latest response
// wins, but only once a chair confirms it (each resubmission is a choice in
// the preview, ticked by default).

import { normaliseRepoUrl } from '../../../snapshot/lib.mjs';
import type { Entry, Issue } from './mapExport';

export type Existing = {
  id: string;
  form_id: string;
  form_ids?: string[];
  repo_url: string;
  team: string;
  fingerprint?: string;
  /** Form issues as stored at the last import; a row whose checks now differ is re-written. */
  issues?: Issue[];
};

const sameIssues = (a: Issue[] | undefined, b: Issue[]) =>
  JSON.stringify((a ?? []).map((i) => [i.field, i.level, i.message])) === JSON.stringify(b.map((i) => [i.field, i.level, i.message]));

export type PlanItem = {
  row: number;
  entry: Entry;
  issues: Issue[];
  fingerprint: string;
  /**
   * new:          not seen before → gets the next DX ID
   * unchanged:    same response already imported, same content → skipped
   * changed:      same response ID already imported, content or check results differ → updates it
   * resubmission: new response matching an existing submission or an earlier
   *               row by repo/team → replaces it if the chair confirms
   * superseded:   an earlier row replaced by a later resubmission in this upload
   */
  kind: 'new' | 'unchanged' | 'changed' | 'resubmission' | 'superseded';
  /** Existing submission this row updates or replaces. */
  targetId?: string;
  /** Rows in this upload that this one replaces, or that replace this one. */
  relatedRows?: number[];
  matchedOn?: ('repo' | 'team')[];
};

export const repoKey = (url: string) => {
  const n = normaliseRepoUrl(url);
  return (n.ok ? n.url : url.trim()).toLowerCase();
};
export const teamKey = (team: string) => team.trim().toLowerCase().replace(/\s+/g, ' ');

/** Stable content fingerprint, to tell "changed" from "unchanged". */
export function fingerprint(e: Entry): string {
  const s = JSON.stringify(e, Object.keys(e).sort());
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function matchKinds(a: { repo_url: string; team: string }, b: { repo_url: string; team: string }) {
  const on: ('repo' | 'team')[] = [];
  if (a.repo_url && b.repo_url && repoKey(a.repo_url) === repoKey(b.repo_url)) on.push('repo');
  if (teamKey(a.team) === teamKey(b.team)) on.push('team');
  return on;
}

export function planImport(rows: { row: number; entry: Entry; issues: Issue[] }[], existing: Existing[]): PlanItem[] {
  const byFormId = new Map<string, Existing>();
  for (const s of existing) for (const f of s.form_ids ?? [s.form_id]) byFormId.set(f, s);

  // Latest response first within the upload, so the newest of a group is the keeper.
  const ordered = [...rows].sort((a, b) => (b.entry.completed ?? '').localeCompare(a.entry.completed ?? '') || b.row - a.row);
  const items: PlanItem[] = [];
  const keepers: PlanItem[] = [];

  for (const r of ordered) {
    const fp = fingerprint(r.entry);
    const base = { row: r.row, entry: r.entry, issues: r.issues, fingerprint: fp };
    const known = byFormId.get(r.entry.form_id);
    if (known && (known.form_id !== r.entry.form_id || keepers.some((k) => k.targetId === known.id))) {
      // An older response that this submission already replaced.
      items.push({ ...base, kind: 'superseded', targetId: known.id });
      continue;
    }
    if (known) {
      const item: PlanItem = { ...base, kind: known.fingerprint === fp && sameIssues(known.issues, r.issues) ? 'unchanged' : 'changed', targetId: known.id };
      items.push(item);
      keepers.push(item);
      continue;
    }
    // A later row in this upload already covers this team/repo: this one is superseded.
    const later = keepers.find((k) => matchKinds(k.entry, r.entry).length);
    if (later) {
      later.relatedRows = [...(later.relatedRows ?? []), r.row];
      if (later.kind === 'new') later.kind = 'resubmission';
      items.push({ ...base, kind: 'superseded', relatedRows: [later.row], matchedOn: matchKinds(later.entry, r.entry) });
      continue;
    }
    const prior = existing.find((s) => matchKinds(s, r.entry).length);
    const item: PlanItem = prior
      ? { ...base, kind: 'resubmission', targetId: prior.id, matchedOn: matchKinds(prior, r.entry) }
      : { ...base, kind: 'new' };
    items.push(item);
    keepers.push(item);
  }
  // Resubmissions within one upload that match no existing doc: record what they matched on.
  for (const it of items) {
    if (it.kind === 'resubmission' && !it.targetId && it.relatedRows) {
      const other = items.find((x) => x.row === it.relatedRows![0])!;
      it.matchedOn = matchKinds(it.entry, other.entry);
    }
  }
  return items.sort((a, b) => a.row - b.row);
}
