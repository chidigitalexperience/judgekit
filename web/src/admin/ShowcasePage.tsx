import { Fragment, useEffect, useState } from 'react';
import { collection, collectionGroup, limit, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import {
  MONITOR_WORKFLOW_URL,
  approveVersion,
  closeFixWindow,
  endFreeze,
  openFixWindow,
  pullApp,
  putBack,
  restoreApp,
  setMonitorMode,
  startFreeze,
  type DeployResult,
} from './callables';
import { Copy } from './Copy';
import { DEFAULT_SETTINGS, SHOWCASE_EMAILS, showcaseEmail, type ShowcaseEmail } from './emails';
import { ExtLink, safeHref } from './ExtLink';
import { MARK, Mk } from './marks';
import { STALE_MINUTES, STATE, ago, currentChanges, freezeActive, isShowcaseApp, latestCheck, minutesSince, repoChanged, showcaseState } from './showcase';
import { useCollection, useDoc, type Row } from './useCollection';
import { AppIcon } from '../AppIcon';

const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const short = (sha?: string | null) => (sha ? sha.slice(0, 7) : '—');
const errText = (e: unknown) => (e as { message?: string })?.message?.replace(/^.*?: /, '') ?? String(e);

/** GitHub compare link between the approved commit and the one the monitor saw, if the repo is on GitHub. */
function compareHref(repoUrl: unknown, from?: string | null, to?: string | null) {
  const safe = safeHref(repoUrl);
  if (!safe || !from || !to || from === to) return null;
  const u = new URL(safe);
  if (u.hostname !== 'github.com') return null;
  const [owner, repo] = u.pathname.split('/').filter(Boolean);
  return owner && repo ? `https://github.com/${owner}/${repo.replace(/\.git$/, '')}/compare/${from}...${to}` : null;
}

/**
 * The public showcase: which accepted apps are listed, the freeze, fix
 * windows, approvals and take-downs. Every action goes through a function
 * that checks it, logs it and, when an app is listed or unlisted, starts a
 * showcase deploy.
 */
export default function ShowcasePage() {
  const previewError = usePreviewSignIn();
  const subs = useCollection('submissions');
  const mons = useCollection('monitor');
  const cfg = useDoc('config/freeze');
  const settings = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean; deploy?: DeployResult } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  if (!subs || !mons || cfg === undefined) return <p>Loading…</p>;

  const active = freezeActive(cfg, now);
  const monOf = new Map(mons.map((m) => [m.id, m]));
  const apps = subs
    .filter(isShowcaseApp)
    .map((s) => ({ s, m: monOf.get(s.id), st: showcaseState(s, monOf.get(s.id), active, now) }))
    .sort((a, b) => STATE[a.st].order - STATE[b.st].order || a.s.id.localeCompare(b.s.id));
  const lastAny = minutesSince(latestCheck(mons), now);
  const stale = apps.length > 0 && (lastAny == null || lastAny > STALE_MINUTES);
  const listed = apps.filter((a) => a.st !== 'pulled' && a.st !== 'hidden').length;
  const s = { ...DEFAULT_SETTINGS, ...(settings ?? {}) };

  async function act(label: string, fn: () => Promise<{ data: unknown }>) {
    setMsg(null);
    try {
      const { data } = await fn();
      const d = data as { deploy?: DeployResult; repinned?: string | null };
      setMsg({ text: `${label}${d?.repinned ? ` Re-pinned to commit ${short(d.repinned)}; it will be archived at the next monitor run.` : ''}`, deploy: d?.deploy ?? null });
    } catch (e) {
      setMsg({ text: errText(e), error: true });
    }
  }

  return (
    <>
      <h1>Showcase</h1>
      <p className="small">
        Accepted entries on apps.chidigitalexperience.org: {listed} of {apps.length} listed. During CHI, teams may change their
        app only to fix bugs, and only once you have approved it.
      </p>

      <PreviewPanel error={previewError} />
      <FreezePanel cfg={cfg} active={active} onAct={act} />
      <WindowRequests />

      <p className={stale ? 'notice error' : 'small'} role={stale ? 'alert' : undefined}>
        Last monitor check: <strong>{ago(lastAny)}</strong>.{' '}
        {stale
          ? `The monitor runs every 30 minutes; nothing for over an hour means it has stopped, and the showcase's status (which apps are online) is not being updated. `
          : 'The monitor runs every 30 minutes while the showcase is up. '}
        <ExtLink href={MONITOR_WORKFLOW_URL}>Monitor workflow</ExtLink>
      </p>

      {msg && (
        <div className={`notice${msg.error ? ' error' : ''}`} role="status">
          <p>{msg.text}</p>
          {msg.deploy && (
            <p>
              {msg.deploy.dispatched
                ? 'Showcase updating: live in about 2 minutes. '
                : `The showcase did not start updating (${msg.deploy.error}). Start it by hand: Run workflow on `}
              <ExtLink href={msg.deploy.actionsUrl}>the deploy workflow</ExtLink>.
            </p>
          )}
        </div>
      )}

      {apps.length === 0 ? (
        <p>No accepted entries yet. Entries appear here once their decision on the Scores page is Accept.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Entry</th>
              <th>State</th>
              <th>Last check</th>
              <th>Details</th>
              <th>Links</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {apps.map(({ s: sub, m, st }) => {
              const mins = minutesSince(m?.at, now);
              return (
                <Fragment key={sub.id}>
                  <tr>
                    <td>
                      <AppIcon id={sub.id} name={sub.app_name ?? ''} sha={sub.icon_copy?.sha} size="sm" /><Link to={`/admin/submissions/${sub.id}`}>{sub.id}</Link> {sub.app_name}
                    </td>
                    <td>
                      <Mk m={STATE[st].mark} /> {STATE[st].label}
                      <span className="sr-only"> ({MARK[STATE[st].mark].label})</span>
                    </td>
                    <td className={mins != null && mins > STALE_MINUTES ? 'error' : undefined}>
                      {ago(mins)}
                      {m && !m.online && <div className="small">not loading{m.error ? `: ${m.error}` : ''}</div>}
                    </td>
                    <td className="small">
                      <Details sub={sub} m={m} />
                    </td>
                    <td className="small">
                      <ExtLink href={sub.app_url}>App</ExtLink> · <ExtLink href={sub.repo_url}>Repo</ExtLink>
                      {compareHref(sub.repo_url, sub.freeze?.baseline?.sha, m?.headSha) && (
                        <>
                          {' · '}
                          <ExtLink href={compareHref(sub.repo_url, sub.freeze?.baseline?.sha, m?.headSha)}>Changes since approved</ExtLink>
                        </>
                      )}
                    </td>
                    <td>
                      <button aria-expanded={open === sub.id} onClick={() => setOpen(open === sub.id ? null : sub.id)}>
                        {open === sub.id ? 'Close' : 'Manage'}
                      </button>
                    </td>
                  </tr>
                  {open === sub.id && (
                    <tr>
                      <td colSpan={6}>
                        <Manage sub={sub} m={m} st={st} active={active} onAct={act} settings={s} />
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

function FreezePanel({ cfg, active, onAct }: { cfg: DocumentData | null; active: boolean; onAct: (l: string, f: () => Promise<{ data: unknown }>) => void }) {
  const [endsAt, setEndsAt] = useState('2027-05-15');
  if (active) {
    return (
      <div className="notice">
        <p>
          <strong>Freeze on</strong> since {fmt(cfg?.startedAt)} ({cfg?.startedBy}){cfg?.endsAt ? `, until ${fmt(cfg.endsAt)}` : ''}. A deployed change
          without approval hides the app.
        </p>
        <button onClick={() => confirm('End the freeze? Changes will no longer hide apps.') && onAct('Freeze ended.', () => endFreeze({}))}>End freeze</button>
      </div>
    );
  }
  return (
    <div className="notice">
      <p>
        <strong>Freeze off.</strong>
        {cfg?.endedAt ? ` Ended ${fmt(cfg.endedAt)} (${cfg.endedBy}).` : ''} Start it when the teams' apps are final. The next monitor run then records each
        app's current version as the approved one. Run the monitor workflow by hand to record them straight away.
      </p>
      <label>
        Ends{' '}
        <input type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
      </label>{' '}
      <button
        className="primary"
        onClick={() =>
          confirm('Start the freeze? From the next check, apps that change without your approval are hidden from the showcase.') &&
          onAct('Freeze started. Approved versions are recorded at the next monitor run.', () =>
            startFreeze({ endsAt: endsAt ? new Date(`${endsAt}T23:59:59Z`).toISOString() : null }),
          )
        }
      >
        Start freeze
      </button>
    </div>
  );
}

function Details({ sub, m }: { sub: DocumentData; m?: DocumentData }) {
  const f = sub.freeze ?? {};
  const lines: string[] = [];
  if (sub.pulled) lines.push(`Taken down ${fmt(sub.pulled.at)} by ${sub.pulled.by}: ${sub.pulled.note}`);
  if (f.hidden) lines.push(`Hidden ${fmt(f.hidden.at)}${f.hidden.reason === 'window-expired' ? ': fix window ended without approval' : ''}.`);
  if (f.window) lines.push(`Fix window until ${fmt(f.window.until)} (${f.window.by})${f.window.note ? `: ${f.window.note}` : ''}`);
  if (f.mode === 'repo') lines.push('Repository-only monitoring.');
  if (f.baseline) lines.push(`Approved ${fmt(f.baseline.approvedAt)} by ${f.baseline.approvedBy}, commit ${short(f.baseline.sha)}.`);
  const now = currentChanges(sub, m);
  const changes: string[] = now.changes.length ? now.changes : f.hidden?.changes ?? [];
  return (
    <>
      {lines.map((l) => (
        <div key={l}>{l}</div>
      ))}
      {repoChanged(sub, m) && <div>New commit {short(m!.headSha)} in the repository, not approved.</div>}
      {changes.length > 0 && (
        <details>
          <summary>{changes.length} change{changes.length === 1 ? '' : 's'} in the deployed app</summary>
          <ul>
            {changes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
      {now.info.length > 0 && (
        <details>
          <summary>For information</summary>
          <ul>
            {now.info.map((c: string) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Manage({
  sub,
  m,
  st,
  active,
  onAct,
  settings,
}: {
  sub: Row;
  m?: DocumentData;
  st: keyof typeof STATE;
  active: boolean;
  onAct: (l: string, f: () => Promise<{ data: unknown }>) => void;
  settings: typeof DEFAULT_SETTINGS;
}) {
  const [note, setNote] = useState('');
  const [hours, setHours] = useState(2);
  const [kind, setKind] = useState<ShowcaseEmail>(sub.pulled ? 'pulled' : sub.freeze?.hidden ? 'hidden' : 'window');
  const id = sub.id;
  const f = sub.freeze ?? {};
  const needNote = !note.trim();
  const canApprove = !!m?.fingerprint && (st === 'awaiting' || st === 'hidden' || st === 'no-baseline' || st === 'repo-changed' || st === 'window');
  const draft = showcaseEmail(kind, sub.lead_name ?? '', { id, name: sub.app_name ?? id }, kind === 'window' ? fmt(f.window?.until) : sub.pulled?.note ?? '', settings);

  return (
    <div className="manage">
      <label className="block">
        Note (required: why; it goes in the log)
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>

      <div className="toolbar">
        {sub.pulled ? (
          <button disabled={needNote} onClick={() => onAct(`${id} put back on the showcase.`, () => restoreApp({ id, note }))}>
            Put back on the showcase
          </button>
        ) : (
          <button className="danger" disabled={needNote} onClick={() => onAct(`${id} taken down.`, () => pullApp({ id, note }))}>
            Take down from the showcase
          </button>
        )}
        {active && f.baseline && !f.window && !f.hidden && (
          <>
            <label>
              Fix window{' '}
              <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {[1, 2, 4, 8, 24].map((h) => (
                  <option key={h} value={h}>
                    {h} hour{h === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={needNote} onClick={() => onAct(`Fix window open for ${id}.`, () => openFixWindow({ id, hours, note }))}>
              Open fix window
            </button>
          </>
        )}
        {f.window && <button onClick={() => onAct(`Fix window closed for ${id}.`, () => closeFixWindow({ id, note }))}>Close fix window</button>}
        {canApprove && (
          <button className="primary" disabled={needNote} onClick={() => onAct(`Version approved for ${id}.`, () => approveVersion({ id, note }))}>
            Approve the version checked {ago(minutesSince(m?.at))}
          </button>
        )}
        {f.hidden && m?.last?.deployed !== 'changed' && (
          <button disabled={needNote} onClick={() => onAct(`${id} put back.`, () => putBack({ id, note }))}>
            Put back (matches the approved version again)
          </button>
        )}
        <button
          disabled={needNote}
          onClick={() =>
            onAct(
              `Monitoring changed for ${id}.`,
              () => setMonitorMode({ id, mode: f.mode === 'repo' ? 'full' : 'repo', note }),
            )
          }
        >
          {f.mode === 'repo' ? 'Monitor the deployed app again' : 'Monitor the repository only'}
        </button>
      </div>
      <p className="small">
        Approving records what the monitor saw last as the approved version, re-pins the repository to the commit it saw, and puts a hidden app back.
        Check the changes first (Changes since approved). "Monitor the repository only" is for apps whose own files change on every load.
      </p>

      <h3>Email the team</h3>
      <div className="toolbar">
        <select value={kind} onChange={(e) => setKind(e.target.value as ShowcaseEmail)} aria-label="Email">
          {SHOWCASE_EMAILS.map((e) => (
            <option key={e.kind} value={e.kind}>
              {e.label}
            </option>
          ))}
        </select>
        <span className="small">To: {sub.lead_email ?? '—'}</span>
        <Copy text={sub.lead_email ?? ''} label="Copy address" />
        <Copy text={draft.subject} label="Copy subject" />
        <Copy text={draft.body} label="Copy email" />
      </div>
      <pre className="email-preview">{`${draft.subject}\n\n${draft.body}`}</pre>

      <h3>History</h3>
      <Log id={id} />
    </div>
  );
}

function Log({ id }: { id: string }) {
  const [rows, setRows] = useState<DocumentData[] | null>(null);
  useEffect(
    () => onSnapshot(query(collection(db, 'submissions', id, 'freezeLog'), orderBy('at', 'desc'), limit(50)), (s) => setRows(s.docs.map((d) => d.data()))),
    [id],
  );
  if (!rows) return <p className="small">Loading…</p>;
  if (!rows.length) return <p className="small">Nothing yet.</p>;
  return (
    <ul className="small">
      {rows.map((r, i) => (
        <li key={i}>
          {fmt(r.at)} · {r.by} · {r.note}
        </li>
      ))}
    </ul>
  );
}

/** Teams ask for update windows on their result pages; they are answered on the Results page. */
function WindowRequests() {
  const [n, setN] = useState<string[]>([]);
  useEffect(() => onSnapshot(collectionGroup(db, 'requests'), (q) => setN(q.docs.filter((d) => d.get('status') === 'pending' && d.ref.parent.parent?.parent.id === 'results').map((d) => d.ref.parent.parent!.id))), []);
  if (!n.length) return null;
  return (
    <p className="notice" role="status">
      {n.length} update-window request{n.length === 1 ? '' : 's'} from teams ({[...new Set(n)].join(', ')}): answer them on the <Link to="/admin/results">Results</Link> page. Granting one opens a fix window here.
    </p>
  );
}

/** Same rule as safeNext in functions/src/previewLogic.ts. */
const previewNext = (n: string | null) =>
  n && /^\/preview\/[\w./?=&%-]*$/.test(n) && !n.includes('//') && !n.includes('..') ? n : '/preview/';

/**
 * The preview sends a chair without a session here (?preview=signin&next=…).
 * Swap the chair's sign-in for a preview session cookie, then go back.
 */
function usePreviewSignIn() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('preview') !== 'signin' || !auth.currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const idToken = await auth.currentUser!.getIdToken();
        const r = await fetch('/api/previewSession', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken }) });
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
        if (!cancelled) location.replace(previewNext(params.get('next')));
      } catch (e) {
        if (!cancelled) setError(errText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return error;
}

/** The chairs' private preview of the showcase, built from real submissions. */
function PreviewPanel({ error }: { error: string | null }) {
  const info = useDoc('config/preview');
  const signingIn = new URLSearchParams(location.search).get('preview') === 'signin';
  return (
    <div className="notice">
      <h2>Preview with real submissions</h2>
      <p className="small">
        The showcase filled with every submission not withdrawn, for chairs only. Nothing here is accepted or consented yet:
        do not share it or its pages.
      </p>
      {signingIn && !error && <p role="status">Opening the preview…</p>}
      {error && (
        <p className="notice error" role="alert">
          Could not open the preview: {error}
        </p>
      )}
      {info ? (
        <p>
          <a href="/preview/" target="_blank" rel="noopener">
            <strong>Open preview</strong>
          </a>{' '}
          <span className="small">
            {info.entries} entries, updated {fmt(info.uploadedAt)}.
          </span>
        </p>
      ) : (
        <p className="small">Not built yet.</p>
      )}
      <p className="small">
        To update it, run <code>npm run preview:showcase</code> in judgekit-app (needs gcloud application-default credentials and
        the app-showcase folder next to judgekit).
      </p>
    </div>
  );
}
