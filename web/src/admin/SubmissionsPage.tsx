import { Fragment, useEffect, useState } from 'react';
import { collection, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { Link } from 'react-router';
import { db } from '../firebase';
import { AUDIT_JOBS, CHECKS, requestAudit, rerunChecks } from './callables';
import { ExtLink, safeHref } from './ExtLink';
import { MARK, Mk, type Mark } from './marks';
import { copyLength } from './videoCopy';
import { AiPassHelp } from './AiPassHelp';
import { AppIcon } from '../AppIcon';

type Row = { id: string } & DocumentData;

type Cell = { key: string; label: string; mark: Mark; reason: string };

function cells(r: Row, audit: DocumentData | undefined): Cell[] {
  const form = r.intake?.form;
  const issues: { level: string; message: string }[] = form?.issues ?? [];
  const out: Cell[] = [
    {
      key: 'form',
      label: 'Form',
      mark: (form?.status as Mark) ?? 'none',
      reason: issues.length ? issues.map((i) => `${i.level === 'fail' ? 'Failed' : 'Warning'}: ${i.message}`).join('\n') : form ? 'Form answers complete.' : 'Not imported through the checker.',
    },
  ];
  for (const c of CHECKS) {
    const ch = r.checks?.[c.name];
    let mark: Mark = (ch?.status as Mark) ?? 'none';
    let reason = [ch?.detail, ch?.manual].filter(Boolean).join('\n') || 'Not run yet.';
    // A Drive video's length is only known from our copy.
    const over = c.name === 'video' ? copyLength(r)?.warning : null;
    if (over) {
      if (mark !== 'failed' && mark !== 'errored') mark = 'warning';
      reason = `Warning: ${over}\n${reason}`;
    }
    out.push({ key: c.name, label: c.label, mark, reason });
  }
  const snap = r.snapshot;
  out.push({
    key: 'snapshot',
    label: 'Repo',
    mark: (snap?.status as Mark) ?? 'none',
    reason: snap ? (snap.status === 'passed' ? `Pinned at ${String(r.pinnedSha ?? '').slice(0, 10)}.` : String(snap.error ?? snap.status).split('\n')[0]) : 'Snapshot not run yet.',
  });
  for (const j of AUDIT_JOBS) {
    const job = audit?.[j.kind];
    const mark: Mark = job?.wanted && job?.status !== 'running' ? 'queued' : ((job?.status as Mark) ?? 'none');
    const text = job?.status === 'errored' ? job?.error : job?.detail;
    out.push({ key: j.kind, label: j.label, mark, reason: mark === 'queued' ? j.queuedHint : text || 'Not run yet.' });
  }
  return out;
}

/** Live list of entries: one column per check, the reason on hover, full detail and re-runs on click. */
export default function SubmissionsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);
  const [audits, setAudits] = useState<Record<string, DocumentData>>({});
  const [open, setOpen] = useState<{ id: string; key: string } | null>(null);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'submissions'), orderBy('__name__')),
        (snap) => setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        (err) => setError(String(err)),
      ),
    [],
  );
  useEffect(
    () =>
      onSnapshot(
        collection(db, 'audits'),
        (snap) => setAudits(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]))),
        (err) => setError(String(err)),
      ),
    [],
  );

  if (error) return <p className="notice error">{error}</p>;
  if (!rows) return <p>Loading…</p>;

  const all = rows.map((r) => ({ r, cs: cells(r, audits[r.id]) }));
  const erroredChecks = rows.reduce((n, r) => n + CHECKS.filter((c) => r.checks?.[c.name]?.status === 'errored').length, 0);
  const erroredJobs = Object.values(audits).reduce((n, a) => n + AUDIT_JOBS.filter((j) => a[j.kind]?.status === 'errored' && !a[j.kind]?.wanted).length, 0);

  async function rerunErrored() {
    setBulk('Re-running errored checks…');
    try {
      const { data } = await rerunChecks({ onlyErrored: true });
      setBulk(`Re-ran ${data.ran}: ${data.passed} passed, ${data.warning ?? 0} with warnings, ${data.failed} failed, ${data.errored} still errored.`);
    } catch (err) {
      setBulk(`Re-run failed: ${(err as Error).message}`);
    }
  }
  async function queueErrored() {
    setBulk('Queueing errored audit jobs…');
    try {
      const { data } = await requestAudit({ onlyErrored: true });
      setBulk(`Queued ${data.queued} errored audit job${data.queued === 1 ? '' : 's'}. Scanner and live-app jobs need the scan workflow run; AI jobs the next AI pass (see How to run the AI pass).`);
    } catch (err) {
      setBulk(`Queueing failed: ${(err as Error).message}`);
    }
  }

  return (
    <>
      <h1>Submissions</h1>
      <p>
        {erroredChecks > 0 && (
          <button onClick={rerunErrored} disabled={bulk === 'Re-running errored checks…'}>
            Re-run {erroredChecks} errored check{erroredChecks === 1 ? '' : 's'}
          </button>
        )}{' '}
        {erroredJobs > 0 && <button onClick={queueErrored}>Queue {erroredJobs} errored audit job{erroredJobs === 1 ? '' : 's'}</button>}
      </p>
      {bulk && (
        <p className="notice" role="status">
          {bulk}
        </p>
      )}
      <p className="small legend">
        {(['passed', 'warning', 'failed', 'errored', 'running', 'queued', 'none'] as Mark[]).map((m) => (
          <span key={m}>
            <Mk m={m} /> {MARK[m].label}
          </span>
        ))}
        <span>Hover a mark for the reason; click it for details and re-runs.</span>
      </p>
      {rows.length === 0 && <p className="muted">Nothing imported yet. Start with Import.</p>}
      {rows.length > 0 && <AiPassHelp />}
      {rows.length > 0 && (
        <table className="grid">
          <thead>
            <tr>
              <th>ID</th>
              <th>App</th>
              <th>Links</th>
              {all[0].cs.map((c) => (
                <th key={c.key} className="mark-col">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {all.map(({ r, cs }) => {
              const sel = open?.id === r.id ? cs.find((c) => c.key === open.key) : undefined;
              return (
                <Fragment key={r.id}>
                  <tr className={sel ? 'open' : ''}>
                    <td>
                      <AppIcon id={r.id} name={r.app_name ?? ''} sha={r.icon_copy?.sha} size="sm" />
                      <Link to={`/admin/submissions/${r.id}`}>{r.id}</Link>
                    </td>
                    <td>
                      {r.app_name}
                      <div className="small">{r.team}</div>
                    </td>
                    <td className="links">
                      <ExtLink href={r.app_url}>App</ExtLink>
                      {safeHref(r.video_url) && <ExtLink href={r.video_url}>Video</ExtLink>}
                      {safeHref(r.repo_url) && <ExtLink href={r.repo_url}>Repo</ExtLink>}
                      {safeHref(r.icon_url) && <ExtLink href={r.icon_url}>Icon</ExtLink>}
                    </td>
                    {cs.map((c) => (
                      <td key={c.key} className="mark-col">
                        <button
                          className={`mark ${c.mark}${sel?.key === c.key ? ' selected' : ''}`}
                          title={`${c.label}: ${MARK[c.mark].label}\n${c.reason}`}
                          aria-label={`${r.id} ${c.label}: ${MARK[c.mark].label}. ${c.reason}`}
                          aria-expanded={sel?.key === c.key}
                          onClick={() => setOpen(sel?.key === c.key ? null : { id: r.id, key: c.key })}
                        >
                          {MARK[c.mark].symbol}
                        </button>
                      </td>
                    ))}
                  </tr>
                  {sel && (
                    <tr className="detail">
                      <td />
                      <td colSpan={2 + cs.length}>
                        <Detail r={r} audit={audits[r.id]} cell={sel} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}


const SCAN_PART: Record<string, string> = { secrets: 'Secrets', deps: 'Dependencies', code: 'Code scan', licence: 'Licence' };
type Line = { mark: Mark; text: string };

const fmtTime = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : null;

/**
 * One check, in four fixed parts: what it is and its state; the problems
 * (each with its own mark); what passed; then actions, then when it last ran.
 */
function Detail({ r, audit, cell }: { r: Row; audit: DocumentData | undefined; cell: Cell }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const check = CHECKS.find((c) => c.name === cell.key);
  const job = AUDIT_JOBS.find((j) => j.kind === cell.key);
  const src: DocumentData | undefined = check ? r.checks?.[check.name] : job ? audit?.[job.kind] : cell.key === 'snapshot' ? r.snapshot : r.intake?.form;

  const issues: Line[] = [];
  const passed: string[] = [];
  if (cell.key === 'form') {
    for (const i of (src?.issues ?? []) as { level: string; message: string }[]) issues.push({ mark: i.level === 'fail' ? 'failed' : 'warning', text: i.message });
    if (!issues.length && src) passed.push('All required answers present and within limits.');
  } else if (job?.kind === 'scan' && src?.checks) {
    for (const [k, c] of Object.entries(src.checks as Record<string, { status: Mark; detail: string; manual?: string }>)) {
      if (c.status === 'passed') passed.push(`${SCAN_PART[k] ?? k}: ${c.detail}`);
      else issues.push({ mark: c.status, text: `${SCAN_PART[k] ?? k}: ${[c.detail, c.manual].filter(Boolean).join(' ')}` });
    }
  } else if (cell.mark === 'passed') {
    passed.push(cell.reason);
  } else if (cell.mark !== 'none' && cell.mark !== 'running' && cell.mark !== 'queued') {
    const detail = src?.status === 'errored' ? (src?.error ?? src?.detail) : src?.detail;
    const text = cell.key === 'snapshot' ? String(src?.error ?? src?.status ?? '').split('\n')[0] : String(detail ?? '');
    // A warning that is only "check by hand": the automatic part passed.
    if (cell.mark === 'warning' && src?.manual) passed.push(text);
    else if (text) issues.push({ mark: cell.mark, text });
    if (src?.manual) issues.push({ mark: 'warning', text: `Check by hand: ${src.manual}` });
  }
  const overLength = cell.key === 'video' ? copyLength(r)?.warning : null;
  if (overLength) issues.unshift({ mark: 'warning', text: overLength });
  const state =
    cell.mark === 'none' ? 'Not run yet.' : cell.mark === 'running' ? 'Running now.' : cell.mark === 'queued' ? cell.reason : null;

  async function rerun() {
    setBusy(true);
    setMsg(null);
    try {
      if (check) await rerunChecks({ ids: [r.id], checks: [check.name] });
      else if (job) {
        await requestAudit({ ids: [r.id], kinds: [job.kind] });
        setMsg(job.queuedHint);
      }
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ran = fmtTime(src?.ranAt ?? src?.startedAt);
  const meta = [
    ran && `Last run ${ran}`,
    src?.attempts > 1 && 'retried once',
    src?.sha && `commit ${String(src.sha).slice(0, 7)}`,
  ].filter(Boolean) as string[];

  return (
    <div className="detail-panel">
      <h3>
        <Mk m={cell.mark} /> {cell.label}: {MARK[cell.mark].label}
      </h3>
      {state && <p>{state}</p>}
      {issues.length > 0 && (
        <ul className="lines">
          {issues.map((l, k) => (
            <li key={k}>
              <Mk m={l.mark} /> <span>{l.text}</span>
            </li>
          ))}
        </ul>
      )}
      {passed.length > 0 && (
        <ul className="lines passed">
          {passed.map((t, k) => (
            <li key={k}>
              <Mk m="passed" /> <span>{t}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        {(check || job) && (
          <button onClick={rerun} disabled={busy || cell.mark === 'running' || cell.mark === 'queued'}>
            {check ? `Re-run ${cell.label.toLowerCase()} check` : `Queue ${cell.label.toLowerCase()} re-run`}
          </button>
        )}
        {job && src?.logUrl && safeHref(src.logUrl) && <ExtLink href={src.logUrl}>Workflow log</ExtLink>}
        <Link to={`/admin/submissions/${r.id}`}>Full report for {r.id} →</Link>
      </div>
      {msg && <p className="small">{msg}</p>}
      {meta.length > 0 && <p className="meta">{meta.join(' · ')}</p>}
    </div>
  );
}
