// Pure audit logic, kept apart from the endpoints so it can be unit tested:
// licence comparison, what counts as a concern in scanner results, the queue,
// validation of the AI pass output, and the judge-facing summary.

export type AuditKind = 'scan' | 'live' | 'ai';
export const AUDIT_KINDS: AuditKind[] = ['scan', 'live', 'ai'];
export type Status = 'passed' | 'warning' | 'failed' | 'errored' | 'running';

// ---------------------------------------------------------------- licence

/** OSI-approved licences, by SPDX ID (without -only / -or-later). */
export const OSI_APPROVED = new Set(
  [
    '0BSD', 'AFL-3.0', 'AGPL-3.0', 'Apache-2.0', 'Artistic-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0',
    'CECILL-2.1', 'ECL-2.0', 'EPL-1.0', 'EPL-2.0', 'EUPL-1.1', 'EUPL-1.2', 'GPL-2.0', 'GPL-3.0', 'ISC',
    'LGPL-2.1', 'LGPL-3.0', 'LPPL-1.3c', 'MIT', 'MIT-0', 'MPL-2.0', 'MS-PL', 'MS-RL', 'MulanPSL-2.0', 'NCSA',
    'OFL-1.1', 'OSL-3.0', 'PostgreSQL', 'UPL-1.0', 'Unlicense', 'Zlib',
  ].map((s) => s.toLowerCase()),
);

const base = (spdx: string) => spdx.toLowerCase().replace(/-(only|or-later)$/, '').replace(/\+$/, '');

export function isOsiApproved(spdx: string) {
  return OSI_APPROVED.has(base(spdx));
}

