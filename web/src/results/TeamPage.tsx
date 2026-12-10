// Team page (/r/<token>): the result, the judges' scores and comments and,
// for accepted apps, the checklist, the showcase details and how the app
// goes live. No sign-in and no Firebase SDK: plain fetch to /api/* on this
// domain (China access). Opening the link changes nothing except
// lastOpenedAt; every change is a click.
//
// The same view renders read-only in /admin/results as the chairs' preview.

import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { ExtLink } from '../admin/ExtLink';
import { CRITERIA } from '../judge/rubric';
import { AppIcon } from '../AppIcon';
import '../judge/judge.css';
import './team.css';

// ---------------------------------------------------------------- view (from resultView in functions/src/resultsLogic.ts)

type Status = 'approved' | 'pending' | 'returned';
type Field<T = unknown> = { value: T; approved: T; status: Status; chairNote: string | null };
type Member = { name: string; affiliation: string | null; profileUrl: string | null; show: boolean };
type Shot = { file: string; alt: string };
type Contact = { name: string; email: string };
type Section = { key: SectionKey; title: string; missing: string[]; pending: boolean; returned: boolean; complete: boolean };
type SectionKey = 'app' | 'links' | 'images' | 'team' | 'running' | 'privacy' | 'consent';
type Item = { id: string; text: string; why: string | null; status: 'open' | 'done' | 'confirmed' | 'returned'; teamNote: string | null; teamLink: string | null; chairNote: string | null };
type Request = { id: string; reason: string; hours: number; at: string; status: 'pending' | 'granted' | 'declined'; chairNote: string | null; until: string | null };

export type TeamView = {
  id: string;
  appName: string;
  team: string;
  decision: 'accept' | 'decline';
  contact: string;
  scores: { reviews: number; criteria: { key: string; weight: number; mean: number | null }[]; total: number | null; comments: string[] };
  original: Record<string, any>;
  accepted?: {
    fields: {
      app_name: Field<string>;
      tagline: Field<string | null>;
      one_liner: Field<string | null>;
      description: Field<string | null>;
      delivery: Field<'web' | 'store' | 'both'>;
      production_url: Field<string | null>;
      app_store_url: Field<string | null>;
      play_url: Field<string | null>;
      repo_url: Field<string | null>;
      video_url: Field<string | null>;
      icon_file: Field<string | null>;
      screenshots: Field<Shot[]>;
      poster_file: Field<string | null>;
      team_members: Field<Member[]>;
    };
    icon: { sha: string } | null;
    details: {
      teamSaved: string | null;
      running: { updates: string; scaling: string; incident: Contact; backup: Contact } | null;
      privacy: { answers: Record<string, string>; collectsAttendeeData: boolean; consentFlow: string | null } | null;
      consent: { leadName: string; version: number; agreedAt: string; demo: string } | null;
    };
    sections: Section[];
    items: Item[];
    requests: Request[];
    windows: boolean;
    freezeActive: boolean;
    dates: { due: string; previewFrom: string; publicBy: string; freezeStartsAt: string | null; freezeEndsAt: string | null };
    consentText: string;
    consentVersion: number;
    privacyQuestions: { id: string; text: string }[];
  };
};

/** Saves; undefined in the chairs' read-only preview. */
export type Act = (name: string, data: Record<string, unknown>) => Promise<unknown>;

async function api<T>(name: string, data: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data }) });
  } catch {
    throw new Error('The server could not be reached. Check your connection (a VPN may help in mainland China).');
  }
  const body = await r.json().catch(() => ({}));
  if (body.error) throw new Error(body.error.message || 'Something went wrong.');
  if (!r.ok) throw new Error('The server could not be reached. Check your connection (a VPN may help in mainland China).');
  return body.result as T;
}

const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC' : '');
const fileUrl = (id: string, file: string) => `/team-files/${encodeURIComponent(id)}/${file}`;
const LABEL = Object.fromEntries(CRITERIA.map((c) => [c.key, c.label])) as Record<string, string>;

// ---------------------------------------------------------------- route

