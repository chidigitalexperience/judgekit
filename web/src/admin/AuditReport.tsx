import { useState } from 'react';
import type { DocumentData } from 'firebase/firestore';
import { AUDIT_JOBS, SCAN_WORKFLOW_URL, auditArtifact } from './callables';
import { AuditCell } from './AuditCell';

type Loc = { file: string; line?: number; note?: string };

/** Link to a file at the pinned commit (GitHub, GitLab, Codeberg). */
export function fileUrl(repoUrl: string | undefined, sha: string | undefined, loc: Loc): string | null {
  if (!repoUrl || !sha || !loc.file) return null;
  try {
    const u = new URL(repoUrl);
    const parts = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const path = loc.file.split('/').map(encodeURIComponent).join('/');
    const line = loc.line ? `#L${loc.line}` : '';
    if (u.hostname === 'github.com') return `https://github.com/${parts[0]}/${parts[1]}/blob/${sha}/${path}${line}`;
    if (u.hostname === 'codeberg.org') return `https://codeberg.org/${parts[0]}/${parts[1]}/src/commit/${sha}/${path}${line}`;
    if (u.hostname === 'gitlab.com') return `https://gitlab.com/${parts.join('/')}/-/blob/${sha}/${path}${line}`;
  } catch {
    /* not a URL */
  }
  return null;
}

function Where({ loc, repo, sha }: { loc: Loc; repo?: string; sha?: string }) {
  const label = `${loc.file}${loc.line ? `:${loc.line}` : ''}`;
  const url = fileUrl(repo, sha, loc);
  return (
    <>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer noopener">
          <code>{label}</code>
        </a>
      ) : (
        <code>{label}</code>
      )}
      {loc.note && <span className="small"> {loc.note}</span>}
    </>
  );
}

function Artifact({ path, label }: { path?: string; label: string }) {
  const [state, setState] = useState<'idle' | 'loading' | string>('idle');
  if (!path) return null;
  async function open() {
    setState('loading');
    try {
      const { data } = await auditArtifact({ path: path! });
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: data.contentType }));
      window.open(url, '_blank', 'noopener');
      setState('idle');
    } catch (err) {
      setState((err as Error).message);
    }
  }
  return (
    <>
      <button className="link" onClick={open} disabled={state === 'loading'}>
        {state === 'loading' ? 'Opening…' : label}
      </button>
      {state !== 'idle' && state !== 'loading' && <span className="small error">{state}</span>}
    </>
  );
}

const SUBCHECKS = [
  ['licence', 'Licence'],
  ['secrets', 'Secrets (gitleaks)'],
  ['deps', 'Dependencies (OSV)'],
  ['code', 'Code (Semgrep)'],
] as const;