/** What a team typed in "Open source licence", as an SPDX ID, or null if unclear. */
export function declaredToSpdx(text: string | null | undefined): string | null {
  if (!text) return null;
  const raw = text.trim();
  for (const id of OSI_APPROVED) if (raw.toLowerCase().replace(/-(only|or-later)$/, '') === id) return canonical(id);
  const t = raw
    .toLowerCase()
    .replace(/general public/g, 'gpl')
    .replace(/licen[cs]e[sd]?|the |version|gnu|public|\(|\)|,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const has = (re: RegExp) => re.test(t);
  if (has(/^mit\b/) && has(/\b0\b|no attribution/)) return 'MIT-0';
  if (has(/^mit\b|^expat$/)) return 'MIT';
  if (has(/apache/)) return has(/\b1(\.\d)?\b/) && !has(/\b2/) ? null : 'Apache-2.0';
  if (has(/^agpl|affero/)) return 'AGPL-3.0';
  if (has(/^lgpl|lesser/)) return has(/2\.1|v2|\b2\b/) ? 'LGPL-2.1' : has(/3/) ? 'LGPL-3.0' : null;
  if (has(/^gpl|^g ?p ?l/)) return has(/3/) ? 'GPL-3.0' : has(/2/) ? 'GPL-2.0' : null;
  if (has(/^mpl|mozilla/)) return has(/1\.1/) ? null : 'MPL-2.0';
  if (has(/0bsd|zero.clause bsd/)) return '0BSD';
  if (has(/bsd/)) return has(/2|two|simplified|freebsd/) ? 'BSD-2-Clause' : has(/3|three|new|revised|modified/) ? 'BSD-3-Clause' : null;
  if (has(/^isc\b/)) return 'ISC';
  if (has(/unlicen[cs]e|^unlicense/) || raw.toLowerCase().includes('unlicense')) return 'Unlicense';
  if (has(/boost|^bsl/)) return 'BSL-1.0';
  if (has(/eclipse|^epl/)) return has(/1\.0|\b1\b/) ? 'EPL-1.0' : 'EPL-2.0';
  if (has(/zlib/)) return 'Zlib';
  if (has(/^eupl|european union/)) return has(/1\.1/) ? 'EUPL-1.1' : 'EUPL-1.2';
  if (has(/cc0|creative commons zero/)) return 'CC0-1.0';
  if (has(/wtfpl/)) return 'WTFPL';
  if (has(/creative commons|cc[ -]by/)) return 'CC-BY';
  return null;
}

function canonical(lower: string) {
  const all = [
    '0BSD', 'AFL-3.0', 'AGPL-3.0', 'Apache-2.0', 'Artistic-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0',
    'CECILL-2.1', 'ECL-2.0', 'EPL-1.0', 'EPL-2.0', 'EUPL-1.1', 'EUPL-1.2', 'GPL-2.0', 'GPL-3.0', 'ISC',
    'LGPL-2.1', 'LGPL-3.0', 'LPPL-1.3c', 'MIT', 'MIT-0', 'MPL-2.0', 'MS-PL', 'MS-RL', 'MulanPSL-2.0', 'NCSA',
    'OFL-1.1', 'OSL-3.0', 'PostgreSQL', 'UPL-1.0', 'Unlicense', 'Zlib',
  ];
  return all.find((x) => x.toLowerCase() === lower) ?? lower;
}

export type SubCheck = { status: Exclude<Status, 'running'>; detail: string; manual?: string };

/** Scanner findings never block judging (decided 3 Dec): failed becomes warning, and so does a pass that needs a look by hand. */
const warn = (s: SubCheck): SubCheck => (s.status === 'failed' || (s.status === 'passed' && s.manual) ? { ...s, status: 'warning' } : s);

/**
 * Licence: the repo should carry an OSI-approved licence that matches the
 * team's declaration. Never a blocker (decided 3 Dec): teams confirmed open
 * source on the form, so a problem is a warning and a required change if selected. `detected` is the SPDX IDs licence detection found
 * (NOASSERTION = a licence file it could not identify).
 */
export function licenceCheck(detected: string[], declaredText: string | null | undefined): SubCheck & { detected: string[]; declared: string | null } {
  const declared = declaredToSpdx(declaredText);
  const known = detected.filter((d) => d && d !== 'NOASSERTION' && d !== 'NONE');
  const out = (s: SubCheck) => ({ ...warn(s), detected: known, declared });
  if (detected.length === 0) return out({ status: 'failed', detail: 'No licence file found in the repository.' });
  if (known.length === 0) {
    return out({ status: 'passed', detail: 'A licence file is present but was not recognised.', manual: 'Read the licence file and confirm it is OSI-approved.' });
  }
  const notOsi = known.filter((d) => !isOsiApproved(d));
  if (notOsi.length === known.length) return out({ status: 'failed', detail: `Repository licence ${known.join(', ')} is not OSI-approved.` });
  const osi = known.filter((d) => isOsiApproved(d));
  if (!declared) {
    return out({
      status: 'passed',
      detail: `Repository licence: ${osi.join(', ')}.`,
      manual: `Could not read the declared licence ("${String(declaredText ?? '').slice(0, 60)}"); compare by hand.`,
    });
  }
  if (!osi.some((d) => base(d) === base(declared))) {
    return out({ status: 'failed', detail: `Repository licence ${known.join(', ')} does not match the declared ${declared}.` });
  }
  return out({ status: 'passed', detail: `${declared}, as declared.${notOsi.length ? ` Also found: ${notOsi.join(', ')}.` : ''}` });
}

// ---------------------------------------------------------------- scanners

export type Loc = { file: string; line?: number };
export type ScanSummary = {
  secrets: { rule: string; file: string; line?: number }[];
  deps: { package: string; version?: string; ecosystem?: string; ids: string[]; severity?: number }[];
  code: { rule: string; file: string; line?: number; severity: string; message?: string }[];
  licences: string[];
  licenceFiles?: string[];
  errors?: string[];
};

export const HIGH_CVSS = 7.0;

/** Each scanner's result as a sub-check; the job takes the worst status (all scanner findings are warnings). */
export function scanChecks(s: ScanSummary, declaredLicence: string | null | undefined) {
  const high = s.deps.filter((d) => (d.severity ?? 0) >= HIGH_CVSS);
  const codeErr = s.code.filter((c) => c.severity === 'ERROR');
  const checks = {
    secrets: s.secrets.length
      ? { status: 'warning' as const, detail: `${s.secrets.length} possible secret${s.secrets.length === 1 ? '' : 's'} in the code.` }
      : { status: 'passed' as const, detail: 'No secrets found.' },
    deps: high.length
      ? { status: 'warning' as const, detail: `${high.length} dependenc${high.length === 1 ? 'y' : 'ies'} with a high or critical known vulnerability (${s.deps.length} with any).` }
      : { status: 'passed' as const, detail: s.deps.length ? `${s.deps.length} with lower-severity known vulnerabilities.` : 'No known vulnerabilities in locked dependencies.' },
    code: codeErr.length
      ? { status: 'warning' as const, detail: `${codeErr.length} high-severity code finding${codeErr.length === 1 ? '' : 's'} (${s.code.length} in all).` }
      : { status: 'passed' as const, detail: s.code.length ? `${s.code.length} lower-severity code finding${s.code.length === 1 ? '' : 's'}.` : 'No code findings.' },
    licence: licenceCheck(s.licences, declaredLicence),
  };
  const all = Object.values(checks).map((c) => c.status);
  const status: Status = all.includes('failed') ? 'failed' : all.includes('warning') ? 'warning' : 'passed';
  return { status, checks };
}

const cap = (s: unknown, n: number) => (typeof s === 'string' ? s.slice(0, n) : undefined);
const relPath = (p: unknown) => {
  const s = typeof p === 'string' ? p.replace(/^\.?\/+/, '').slice(0, 500) : '';
  return s && !s.split('/').includes('..') ? s : '';
};
const lineNo = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : undefined);