export default function TeamRoute() {
  const { token = '' } = useParams();
  const [view, setView] = useState<TeamView | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api<TeamView>('openResult', { token })
      .then((v) => live && setView(v))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [token]);

  const act: Act = async (name, data) => {
    const v = await api<TeamView & { file?: string }>(name, { token, ...data });
    if (name !== 'uploadImage') setView(v);
    return v;
  };

  if (error)
    return (
      <Shell>
        <main className="jk-narrow">
          <section className="jk-card">
            <h1>This page could not be opened</h1>
            <p>{error}</p>
          </section>
        </main>
      </Shell>
    );
  if (!view)
    return (
      <Shell>
        <p className="jk-center">Opening your results…</p>
      </Shell>
    );
  return (
    <Shell>
      <TeamPage view={view} act={act} />
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="jk">
      <header className="jk-header">
        <div className="jk-wrap jk-header-in">
          <div className="jk-brand">
            <span className="jk-kicker">CHI 2027</span>
            <span className="jk-title">Digital Experience Competition</span>
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- page

export function TeamPage({ view, act }: { view: TeamView; act?: Act }) {
  const a = view.accepted;
  return (
    <main className="jk-main">
      <section className="jk-card">
        <div className="jk-entry">
          <AppIcon id={view.id} name={view.appName} sha={a?.icon?.sha} size="lg" />
          <div className="jk-entry-text">
            <span className="jk-eyebrow">{view.team}</span>
            <h1>{view.appName}</h1>
          </div>
        </div>
        {view.decision === 'accept' ? (
          <div className="jk-callout jk-ok">
            <p className="jk-strong">Congratulations: your app is provisionally accepted.</p>
            <p>
              Your place is confirmed once everything on your checklist below is done and checked by the chairs, by <strong>{a?.dates.due}</strong>. Until then, your app is not shared with conference attendees.
            </p>
            <p>Below are the judges' scores and comments, the checklist, and how your app goes live on the CHI 2027 showcase.</p>
          </div>
        ) : (
          <div className="jk-callout jk-warn">
            <p className="jk-strong">Your app has not been accepted this year.</p>
            <p>Thank you for entering. The judges' scores and comments are below; we hope they are useful.</p>
          </div>
        )}
      </section>

      <Scores view={view} />
      {a && <Checklist view={view} act={act} />}
      <Original original={view.original} />
      {a && (
        <>
          <h2 className="tp-part">Your app on the showcase</h2>
          <p className="jk-muted tp-part-intro">
            Changes to anything shown publicly (marked “Public”) are checked by the chairs before they appear. Other sections save straight away. You can come back to this page at any time.
          </p>
          {a.freezeActive && (
            <div className="jk-callout jk-warn">
              <p>The showcase is frozen for CHI: public details cannot change now. To fix a bug, request an update window at the end of this page.</p>
            </div>
          )}
          <AppSection view={view} act={act} />
          <LinksSection view={view} act={act} />
          <ImagesSection view={view} act={act} />
          <TeamSection view={view} act={act} />
          <RunningSection view={view} act={act} />
          <PrivacySection view={view} act={act} />
          <ConsentSection view={view} act={act} />
          <GoingLive view={view} act={act} />
        </>
      )}
      <p className="jk-muted">
        Questions? Email <a href={`mailto:${view.contact}`}>{view.contact}</a>. This page is personal to your team: please share the link only with your team members.
      </p>
    </main>
  );
}

// ---------------------------------------------------------------- result

/**
 * A collapsible card. Opens by default unless done; a link to its id
 * (e.g. from the checklist) opens it.
 */
function Card({ id, title, tags, open: initial, children }: { id: string; title: ReactNode; tags?: ReactNode; open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initial);
  useEffect(() => {
    const show = () => window.location.hash === `#${id}` && setOpen(true);
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, [id]);
  return (
    <section className="jk-card tp-card" id={id} aria-labelledby={`${id}-h`}>
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="tp-sechead">
          <h2 id={`${id}-h`}>{title}</h2>
          {tags && <span className="tp-tags">{tags}</span>}
        </summary>
        <div className="tp-cardbody">{children}</div>
      </details>
    </section>
  );
}

function Scores({ view }: { view: TeamView }) {
  const s = view.scores;
  return (
    <Card id="scores" title="The judges' scores" open>
      <p className="jk-muted">
        Average of {s.reviews} judge{s.reviews === 1 ? '' : 's'}. Each criterion is scored from 1 to 5. The total out of 100 weights them: user experience, novelty and inclusion 25 each, relevance 15, technical 10.
      </p>
      <div className="jk-tablewrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Criterion</th>
              <th scope="col">Average (1–5)</th>
            </tr>
          </thead>
          <tbody>
            {s.criteria.map((c) => (
              <tr key={c.key}>
                <th scope="row">{LABEL[c.key] ?? c.key}</th>
                <td>{c.mean ?? '—'}</td>
              </tr>
            ))}
            <tr className="tp-total">
              <th scope="row">Total</th>
              <td>{s.total ?? '—'} / 100</td>
            </tr>
          </tbody>
        </table>
      </div>
      <h3>Comments from the judges</h3>
      {s.comments.length ? (
        s.comments.map((c, i) => (
          <div key={i} className="jk-quote">
            <p className="jk-pre">{c}</p>
          </div>
        ))
      ) : (
        <p className="jk-muted">No comments.</p>
      )}
    </Card>
  );
}

const ORIGINAL_LABEL: [string, string][] = [
  ['app_name', 'App name'],
  ['tagline', 'Tagline'],
  ['one_liner', 'One-line description'],
  ['description', 'Full description'],
  ['audience', 'Intended audience'],
  ['app_url', 'App link'],
  ['video_url', 'Walkthrough video'],
  ['repo_url', 'Repository'],
  ['licence_declared', 'Licence'],
  ['personal_data', 'Personal data'],
  ['accessibility', 'Accessibility'],
  ['ai_components', 'AI components'],
  ['notes', 'Notes'],
];

function Original({ original }: { original: Record<string, any> }) {
  return (
    <Card id="submitted" title="What you submitted" open={false}>
        <dl className="tp-dl">
          {ORIGINAL_LABEL.filter(([k]) => original[k]).map(([k, label]) => (
            <div key={k}>
              <dt>{label}</dt>
              <dd className="jk-pre">{k.endsWith('_url') ? <ExtLink href={original[k]} /> : Array.isArray(original[k]) ? original[k].join(', ') : String(original[k])}</dd>
            </div>
          ))}
          {Array.isArray(original.members) && original.members.length > 0 && (
            <div>
              <dt>Team members</dt>
              <dd>{original.members.map((m: { name: string; affiliation?: string | null }) => [m.name, m.affiliation].filter(Boolean).join(', ')).join('; ')}</dd>
            </div>
          )}
        </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- checklist

const ITEM_STATUS: Record<Item['status'], string> = { open: 'To do', done: 'Waiting for the chairs', confirmed: 'Done', returned: 'Sent back' };

function Checklist({ view, act }: { view: TeamView; act?: Act }) {
  const a = view.accepted!;
  const total = a.items.length + a.sections.length;
  const done = a.items.filter((i) => i.status === 'confirmed').length + a.sections.filter((s) => s.complete && !s.pending).length;
  return (
    <Card id="checklist" title="Your checklist" open={done < total} tags={<span className={`tp-status tp-${done === total ? 'ok' : 'todo'}`}>{done} of {total} done</span>}>
      <p>
        <strong>
          {done} of {total} done.
        </strong>{' '}
        Due {a.dates.due}. Your acceptance is confirmed when every item is checked by the chairs.
      </p>
      {a.items.length > 0 && (
        <>
          <h3>Changes we need</h3>
          <ul className="tp-list">
            {a.items.map((i) => (
              <ItemRow key={i.id} item={i} act={act} />
            ))}
          </ul>
        </>
      )}
      <h3>Details for the showcase</h3>
      <ul className="tp-list">
        {a.sections.map((s) => (
          <li key={s.key} className="tp-row">
            <span className={`tp-status tp-${s.complete ? (s.pending ? 'wait' : 'ok') : s.returned ? 'back' : 'todo'}`}>{s.complete ? (s.pending ? 'Waiting for the chairs' : 'Done') : s.returned ? 'Sent back' : 'To do'}</span>
            <span>
              <a href={`#sec-${s.key}`}>{s.title}</a>
              {s.missing.length > 0 && <span className="jk-muted"> · {s.missing.join(' ')}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ItemRow({ item, act }: { item: Item; act?: Act }) {
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const cls = { open: 'todo', done: 'wait', confirmed: 'ok', returned: 'back' }[item.status];
  const done = async () => {
    setBusy(true);
    setErr('');
    try {
      await act!('markItem', { itemId: item.id, note });
      setNoting(false);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="tp-row">
      <span className={`tp-status tp-${cls}`}>{ITEM_STATUS[item.status]}</span>
      <div className="tp-grow">
        <p className="tp-item-text">{item.text}</p>
        {item.why && <p className="jk-muted">{item.why}</p>}
        {item.status === 'returned' && item.chairNote && <p className="jk-error">The chairs: {item.chairNote}</p>}
        {item.teamNote && item.status !== 'returned' && (
          <p className="jk-muted">
            You said: {item.teamNote} {item.teamLink && <ExtLink href={item.teamLink}>(link)</ExtLink>}
          </p>
        )}
        {act && (item.status === 'open' || item.status === 'returned') && (
          <>
            {noting && (
              <div className="jk-field">
                <label htmlFor={`note-${item.id}`}>Note for the chairs (optional)</label>
                <textarea id={`note-${item.id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
              </div>
            )}
            {err && <p className="jk-error">{err}</p>}
            <div className="jk-actions">
              <button className="jk-btn" disabled={busy} onClick={() => void done()}>
                {busy ? 'Sending…' : 'Mark as done'}
              </button>
              {!noting && (
                <button type="button" className="jk-linkbtn" onClick={() => setNoting(true)}>
                  Add a note
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- sections

type SectionProps = { view: TeamView; act?: Act };

function Sec({ k, view, publicSec, intro, children }: { k: SectionKey; view: TeamView; publicSec: boolean; intro?: ReactNode; children: ReactNode }) {
  const s = view.accepted!.sections.find((x) => x.key === k)!;
  return (
    <Card
      id={`sec-${k}`}
      title={s.title}
      open={!s.complete}
      tags={
        <>
          {publicSec && <span className="jk-chip">Public</span>}
          <span className={`tp-status tp-${s.complete ? (s.pending ? 'wait' : 'ok') : 'todo'}`}>{s.complete ? (s.pending ? 'Waiting for the chairs' : 'Complete') : 'To do'}</span>
        </>
      }
    >
      {intro}
      {children}
    </Card>
  );
}

/** Save button and message for one section. */
function useSave(act: Act | undefined, section: SectionKey) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const save = async (values: Record<string, unknown>) => {
    if (!act) return;
    setBusy(true);
    setMsg(null);
    try {
      await act('saveDetails', { section, values });
      setMsg({ text: 'Saved.' });
    } catch (e) {
      setMsg({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  const bar = (disabled = false) =>
    act ? (
      <div className="tp-savebar">
        <button className="jk-btn jk-primary" type="submit" disabled={busy || disabled}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {msg && (
          <span role="status" className={msg.error ? 'jk-error' : 'jk-muted'}>
            {msg.text}
          </span>
        )}
      </div>
    ) : null;
  return { save, bar };
}

/** Under a public field: waiting, or sent back with the chairs' reason. */
function FieldState({ f }: { f: Field }) {
  if (f.status === 'pending') return <p className="tp-fieldstate tp-wait-text">Waiting for the chairs to check this change.</p>;
  if (f.status === 'returned') return <p className="tp-fieldstate jk-error">Sent back{f.chairNote ? `: ${f.chairNote}` : '.'}</p>;
  return null;
}

function TextField({ id, label, value, onChange, max, rows, hint, f, disabled, type = 'text' }: { id: string; label: string; value: string; onChange: (v: string) => void; max?: number; rows?: number; hint?: string; f?: Field; disabled?: boolean; type?: string }) {
  return (
    <div className="jk-field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="jk-muted" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {rows ? (
        <textarea id={id} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} />
      ) : (
        <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} />
      )}
      {max && (
        <span className={`jk-muted tp-count ${value.length > max ? 'jk-error' : ''}`}>
          {value.length} / {max}
        </span>
      )}
      {f && <FieldState f={f} />}
    </div>
  );
}

function AppSection({ view, act }: SectionProps) {
  const f = view.accepted!.fields;
  const frozen = view.accepted!.freezeActive || !act;
  const [v, setV] = useState({ app_name: f.app_name.value ?? '', tagline: f.tagline.value ?? '', one_liner: f.one_liner.value ?? '', description: f.description.value ?? '' });
  const { save, bar } = useSave(act, 'app');
  const words = v.description.trim() ? v.description.trim().split(/\s+/).length : 0;
  return (
    <Sec k="app" view={view} publicSec>
      <form onSubmit={(e) => (e.preventDefault(), save(v))}>
        <TextField id="app_name" label="App name" value={v.app_name} onChange={(x) => setV({ ...v, app_name: x })} max={60} f={f.app_name} disabled={frozen} />
        <TextField id="tagline" label="Tagline" value={v.tagline} onChange={(x) => setV({ ...v, tagline: x })} max={80} f={f.tagline} disabled={frozen} />
        <TextField id="one_liner" label="One-line description" value={v.one_liner} onChange={(x) => setV({ ...v, one_liner: x })} max={150} f={f.one_liner} disabled={frozen} />
        <TextField id="description" label="Full description" hint={`Up to 500 words (now ${words}). Plain text; a blank line starts a new paragraph.`} rows={8} value={v.description} onChange={(x) => setV({ ...v, description: x })} f={f.description} disabled={frozen} />
        {!frozen && bar()}
      </form>
    </Sec>
  );
}

const DELIVERY: [string, string][] = [
  ['web', 'Opens in the browser'],
  ['store', 'Installed from the App Store or Google Play'],
  ['both', 'Both'],
];

function LinksSection({ view, act }: SectionProps) {
  const f = view.accepted!.fields;
  const frozen = view.accepted!.freezeActive || !act;
  const s = (x: string | null | undefined) => x ?? '';
  const [v, setV] = useState({
    delivery: f.delivery.value ?? 'web',
    production_url: s(f.production_url.value),
    app_store_url: s(f.app_store_url.value),
    play_url: s(f.play_url.value),
    repo_url: s(f.repo_url.value),
    video_url: s(f.video_url.value),
  });
  const { save, bar } = useSave(act, 'links');
  const web = v.delivery !== 'store';
  const store = v.delivery !== 'web';
  return (
    <Sec
      k="links"
      view={view}
      publicSec
      intro={<p className="jk-muted">Either way, the app must be fully working and use the live CHI 2027 programme feed.</p>}
    >
      <form onSubmit={(e) => (e.preventDefault(), save(v))}>
        <fieldset className="jk-fieldset">
          <legend>How do attendees get your app?</legend>
          <div className="jk-choices">
            {DELIVERY.map(([k, label]) => (
              <button key={k} type="button" className="jk-choice" aria-pressed={v.delivery === k} disabled={frozen} onClick={() => setV({ ...v, delivery: k as typeof v.delivery })}>
                {label}
              </button>
            ))}
          </div>
          <FieldState f={f.delivery} />
        </fieldset>
        {web && <TextField id="production_url" type="url" label="Production web address" hint="https:// only." value={v.production_url} onChange={(x) => setV({ ...v, production_url: x })} f={f.production_url} disabled={frozen} />}
        {store && (
          <>
            <TextField id="app_store_url" type="url" label="App Store link" hint="The public listing at apps.apple.com, not TestFlight. Give at least one store." value={v.app_store_url} onChange={(x) => setV({ ...v, app_store_url: x })} f={f.app_store_url} disabled={frozen} />
            <TextField id="play_url" type="url" label="Google Play link" hint="The public listing at play.google.com/store/apps, not a test track." value={v.play_url} onChange={(x) => setV({ ...v, play_url: x })} f={f.play_url} disabled={frozen} />
            <p className="jk-muted">Store apps get the code checks on the repository, but are not monitored during CHI. Tell the chairs before releasing any significant change.</p>
          </>
        )}
        <TextField id="repo_url" type="url" label="Repository" hint="Change this only if the accepted app's code is in a different repository (for example a native rebuild). The checks run again on it." value={v.repo_url} onChange={(x) => setV({ ...v, repo_url: x })} f={f.repo_url} disabled={frozen} />
        <TextField id="video_url" type="url" label="Updated walkthrough video" hint="Showing the app as it will be at CHI. At most 5 minutes; public, no sign-in needed to watch." value={v.video_url} onChange={(x) => setV({ ...v, video_url: x })} f={f.video_url} disabled={frozen} />
        {!frozen && bar()}
      </form>
    </Sec>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });
}

function Upload({ kind, label, act, onDone, disabled }: { kind: 'icon' | 'screenshot' | 'poster'; label: string; act?: Act; onDone: (file: string) => void; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!act || disabled) return null;
  return (
    <div className="tp-upload">
      <label className="jk-btn">
        {busy ? 'Uploading…' : label}
        <input
          type="file"
          accept="image/png,image/jpeg"
          className="sr-only"
          disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setErr('');
            if (file.size > 5 * 1024 * 1024) return setErr('Images can be at most 5 MB.');
            setBusy(true);
            try {
              const r = (await act('uploadImage', { kind, data: await readBase64(file) })) as { file: string };
              onDone(r.file);
            } catch (x) {
              setErr((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {err && <p className="jk-error">{err}</p>}
    </div>
  );
}

function ImagesSection({ view, act }: SectionProps) {
  const a = view.accepted!;
  const f = a.fields;
  const frozen = a.freezeActive || !act;
  const [icon, setIcon] = useState<string | null>(f.icon_file.value);
  const [shots, setShots] = useState<Shot[]>(f.screenshots.value ?? []);
  const [poster, setPoster] = useState<string | null>(f.poster_file.value);
  const { save, bar } = useSave(act, 'images');
  const move = (i: number, d: number) => {
    const s = [...shots];
    [s[i], s[i + d]] = [s[i + d], s[i]];
    setShots(s);
  };
  return (
    <Sec k="images" view={view} publicSec>
      <form onSubmit={(e) => (e.preventDefault(), save({ icon_file: icon, screenshots: shots, poster_file: poster }))}>
        <h3>Icon</h3>
        <p className="jk-muted">A square PNG, at least 512 × 512. Leave it if you are happy with the one from your submission.</p>
        <div className="tp-iconrow">
          {icon ? <img className="tp-icon" src={fileUrl(view.id, icon)} alt="Your new icon" /> : <AppIcon id={view.id} name={view.appName} sha={a.icon?.sha} size="lg" />}
          <Upload kind="icon" label={icon ? 'Replace icon' : 'Upload a new icon'} act={act} onDone={setIcon} disabled={frozen} />
          {icon && !frozen && (
            <button type="button" className="jk-linkbtn" onClick={() => setIcon(null)}>
              Keep the submitted icon
            </button>
          )}
        </div>
        <FieldState f={f.icon_file} />

        <h3>Screenshots</h3>
        <p className="jk-muted">3 to 5 portrait phone screenshots. Describe each one for people who cannot see it (alt text).</p>
        <ol className="tp-shots">
          {shots.map((s, i) => (
            <li key={s.file} className="tp-shot">
              <img src={fileUrl(view.id, s.file)} alt="" />
              <div className="tp-grow">
                <div className="jk-field">
                  <label htmlFor={`alt-${i}`}>Screenshot {i + 1}: what it shows</label>
                  <textarea id={`alt-${i}`} rows={2} maxLength={300} value={s.alt} disabled={frozen} onChange={(e) => setShots(shots.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)))} />
                </div>
                {!frozen && (
                  <div className="jk-actions">
                    <button type="button" className="jk-linkbtn" disabled={i === 0} onClick={() => move(i, -1)}>
                      Move up
                    </button>
                    <button type="button" className="jk-linkbtn" disabled={i === shots.length - 1} onClick={() => move(i, 1)}>
                      Move down
                    </button>
                    <button type="button" className="jk-linkbtn jk-danger" onClick={() => setShots(shots.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
        {shots.length < 5 && <Upload kind="screenshot" label="Add a screenshot" act={act} onDone={(file) => setShots([...shots, { file, alt: '' }])} disabled={frozen} />}
        <FieldState f={f.screenshots} />

        <h3>Video poster (optional)</h3>
        <p className="jk-muted">A landscape (16:9) still from your video, shown before it plays.</p>
        {poster && <img className="tp-poster" src={fileUrl(view.id, poster)} alt="Your video poster" />}
        <div className="jk-actions">
          <Upload kind="poster" label={poster ? 'Replace poster' : 'Upload a poster'} act={act} onDone={setPoster} disabled={frozen} />
          {poster && !frozen && (
            <button type="button" className="jk-linkbtn" onClick={() => setPoster(null)}>
              Remove poster
            </button>
          )}
        </div>
        <FieldState f={f.poster_file} />
        {!frozen && bar()}
      </form>
    </Sec>
  );
}

function TeamSection({ view, act }: SectionProps) {
  const a = view.accepted!;
  const f = a.fields.team_members;
  const frozen = a.freezeActive || !act;
  const [rows, setRows] = useState<Member[]>(f.value.length ? f.value : [{ name: '', affiliation: null, profileUrl: null, show: false }]);
  const [asked, setAsked] = useState(false);
  const { save, bar } = useSave(act, 'team');
  const set = (i: number, m: Partial<Member>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...m } : r)));
  const shown = rows.filter((r) => r.show && r.name.trim());
  return (
    <Sec
      k="team"
      view={view}
      publicSec
      intro={
        <p className="jk-muted">
          The showcase lists only the people you mark “Show”, with their name, affiliation and profile link. Email addresses and anyone not marked “Show” are never published.
        </p>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save({ team_members: rows, askedEach: asked }))}>
        {rows.map((r, i) => (
          <fieldset key={i} className="jk-fieldset tp-member">
            <legend>Person {i + 1}</legend>
            <div className="tp-member-grid">
              <TextField id={`m-name-${i}`} label="Name" value={r.name} onChange={(x) => set(i, { name: x })} disabled={frozen} />
              <TextField id={`m-aff-${i}`} label="Affiliation (optional)" value={r.affiliation ?? ''} onChange={(x) => set(i, { affiliation: x })} disabled={frozen} />
              <TextField id={`m-url-${i}`} type="url" label="Profile link (optional)" hint="LinkedIn, ORCID or a personal site. https:// only." value={r.profileUrl ?? ''} onChange={(x) => set(i, { profileUrl: x })} disabled={frozen} />
            </div>
            <label className="jk-check">
              <input type="checkbox" checked={r.show} disabled={frozen} onChange={(e) => set(i, { show: e.target.checked })} /> Show this person on the showcase
            </label>
            {!frozen && rows.length > 1 && (
              <button type="button" className="jk-linkbtn jk-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                Remove person {i + 1}
              </button>
            )}
          </fieldset>
        ))}
        {!frozen && rows.length < 12 && (
          <button type="button" className="jk-btn" onClick={() => setRows([...rows, { name: '', affiliation: null, profileUrl: null, show: false }])}>
            Add a person
          </button>
        )}
        <div className="jk-subcard tp-preview">
          <span className="jk-eyebrow">How the team line will look</span>
          {shown.length ? shown.map((m) => [m.name, m.affiliation].filter(Boolean).join(', ')).join(' · ') : <span className="jk-muted">No names shown: the showcase will list only your team name, {view.team}.</span>}
        </div>
        <FieldState f={f} />
        {!frozen && (
          <label className="jk-check">
            <input type="checkbox" checked={asked} onChange={(e) => setAsked(e.target.checked)} /> I have asked each person before choosing to show them.
          </label>
        )}
        {!frozen && bar(!asked)}
      </form>
    </Sec>
  );
}

function RunningSection({ view, act }: SectionProps) {
  const d = view.accepted!.details.running;
  const blank = { name: '', email: '' };
  const [v, setV] = useState({ updates: d?.updates ?? '', scaling: d?.scaling ?? '', incident: d?.incident ?? blank, backup: d?.backup ?? blank });
  const { save, bar } = useSave(act, 'running');
  const ro = !act;
  return (
    <Sec k="running" view={view} publicSec={false} intro={<p className="jk-muted">For the chairs only. Contacts are never published or shown to judges.</p>}>
      <form onSubmit={(e) => (e.preventDefault(), save(v))}>
        <TextField id="updates" label="How does the app pick up programme changes during CHI?" hint="For example: polls version.json every few minutes and refetches latest.json." rows={3} value={v.updates} onChange={(x) => setV({ ...v, updates: x })} disabled={ro} />
        <TextField id="scaling" label="How will it cope with thousands of attendees at once?" hint="Hosting, caching, and any load testing you have done." rows={3} value={v.scaling} onChange={(x) => setV({ ...v, scaling: x })} disabled={ro} />
        <div className="tp-member-grid">
          <TextField id="inc-name" label="Incident contact during CHI: name" value={v.incident.name} onChange={(x) => setV({ ...v, incident: { ...v.incident, name: x } })} disabled={ro} />
          <TextField id="inc-email" type="email" label="Incident contact: email" value={v.incident.email} onChange={(x) => setV({ ...v, incident: { ...v.incident, email: x } })} disabled={ro} />
          <TextField id="bak-name" label="Backup contact: name" value={v.backup.name} onChange={(x) => setV({ ...v, backup: { ...v.backup, name: x } })} disabled={ro} />
          <TextField id="bak-email" type="email" label="Backup contact: email" value={v.backup.email} onChange={(x) => setV({ ...v, backup: { ...v.backup, email: x } })} disabled={ro} />
        </div>
        {bar()}
      </form>
    </Sec>
  );
}

function YesNo({ legend, value, onChange, disabled }: { legend: string; value: boolean | null; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <fieldset className="jk-fieldset">
      <legend>{legend}</legend>
      <div className="jk-choices">
        {([true, false] as const).map((b) => (
          <button key={String(b)} type="button" className="jk-choice" aria-pressed={value === b} disabled={disabled} onClick={() => onChange(b)}>
            {b ? 'Yes' : 'No'}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function PrivacySection({ view, act }: SectionProps) {
  const a = view.accepted!;
  const d = a.details.privacy;
  const [answers, setAnswers] = useState<Record<string, string>>(d?.answers ?? {});
  const [collects, setCollects] = useState<boolean | null>(d ? d.collectsAttendeeData : null);
  const [flow, setFlow] = useState(d?.consentFlow ?? '');
  const [retention, setRetention] = useState(!!d);
  const [security, setSecurity] = useState(!!d);
  const { save, bar } = useSave(act, 'privacy');
  const ro = !act;
  return (
    <Sec k="privacy" view={view} publicSec={false} intro={<p className="jk-muted">For the chairs only.</p>}>
      <form onSubmit={(e) => (e.preventDefault(), save({ answers, collectsAttendeeData: collects, consentFlow: flow, retention, security }))}>
        {a.privacyQuestions.map((q, i) => (
          <TextField key={q.id} id={`pq-${q.id}`} label={`${i + 1}. ${q.text}`} rows={3} value={answers[q.id] ?? ''} onChange={(x) => setAnswers({ ...answers, [q.id]: x })} disabled={ro} />
        ))}
        <YesNo legend="Does the app collect any data about attendees?" value={collects} onChange={setCollects} disabled={ro} />
        {collects && <TextField id="flow" label="How do attendees consent, and how does that meet CHI's data protection requirements?" rows={4} value={flow} onChange={setFlow} disabled={ro} />}
        <label className="jk-check">
          <input type="checkbox" checked={retention} disabled={ro} onChange={(e) => setRetention(e.target.checked)} /> We will not keep attendee data for more than 30 days after CHI without the attendee's explicit opt-in.
        </label>
        <label className="jk-check">
          <input type="checkbox" checked={security} disabled={ro} onChange={(e) => setSecurity(e.target.checked)} /> We have reviewed the app for common security vulnerabilities.
        </label>
        {bar()}
      </form>
    </Sec>
  );
}

function ConsentSection({ view, act }: SectionProps) {
  const a = view.accepted!;
  const d = a.details.consent;
  const current = d && d.version === a.consentVersion;
  const [v, setV] = useState({ leadName: d?.leadName ?? '', agree: !!current, demo: d?.demo ?? '', walkthrough: !!current, retrospective: !!current, disclose: !!current });
  const { save, bar } = useSave(act, 'consent');
  const ro = !act;
  const tick = (k: 'agree' | 'walkthrough' | 'retrospective' | 'disclose', label: string) => (
    <label className="jk-check">
      <input type="checkbox" checked={v[k]} disabled={ro} onChange={(e) => setV({ ...v, [k]: e.target.checked })} /> {label}
    </label>
  );
  return (
    <Sec k="consent" view={view} publicSec={false}>
      {current && <p className="jk-callout jk-ok">Agreed by {d!.leadName} on {fmtDate(d!.agreedAt)}.</p>}
      <form onSubmit={(e) => (e.preventDefault(), save({ ...v, version: a.consentVersion }))}>
        <div className="jk-subcard jk-pre tp-consent">{a.consentText || 'The consent text will appear here.'}</div>
        <TextField id="lead-name" label="Your name" value={v.leadName} onChange={(x) => setV({ ...v, leadName: x })} disabled={ro} />
        {tick('agree', 'I agree to the text above on behalf of every member of my team, and I have shared it with them.')}
        <fieldset className="jk-fieldset">
          <legend>Will your team demo the app at the CHI 2027 showcase?</legend>
          <p className="jk-muted">Format and times will be confirmed later.</p>
          <div className="jk-choices">
            {(
              [
                ['yes', 'Yes'],
                ['unsure', 'Not sure yet'],
                ['no', 'No'],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" className="jk-choice" aria-pressed={v.demo === k} disabled={ro} onClick={() => setV({ ...v, demo: k })}>
                {label}
              </button>
            ))}
          </div>
        </fieldset>
        <h3>We commit to:</h3>
        {tick('walkthrough', 'Being available during CHI for a short walkthrough with the jury.')}
        {tick('retrospective', 'Taking part in the retrospective with the chairs after CHI.')}
        {tick('disclose', 'Telling the chairs about any significant change before deploying it.')}
        {bar()}
      </form>
    </Sec>
  );
}

// ---------------------------------------------------------------- going live

function GoingLive({ view, act }: SectionProps) {
  const a = view.accepted!;
  const d = a.dates;
  return (
    <Card id="going-live" title="What happens next" open>
      <ol className="tp-timeline">
        <li>
          <strong>By {d.due}:</strong> everything on this page complete, and the changes on your checklist made.
        </li>
        <li>
          <strong>{d.previewFrom}:</strong> we publish the showcase without announcing it, and ask you to check your app's page.
        </li>
        <li>
          <strong>Before {d.publicBy}:</strong> the showcase at apps.chidigitalexperience.org goes public.
        </li>
        <li>
          <strong>The freeze{d.freezeStartsAt ? `, from ${fmtDate(d.freezeStartsAt)}` : ' (dates to follow)'}{d.freezeEndsAt ? ` until ${fmtDate(d.freezeEndsAt)}` : ''}:</strong> during CHI, the app attendees use must not change.{' '}
          {a.windows ? 'Only bug fixes are allowed, and only in an update window (see below).' : 'Please tell the chairs before releasing any significant change to your store app.'}
        </li>
      </ol>
      {a.windows && <WindowRequests view={view} act={act} />}
    </Card>
  );
}

const REQ_STATUS = { pending: 'Waiting for the chairs', granted: 'Granted', declined: 'Declined' } as const;

function WindowRequests({ view, act }: SectionProps) {
  const a = view.accepted!;
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState(2);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  return (
    <>
      <h3>Fixing a bug during CHI: update windows</h3>
      <p>
        During the freeze we check your web app every 30 minutes. If it changes without the chairs' approval, it is hidden from the showcase until that is sorted out. To deploy a bug fix, ask for an update window here first: say what is wrong and how long you need. The chairs open the window, and approve what you deployed once it closes.
      </p>
      {!a.freezeActive && (
        <p className="jk-callout">
          Until the freeze{a.dates.freezeStartsAt ? ` on ${fmtDate(a.dates.freezeStartsAt)}` : ''}, you can update your app whenever you like and do not need a window. The request form appears here when the freeze starts.
        </p>
      )}
      {a.requests.length > 0 && (
        <ul className="tp-list">
          {a.requests.map((r) => (
            <li key={r.id} className="tp-row">
              <span className={`tp-status tp-${r.status === 'granted' ? 'ok' : r.status === 'declined' ? 'back' : 'wait'}`}>{REQ_STATUS[r.status]}</span>
              <div className="tp-grow">
                <p>{r.reason}</p>
                <p className="jk-muted">
                  Asked {fmtDate(r.at)} for {r.hours} hour{r.hours === 1 ? '' : 's'}
                  {r.until ? `. Window open until ${fmtDate(r.until)}.` : '.'}
                  {r.chairNote ? ` The chairs: ${r.chairNote}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {act && a.freezeActive && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            try {
              await act('requestWindow', { reason, hours });
              setReason('');
              setMsg({ text: 'Sent to the chairs.' });
            } catch (x) {
              setMsg({ text: (x as Error).message, error: true });
            } finally {
              setBusy(false);
            }
          }}
        >
          <TextField id="win-reason" label="What do you need to fix?" rows={3} value={reason} onChange={setReason} />
          <div className="jk-field">
            <label htmlFor="win-hours">How long do you need?</label>
            <select id="win-hours" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              {[0.5, 1, 2, 4, 8, 24].map((h) => (
                <option key={h} value={h}>
                  {h < 1 ? '30 minutes' : `${h} hour${h === 1 ? '' : 's'}`}
                </option>
              ))}
            </select>
          </div>
          <div className="tp-savebar">
            <button className="jk-btn jk-primary" disabled={busy || !reason.trim()}>
              {busy ? 'Sending…' : 'Send request'}
            </button>
            {msg && (
              <span role="status" className={msg.error ? 'jk-error' : 'jk-muted'}>
                {msg.text}
              </span>
            )}
          </div>
        </form>
      )}
    </>
  );
}