export function AuditReport({ id, audit, sub }: { id: string; audit?: DocumentData; sub: DocumentData }) {
  const scan = audit?.scan;
  const live = audit?.live;
  const ai = audit?.ai;
  const repo = sub.repo_url as string | undefined;
  const r = ai?.report;

  return (
    <>
      <h2>Audit</h2>
      {!sub.pinnedSha && <p className="notice">Not pinned yet: scanners and the AI pass run on the pinned commit.</p>}
      <table>
        <tbody>
          {AUDIT_JOBS.map((j) => (
            <tr key={j.kind}>
              <th>{j.label}</th>
              <td>
                <AuditCell id={id} kind={j.kind} job={audit?.[j.kind]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        Scanners and the live-app check run in <a href={SCAN_WORKFLOW_URL} target="_blank" rel="noreferrer noopener">GitHub Actions (scan workflow)</a>. The AI pass runs on a chair's machine with <code>npm run audit</code>.
      </p>

      {scan?.checks && (
        <>
          <h3>Scanners</h3>
          <table>
            <tbody>
              {SUBCHECKS.map(([k, label]) => (
                <tr key={k}>
                  <th>{label}</th>
                  <td>
                    <span className={`tag ${scan.checks[k]?.status}`}>{scan.checks[k]?.status}</span>
                    {scan.checks[k]?.manual && <span className="tag flag">check by hand</span>}
                    <div className="small">{scan.checks[k]?.detail}</div>
                    {scan.checks[k]?.manual && <div className="small">{scan.checks[k].manual}</div>}
                    {k === 'licence' && (
                      <div className="small">
                        Declared: “{sub.licence_declared || '—'}” · found: {scan.summary?.licences?.join(', ') || 'none'}
                        {scan.summary?.licenceFiles?.length > 0 && (
                          <>
                            {' in '}
                            {scan.summary.licenceFiles.map((f: string, i: number) => (
                              <span key={f}>
                                {i > 0 && ', '}
                                <Where loc={{ file: f }} repo={repo} sha={scan.sha} />
                              </span>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                    {k === 'secrets' && scan.summary?.secrets?.length > 0 && (
                      <ul className="issues">
                        {scan.summary.secrets.map((s: Loc & { rule: string }, i: number) => (
                          <li key={i}>
                            {s.rule}: <Where loc={s} repo={repo} sha={scan.sha} />
                          </li>
                        ))}
                      </ul>
                    )}
                    {k === 'deps' && scan.summary?.deps?.length > 0 && (
                      <ul className="issues">
                        {scan.summary.deps.map((d: { package: string; version?: string; ids: string[]; severity?: number }, i: number) => (
                          <li key={i} className={(d.severity ?? 0) >= 7 ? 'fail' : ''}>
                            {d.package}@{d.version} · {d.severity != null ? `CVSS ${d.severity}` : 'severity unknown'} · {d.ids.slice(0, 3).join(', ')}
                            {d.ids.length > 3 ? ` +${d.ids.length - 3}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                    {k === 'code' && scan.summary?.code?.length > 0 && (
                      <ul className="issues">
                        {scan.summary.code
                          .filter((c: { severity: string }) => c.severity !== 'INFO')
                          .slice(0, 50)
                          .map((c: Loc & { rule: string; severity: string; message?: string }, i: number) => (
                            <li key={i} className={c.severity === 'ERROR' ? 'fail' : ''}>
                              {c.rule.split('.').pop()}: <Where loc={c} repo={repo} sha={scan.sha} />
                              {c.message && <div className="small">{c.message}</div>}
                            </li>
                          ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small">
            Full output: <Artifact path={scan.artifacts?.gitleaks_json} label="gitleaks" /> <Artifact path={scan.artifacts?.osv_json} label="OSV" />{' '}
            <Artifact path={scan.artifacts?.semgrep_json} label="Semgrep" /> <Artifact path={scan.artifacts?.licence_json} label="licence" />
          </p>
        </>
      )}

      {live?.summary && (
        <>
          <h3>Live app</h3>
          <table>
            <tbody>
              <tr>
                <th>Loaded</th>
                <td>
                  HTTP {live.summary.status ?? '?'} · {live.summary.requests} requests · “{live.summary.title}” <Artifact path={live.artifacts?.screenshot_png} label="Screenshot" />
                </td>
              </tr>
              <tr>
                <th>Third parties</th>
                <td>
                  {live.summary.thirdParty?.length ? live.summary.thirdParty.join(', ') : 'none'}
                  {live.summary.trackers?.length > 0 && <div className="small fail">Analytics / trackers: {live.summary.trackers.join(', ')}</div>}
                </td>
              </tr>
              <tr>
                <th>Accessibility (axe)</th>
                <td>
                  {live.summary.axe.critical} critical, {live.summary.axe.serious} serious, {live.summary.axe.moderate} moderate, {live.summary.axe.minor} minor
                  <div className="small">{live.summary.axe.violations?.map((v: { id: string; impact: string; nodes: number }) => `${v.id} (${v.impact}, ${v.nodes})`).join(' · ')}</div>
                </td>
              </tr>
              <tr>
                <th>Lighthouse</th>
                <td>
                  {live.summary.lighthouse
                    ? `performance ${live.summary.lighthouse.performance ?? '—'} · accessibility ${live.summary.lighthouse.accessibility ?? '—'} · best practices ${live.summary.lighthouse.bestPractices ?? '—'}`
                    : 'not run'}
                </td>
              </tr>
              <tr>
                <th>Security headers</th>
                <td>
                  {Object.entries(live.summary.headers ?? {}).map(([h, ok]) => (
                    <span key={h} className={`tag ${ok ? 'passed' : 'none'}`}>
                      {ok ? '✓' : '✗'} {h}
                    </span>
                  ))}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="small">
            Full output: <Artifact path={live.artifacts?.requests_json} label="requests" /> <Artifact path={live.artifacts?.axe_json} label="axe" />{' '}
            <Artifact path={live.artifacts?.lighthouse_json} label="Lighthouse" /> <Artifact path={live.artifacts?.headers_json} label="headers" />
          </p>
        </>
      )}

      {r && (
        <>
          <h3>AI pass: chairs' report</h3>
          {ai.usage && (
            <p className="small">
              {ai.usage.model} · {ai.usage.turns} turns · about ${Number(ai.usage.costUsd ?? 0).toFixed(2)} · commit <code>{String(ai.sha).slice(0, 10)}</code>
            </p>
          )}
          {r.injection_attempts?.length > 0 && (
            <div className="notice error" role="alert">
              Text aimed at AI reviewers or judges:
              <ul className="issues">
                {r.injection_attempts.map((l: Loc, i: number) => (
                  <li key={i}>
                    <Where loc={l} repo={repo} sha={ai.sha} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <h4>How it works (judges see this)</h4>
          <p>{r.how_it_works}</p>
          <p className="small">Stack: {r.stack?.join(' · ')}</p>

          <h4>Worth checking (judges see this)</h4>
          {r.worth_checking?.length ? (
            <ul className="issues">
              {r.worth_checking.map((w: { summary: string; kind: string; location: Loc }, i: number) => (
                <li key={i} className="flag">
                  <span className="tag flag">{w.kind.replace('_', ' ')}</span> {w.summary} <Where loc={w.location} repo={repo} sha={ai.sha} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing.</p>
          )}

          <h4>Personal data (judges see the table, not the evidence)</h4>
          <p className="small">Team's declaration: “{sub.personal_data || '—'}”</p>
          {r.personal_data?.length ? (
            <table>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Kept</th>
                  <th>Sent to</th>
                  <th>Declared</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {r.personal_data.map((p: { data: string; kept_where: string; kept_detail?: string; sent_to: string[]; declared: string; evidence: Loc[] }, i: number) => (
                  <tr key={i}>
                    <td>{p.data}</td>
                    <td>
                      {p.kept_where.replace('_', ' ')}
                      {p.kept_detail && <div className="small">{p.kept_detail}</div>}
                    </td>
                    <td>{p.sent_to.join(', ') || '—'}</td>
                    <td>
                      <span className={`tag ${p.declared === 'no' ? 'failed' : p.declared === 'yes' ? 'passed' : 'flag'}`}>{p.declared}</span>
                    </td>
                    <td className="small">
                      {p.evidence.map((e, k) => (
                        <div key={k}>
                          <Where loc={e} repo={repo} sha={ai.sha} />
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">None found.</p>
          )}

          <h4>AI components</h4>
          {r.ai_components?.length ? (
            <ul>
              {r.ai_components.map((a: { service: string; user_data_sent: string; key_location: string; evidence?: Loc[] }, i: number) => (
                <li key={i}>
                  <strong>{a.service}</strong>: {a.user_data_sent}{' '}
                  <span className={`tag ${a.key_location === 'client' ? 'failed' : 'none'}`}>key: {a.key_location}</span>
                  {a.evidence?.map((e, k) => (
                    <span key={k}>
                      {' '}
                      <Where loc={e} repo={repo} sha={ai.sha} />
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None found.</p>
          )}

          <h4>Working versus mocked</h4>
          <p className="small">Matches the team's notes: {r.functional_vs_mocked?.matches_team_notes?.replace('_', ' ')}</p>
          <ul>
            {r.functional_vs_mocked?.working?.map((w: string, i: number) => <li key={`w${i}`}>Working: {w}</li>)}
            {r.functional_vs_mocked?.mocked?.map((m: string, i: number) => <li key={`m${i}`}>Mocked: {m}</li>)}
          </ul>
        </>
      )}
    </>
  );
}