/** Accept a scan summary from the runner: shape-check, trim, and cap list sizes. */
export function cleanScanSummary(raw: unknown, max = 200): ScanSummary {
  return deepClean(scanSummary(raw, max));
}

function scanSummary(raw: unknown, max: number): ScanSummary {
  const r = (raw ?? {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v.slice(0, max) : []);
  return {
    secrets: arr(r.secrets).map((x: any) => ({ rule: cap(x?.rule, 100) ?? '?', file: relPath(x?.file), line: lineNo(x?.line) })),
    deps: arr(r.deps).map((x: any) => ({
      package: cap(x?.package, 200) ?? '?',
      version: cap(x?.version, 100),
      ecosystem: cap(x?.ecosystem, 50),
      ids: (Array.isArray(x?.ids) ? x.ids : []).slice(0, 20).map((i: unknown) => cap(i, 60) ?? '').filter(Boolean),
      severity: typeof x?.severity === 'number' && x.severity >= 0 && x.severity <= 10 ? x.severity : undefined,
    })),
    code: arr(r.code).map((x: any) => ({
      rule: cap(x?.rule, 200) ?? '?',
      file: relPath(x?.file),
      line: lineNo(x?.line),
      severity: ['ERROR', 'WARNING', 'INFO'].includes(x?.severity) ? x.severity : 'INFO',
      message: cap(x?.message, 300),
    })),
    licences: arr(r.licences).map((x) => cap(x, 60) ?? '').filter(Boolean).slice(0, 10),
    licenceFiles: arr(r.licenceFiles).map(relPath).filter(Boolean).slice(0, 10),
    errors: arr(r.errors).map((x) => cap(x, 300) ?? '').filter(Boolean).slice(0, 10),
  };
}

// ---------------------------------------------------------------- live app

export type LiveSummary = {
  status?: number;
  finalHost?: string;
  title?: string;
  requests: number;
  thirdParty: string[];
  trackers: string[];
  axe: { critical: number; serious: number; moderate: number; minor: number; violations: { id: string; impact: string; nodes: number }[] };
  lighthouse?: { performance?: number; accessibility?: number; bestPractices?: number };
  headers: Record<string, boolean>;
  errors?: string[];
};

export const SECURITY_HEADERS = ['https', 'strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy'];

/**
 * Firestore rejects undefined anywhere in a document (a dependency with no
 * severity, a Lighthouse score it did not get). Drop it at every depth, in
 * plain objects and arrays only.
 */
export function deepClean<T>(v: T): T {
  if (Array.isArray(v)) return v.filter((x) => x !== undefined).map(deepClean) as T;
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, deepClean(x)])) as T;
  }
  return v;
}

export function cleanLiveSummary(raw: unknown): LiveSummary {
  return deepClean(liveSummary(raw));
}

