// Judge task page (/t/<token>), after design/judge-task-page.dc.html.
// Opening the link changes nothing except lastOpenedAt; every state change
// is a click. Only Auth and Firestore are loaded; judge functions are reached
// on this domain at /api/* (Hosting rewrites).

import { Fragment, useEffect, useRef, useState } from 'react';
import { signInWithCustomToken } from 'firebase/auth';
import { doc, onSnapshot, serverTimestamp, updateDoc, type DocumentData, type Firestore } from 'firebase/firestore';
import { useParams } from 'react-router';
import { auth, db } from './firebase';
import { ExtLink, safeHref } from '../admin/ExtLink';
import { COVERED, dataLine, type Planned } from '../admin/planned';
import { progress } from './progress';
import { playerFor, type Player } from './video';
import { AWARDS, CONFLICT_LIST, CRITERIA, INTRO, PRIVACY, RECOMMENDATIONS } from './rubric';
import './judge.css';

type OtherTask = { taskId: string; submissionId: string; appName: string; state: string; started: boolean; url: string | null };
type Opened = {
  taskId: string;
  state: 'open' | 'submitted';
  started: boolean;
  judgeName: string;
  deadline: string;
  contact: string;
  gate: { submissionId: string; appName: string; members: { name: string; affiliation: string | null }[]; country: string; icon: string | null };
  tasks: OtherTask[];
};
type Mode = 'loading' | 'error' | 'gate' | 'conflict' | 'returned' | 'review' | 'submitted';

