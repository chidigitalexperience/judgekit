import { Fragment, useEffect, useState } from 'react';
import { addDoc, collection, collectionGroup, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc, updateDoc, type DocumentData } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { answerWindow, createResultLinks, previewResult, recheckEntry, reviewChange } from './callables';
import { Copy } from './Copy';
import { DEFAULT_SETTINGS } from './emails';
import { ExtLink } from './ExtLink';
import { DEFAULT_CONSENT, DELIVERY_LABEL, FIELD_LABEL, RUN_LABEL, checklistSuggestions, compareRecheck, resultEmail, sourceLabel, type Recheck, type RunKind } from './results';
import { useCollection, useDoc, type Row } from './useCollection';
import { AppIcon } from '../AppIcon';
import { TeamPage, type TeamView } from '../results/TeamPage';
import { PRIVACY, RECOMMENDATIONS } from '../judge/rubric';

const errText = (e: unknown) => (e as { message?: string })?.message?.replace(/^.*?: /, '') ?? String(e);
const fmt = (v: unknown) => {
  const d = (v as { toDate?: () => Date })?.toDate?.() ?? (typeof v === 'string' ? new Date(v) : null);
  return d ? d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
};

type Sub = Row;
/** A subcollection row from a collection group query, with its entry ID. */
type GroupRow = DocumentData & { id: string; entry: string };

function useGroup(name: string): GroupRow[] | null {
  const [rows, setRows] = useState<GroupRow[] | null>(null);
  useEffect(
    () =>
      onSnapshot(collectionGroup(db, name), (s) =>
        setRows(s.docs.filter((d) => d.ref.parent.parent?.parent.id === 'results').map((d) => ({ id: d.id, entry: d.ref.parent.parent!.id, ...d.data() }))),
      ),
    [name],
  );
  return rows;
}

/**
 * Team result pages: one link per decided entry, with the decision, the
 * judges' scores and comments and, for accepted apps, the checklist, the
 * showcase details and the freeze. Teams' public changes wait here for a
 * chair; internal answers (contacts, privacy, consent) save directly.
 */