function liveSummary(raw: unknown): LiveSummary {
  const r = (raw ?? {}) as Record<string, any>;
  const n = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? Math.round(v as number) : 0);
  const score = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? Math.round(v * 100) : undefined);
  const hosts = (v: unknown) => (Array.isArray(v) ? v : []).map((h) => cap(h, 200) ?? '').filter((h) => /^[a-z0-9.-]+$/i.test(h)).slice(0, 200);
  return {
    status: Number.isInteger(r.status) ? r.status : undefined,
    finalHost: hosts([r.finalHost])[0],
    title: cap(r.title, 200),
    requests: n(r.requests),
    thirdParty: hosts(r.thirdParty),
    trackers: hosts(r.trackers),
    axe: {
      critical: n(r.axe?.critical),
      serious: n(r.axe?.serious),
      moderate: n(r.axe?.moderate),
      minor: n(r.axe?.minor),
      violations: (Array.isArray(r.axe?.violations) ? r.axe.violations : []).slice(0, 100).map((v: any) => ({
        id: cap(v?.id, 100) ?? '?',
        impact: cap(v?.impact, 20) ?? 'unknown',
        nodes: n(v?.nodes),
      })),
    },
    lighthouse: r.lighthouse
      ? { performance: score(r.lighthouse.performance), accessibility: score(r.lighthouse.accessibility), bestPractices: score(r.lighthouse.bestPractices) }
      : undefined,
    headers: Object.fromEntries(SECURITY_HEADERS.map((h) => [h, r.headers?.[h] === true])),
    errors: (Array.isArray(r.errors) ? r.errors : []).slice(0, 10).map((e: unknown) => cap(e, 300) ?? ''),
  };
}

/** The live job fails only if the app did not load; everything else is information. */
export function liveStatus(s: LiveSummary): { status: Exclude<Status, 'running'>; detail: string } {
  if (s.status && s.status >= 400) return { status: 'failed', detail: `App returned HTTP ${s.status}.` };
  const parts = [`${s.requests} requests`, `${s.thirdParty.length} third-party domain${s.thirdParty.length === 1 ? '' : 's'}`];
  if (s.trackers.length) parts.push(`trackers: ${s.trackers.join(', ')}`);
  parts.push(`accessibility: ${s.axe.critical} critical, ${s.axe.serious} serious`);
  return { status: 'passed', detail: parts.join(' · ') + '.' };
}

// ---------------------------------------------------------------- queue

export type JobState = { status?: Status; sha?: string; wanted?: boolean; startedAt?: string };

const STALE_RUNNING_MS = 60 * 60 * 1000;

/**
 * Whether a job should be in the queue. Pending mode: never run, errored,
 * asked for by a chair, run on a different commit, or stuck running.
 */
export function needsJob(kind: AuditKind, job: JobState | undefined, pinnedSha: string | undefined, mode: 'pending' | 'all', now = Date.now()) {
  if (mode === 'all') return true;
  if (!job?.status) return true;
  if (job.wanted) return true;
  if (job.status === 'errored') return true;
  if (job.status === 'running') return !job.startedAt || now - Date.parse(job.startedAt) > STALE_RUNNING_MS;
  if (kind !== 'live' && pinnedSha && job.sha && job.sha !== pinnedSha) return true;
  return false;
}

// ---------------------------------------------------------------- AI pass

type Schema = {
  type?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  $ref?: string;
  $defs?: Record<string, Schema>;
};