async function api<T>(name: string, data: unknown): Promise<T> {
  // openTask is the sign-in itself: it never sends a token.
  const idToken = name === 'openTask' ? undefined : await auth.currentUser?.getIdToken();
  const r = await fetch(`/api/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(idToken ? { authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify({ data }),
  });
  const body = await r.json().catch(() => ({}));
  if (body.error) throw new Error(body.error.message || 'Something went wrong.');
  if (!r.ok) throw new Error('The server could not be reached. Check your connection (a VPN may help in mainland China).');
  return body.result as T;
}

const initials = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

/** The entry's icon, from our own copy (/icons/{id}); the app's initials if there is none or it fails to load. */
function AppIcon({ id, name, sha, large }: { id: string; name: string; sha?: string | null; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  const cls = `jk-icon${large ? ' jk-icon-lg' : ''}`;
  if (sha && !failed) return <img className={`${cls} jk-icon-img`} src={`/icons/${encodeURIComponent(id)}?v=${encodeURIComponent(sha)}`} alt="" onError={() => setFailed(true)} />;
  return (
    <div aria-hidden="true" className={cls}>
      {initials(name)}
    </div>
  );
}

export default function TaskPage() {
  const { token = '' } = useParams();
  const [mode, setMode] = useState<Mode>('loading');
  const [prev, setPrev] = useState<Mode>('gate');
  const [error, setError] = useState('');
  const [t, setT] = useState<Opened | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await api<Opened & { customToken: string }>('openTask', { token });
        await signInWithCustomToken(auth, r.customToken);
        if (!live) return;
        setT(r);
        setMode(r.state === 'submitted' ? 'submitted' : r.started ? 'review' : 'gate');
      } catch (err) {
        if (!live) return;
        setError((err as Error).message);
        setMode('error');
      }
    })();
    return () => {
      live = false;
    };
  }, [token]);

  if (mode === 'loading') return <Shell><p className="jk-center">Opening your task…</p></Shell>;
  if (mode === 'error' || !t)
    return (
      <Shell>
        <main className="jk-narrow">
          <section className="jk-card">
            <h1>This link could not be opened</h1>
            <p>{error}</p>
          </section>
        </main>
      </Shell>
    );

  const index = t.tasks.findIndex((x) => x.taskId === t.taskId);
  const openConflict = () => {
    setPrev(mode);
    setMode('conflict');
  };

  return (
    <Shell judge={t.judgeName}>
      <TaskBar index={index} count={t.tasks.length} deadline={t.deadline} canReport={mode === 'review'} onReport={openConflict} next={nextOpen(t.tasks, t.taskId)} />
      {mode === 'gate' && <Gate t={t} onStart={async () => { await api('startTask', { taskId: t.taskId }); setMode('review'); }} onConflict={openConflict} />}
      {mode === 'conflict' && (
        <Conflict
          appName={t.gate.appName}
          onCancel={() => setMode(prev)}
          onConfirm={async (note) => {
            await api('returnTask', { taskId: t.taskId, note });
            setMode('returned');
          }}
        />
      )}
      {mode === 'returned' && (
        <main className="jk-narrow jk-stack">
          <section className="jk-card" role="status">
            <h1>Task sent back</h1>
            <p>Thank you. The chairs will reassign {t.gate.appName}, and you will not see it again.</p>
          </section>
          <NextTask tasks={t.tasks} current={t.taskId} />
        </main>
      )}
      {(mode === 'review' || mode === 'submitted') && (
        <main className="jk-main">
          {mode === 'review' && <Steps />}
          {/* Submitted: what they sent comes first, the entry below for reference. */}
          {mode === 'submitted' && (
            <aside aria-labelledby="review-title" className="jk-aside">
              <NextTask tasks={t.tasks} current={t.taskId} />
              <Submitted taskId={t.taskId} />
            </aside>
          )}
          <Pack submissionId={t.gate.submissionId} />
          {mode === 'review' && (
            <aside aria-labelledby="review-title" className="jk-aside">
              <ReviewForm taskId={t.taskId} onSubmitted={() => setMode('submitted')} />
            </aside>
          )}
        </main>
      )}
    </Shell>
  );
}

function Steps() {
  return (
    <ol className="jk-steps" aria-label="How to review this entry">
      <li>
        <span className="jk-step">1</span> <span><strong>Try the app</strong> and watch the walkthrough video.</span>
      </li>
      <li>
        <span className="jk-step">2</span> <span><strong>Read</strong> how it works and what the team says.</span>
      </li>
      <li>
        <span className="jk-step">3</span> <span><strong>Score it</strong> below the entry, write comments for the team, and submit.</span>
      </li>
    </ol>
  );
}

/**
 * Chairs' preview of an entry's judge page (/admin/submissions/:id/judge-view):
 * the same entry and review form a judge sees, read through the chairs' own
 * sign-in. No task, no conflict step, and nothing is saved.
 */
export function JudgePreview({ submissionId, store, back }: { submissionId: string; store: Firestore; back: React.ReactNode }) {
  return (
    <Shell judge="Preview for chairs">
      <TaskBar index={0} count={0} canReport={false} onReport={() => {}} />
      <div className="jk-wrap jk-preview-note" role="note">
        <strong>Preview of {submissionId} as judges see it.</strong> The review form does not save or submit. {back}
      </div>
      <main className="jk-main">
        <Steps />
        <Pack submissionId={submissionId} store={store} />
        <aside aria-labelledby="review-title" className="jk-aside">
          <ReviewForm taskId="" onSubmitted={() => {}} preview />
        </aside>
      </main>
    </Shell>
  );
}

function Shell({ children, judge }: { children: React.ReactNode; judge?: string }) {
  return (
    <div className="jk">
      <header className="jk-header">
        <div className="jk-wrap jk-header-in">
          <div className="jk-brand">
            <span className="jk-kicker">CHI 2027 · Digital Experience Competition</span>
            <span className="jk-title">Judging</span>
          </div>
          {judge !== undefined && (
            <nav aria-label="Judge" className="jk-nav">
              <span className="jk-strong">{judge}</span>
            </nav>
          )}
        </div>
      </header>
      {children}
    </div>
  );
}

const SaveContext = { set: (_: string) => {} };
/** The review form reports its progress to the task bar, which stays in view while the judge scrolls. */
const ProgressContext = { set: (_: { done: number; total: number } | null) => {} };

function TaskBar({ index, count, deadline, canReport, onReport, next }: { index: number; count: number; deadline?: string; canReport: boolean; onReport: () => void; next?: OtherTask }) {
  const [label, setLabel] = useState('Draft saves automatically');
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  SaveContext.set = setLabel;
  ProgressContext.set = setProg;
  return (
    <div className="jk-taskbar">
      <div className="jk-wrap jk-taskbar-in">
        {count > 0 && <span className="jk-strong">Task {index + 1} of {count}</span>}
        {next && <a href={taskPath(next)}>Next task →</a>}
        {deadline && <span className="jk-muted">Reviews due {deadline}</span>}
        {prog && (
          <span>
            <span className="jk-strong">
              {prog.done} of {prog.total} answered
            </span>{' '}
            · <a href="#review-title">Jump to review ↓</a>
          </span>
        )}
        {canReport && (
          <span className="jk-taskbar-end">
            <span className="jk-muted" aria-live="polite">
              {label}
            </span>
            <button type="button" className="jk-linkbtn jk-quiet-danger" onClick={onReport}>
              Report a conflict
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

function Gate({ t, onStart, onConflict }: { t: Opened; onStart: () => Promise<void>; onConflict: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <main className="jk-narrow">
      <section aria-labelledby="gate-title" className="jk-card jk-stack">
        <span className="jk-eyebrow">Before you start</span>
        <h1 id="gate-title">Do you have a conflict of interest with this team?</h1>
        <div className="jk-entry">
          <AppIcon id={t.gate.submissionId} name={t.gate.appName} sha={t.gate.icon} />
          <div className="jk-entry-text">
            <span className="jk-strong">{t.gate.appName}</span>
            {t.gate.members.map((m, i) => (
              <span key={i}>
                {m.name}
                {m.affiliation ? ` — ${m.affiliation}` : ''}
              </span>
            ))}
            {t.gate.country && <span className="jk-muted">Based in {t.gate.country}</span>}
          </div>
        </div>
        <div>
          <p>You have a conflict if anyone on the team is:</p>
          <ul>
            {CONFLICT_LIST.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
        <div className="jk-actions">
          <button
            type="button"
            className="jk-btn jk-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onStart();
              } catch (e) {
                setErr((e as Error).message);
                setBusy(false);
              }
            }}
          >
            No conflict, start reviewing
          </button>
          <button type="button" className="jk-btn jk-danger-btn" onClick={onConflict} disabled={busy}>
            I have a conflict
          </button>
        </div>
        {err && <p className="jk-error" role="alert">{err}</p>}
        <p className="jk-muted">If you realise later that you have a conflict, use “Report a conflict” at the top of the review.</p>
      </section>
    </main>
  );
}

function Conflict({ appName, onCancel, onConfirm }: { appName: string; onCancel: () => void; onConfirm: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <main className="jk-narrow">
      <section role="dialog" aria-labelledby="conflict-title" className="jk-card jk-stack jk-card-danger">
        <h1 id="conflict-title">Report a conflict with this team?</h1>
        <p>The chairs will reassign {appName} to another judge, and you will not be able to open this task again. If you have started a draft, it will be discarded.</p>
        <div className="jk-field">
          <label htmlFor="conflict-note">Note for the chairs (optional; no explanation needed)</label>
          <textarea id="conflict-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="jk-actions">
          <button
            type="button"
            className="jk-btn jk-danger-fill"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(note);
              } catch (e) {
                setErr((e as Error).message);
                setBusy(false);
              }
            }}
          >
            Report conflict and send back
          </button>
          <button type="button" className="jk-btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
        {err && <p className="jk-error" role="alert">{err}</p>}
      </section>
    </main>
  );
}

const KEPT: Record<string, string> = { device: 'This device', team_server: "The team's server", third_party: 'A third-party service', unclear: 'Not clear from the code' };
const DECLARED: Record<string, string> = { yes: 'Yes', no: 'Not declared', unclear: 'Unclear' };

function videoNote(url: unknown): string {
  const h = (() => {
    try {
      return new URL(String(url)).hostname;
    } catch {
      return '';
    }
  })();
  if (/youtu\.?be/.test(h)) return 'Video hosted on YouTube, up to 5 minutes. In mainland China this link may need a VPN.';
  if (/drive\.google|docs\.google/.test(h)) return 'Video hosted on Google Drive, up to 5 minutes. In mainland China this link may need a VPN.';
  return 'Walkthrough video, up to 5 minutes.';
}

function VideoPlayer({ player, appName }: { player: Exclude<Player, { kind: 'link' }>; appName: string }) {
  const label = `Walkthrough video${appName ? ` for ${appName}` : ''}`;
  if (player.kind === 'file')
    return (
      <div className={`jk-video${player.portrait ? ' jk-video-portrait' : ''}`}>
        <video controls preload="metadata" playsInline poster={player.poster} aria-label={label}>
          <source src={player.src} type="video/mp4" />
          Your browser cannot play this video.
        </video>
      </div>
    );
  return (
    <div className="jk-video jk-video-embed">
      <iframe
        src={player.src}
        title={label}
        loading="lazy"
        // The site sends no referrer by default; YouTube refuses to play embeds without one.
        referrerPolicy="strict-origin-when-cross-origin"
        allow="encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
      />
    </div>
  );
}

/** The entry as judges see it. `store` is the judges' Firestore, or the chairs' one for the admin preview. */
function Pack({ submissionId, store = db }: { submissionId: string; store?: Firestore }) {
  const [p, setP] = useState<DocumentData | null | undefined>(undefined);
  useEffect(() => onSnapshot(doc(store, 'packs', submissionId), (d) => setP(d.exists() ? d.data() : null), () => setP(null)), [submissionId, store]);
  if (p === undefined) return <section className="jk-pack">Loading the entry…</section>;
  if (p === null) return <section className="jk-pack">The entry could not be loaded. Reload the page, or contact the chairs.</section>;
  const a = p.audit;
  const worth: { summary: string; kind: string; url: string | null; file: string; line: number | null }[] = a?.worth_checking ?? [];
  const dataWorth = worth.filter((w) => w.kind === 'declaration_mismatch');
  const codeWorth = worth.filter((w) => w.kind !== 'declaration_mismatch');
  const player = playerFor(submissionId, p.video_url, p.video_copy);
  const audience = String(p.audience ?? '')
    .split(/;|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    <section aria-labelledby="pack-title" className="jk-pack">
      <div className="jk-card">
        <div className="jk-entry">
          <AppIcon id={submissionId} name={p.app_name ?? ''} sha={p.icon_copy?.sha} large />
          <div className="jk-entry-text">
            <span className="jk-muted">{submissionId}</span>
            <h1 id="pack-title">{p.app_name}</h1>
            {p.tagline && <p className="jk-tagline">{p.tagline}</p>}
          </div>
        </div>
        {p.one_liner && <p>{p.one_liner}</p>}
        <h2 className="jk-stephead">
          <span className="jk-step">1</span> Try it
        </h2>
        <div className="jk-actions">
          {safeHref(p.app_url) && (
            <ExtLink href={p.app_url} className="jk-btn jk-primary">
              Open the live app ↗
            </ExtLink>
          )}
          {player.kind === 'link' && safeHref(p.video_url) && (
            <ExtLink href={p.video_url} className="jk-btn">
              Watch walkthrough video ▶
            </ExtLink>
          )}
        </div>
        {player.kind !== 'link' && <VideoPlayer player={player} appName={String(p.app_name ?? '')} />}
        {safeHref(p.video_url) && player.kind === 'link' && <p className="jk-muted">{videoNote(p.video_url)}</p>}
        {safeHref(p.video_url) && (player.kind === 'youtube' || player.kind === 'vimeo') && (
          <p className="jk-muted">
            Walkthrough video, up to 5 minutes. If it does not play here,{' '}
            <ExtLink href={p.video_url}>open it on {player.kind === 'youtube' ? 'YouTube' : 'Vimeo'} ↗</ExtLink>
            {player.kind === 'youtube' && ' (in mainland China this may need a VPN)'}.
          </p>
        )}
      </div>

      <div className="jk-card">
        <h2 className="jk-stephead">
          <span className="jk-step">2</span> From the team
        </h2>
        {audience.length > 0 && (
          <>
            <h3>Who it is for</h3>
            <div className="jk-chips">
              {audience.map((s) => (
                <span key={s} className="jk-chip">
                  {s}
                </span>
              ))}
            </div>
          </>
        )}
        {p.description && (
          <>
            <h3>Full description</h3>
            <p className="jk-pre">{p.description}</p>
          </>
        )}
        <div className="jk-fields">
          <div>
            <h3>AI components</h3>
            <p className="jk-pre">{p.ai_components || '—'}</p>
          </div>
          <div>
            <h3>Accessibility features</h3>
            <p className="jk-pre">{p.accessibility || '—'}</p>
          </div>
          <div>
            <h3>Team</h3>
            <p>
              {(p.members ?? []).map((m: { name: string; affiliation: string | null }, i: number) => (
                <span key={i} className="jk-member">
                  {m.name}
                  {m.affiliation ? ` — ${m.affiliation}` : ''}
                </span>
              ))}
              {p.country && <span className="jk-muted">Based in {p.country}</span>}
            </p>
          </div>
        </div>
        {p.notes && (
          <>
            <h3>Anything else the judges should know</h3>
            <p className="jk-pre">{p.notes}</p>
          </>
        )}
      </div>

      <div className="jk-card">
        <div className="jk-sechead">
          <h2 className="jk-stephead">
            How the app works
          </h2>
          <span className="jk-muted">Automated summary of the code at the deadline</span>
        </div>
        {a ? (
          <>
            <p>{a.how_it_works}</p>
            <div className="jk-chips">
              {(a.stack ?? []).map((s: string) => (
                <span key={s} className="jk-chip">
                  {s}
                </span>
              ))}
            </div>
            {(a.working?.length > 0 || a.mocked?.length > 0) && (
              <>
                {a.working?.length > 0 && (
                  <>
                    <h3>Working in this prototype</h3>
                    <ul>
                      {a.working.map((w: string, i: number) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </>
                )}
                {a.mocked?.length > 0 && (
                  <>
                    <h3>Simulated for now</h3>
                    <ul>
                      {a.mocked.map((m: string, i: number) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
            {codeWorth.length ? (
              <div className="jk-callout jk-warn">
                <strong>Worth checking in the code:</strong>
                <ul>
                  {codeWorth.map((w, i) => (
                    <li key={i}>
                      {w.summary}{' '}
                      {safeHref(w.url) && (
                        <ExtLink href={w.url}>
                          {w.file}
                          {w.line ? `:${w.line}` : ''}
                        </ExtLink>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="jk-callout jk-ok">
                <p>
                  <strong>Worth checking in the code:</strong> nothing flagged. You do not need to look at the code for this submission.
                </p>
              </div>
            )}
          </>
        ) : (
          <p className="jk-muted">The automated summary is not available for this entry.</p>
        )}
      </div>

      <div className="jk-card" aria-labelledby="data-title">
        <div className="jk-sechead">
          <h2 id="data-title" className="jk-stephead">
            Personal data: what it stores and shares
          </h2>
          <span className="jk-muted">Team's declaration compared with the automated audit</span>
        </div>
        <div className="jk-quote">
          <span className="jk-eyebrow">The team says</span>
          <p className="jk-pre">{p.personal_data || '—'}</p>
        </div>
        {a?.personal_data?.length ? (
          <div className="jk-tablewrap">
            <table>
              <caption>What the audit found in the code</caption>
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Where it is kept</th>
                  <th scope="col">Sent to or shared with</th>
                  <th scope="col">Declared?</th>
                </tr>
              </thead>
              <tbody>
                {a.personal_data.map((r: { data: string; kept_where: string; kept_detail?: string | null; sent_to: string[]; declared: string }, i: number) => (
                  <tr key={i}>
                    <td>{r.data}</td>
                    <td>
                      {KEPT[r.kept_where] ?? r.kept_where}
                      {r.kept_detail ? ` (${r.kept_detail})` : ''}
                    </td>
                    <td>{r.sent_to.length ? r.sent_to.join(', ') : 'Not sent'}</td>
                    <td>{DECLARED[r.declared] ?? r.declared}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="jk-muted">{a ? 'The audit found no personal data in the code.' : 'The audit has not run for this entry.'}</p>
        )}
        {a?.planned?.length > 0 && (
          <>
            <h3>Planned beyond the prototype</h3>
            <p className="jk-muted">What the team says will change after the prototype. None of this is in the code yet.</p>
            <ul>
              {a.planned.map((x: Planned, i: number) => (
                <li key={i}>
                  <strong>{x.change}</strong> {dataLine(x)} {x.data_added.length > 0 && COVERED[x.covered_by_statement]}
                </li>
              ))}
            </ul>
          </>
        )}
        {p.live && (
          <p>
            <strong>Requests to other sites</strong> while the audit used the live app: {p.live.thirdParty?.length ? p.live.thirdParty.join(', ') : 'none recorded'}.
            {p.live.trackers?.length ? ` Analytics or tracking: ${p.live.trackers.join(', ')}.` : ''}
          </p>
        )}
        {dataWorth.map((w, i) => (
          <div key={i} className="jk-callout jk-warn">
            <p>
              <strong>Worth checking:</strong> {w.summary} Note what you find in the personal data check. A mismatch at this stage is usually fixable.
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

type Draft = {
  scores: Record<string, number | null>;
  recommendation: string | null;
  privacy: { match: string | null; clear: string | null; fixable: string | null; notes: string };
  toTeam: string;
  toChairs: string;
  awards: string[];
  concern: { has: boolean; details: string };
};
const EMPTY: Draft = { scores: {}, recommendation: null, privacy: { match: null, clear: null, fixable: null, notes: '' }, toTeam: '', toChairs: '', awards: [], concern: { has: false, details: '' } };

/** `preview` (admin preview): starts empty, never reads or saves a review, cannot submit. */
function ReviewForm({ taskId, onSubmitted, preview = false }: { taskId: string; onSubmitted: () => void; preview?: boolean }) {
  const [d, setD] = useState<Draft | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<Draft | null>(null);

  useEffect(() => () => ProgressContext.set(null), []);
  useEffect(() => {
    if (!preview) return;
    latest.current = EMPTY;
    setD(EMPTY);
  }, [preview]);
  useEffect(
    () =>
      preview
        ? undefined
        : onSnapshot(doc(db, 'reviews', taskId), (s) => {
        if (latest.current) return; // keep local edits; the server copy only seeds the form
        const r = s.data() ?? {};
        const seeded: Draft = {
          scores: r.scores ?? {},
          recommendation: r.recommendation ?? null,
          privacy: { ...EMPTY.privacy, ...(r.privacy ?? {}) },
          toTeam: r.toTeam ?? '',
          toChairs: r.toChairs ?? '',
          awards: r.awards ?? [],
          concern: { ...EMPTY.concern, ...(r.concern ?? {}) },
        };
        latest.current = seeded;
        setD(seeded);
      }),
    [taskId, preview],
  );

  async function save(next: Draft) {
    if (preview) return SaveContext.set('Preview: nothing is saved');
    SaveContext.set('Saving…');
    try {
      await updateDoc(doc(db, 'reviews', taskId), { ...next, updatedAt: serverTimestamp() });
      SaveContext.set('Draft saved just now');
    } catch {
      SaveContext.set('Not saved: check your connection');
    }
  }
  function change(patch: Partial<Draft>) {
    const next = { ...latest.current!, ...patch };
    latest.current = next;
    setD(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(next), 700);
  }

  useEffect(() => {
    if (!d) return;
    const p = progress(d);
    ProgressContext.set({ done: p.done, total: p.total });
  }, [d]);

  if (!d) return <div className="jk-card">Loading your draft…</div>;

  const prog = progress(d);
  const missingIds = new Set(prog.missing.map((m) => m.id));
  const mark = (id: string) => (tried && missingIds.has(id) ? ' jk-missing' : '');
  const choice = (id: string, legend: string, options: readonly (readonly [string, string])[], value: string | null, pick: (v: string) => void) => (
    <fieldset key={legend} id={id} className={`jk-fieldset${mark(id)}`}>
      <legend>{legend}</legend>
      <div className="jk-choices">
        {options.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={value === v} className="jk-choice" onClick={() => pick(v)}>
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );

  return (
    <form className="jk-form jk-stack" onSubmit={(e) => e.preventDefault()}>
      <div className="jk-form-head">
        <span className="jk-eyebrow">Fill in</span>
        <h2 id="review-title" className="jk-stephead">
          <span className="jk-step">3</span> Your review
        </h2>
      </div>
      <div className="jk-form-intro">
        <p>
          <a href="#pack-title">↑ Back to the top of the entry</a>
        </p>
        <p className="jk-muted">
          {INTRO} Open “What 1, 3 and 5 look like” under each criterion for examples.
        </p>
      </div>
      {CRITERIA.map((c) => (
        <fieldset key={c.key} id={`q-${c.key}`} className={`jk-fieldset${mark(`q-${c.key}`)}`}>
          <legend>{c.label}</legend>
          <p className="jk-muted">{c.desc}</p>
          <div className="jk-choices">
            {[1, 2, 3, 4, 5].map((v) => (
              <button key={v} type="button" aria-pressed={d.scores[c.key] === v} aria-label={`${c.label}: ${v} out of 5`} className="jk-choice jk-score" onClick={() => change({ scores: { ...d.scores, [c.key]: v } })}>
                {v}
              </button>
            ))}
          </div>
          <details>
            <summary>What 1, 3 and 5 look like</summary>
            <dl className="jk-anchors">
              <dt>1</dt>
              <dd>{c.a1}</dd>
              <dt>3</dt>
              <dd>{c.a3}</dd>
              <dt>5</dt>
              <dd>{c.a5}</dd>
            </dl>
          </details>
        </fieldset>
      ))}
      {choice('q-recommendation', 'Overall recommendation', RECOMMENDATIONS, d.recommendation, (v) => change({ recommendation: v }))}

      <div className="jk-subcard">
        <h3>Personal data check</h3>
        <p className="jk-muted">Not scored. A prototype does not need to meet CHI's data protection requirements yet; tell us whether it could plausibly be adjusted to.</p>
        {PRIVACY.map((g) => choice(`q-privacy-${g.key}`, g.label, g.options, d.privacy[g.key], (v) => change({ privacy: { ...d.privacy, [g.key]: v } })))}
        <div className="jk-field">
          <label htmlFor="privacy-notes">Privacy notes for the chairs (optional)</label>
          <textarea id="privacy-notes" rows={3} value={d.privacy.notes} onChange={(e) => change({ privacy: { ...d.privacy, notes: e.target.value } })} />
        </div>
      </div>

      <div className={`jk-field${mark('to-team')}`}>
        <label htmlFor="to-team">Comments for the team</label>
        <span className="jk-muted">Shared with the team with the decision. Be specific and constructive.</span>
        <textarea id="to-team" rows={5} value={d.toTeam} onChange={(e) => change({ toTeam: e.target.value })} />
      </div>
      <div className="jk-field">
        <label htmlFor="to-chairs">Confidential comments for the chairs</label>
        <span className="jk-muted">Never shown to the team.</span>
        <textarea id="to-chairs" rows={3} value={d.toChairs} onChange={(e) => change({ toChairs: e.target.value })} />
      </div>
      <fieldset className="jk-fieldset">
        <legend>Nominate for an award (optional)</legend>
        {AWARDS.map(([k, label]) => (
          <label key={k} className="jk-check">
            <input type="checkbox" checked={d.awards.includes(k)} onChange={(e) => change({ awards: e.target.checked ? [...d.awards, k] : d.awards.filter((x) => x !== k) })} />
            {label}
          </label>
        ))}
      </fieldset>
      <div>
        <label className="jk-check">
          <input type="checkbox" checked={d.concern.has} onChange={(e) => change({ concern: { ...d.concern, has: e.target.checked } })} />I have a concern about open source or security
        </label>
        {d.concern.has && (
          <div className={`jk-field${mark('concern-details')}`}>
            <label htmlFor="concern-details">What is the concern?</label>
            <textarea id="concern-details" rows={3} value={d.concern.details} onChange={(e) => change({ concern: { ...d.concern, details: e.target.value } })} />
          </div>
        )}
      </div>
      {err && (
        <p className="jk-error" role="alert">
          {err}
        </p>
      )}
      <div className="jk-submit">
        <p className="jk-progress" aria-live="polite">
          <strong>
            {prog.done} of {prog.total} answered
          </strong>
          {prog.missing.length === 0 && ': ready to submit.'}
        </p>
        {prog.missing.length > 0 && (
          <div className={tried ? 'jk-callout jk-warn' : ''}>
            <p className="jk-muted">{tried ? 'Answer these before you submit:' : 'Still to answer:'}</p>
            <ul className="jk-todo">
              {prog.missing.map((m) => (
                <li key={m.id}>
                  <a
                    href={`#${m.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      const el = document.getElementById(m.id);
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      (el?.matches('textarea') ? el : el?.querySelector<HTMLElement>('button, textarea'))?.focus({ preventScroll: true });
                    }}
                  >
                    {m.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
        <button
          type="button"
          className="jk-btn jk-primary"
          disabled={busy || preview}
          title={preview ? 'Preview: judges submit here' : undefined}
          onClick={async () => {
            if (prog.missing.length) {
              setTried(true);
              return;
            }
            setBusy(true);
            setErr('');
            try {
              if (timer.current) {
                clearTimeout(timer.current);
                await save(latest.current!);
              }
              await api('submitReview', { taskId });
              onSubmitted();
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Submitting…' : 'Submit review'}
        </button>
      </div>
      <p className="jk-muted">
        {preview ? 'Preview for chairs: answers are not saved and the review cannot be submitted.' : 'Your answers save automatically as a draft. Nothing is shared with the chairs until you submit.'}
      </p>
    </form>
  );
}



/** A submitted review, read-only, so a judge returning to the link can see what they sent. */
function Submitted({ taskId }: { taskId: string }) {
  const [r, setR] = useState<DocumentData | null>(null);
  useEffect(() => onSnapshot(doc(db, 'reviews', taskId), (d) => setR(d.data() ?? null), () => setR(null)), [taskId]);
  const at = r?.submittedAt?.toDate?.() as Date | undefined;
  const label = (opts: readonly (readonly [string, string])[], v: unknown) => opts.find(([k]) => k === v)?.[1] ?? '—';
  return (
    <section className="jk-done" role="status" aria-labelledby="review-title">
      <div className="jk-done-head">
        <h2 id="review-title">✓ Review submitted</h2>
        {at && <span>{at.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>}
      </div>
      <div className="jk-done-body">
        <p>Thank you. To change anything, reply to the email your link came in.</p>
        {r && (
          <>
            <h3>Your scores</h3>
            <dl className="jk-done-list">
              {CRITERIA.map((c) => (
                <Fragment key={c.key}>
                  <dt>{c.label}</dt>
                  <dd>{r.scores?.[c.key] ?? '—'} / 5</dd>
                </Fragment>
              ))}
              <dt>Overall recommendation</dt>
              <dd>{label(RECOMMENDATIONS, r.recommendation)}</dd>
            </dl>
            <h3>Personal data check</h3>
            <dl className="jk-done-list">
              {PRIVACY.map((g) => (
                <Fragment key={g.key}>
                  <dt>{g.label}</dt>
                  <dd>{label(g.options, r.privacy?.[g.key])}</dd>
                </Fragment>
              ))}
            </dl>
            {r.privacy?.notes && <p className="jk-pre">{r.privacy.notes}</p>}
            <h3>Comments for the team</h3>
            <p className="jk-pre">{r.toTeam || '—'}</p>
            {r.toChairs && (
              <>
                <h3>Confidential comments for the chairs</h3>
                <p className="jk-pre">{r.toChairs}</p>
              </>
            )}
            {(r.awards ?? []).length > 0 && (
              <p>
                <strong>Nominated for:</strong> {(r.awards as string[]).map((a) => label(AWARDS, a)).join(', ')}
              </p>
            )}
            {r.concern?.has && (
              <p>
                <strong>Open source or security concern:</strong> {r.concern.details}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** The next open task after this one, in task order, wrapping round. */
function nextOpen(tasks: OtherTask[], current: string): OtherTask | undefined {
  const i = tasks.findIndex((x) => x.taskId === current);
  const order = [...tasks.slice(i + 1), ...tasks.slice(0, Math.max(i, 0))];
  return order.find((x) => x.taskId !== current && x.state === 'open' && x.url);
}
const taskPath = (x: OtherTask) => new URL(x.url!).pathname;

function NextTask({ tasks, current }: { tasks: OtherTask[]; current: string }) {
  const next = nextOpen(tasks, current);
  const left = tasks.filter((x) => x.taskId !== current && x.state === 'open').length;
  return next ? (
    <p className="jk-next jk-card">
      <a className="jk-btn jk-primary" href={taskPath(next)}>
        Next task: {next.submissionId}
        {next.appName ? ` ${next.appName}` : ''} →
      </a>
      <span className="jk-muted">
        {left} task{left === 1 ? '' : 's'} still to do
      </span>
    </p>
  ) : (
    <p className="jk-next jk-card">You have no other open tasks.</p>
  );
}
