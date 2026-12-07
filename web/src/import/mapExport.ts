// Map rows of the Microsoft Forms export to submission entries, by header text.
// Input rows are objects keyed by the header as exported (SheetJS sheet_to_json
// with raw values), so column order never matters.

export const DEADLINE_UTC = Date.parse('2026-12-05T11:59:00Z');

/** Our key → header text as exported. Matched after normalising case, spacing and trailing punctuation. */
export const COLUMNS = {
  form_id: 'ID',
  started: 'Start time',
  completed: 'Completion time',
  team: 'Team Name',
  lead_name: 'Lead contact name',
  lead_email: 'Lead contact email',
  members: 'Team Members',
  country: 'Country or region the team is based in',
  coi_declared: 'Are any team members CHI 2027 authors, committee members, or organisers?',
  coi_details: 'If yes, please give details',
  app_name: 'App Name',
  icon_url: 'Link to your app icon',
  tagline: 'Tagline',
  one_liner: 'One-line description',
  description: 'Full description',
  audience: 'Who is the intendent audience?',
  app_url: 'URL of your working app',
  repo_url: 'URL of your public git repository',
  licence_declared: 'Open source licence',
  video_url: 'Walkthrough video link',
  third_party: 'Third-party libraries, APIs, models, and AI tools used',
  personal_data: 'What personal data does your app collect or process?',
  ip_confirmed: 'Intellectual property',
  dp_committed: 'Data protection',
  accessibility: 'Accessibility features',
  ai_components: 'LLM or AI components',
  notes: 'Anything else the judges should know',
} as const;

export type Key = keyof typeof COLUMNS;

export type Member = { name: string; affiliation: string | null };

export type Entry = {
  form_id: string;
  started: string | null; // ISO UTC
  completed: string | null; // ISO UTC
  team: string;
  lead_name: string;
  lead_email: string;
  members_raw: string;
  members: Member[];
  country: string;
  coi_declared: boolean;
  coi_details: string;
  app_name: string;
  icon_url: string;
  tagline: string;
  one_liner: string;
  description: string;
  audience: string[];
  app_url: string;
  repo_url: string;
  licence_declared: string;
  video_url: string;
  third_party: string;
  personal_data: string;
  ip_confirmed: string;
  dp_committed: string;
  accessibility: string;
  ai_components: string;
  notes: string;
};

export type Issue = { field: Key | 'row'; level: 'fail' | 'flag'; message: string };

export type Parsed = {
  entries: { row: number; entry: Entry; issues: Issue[] }[];
  dropped: { row: number; reason: string }[];
  missingHeaders: string[];
};

const norm = (h: string) =>
  h
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s?:.*]+$/, '')
    .trim();

const text = (v: unknown) => (v == null ? '' : String(v).replace(/\r\n?/g, '\n').trim());

/**
 * Excel serial date → ISO UTC. Forms writes timestamps as serial days since
 * 1899-12-30; we treat them as UTC (see open question on export time zone).
 * Strings that already parse as dates are accepted too.
 */
export function excelDateToIso(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return new Date(Math.round((v - 25569) * 86400) * 1000).toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  if (v instanceof Date) return v.toISOString();
  return null;
}

