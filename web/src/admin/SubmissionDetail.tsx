import { useEffect, useState } from 'react';
import { collection, doc, limit, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { Link, useParams } from 'react-router';
import { db } from '../firebase';
import { CHECKS, rerunChecks } from './callables';
import { CheckCell, when } from './CheckCell';
import { AuditReport } from './AuditReport';
import { CHECK_URL_FIELD, ExtLink } from './ExtLink';

/** The repository as it was at the pinned commit (GitHub, GitLab, Codeberg). */
function pinnedTreeUrl(repoUrl: string | undefined, sha: string): string | null {
  try {
    const u = new URL(String(repoUrl));
    const p = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
    if (p.length < 2) return null;
    if (u.hostname === 'github.com') return `https://github.com/${p[0]}/${p[1]}/tree/${sha}`;
    if (u.hostname === 'codeberg.org') return `https://codeberg.org/${p[0]}/${p[1]}/src/commit/${sha}`;
    if (u.hostname === 'gitlab.com') return `https://gitlab.com/${p.join('/')}/-/tree/${sha}`;
  } catch {
    /* not a URL */
  }
  return null;
}

/** One submission: links, every check with detail, the audit, and the full run history. */
export default function SubmissionDetail() {
  const { id = '' } = useParams();
  const [sub, setSub] = useState<DocumentData | null | undefined>(undefined);
  const [runs, setRuns] = useState<({ id: string } & DocumentData)[]>([]);
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<DocumentData | undefined>(undefined);
  const [auditRuns, setAuditRuns] = useState<({ id: string } & DocumentData)[]>([]);

  useEffect(() => onSnapshot(doc(db, 'submissions', id), (d) => setSub(d.exists() ? d.data() : null)), [id]);
  useEffect(
    () =>
      onSnapshot(query(collection(db, 'submissions', id, 'runs'), orderBy('at', 'desc'), limit(200)), (snap) =>
        setRuns(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      ),
    [id],
  );

  useEffect(() => onSnapshot(doc(db, 'audits', id), (d) => setAudit(d.data())), [id]);
  useEffect(
    () =>
      onSnapshot(query(collection(db, 'audits', id, 'runs'), orderBy('at', 'desc'), limit(200)), (snap) =>
        setAuditRuns(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      ),
    [id],
  );

  if (sub === undefined) return <p>Loading…</p>;
  if (sub === null) return <p>No submission {id}. <Link to="/admin/submissions">Back</Link></p>;

  async function rerunAll() {
    setBusy(true);
    try {
      await rerunChecks({ ids: [id] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p>
        <Link to="/admin/submissions">← Submissions</Link>
      </p>
      <h1>
        {id}: {sub.app_name}
      </h1>
      <p className="muted">
        {sub.team} · response {sub.form_id}
        {sub.form_ids?.length > 1 && ` (replaces ${sub.form_ids.filter((f: string) => f !== sub.form_id).join(', ')})`}
      </p>

      <table className="links">
        <tbody>
          {(
            [
              ['App', 'app_url'],
              ['Video', 'video_url'],
              ['Icon', 'icon_url'],
              ['Repository', 'repo_url'],
            ] as const
          ).map(([label, k]) => (
            <tr key={k}>
              <th>{label}</th>
              <td>
                <ExtLink href={sub[k]} />
                {k === 'repo_url' && sub.pinnedSha && (
                  <>
                    {' · '}
                    <ExtLink href={pinnedTreeUrl(sub.repo_url, sub.pinnedSha)}>pinned commit {String(sub.pinnedSha).slice(0, 10)} ↗</ExtLink>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>
        Intake checks{' '}
        <button onClick={rerunAll} disabled={busy}>
          {busy ? 'Re-running…' : 'Re-run all checks'}
        </button>
      </h2>
      <table>
        <tbody>
          <tr>
            <th>Form</th>
            <td>
              <span className={`tag ${sub.intake?.form?.status ?? 'none'}`}>{sub.intake?.form?.status ?? '—'}</span>
              {sub.intake?.form?.issues?.map((i: { message: string; level: string }, k: number) => (
                <div key={k} className={`small ${i.level}`}>
                  {i.message}
                </div>
              ))}
            </td>
          </tr>
          {CHECKS.map((c) => (
            <tr key={c.name}>
              <th>{c.label}</th>
              <td>
                <CheckCell id={id} name={c.name} check={sub.checks?.[c.name]} url={sub[CHECK_URL_FIELD[c.name]]} />
              </td>
            </tr>
          ))}
          <tr>
            <th>Repo snapshot</th>
            <td>
              {sub.snapshot ? <span className={`tag ${sub.snapshot.status}`}>{sub.snapshot.status}</span> : <span className="tag none">not run</span>}
              {sub.pinnedSha && (
                <div className="small">
                  Pinned <code>{sub.pinnedSha}</code> at {when(sub.pinnedAt)}
                </div>
              )}
              {sub.snapshot?.note && <div className="small">{sub.snapshot.note}</div>}
              {sub.snapshot?.error && <div className="small">{sub.snapshot.error}</div>}
            </td>
          </tr>
        </tbody>
      </table>

      <AuditReport id={id} audit={audit} sub={sub} />

      <h2>Run history</h2>
      {runs.length + auditRuns.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Result</th>
              <th>Detail</th>
              <th>Trigger</th>
            </tr>
          </thead>
          <tbody>
            {[...runs, ...auditRuns.map((r): DocumentData => ({ ...r, kind: `audit:${r.kind}` }))]
              .sort((a, b) => (b.at?.toMillis?.() ?? 0) - (a.at?.toMillis?.() ?? 0))
              .map((r) => (
              <tr key={r.id}>
                <td>{r.at?.toDate ? when(r.at.toDate().toISOString()) : '—'}</td>
                <td>{r.kind === 'check' ? `${r.name} check` : String(r.kind).startsWith('audit:') ? `${{ 'audit:scan': 'scanners', 'audit:live': 'live app', 'audit:ai': 'AI pass' }[r.kind as string] ?? r.kind}` : r.kind}</td>
                <td>
                  <span className={`tag ${r.status}`}>{r.status}</span>
                  {r.attempts > 1 && <span className="small"> retried</span>}
                </td>
                <td className="small">
                  {r.detail ?? r.error ?? (r.sha ? `commit ${String(r.archivedSha ?? r.sha).slice(0, 10)}` : '')}
                  {r.logUrl && (
                    <>
                      {' '}
                      <a href={r.logUrl} target="_blank" rel="noreferrer noopener">log</a>
                    </>
                  )}
                  {r.manual && <div>{r.manual}</div>}
                </td>
                <td className="small">{r.trigger ?? r.runId ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