/** Minimal JSON Schema check covering what audit/schema.json uses. Returns errors. */
export function validate(value: unknown, schema: Schema, root: Schema = schema, path = '$'): string[] {
  if (schema.$ref) {
    const name = schema.$ref.replace('#/$defs/', '');
    const def = root.$defs?.[name];
    return def ? validate(value, def, root, path) : [`${path}: unknown $ref ${schema.$ref}`];
  }
  if (schema.enum) return schema.enum.includes(value) ? [] : [`${path}: not one of ${schema.enum.join(', ')}`];
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' ? [] : [`${path}: expected string`];
    case 'integer':
      return Number.isInteger(value) ? [] : [`${path}: expected integer`];
    case 'array':
      if (!Array.isArray(value)) return [`${path}: expected array`];
      return schema.items ? value.flatMap((v, i) => validate(v, schema.items!, root, `${path}[${i}]`)) : [];
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: expected object`];
      const o = value as Record<string, unknown>;
      const errs = (schema.required ?? []).filter((k) => !(k in o)).map((k) => `${path}.${k}: missing`);
      for (const [k, s] of Object.entries(schema.properties ?? {})) if (k in o) errs.push(...validate(o[k], s, root, `${path}.${k}`));
      return errs;
    }
    default:
      return [];
  }
}

/** Trim every string in the AI output so one runaway field cannot bloat documents. */
export function trimStrings<T>(v: T, max = 2000): T {
  if (typeof v === 'string') return v.slice(0, max) as T;
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => trimStrings(x, max)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimStrings(x, max)])) as T;
  return v;
}

export type AiReport = {
  how_it_works: string;
  stack: string[];
  functional_vs_mocked: { working: string[]; mocked: string[]; matches_team_notes: string };
  personal_data: { data: string; kept_where: string; kept_detail?: string; sent_to: string[]; declared: string; evidence: Loc[] }[];
  ai_components: { service: string; user_data_sent: string; key_location: string; evidence?: Loc[] }[];
  worth_checking: { summary: string; kind: string; location: Loc }[];
  injection_attempts: (Loc & { note?: string })[];
  /** Missing in reports from before 4 Dec. */
  planned_beyond_prototype?: {
    change: string;
    source: string;
    data_added: string[];
    kept_where: string;
    shared_with: string[];
    covered_by_statement: string;
    evidence: Loc[];
  }[];
  /** Missing in reports from before 3 Dec. */
  programme_data?: {
    source: string;
    feed_urls: string[];
    updates: string;
    detail: string;
    evidence: Loc[];
    pdfs: { handling: string; detail: string; evidence: Loc[] };
  };
};

/**
 * Programme data (asked for 3 Dec): a warning unless the app reads the
 * official feed and refreshes it while running, and unless it leaves paper
 * PDFs alone (links out only).
 */
export const PROGRAMME_OK_SOURCE = ['official_feed'];
export const PROGRAMME_OK_UPDATES = ['polls_version', 'refetches_latest', 'fetched_on_load'];
export const PDF_OK = ['none', 'links_only'];
export function programmeFlags(r: AiReport) {
  const p = r.programme_data;
  if (!p) return { programme: 0, pdfs: 0 };
  return {
    programme: !PROGRAMME_OK_SOURCE.includes(p.source) || !PROGRAMME_OK_UPDATES.includes(p.updates) ? 1 : 0,
    pdfs: PDF_OK.includes(p.pdfs?.handling) ? 0 : 1,
  };
}

/** Link to a file at the pinned commit, for GitHub, GitLab and Codeberg; null otherwise. */
export function fileLink(repoUrl: string | undefined, sha: string, loc: Loc): string | null {
  if (!repoUrl) return null;
  let u: URL;
  try {
    u = new URL(repoUrl);
  } catch {
    return null;
  }
  const parts = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const path = loc.file.split('/').map(encodeURIComponent).join('/');
  const line = loc.line ? `#L${loc.line}` : '';
  const host = u.hostname.toLowerCase();
  if (host === 'github.com') return `https://github.com/${parts[0]}/${parts[1]}/blob/${sha}/${path}${line}`;
  if (host === 'codeberg.org') return `https://codeberg.org/${parts[0]}/${parts[1]}/src/commit/${sha}/${path}${line}`;
  if (host === 'gitlab.com') return `https://gitlab.com/${parts.join('/')}/-/blob/${sha}/${path}${line}`;
  return null;
}

/** What judges see from the AI pass: facts only, no scanner output, no opinions. */
export function judgeSummary(r: AiReport, sha: string, repoUrl: string | undefined) {
  return {
    how_it_works: r.how_it_works,
    stack: r.stack,
    personal_data: r.personal_data.map((p) => ({ data: p.data, kept_where: p.kept_where, kept_detail: p.kept_detail ?? null, sent_to: p.sent_to, declared: p.declared })),
    // Plain text only: no file links (judges never get the repository link).
    working: r.functional_vs_mocked?.working ?? [],
    mocked: r.functional_vs_mocked?.mocked ?? [],
    planned: (r.planned_beyond_prototype ?? []).map((p) => ({
      change: p.change,
      data_added: p.data_added,
      kept_where: p.kept_where,
      shared_with: p.shared_with,
      covered_by_statement: p.covered_by_statement,
    })),
    worth_checking: r.worth_checking.map((w) => ({
      summary: w.summary,
      kind: w.kind,
      file: w.location.file,
      line: w.location.line ?? null,
      url: fileLink(repoUrl, sha, w.location),
    })),
    sha,
  };
}

/** Planned changes that add personal data the team's statement does not fully cover. */
export function plannedFlag(r: AiReport) {
  return (r.planned_beyond_prototype ?? []).filter((p) => p.data_added.length > 0 && p.covered_by_statement !== 'yes').length;
}

/** AI job outcome: it never fails a submission; flags count what needs a look. */
export function aiFlags(r: AiReport) {
  return {
    worthChecking: r.worth_checking.length,
    injection: r.injection_attempts.length,
    undeclaredData: r.personal_data.filter((p) => p.declared === 'no').length,
    clientKeys: r.ai_components.filter((a) => a.key_location === 'client').length,
    plannedData: plannedFlag(r),
    ...programmeFlags(r),
  };
}
