// Judge roster: pasted CSV rows and the judge record.

export const TAGS = ['ux', 'accessibility', 'technical', 'other'] as const;
export const TAG_LABEL: Record<string, string> = { ux: 'UX/design', accessibility: 'Accessibility', technical: 'Technical', other: 'Other' };
export const DEFAULT_MAX_LOAD = 3;

export type JudgeInput = { name: string; email: string; tags: string[]; institution: string; conflicts: string[]; maxLoad: number };

/** Split one CSV line, honouring double quotes. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') out.push(cur.trim()), (cur = '');
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

export function normaliseTags(raw: string): string[] {
  const map: Record<string, string> = { ux: 'ux', design: 'ux', 'ux/design': 'ux', ux_design: 'ux', accessibility: 'accessibility', a11y: 'accessibility', technical: 'technical', tech: 'technical', other: 'other' };
  return [...new Set(raw.split(/[;|/]+|\s+and\s+/).map((t) => map[t.trim().toLowerCase()] ?? (t.trim() ? 'other' : '')).filter(Boolean))];
}

/**
 * Pasted rows: name, email, tags (; separated), institution, conflicts
 * (submission IDs, ; separated), max load. A header row is skipped.
 */
export function parseRoster(text: string): { judges: JudgeInput[]; errors: string[] } {
  const judges: JudgeInput[] = [];
  const errors: string[] = [];
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line, i) => {
      const [name = '', email = '', tags = '', institution = '', conflicts = '', maxLoad = ''] = cells(line);
      if (i === 0 && /^name$/i.test(name) && /mail/i.test(email)) return;
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return void errors.push(`Line ${i + 1}: needs a name and a valid email.`);
      const load = maxLoad ? Number(maxLoad) : DEFAULT_MAX_LOAD;
      if (!Number.isInteger(load) || load < 0 || load > 50) return void errors.push(`Line ${i + 1}: max load must be a whole number.`);
      judges.push({
        name,
        email: email.toLowerCase(),
        tags: normaliseTags(tags),
        institution,
        conflicts: conflicts.split(/[;|\s]+/).map((c) => c.trim().toUpperCase()).filter((c) => /^DX-\d{3,}$/.test(c)),
        maxLoad: load,
      });
    });
  return { judges, errors };
}
