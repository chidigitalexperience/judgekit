// Turn scanner JSON into the compact summary ingestAudit accepts.
// Only rule IDs, relative paths, line numbers and package names are kept:
// never secret values or matched text.

const rel = (path, repo) => {
  let p = String(path ?? '');
  if (repo && p.startsWith(repo)) p = p.slice(repo.length);
  return p.replace(/^\/+/, '');
};

export function parseGitleaks(json, repo) {
  return (Array.isArray(json) ? json : []).map((f) => ({ rule: String(f.RuleID ?? '?'), file: rel(f.File, repo), line: f.StartLine || undefined }));
}

/** OSV-Scanner v2: one entry per vulnerable package, with its worst CVSS score. */
export function parseOsv(json) {
  const out = [];
  for (const r of json?.results ?? []) {
    for (const p of r.packages ?? []) {
      const groups = p.groups ?? [];
      if (!groups.length && !(p.vulnerabilities ?? []).length) continue;
      const ids = groups.length ? groups.map((g) => g.ids?.[0]).filter(Boolean) : p.vulnerabilities.map((v) => v.id);
      const scores = groups.map((g) => Number.parseFloat(g.max_severity)).filter(Number.isFinite);
      out.push({
        package: p.package?.name ?? '?',
        version: p.package?.version,
        ecosystem: p.package?.ecosystem,
        ids,
        severity: scores.length ? Math.max(...scores) : undefined,
      });
    }
  }
  return out;
}

export function parseSemgrep(json, repo) {
  return (json?.results ?? []).map((r) => ({
    rule: String(r.check_id ?? '?'),
    file: rel(r.path, repo),
    line: r.start?.line,
    severity: r.extra?.severity ?? 'INFO',
    message: String(r.extra?.message ?? '').slice(0, 300),
  }));
}

/** licensee detect --json: SPDX IDs found and the files they came from. */
export function parseLicensee(json) {
  const licences = [...new Set((json?.licenses ?? []).map((l) => l.spdx_id).filter(Boolean))];
  const files = (json?.matched_files ?? []).map((f) => f.filename).filter(Boolean);
  // A licence file licensee could not identify still counts as "present".
  if (!licences.length && files.length) licences.push('NOASSERTION');
  return { licences, files };
}