export default function ResultsPage() {
  const subs = useCollection('submissions');
  const results = useCollection('results');
  const links = useCollection('resultLinks');
  const reviews = useCollection('reviews');
  const judges = useCollection('judges');
  const changes = useGroup('changes');
  const items = useGroup('items');
  const requests = useGroup('requests');
  const cfg = useDoc('config/results');
  const judging = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  if (!subs || !results || !links || !reviews || !judges || !changes || !items || !requests || cfg === undefined || judging === undefined) return <p>Loading…</p>;

  const decided = subs.filter((s) => (s.outcome === 'accept' || s.outcome === 'decline') && !s.withdrawn);
  const resultOf = new Map(results.map((r) => [r.id, r]));
  const linkOf = new Map(links.map((l) => [l.id, l]));
  const missing = decided.filter((s) => !resultOf.get(s.id)?.tokenHash).length;
  const released = cfg?.released === true;
  const pendingChanges = changes.filter((c) => c.status === 'pending');
  const doneItems = items.filter((i) => i.status === 'done');
  const pendingRequests = requests.filter((r) => r.status === 'pending');
  const settings = { ...DEFAULT_SETTINGS, ...(judging ?? {}), due: cfg?.due ?? '26 March 2027' };

  async function run(label: string, fn: () => Promise<unknown>) {
    setMsg(null);
    try {
      await fn();
      setMsg({ text: label });
    } catch (e) {
      setMsg({ text: errText(e), error: true });
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Team results</h1>
      </div>
      <p className="muted">
        Each team gets one link, with no sign-in: the decision, the judges' scores and comments, and for accepted apps the checklist, the showcase details and how the app goes live. A page shows nothing until the release switch is on <em>and</em> the entry is published.
      </p>
      {msg && (
        <p role="status" className={msg.error ? 'notice error' : 'notice'}>
          {msg.text}
        </p>
      )}

      <Settings cfg={cfg} released={released} />

      <div className="toolbar">
        <span>
          {decided.length} decided entries · {missing ? `${missing} without a link` : 'all have links'}
        </span>
        <span className="copy-row">
          {missing > 0 && (
            <button className="primary" onClick={() => run('Links created.', () => createResultLinks({}))}>
              Create {missing} link{missing === 1 ? '' : 's'}
            </button>
          )}
        </span>
      </div>

      {(pendingChanges.length > 0 || doneItems.length > 0 || pendingRequests.length > 0) && (
        <section className="to-send">
          <h2>Waiting for you</h2>
          <p className="small">
            {pendingChanges.length} change{pendingChanges.length === 1 ? '' : 's'} to check · {doneItems.length} checklist item{doneItems.length === 1 ? '' : 's'} marked done · {pendingRequests.length} update-window request{pendingRequests.length === 1 ? '' : 's'}
          </p>
          {decided
            .filter((s) => [pendingChanges, doneItems, pendingRequests].some((xs) => xs.some((x) => x.entry === s.id)))
            .map((s) => (
              <button key={s.id} className="link" onClick={() => setOpen(s.id)}>
                {s.id} {String(s.app_name ?? '')}
              </button>
            ))}
        </section>
      )}

      <table className="grid">
        <thead>
          <tr>
            <th scope="col">Entry</th>
            <th scope="col">Decision</th>
            <th scope="col">Page</th>
            <th scope="col">Last opened</th>
            <th scope="col">Waiting</th>
          </tr>
        </thead>
        <tbody>
          {decided.map((s) => {
            const r = resultOf.get(s.id);
            const waiting = pendingChanges.filter((c) => c.entry === s.id).length + doneItems.filter((i) => i.entry === s.id).length + pendingRequests.filter((x) => x.entry === s.id).length;
            const isOpen = open === s.id;
            return (
              <Fragment key={s.id}>
                <tr>
                  <td>
                    <button className="row-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
                      <AppIcon id={s.id} name={String(s.app_name ?? '')} sha={s.icon_copy?.sha} size="sm" />
                      {s.id} {String(s.app_name ?? '')}
                    </button>
                  </td>
                  <td>{s.outcome === 'accept' ? 'Accepted' : 'Declined'}</td>
                  <td>{!r?.tokenHash ? <span className="muted">No link yet</span> : r.published ? (released ? 'Published' : 'Published (not released)') : 'Not published'}</td>
                  <td>{r?.lastOpenedAt ? fmt(r.lastOpenedAt) : '—'}</td>
                  <td>{waiting || ''}</td>
                </tr>
                {isOpen && (
                  <tr>
                    <td colSpan={5}>
                      <Entry
                        sub={s}
                        result={r}
                        link={linkOf.get(s.id)}
                        changes={changes.filter((c) => c.entry === s.id)}
                        items={items.filter((i) => i.entry === s.id)}
                        requests={requests.filter((x) => x.entry === s.id)}
                        reviews={reviews.filter((x) => x.submissionId === s.id && x.status === 'submitted')}
                        judgeName={(id: string) => String(judges.find((j) => j.id === id)?.name ?? id)}
                        settings={settings}
                        run={run}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ cfg, released }: { cfg: DocumentData | null; released: boolean }) {
  const [show, setShow] = useState(!cfg);
  const [v, setV] = useState({
    contact: cfg?.contact ?? 'app@chi2027.acm.org',
    due: cfg?.due ?? '26 March 2027',
    previewFrom: cfg?.previewFrom ?? 'April 2027',
    publicBy: cfg?.publicBy ?? '10 May 2027',
    freezeStartsAt: cfg?.freezeStartsAt ?? '',
    freezeEndsAt: cfg?.freezeEndsAt ?? '',
    consentText: cfg?.consentText ?? DEFAULT_CONSENT,
    questions: ((cfg?.privacyQuestions ?? []) as { text: string }[]).map((q) => q.text).join('\n'),
  });
  const [msg, setMsg] = useState('');
  async function save() {
    const consentChanged = v.consentText !== (cfg?.consentText ?? '');
    const iso = (s: string) => (s.trim() ? new Date(s).toISOString() : null);
    await setDoc(
      doc(db, 'config/results'),
      {
        contact: v.contact.trim(),
        due: v.due.trim(),
        previewFrom: v.previewFrom.trim(),
        publicBy: v.publicBy.trim(),
        freezeStartsAt: iso(v.freezeStartsAt),
        freezeEndsAt: iso(v.freezeEndsAt),
        consentText: v.consentText,
        // Teams who agreed to older text are asked to agree again.
        consentVersion: consentChanged ? (Number(cfg?.consentVersion) || 0) + 1 : (Number(cfg?.consentVersion) || 1),
        // Question IDs follow their position: rewording keeps answers, reordering does not.
        privacyQuestions: v.questions.split('\n').map((t) => t.trim()).filter(Boolean).map((text, i) => ({ id: `q${i + 1}`, text })),
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email ?? null,
      },
      { merge: true },
    );
    setMsg(consentChanged && cfg?.consentText ? 'Saved. The consent text changed: teams who agreed must agree again.' : 'Saved.');
  }
  return (
    <section className="close-judging">
      <div className="page-head">
        <strong>{released ? 'Results are released: published pages are visible to teams.' : 'Results are not released: no team can see its page.'}</strong>
        <span className="copy-row">
          <button
            className={released ? '' : 'primary'}
            onClick={() => {
              if (released ? confirm('Hide every team page again?') : confirm('Release results? Every published page becomes visible to its team.'))
                void setDoc(doc(db, 'config/results'), { released: !released, releasedAt: serverTimestamp(), releasedBy: auth.currentUser?.email ?? null }, { merge: true });
            }}
          >
            {released ? 'Hide all pages' : 'Release results'}
          </button>
          <button className="link" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? 'Hide settings' : 'Settings'}
          </button>
        </span>
      </div>
      {show && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="form-grid">
            {(
              [
                ['contact', 'Contact email'],
                ['due', 'Everything due by'],
                ['previewFrom', 'Unlisted preview'],
                ['publicBy', 'Public by'],
              ] as const
            ).map(([k, label]) => (
              <label key={k}>
                {label}
                <input value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
              </label>
            ))}
            <label>
              Freeze starts (UTC)
              <input type="datetime-local" value={v.freezeStartsAt ? v.freezeStartsAt.slice(0, 16) : ''} onChange={(e) => setV({ ...v, freezeStartsAt: e.target.value ? `${e.target.value}Z` : '' })} />
            </label>
            <label>
              Freeze ends (UTC)
              <input type="datetime-local" value={v.freezeEndsAt ? v.freezeEndsAt.slice(0, 16) : ''} onChange={(e) => setV({ ...v, freezeEndsAt: e.target.value ? `${e.target.value}Z` : '' })} />
            </label>
          </div>
          <p className="small">The freeze dates here are what teams read. The freeze itself starts on the Showcase page.</p>
          <label>
            Consent text (version {Number(cfg?.consentVersion) || 1}; changing it asks every team to agree again)
            <textarea rows={8} value={v.consentText} onChange={(e) => setV({ ...v, consentText: e.target.value })} />
          </label>
          <label>
            Privacy questions, one per line (from CHI's data protection requirements)
            <textarea rows={5} value={v.questions} onChange={(e) => setV({ ...v, questions: e.target.value })} />
          </label>
          <p className="copy-row">
            <button className="primary">Save settings</button> {msg && <span role="status">{msg}</span>}
          </p>
        </form>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- one entry

type EntryProps = {
  sub: Sub;
  result: Row | undefined;
  link: Row | undefined;
  changes: GroupRow[];
  items: GroupRow[];
  requests: GroupRow[];
  reviews: Row[];
  judgeName: (id: string) => string;
  settings: { siteUrl: string; fromAddress: string; signature: string; due: string };
  run: (label: string, fn: () => Promise<unknown>) => Promise<void>;
};

function Entry({ sub, result, link, changes, items, requests, reviews, judgeName, settings, run }: EntryProps) {
  const [preview, setPreview] = useState<TeamView | null>(null);
  const [audit, setAudit] = useState<DocumentData | null | undefined>(undefined);
  useEffect(() => onSnapshot(doc(db, `audits/${sub.id}`), (d) => setAudit(d.exists() ? d.data() : null)), [sub.id]);
  const accepted = sub.outcome === 'accept';
  const email = link ? resultEmail(accepted ? 'accept' : 'decline', String(sub.lead_name ?? ''), String(sub.app_name ?? ''), String(link.url), settings) : null;

  return (
    <div className="manage">
      {!result?.tokenHash ? (
        <p className="muted">No link yet: use “Create links” above.</p>
      ) : (
        <>
          <div className="copy-row">
            <label className="check">
              <input type="checkbox" checked={result.published === true} onChange={(e) => void updateDoc(doc(db, `results/${sub.id}`), { published: e.target.checked })} /> Published
            </label>
            {link && <Copy text={String(link.url)} label="Copy link" />}
            <button
              onClick={() =>
                run('', async () => {
                  setPreview(((await previewResult({ id: sub.id })).data as unknown) as TeamView);
                })
              }
            >
              Preview the team's page
            </button>
            <Link to={`/admin/submissions/${sub.id}`}>Submission</Link>
          </div>
          {email && (
            <details>
              <summary>Notification email to {String(sub.lead_name ?? 'the lead')}</summary>
              <div className="copy-row">
                <Copy text={String(sub.lead_email ?? '')} label="Copy address" /> <Copy text={email.subject} label="Copy subject" /> <Copy text={email.body} label="Copy body" />
                <span className="small">Send from {settings.fromAddress}</span>
              </div>
              <p className="small">
                <strong>Subject:</strong> {email.subject}
              </p>
              <pre className="email-preview">{email.body}</pre>
            </details>
          )}
        </>
      )}

      {accepted && result?.tokenHash && (
        <>
          <Changes sub={sub} changes={changes} run={run} />
          <RecheckPanel sub={sub} audit={audit} recheck={result.recheck as Recheck | undefined} run={run} />
          <div className="results-checklist">
            <Checklist sub={sub} audit={audit} items={items} recheck={result.recheck as Recheck | undefined} />
            <JudgesNotes reviews={reviews} judgeName={judgeName} />
          </div>
          <Requests sub={sub} requests={requests} run={run} />
          <Answers result={result} />
        </>
      )}

      {preview && (
        <section className="review-card">
          <div className="page-head">
            <strong>Preview: what the team sees (read-only)</strong>
            <button onClick={() => setPreview(null)}>Close preview</button>
          </div>
          <div className="jk">
            <TeamPage view={preview} />
          </div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- changes

function Value({ id, field, value }: { id: string; field: string; value: unknown }) {
  if (value === null || value === undefined || value === '') return <span className="muted">(empty)</span>;
  if (field === 'delivery') return <>{DELIVERY_LABEL[String(value)] ?? String(value)}</>;
  if (field.endsWith('_url')) return <ExtLink href={value} />;
  if (field === 'icon_file' || field === 'poster_file') return <img src={`/team-files/${id}/${value}`} alt="" style={{ maxWidth: field === 'icon_file' ? 96 : 240, border: '1px solid #ccc', borderRadius: 4 }} />;
  if (field === 'screenshots')
    return (
      <span className="chips">
        {(value as { file: string; alt: string }[]).map((s) => (
          <figure key={s.file} style={{ margin: 0, maxWidth: 140 }}>
            <img src={`/team-files/${id}/${s.file}`} alt="" style={{ width: 120, border: '1px solid #ccc', borderRadius: 4 }} />
            <figcaption className="small">{s.alt || <em>no alt text</em>}</figcaption>
          </figure>
        ))}
      </span>
    );
  if (field === 'team_members')
    return (
      <ul>
        {(value as { name: string; affiliation: string | null; profileUrl: string | null; show: boolean }[]).map((m, i) => (
          <li key={i}>
            {m.name}
            {m.affiliation ? `, ${m.affiliation}` : ''} {m.profileUrl && <ExtLink href={m.profileUrl}>profile</ExtLink>} · <strong>{m.show ? 'shown' : 'not shown'}</strong>
          </li>
        ))}
      </ul>
    );
  return <span className="answer">{String(value)}</span>;
}

const approvedOf = (sub: Sub, field: string) =>
  field === 'production_url' ? (sub.production_url ?? (sub.delivery === 'store' ? null : sub.app_url)) : field === 'delivery' ? (sub.delivery ?? 'web') : field === 'team_members' ? (sub.team_members ?? null) : sub[field];

function Changes({ sub, changes, run }: { sub: Sub; changes: GroupRow[]; run: EntryProps['run'] }) {
  const pending = changes.filter((c) => c.status === 'pending');
  const [notes, setNotes] = useState<Record<string, string>>({});
  return (
    <section>
      <h3>Changes to public details</h3>
      {!pending.length ? (
        <p className="small">Nothing waiting. {changes.filter((c) => c.status === 'returned').length ? `${changes.filter((c) => c.status === 'returned').length} sent back to the team.` : ''}</p>
      ) : (
        <div className="answers">
          {pending.map((c) => (
            <Fragment key={c.id}>
              <div>
                <strong>{FIELD_LABEL[c.field] ?? c.field}</strong>
                <div className="small">{fmt(c.at)}</div>
              </div>
              <div>
                <div className="small">Now:</div>
                <Value id={sub.id} field={c.field} value={approvedOf(sub, c.field)} />
                <div className="small">Proposed:</div>
                <Value id={sub.id} field={c.field} value={c.value} />
                <div className="copy-row">
                  <input aria-label={`Note to the team about ${FIELD_LABEL[c.field] ?? c.field}`} placeholder="Note to the team (required to send back)" value={notes[c.id] ?? ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
                  <button
                    className="primary"
                    onClick={() =>
                      run('Approved.', async () => {
                        const r = await reviewChange({ id: sub.id, field: c.field, approve: true, note: notes[c.id] });
                        if (r.data.needsVersionApproval) alert('The showcase is frozen: approve the app\'s new version on the Showcase page once the monitor has seen it, or it will be hidden.');
                      })
                    }
                  >
                    Approve
                  </button>
                  <button onClick={() => run('Sent back to the team.', () => reviewChange({ id: sub.id, field: c.field, approve: false, note: notes[c.id] }))}>Send back</button>
                </div>
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- checklist

const ITEM_LABEL: Record<string, string> = { open: 'To do', done: 'Marked done by the team', confirmed: 'Confirmed', returned: 'Sent back' };

const RECHECK_TAG: Record<string, string> = { still: 'warning', gone: 'passed', waiting: 'running', chair: '' };
const RUN_STATE: Record<string, string> = { waiting: 'waiting', running: 'running', errored: 'failed: run it again', done: 'done' };

/** Re-run the audit on the team's latest commit, and where each run has got to. */
function RecheckPanel({ sub, audit, recheck, run }: { sub: Sub; audit: DocumentData | null | undefined; recheck: Recheck | undefined; run: EntryProps['run'] }) {
  const cmp = recheck && audit !== undefined ? compareRecheck(sub, audit, recheck, []) : null;
  const pinned = typeof sub.pinnedSha === 'string' ? sub.pinnedSha : null;
  const live = sub.delivery !== 'store';
  return (
    <section>
      <h3>Re-check on the latest commit</h3>
      <p className="small">
        The audit ran on the prototype ({String(recheck?.prototype?.sha ?? pinned ?? '').slice(0, 7) || 'not pinned'}). Re-checking pins the repository's current commit and runs the code scan, the AI pass{live ? ' and the live-app check' : ''} again. Each audit item on the checklist then shows whether it is still flagged, and anything new is listed under the checklist.
      </p>
      {recheck && (
        <p className="small">
          Last re-check {fmt(recheck.at)} (from {recheck.fromSha.slice(0, 7)}).{' '}
          {pinned ? <>Now pinned at {pinned.slice(0, 7)}{pinned === recheck.fromSha ? ': no new commits since' : ''}.</> : <strong>Waiting for the snapshot: run Actions &gt; snapshot (pending mode).</strong>}{' '}
          {cmp &&
            (['scan', 'ai', 'live'] as RunKind[])
              .filter((k) => k !== 'live' || live)
              .map((k) => `${RUN_LABEL[k]}: ${RUN_STATE[cmp.runs[k]]}`)
              .join(' · ')}
        </p>
      )}
      {recheck && cmp && (cmp.runs.scan !== 'done' || cmp.runs.ai !== 'done') && pinned && (
        <p className="small">Next: run Actions &gt; scan, then the AI pass (npm run audit), each in pending mode{live ? '; the live-app check runs with Actions > scan' : ''}.</p>
      )}
      <button
        disabled={!pinned}
        title={pinned ? undefined : 'Waiting for the snapshot to pin the latest commit'}
        onClick={() =>
          confirm(`Re-check ${sub.id} on the latest commit of its repository? The current pin is kept in the history.`) &&
          void run('Re-check queued: run the snapshot workflow, then the scan workflow and the AI pass.', () => recheckEntry({ id: sub.id }))
        }
      >
        Re-check on the latest commit
      </button>
    </section>
  );
}

function Checklist({ sub, audit, items, recheck }: { sub: Sub; audit: DocumentData | null | undefined; items: GroupRow[]; recheck: Recheck | undefined }) {
  const [text, setText] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const sorted = [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  const used = new Set(items.map((i) => i.source));
  const cmp = recheck && audit !== undefined ? compareRecheck(sub, audit, recheck, items) : null;
  const freshKeys = new Set(cmp?.fresh.map((s) => s.key));
  const suggestions = audit === undefined ? [] : checklistSuggestions(sub, audit).filter((s) => !used.has(`audit:${s.key}`) && !freshKeys.has(s.key));
  const col = collection(db, `results/${sub.id}/items`);
  const nextOrder = (sorted.at(-1)?.order ?? 0) + 1;
  const add = (t: string, source: string, why: string | null = null) =>
    addDoc(col, { text: t, why, source, order: nextOrder, status: 'open', createdBy: auth.currentUser?.email ?? null, createdAt: serverTimestamp() });
  const set = (id: string, v: Record<string, unknown>) => updateDoc(doc(db, `results/${sub.id}/items/${id}`), { ...v, chairBy: auth.currentUser?.email ?? null, chairAt: new Date().toISOString() });

  return (
    <section>
      <h3>Checklist: changes we need</h3>
      <p className="small">The team sees these at the top of its page. The showcase details (sections) are tracked on their own.</p>
      {sorted.length > 0 && (
        <ol>
          {sorted.map((i, n) => (
            <li key={i.id} className="review-card" style={{ marginBottom: '0.5rem' }}>
              <div className="page-head">
                <EditableText value={i.text} onSave={(t) => set(i.id, { text: t })} />
                <span className="small">
                  {cmp?.badges[i.id] && <span className={`tag ${RECHECK_TAG[cmp.badges[i.id].state]}`}>{cmp.badges[i.id].label}</span>} {ITEM_LABEL[i.status] ?? i.status}
                </span>
              </div>
              {i.why && <p className="small">Why: {i.why}</p>}
              {i.teamNote && (
                <p>
                  <strong>Team:</strong> {i.teamNote} {i.teamLink && <ExtLink href={i.teamLink}>link</ExtLink>} <span className="small">{fmt(i.teamAt)}</span>
                </p>
              )}
              {i.chairNote && <p className="small">Note to team: {i.chairNote}</p>}
              <div className="copy-row">
                {i.status === 'done' && (
                  <>
                    <button className="primary" onClick={() => void set(i.id, { status: 'confirmed' })}>
                      Confirm
                    </button>
                    <input aria-label="Why it is sent back" placeholder="Why (the team sees this)" value={notes[i.id] ?? ''} onChange={(e) => setNotes({ ...notes, [i.id]: e.target.value })} />
                    <button disabled={!notes[i.id]?.trim()} onClick={() => void set(i.id, { status: 'returned', chairNote: notes[i.id].trim() })}>
                      Send back
                    </button>
                  </>
                )}
                {i.status === 'confirmed' && <button onClick={() => void set(i.id, { status: 'open' })}>Reopen</button>}
                <button className="link" disabled={n === 0} onClick={() => void (async () => { const prev = sorted[n - 1]; await set(i.id, { order: prev.order ?? 0 }); await set(prev.id, { order: i.order ?? 0 }); })()}>
                  Move up
                </button>
                <button className="link" onClick={() => confirm('Remove this item from the team\'s checklist?') && void deleteDoc(doc(db, `results/${sub.id}/items/${i.id}`))}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {cmp && cmp.fresh.length > 0 && (
        <>
          <p className="small">
            <strong>New since the prototype</strong> (flagged by the re-check, not by the original audit):
          </p>
          <ul>
            {cmp.fresh.map((s) => (
              <li key={s.key}>
                {s.text}{' '}
                <span className="small">
                  {s.why && <>{s.why} </>}[{sourceLabel(s.key)}{s.hint ? `: ${s.hint}` : ''}]
                </span>{' '}
                <button onClick={() => void add(s.text, `audit:${s.key}`, s.why || null)}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {suggestions.length > 0 && (
        <>
          <p className="small">
            <strong>Suggested from the audit</strong> (add, then edit the wording if needed). The team sees the item and its reason, not the part in brackets:
          </p>
          <ul>
            {suggestions.map((s) => (
              <li key={s.key}>
                {s.text}{' '}
                <span className="small">
                  {s.why && <>{s.why} </>}[{sourceLabel(s.key)}{s.hint ? `: ${s.hint}` : ''}]
                </span>{' '}
                <button onClick={() => void add(s.text, `audit:${s.key}`, s.why || null)}>Add</button>
              </li>
            ))}
          </ul>
        </>
      )}
      <form
        className="copy-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void add(text.trim(), 'chairs').then(() => setText(''));
        }}
      >
        <input aria-label="New checklist item" placeholder="A condition from the judges or chairs" value={text} onChange={(e) => setText(e.target.value)} style={{ minWidth: '28rem' }} />
        <button>Add item</button>
      </form>
    </section>
  );
}

function EditableText({ value, onSave }: { value: string; onSave: (v: string) => Promise<void> }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(value);
  if (!edit)
    return (
      <span>
        {value}{' '}
        <button className="link" onClick={() => (setV(value), setEdit(true))}>
          Edit
        </button>
      </span>
    );
  return (
    <form
      className="copy-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) void onSave(v.trim()).then(() => setEdit(false));
      }}
    >
      <input aria-label="Item text" value={v} onChange={(e) => setV(e.target.value)} style={{ minWidth: '28rem' }} />
      <button className="primary">Save</button>
      <button type="button" onClick={() => setEdit(false)}>
        Cancel
      </button>
    </form>
  );
}

// ---------------------------------------------------------------- requests

function Requests({ sub, requests, run }: { sub: Sub; requests: GroupRow[]; run: EntryProps['run'] }) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  if (!requests.length) return null;
  return (
    <section>
      <h3>Update-window requests</h3>
      {[...requests]
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .map((r) => (
          <div key={r.id} className="review-card" style={{ marginBottom: '0.5rem' }}>
            <p>
              <strong>{r.status === 'pending' ? 'Waiting' : r.status === 'granted' ? `Granted until ${fmt(r.until)}` : 'Declined'}</strong> · asked {fmt(r.at)} for {r.hours} h
            </p>
            <p className="answer">{r.reason}</p>
            {r.chairNote && <p className="small">Note: {r.chairNote}</p>}
            {r.status === 'pending' && (
              <div className="copy-row">
                <input aria-label="Note to the team" placeholder="Note to the team" value={notes[r.id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                <button className="primary" onClick={() => run('Window opened.', () => answerWindow({ id: sub.id, requestId: r.id, grant: true, note: notes[r.id] }))}>
                  Grant {r.hours} h
                </button>
                <button onClick={() => run('Declined.', () => answerWindow({ id: sub.id, requestId: r.id, grant: false, note: notes[r.id] }))}>Decline</button>
              </div>
            )}
          </div>
        ))}
      <p className="small">
        Granting opens a fix window, as on the <Link to="/admin/showcase">Showcase</Link> page, where you then approve the new version.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- internal answers

function Answers({ result }: { result: Row }) {
  const d = result.details ?? {};
  return (
    <details>
      <summary>Team's internal answers (contacts, privacy, consent)</summary>
      <dl className="answers">
        <dt>Team list saved</dt>
        <dd>{d.teamSaved ? fmt(d.teamSaved) : '—'}</dd>
        <dt>Programme updates</dt>
        <dd className="answer">{d.running?.updates ?? '—'}</dd>
        <dt>Scaling plan</dt>
        <dd className="answer">{d.running?.scaling ?? '—'}</dd>
        <dt>Incident contact</dt>
        <dd>{d.running ? `${d.running.incident.name} <${d.running.incident.email}>` : '—'}</dd>
        <dt>Backup contact</dt>
        <dd>{d.running ? `${d.running.backup.name} <${d.running.backup.email}>` : '—'}</dd>
        <dt>Collects attendee data</dt>
        <dd>{d.privacy ? (d.privacy.collectsAttendeeData ? 'Yes' : 'No') : '—'}</dd>
        {d.privacy?.consentFlow && (
          <>
            <dt>Consent flow</dt>
            <dd className="answer">{d.privacy.consentFlow}</dd>
          </>
        )}
        {Object.entries((d.privacy?.answers ?? {}) as Record<string, string>).map(([k, a]) => (
          <Fragment key={k}>
            <dt>Privacy {k}</dt>
            <dd className="answer">{a}</dd>
          </Fragment>
        ))}
        <dt>Consent</dt>
        <dd>{d.consent ? `Agreed by ${d.consent.leadName}, ${fmt(d.consent.agreedAt)} (text version ${d.consent.version}) · demo: ${d.consent.demo}` : '—'}</dd>
      </dl>
    </details>
  );
}

// ---------------------------------------------------------------- judges' notes (chairs only)

const REC = Object.fromEntries(RECOMMENDATIONS) as Record<string, string>;
const privacyAnswer = (k: string, v: unknown) => (PRIVACY.find((p) => p.key === k)?.options.find(([o]) => o === v)?.[1] as string | undefined) ?? '—';

/** What the judges said that the team never sees, beside the checklist: conditions are often in here. */
function JudgesNotes({ reviews, judgeName }: { reviews: Row[]; judgeName: (id: string) => string }) {
  return (
    <aside className="judges-notes" aria-labelledby="judges-notes-h">
      <h3 id="judges-notes-h">What the judges said (chairs only)</h3>
      {!reviews.length && <p className="small">No submitted reviews.</p>}
      {[...reviews]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((r) => (
          <div key={r.id} className="review-card">
            <p>
              <strong>{judgeName(r.judgeId)}</strong> · {REC[r.recommendation] ?? '—'}
              {r.awards?.length ? <span className="small"> · award nomination</span> : null}
            </p>
            <dl className="answers">
              {PRIVACY.map((p) => (
                <Fragment key={p.key}>
                  <dt className="small">{p.label}</dt>
                  <dd>{privacyAnswer(p.key, r.privacy?.[p.key])}</dd>
                </Fragment>
              ))}
              {r.privacy?.notes?.trim() && (
                <>
                  <dt className="small">Personal data notes</dt>
                  <dd className="answer">{r.privacy.notes}</dd>
                </>
              )}
              {r.concern?.has && (
                <>
                  <dt className="small">Open source or security concern</dt>
                  <dd className="answer">{r.concern.details || '—'}</dd>
                </>
              )}
              {r.toChairs?.trim() && (
                <>
                  <dt className="small">Confidential comments</dt>
                  <dd className="answer">{r.toChairs}</dd>
                </>
              )}
            </dl>
            {r.toTeam?.trim() && (
              <details>
                <summary className="small">Comments for the team (the team sees these)</summary>
                <p className="answer">{r.toTeam}</p>
              </details>
            )}
          </div>
        ))}
    </aside>
  );
}
