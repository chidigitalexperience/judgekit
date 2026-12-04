// "Planned beyond the prototype" rows for the AI pass (asked for 4 Dec).
// Same rule as plannedFlag() in functions/src/auditLogic.ts: a warning when a
// planned change adds personal data the team's statement does not fully cover.
import type { Mark } from './marks';

export type Planned = {
  change: string;
  source: string;
  data_added: string[];
  kept_where: string;
  shared_with: string[];
  covered_by_statement: string;
  evidence?: { file: string; line?: number; note?: string }[];
};

const KEPT: Record<string, string> = { device: 'on the device', team_server: "on the team's server", third_party: 'with a third party', unclear: 'where is unclear' };
export const COVERED: Record<string, string> = {
  yes: "The team's personal data statement covers this.",
  partly: "The team's personal data statement only partly covers this.",
  no: "The team's personal data statement does not mention this.",
};

export const flagged = (p: Planned) => p.data_added.length > 0 && p.covered_by_statement !== 'yes';

/** One sentence on what a planned change would do with personal data. */
export function dataLine(p: Planned): string {
  if (!p.data_added.length) return 'Adds no personal data.';
  const where = KEPT[p.kept_where] ? ` kept ${KEPT[p.kept_where]}` : '';
  const shared = p.shared_with.length ? `, shared with ${p.shared_with.join(', ')}` : '';
  return `Would add ${p.data_added.join(', ')}${where}${shared}.`;
}

export function plannedRows(planned: Planned[] | undefined): { mark: Mark; check: string; result: string; source?: string; evidence: NonNullable<Planned['evidence']> }[] {
  if (!planned) return [{ mark: 'none', check: 'Planned beyond the prototype', result: 'Not checked: this AI pass ran before the check was added. Queue a re-run.', evidence: [] }];
  if (!planned.length) return [{ mark: 'passed', check: 'Planned beyond the prototype', result: 'The team describes no changes for after the prototype.', evidence: [] }];
  return planned.map((p) => ({
    mark: flagged(p) ? 'warning' : 'passed',
    check: 'Planned beyond the prototype',
    result: [p.change, dataLine(p), p.data_added.length ? COVERED[p.covered_by_statement] : ''].filter(Boolean).join(' '),
    source: p.source,
    evidence: p.evidence ?? [],
  }));
}