/** "Name - Affiliation" per line, hyphen or en/em dash; affiliation may be missing. */
export function parseMembers(raw: string): Member[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(.*?)\s+[-–—]\s+(.+)$/);
      return m ? { name: m[1].trim(), affiliation: m[2].trim() } : { name: line, affiliation: null };
    });
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Form-level intake checks that need no network. URL checks run later in a function. */
export function checkEntry(e: Entry): Issue[] {
  const issues: Issue[] = [];
  const fail = (field: Issue['field'], message: string) => issues.push({ field, level: 'fail', message });
  // Over-length text is a warning, not a blocker (decided 3 Dec).
  const warn = (field: Issue['field'], message: string) => issues.push({ field, level: 'flag', message });
  if (!e.lead_name) fail('lead_name', 'Lead contact name missing');
  if (!EMAIL_RE.test(e.lead_email)) fail('lead_email', 'Lead contact email is not a valid email');
  if (!e.app_name) fail('app_name', 'App name missing');
  if (!e.repo_url) fail('repo_url', 'Repository URL missing');
  if (e.tagline.length > 80) warn('tagline', `Tagline is ${e.tagline.length} characters (max 80)`);
  if (e.one_liner.length > 150) warn('one_liner', `One-line description is ${e.one_liner.length} characters (max 150)`);
  const words = wordCount(e.description);
  if (words > 500) warn('description', `Full description is ${words} words (max 500)`);
  if (!e.ip_confirmed) fail('ip_confirmed', 'Intellectual property confirmation missing');
  if (!e.dp_committed) fail('dp_committed', 'Data protection confirmation missing');
  if (!e.completed) fail('completed', 'Completion time missing or unreadable');
  // A late entry is flagged for the chairs, not blocked (decided 7 Dec).
  else if (Date.parse(e.completed) > DEADLINE_UTC) warn('completed', `Late entry: completed ${e.completed.replace('T', ' ').slice(0, 16)} UTC, after the deadline`);
  if (e.coi_declared) issues.push({ field: 'coi_declared', level: 'flag', message: 'Team declared a CHI 2027 role' });
  return issues;
}

export function mapExport(rows: Record<string, unknown>[]): Parsed {
  const headers = new Set(rows.flatMap((r) => Object.keys(r)));
  const byNorm = new Map([...headers].map((h) => [norm(h), h]));
  const actual = {} as Record<Key, string | undefined>;
  const missingHeaders: string[] = [];
  for (const [key, header] of Object.entries(COLUMNS) as [Key, string][]) {
    actual[key] = byNorm.get(norm(header));
    if (!actual[key]) missingHeaders.push(header);
  }
  const get = (r: Record<string, unknown>, k: Key) => (actual[k] ? r[actual[k]!] : undefined);

  const out: Parsed = { entries: [], dropped: [], missingHeaders };
  rows.forEach((r, i) => {
    const row = i + 2; // spreadsheet row number: header is row 1
    const team = text(get(r, 'team'));
    if (!team) {
      out.dropped.push({ row, reason: 'No team name: test response' });
      return;
    }
    const members_raw = text(get(r, 'members'));
    const entry: Entry = {
      form_id: text(get(r, 'form_id')),
      started: excelDateToIso(get(r, 'started')),
      completed: excelDateToIso(get(r, 'completed')),
      team,
      lead_name: text(get(r, 'lead_name')),
      lead_email: text(get(r, 'lead_email')).toLowerCase(),
      members_raw,
      members: parseMembers(members_raw),
      country: text(get(r, 'country')),
      coi_declared: /^yes\b/i.test(text(get(r, 'coi_declared'))),
      coi_details: text(get(r, 'coi_details')),
      app_name: text(get(r, 'app_name')),
      icon_url: text(get(r, 'icon_url')),
      tagline: text(get(r, 'tagline')),
      one_liner: text(get(r, 'one_liner')),
      description: text(get(r, 'description')),
      audience: text(get(r, 'audience'))
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean),
      app_url: text(get(r, 'app_url')),
      repo_url: text(get(r, 'repo_url')),
      licence_declared: text(get(r, 'licence_declared')),
      video_url: text(get(r, 'video_url')),
      third_party: text(get(r, 'third_party')),
      personal_data: text(get(r, 'personal_data')),
      ip_confirmed: text(get(r, 'ip_confirmed')),
      dp_committed: text(get(r, 'dp_committed')),
      accessibility: text(get(r, 'accessibility')),
      ai_components: text(get(r, 'ai_components')),
      notes: text(get(r, 'notes')),
    };
    if (!entry.form_id) {
      out.dropped.push({ row, reason: 'No response ID' });
      return;
    }
    out.entries.push({ row, entry, issues: checkEntry(entry) });
  });
  return out;
}
