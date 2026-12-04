import { Fragment, useState } from 'react';
import { addDoc, collection, deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { DEFAULT_SETTINGS, taskEmail, type JudgingSettings, type TaskLine } from './emails';
import { Mk, type Mark } from './marks';
import { DEFAULT_MAX_LOAD, TAGS, TAG_LABEL, parseRoster, type JudgeInput } from './roster';
import { useCollection, useDoc, type Row } from './useCollection';
import { Copy } from './Copy';

const who = () => auth.currentUser?.email ?? 'chair';

/** Put back what the judge's record said before the last "Mark sent". */
async function undoSend(judge: Row) {
  const prev = judge.lastSend;
  await updateDoc(doc(db, 'judges', judge.id), {
    emailedAt: prev?.at ?? deleteField(),
    emailedBy: prev?.by ?? deleteField(),
    emailedTaskIds: prev?.ids ?? [],
    lastSend: deleteField(),
  });
}
const day = (iso?: string) => (iso ? String(iso).replace('T', ' ').slice(0, 16) : '');

/** Judge roster, task emails to send and judging settings. */
export default function JudgesPage() {
  const judges = useCollection('judges');
  const tasks = useCollection('tasks');
  const links = useCollection('taskLinks');
  const subs = useCollection('submissions');
  const settingsDoc = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  const [justSent, setJustSent] = useState<string[]>([]);
  if (!judges || !tasks || !links || !subs || settingsDoc === undefined) return <p>Loading…</p>;
  const settings: JudgingSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc ?? {}) };
  const appName = new Map(subs.map((s) => [s.id, String(s.app_name ?? '')]));
  const linkOf = new Map(links.map((l) => [l.id, String(l.url)]));
  const tasksOf = (jid: string) => tasks.filter((t) => t.judgeId === jid && t.state !== 'cancelled');
  const openTasksOf = (jid: string) => tasksOf(jid).filter((t) => t.state === 'open');
  const unsentOf = (j: Row) => openTasksOf(j.id).filter((t) => !(j.emailedTaskIds ?? []).includes(t.id));
  const lineOf = (t: Row): TaskLine => ({ submissionId: t.submissionId, appName: appName.get(t.submissionId) ?? '', url: linkOf.get(t.id) ?? '(no link)' });
  const active = judges.filter((j) => !j.inactive);
  const inactive = judges.filter((j) => j.inactive);
  const toSend = active.filter((j) => unsentOf(j).length > 0);
  const hasTasks = tasks.some((t) => t.state !== 'cancelled');

  const roster = (list: Row[]) => (
    <table className="grid">
      <thead>
        <tr>
          <th>Judge</th>
          <th>Expertise</th>
          <th>Institution</th>
          <th>Load</th>
          <th>Conflicts</th>
          <th className="mark-col">Email</th>
        </tr>
      </thead>
      <tbody>
        {list.map((j) => {
          const ts = tasksOf(j.id);
          const load = ts.filter((t) => t.state !== 'returned').length;
          const unsent = unsentOf(j).length;
          const mark: Mark = openTasksOf(j.id).length === 0 ? 'none' : unsent ? 'warning' : 'passed';
          const why = mark === 'none' ? 'No open tasks.' : unsent ? `${unsent} link${unsent === 1 ? '' : 's'} not emailed yet.` : `Sent ${day(j.emailedAt)}${j.emailedBy ? ` by ${j.emailedBy}` : ''}.`;
          const isOpen = open === j.id;
          return (
            <Fragment key={j.id}>
              <tr className={`clickable${isOpen ? ' open' : ''}`} onClick={() => setOpen(isOpen ? null : j.id)}>
                <td>
                  <button className="link row-toggle" aria-expanded={isOpen}>
                    {j.name}
                  </button>
                  <div className="small">{j.email}</div>
                </td>
                <td>{(j.tags ?? []).map((t: string) => TAG_LABEL[t] ?? t).join(', ')}</td>
                <td>{j.institution}</td>
                <td className={load > j.maxLoad ? 'over' : ''}>
                  {load} / {j.maxLoad}
                </td>
                <td className="small">
                  {(j.conflicts ?? []).map((c: string) => (
                    <div key={c}>
                      {c} {appName.get(c)}
                    </div>
                  ))}
                </td>
                <td className="mark-col" title={why}>
                  <Mk m={mark} />
                  <span className="sr-only">{why}</span>
                </td>
              </tr>
              {isOpen && (
                <tr className="detail">
                  <td colSpan={6}>
                    <JudgePanel judge={j} tasks={ts} appName={appName} existing={judges} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <>
      <h1>Judges</h1>

      {hasTasks && (
        <section className="to-send">
          <h2>Emails to send</h2>
          {justSent
            .map((id) => judges.find((j) => j.id === id))
            .filter((j): j is Row => !!j && !!j.lastSend && unsentOf(j).length === 0)
            .map((j) => (
              <p key={j.id} className="sent-note" role="status">
                <Mk m="passed" /> Marked sent to {j.name} {j.emailedBy ? `by ${j.emailedBy}` : ''}.{' '}
                <button
                  className="link"
                  onClick={async () => {
                    await undoSend(j);
                    setJustSent((l) => l.filter((x) => x !== j.id));
                  }}
                >
                  Undo
                </button>
              </p>
            ))}
          {toSend.length === 0 ? (
            <p>
              <Mk m="passed" /> Every judge with open tasks has been emailed their links.
            </p>
          ) : (
            toSend.map((j) => <SendRow key={j.id} onSent={() => setJustSent((l) => [...l, j.id])} judge={j} unsent={unsentOf(j)} open={openTasksOf(j.id)} lineOf={lineOf} settings={settings} />)
          )}
        </section>
      )}

      <h2>Roster</h2>
      {active.length === 0 ? <p className="muted">No judges yet. Add them below.</p> : roster(active)}
      {inactive.length > 0 && (
        <details className="history">
          <summary>Inactive ({inactive.length})</summary>
          {roster(inactive)}
        </details>
      )}

      <details className="history" open={judges.length === 0}>
        <summary>Add judges</summary>
        <AddJudges existing={judges} />
      </details>
      <details className="history">
        <summary>Email and link settings</summary>
        <Settings value={settings} />
      </details>
    </>
  );
}

/** One judge waiting for their task email: the draft, copy buttons and Mark sent. */
function SendRow({ judge, unsent, open, lineOf, settings, onSent }: { onSent: () => void; judge: Row; unsent: Row[]; open: Row[]; lineOf: (t: Row) => TaskLine; settings: JudgingSettings }) {
  const [show, setShow] = useState(false);
  // The email lists every open task, so a judge given more later gets the full set again.
  const draft = taskEmail(judge.name, open.map(lineOf), settings);
  const already = open.length - unsent.length;
  async function markSent() {
    await updateDoc(doc(db, 'judges', judge.id), {
      emailedAt: new Date().toISOString(),
      emailedBy: who(),
      emailedTaskIds: [...new Set([...(judge.emailedTaskIds ?? []), ...open.map((t) => t.id)])],
      lastSend: { at: judge.emailedAt ?? null, by: judge.emailedBy ?? null, ids: judge.emailedTaskIds ?? [] },
    });
    onSent();
  }
  return (
    <div className="send-card">
      <div className="send-head">
        <div>
          <strong>{judge.name}</strong> <span className="small">{judge.email}</span>
          <div className="small">
            {unsent.length} new link{unsent.length === 1 ? '' : 's'}: {unsent.map((t) => t.submissionId).join(', ')}
            {already > 0 && ` (the email also repeats ${already} already sent)`}
          </div>
        </div>
        <div className="send-actions">
          <button className="link" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? 'Hide email' : 'Show email'}
          </button>
          <button className="primary" onClick={markSent}>
            Mark sent
          </button>
        </div>
      </div>
      <div className="copy-row">
        <Copy text={judge.email} label="Copy address" /> <Copy text={draft.subject} label="Copy subject" /> <Copy text={draft.body} label="Copy body" />
        <span className="small">Send from {settings.fromAddress}</span>
      </div>
      {show && (
        <div className="draft">
          <p className="small">
            <strong>Subject:</strong> {draft.subject}
          </p>
          <pre>{draft.body}</pre>
        </div>
      )}
    </div>
  );
}

/** Row panel: edit a judge, see their tasks, undo a send, set inactive. */
function JudgePanel({ judge, tasks, appName, existing }: { judge: Row; tasks: Row[]; appName: Map<string, string>; existing: Row[] }) {
  const [f, setF] = useState({
    name: String(judge.name ?? ''),
    email: String(judge.email ?? ''),
    tags: (judge.tags ?? []) as string[],
    institution: String(judge.institution ?? ''),
    conflicts: (judge.conflicts ?? []).join('; '),
    maxLoad: String(judge.maxLoad ?? DEFAULT_MAX_LOAD),
  });
  const [msg, setMsg] = useState<string | null>(null);
  async function save() {
    const { judges, errors } = parseRoster(csvRow({ ...f, tags: f.tags.join('; ') }));
    if (errors.length) return setMsg(errors.join(' '));
    const j = judges[0];
    if (existing.some((e) => e.id !== judge.id && String(e.email).toLowerCase() === j.email)) return setMsg('Another judge already has that email.');
    await updateDoc(doc(db, 'judges', judge.id), { ...j });
    setMsg('Saved.');
  }
  return (
    <div className="detail-panel judge-panel">
      <section>
        <h3>Details</h3>
        <div className="form-grid">
          <label>
            Name <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <label>
            Email <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </label>
          <label>
            Institution <input value={f.institution} onChange={(e) => setF({ ...f, institution: e.target.value })} />
          </label>
          <label>
            Conflicts <input placeholder="DX-004; DX-007" value={f.conflicts} onChange={(e) => setF({ ...f, conflicts: e.target.value })} />
          </label>
          <label>
            Max load <input size={3} value={f.maxLoad} onChange={(e) => setF({ ...f, maxLoad: e.target.value })} />
          </label>
          <fieldset>
            <legend>Expertise</legend>
            {TAGS.map((t) => (
              <label key={t} className="inline">
                <input type="checkbox" checked={f.tags.includes(t)} onChange={(e) => setF({ ...f, tags: e.target.checked ? [...f.tags, t] : f.tags.filter((x) => x !== t) })} /> {TAG_LABEL[t]}
              </label>
            ))}
          </fieldset>
        </div>
        <p>
          <button onClick={save}>Save changes</button> {msg && <span className="small">{msg}</span>}
        </p>
      </section>
      <section>
        <h3>Tasks</h3>
        {tasks.length === 0 ? (
          <p className="muted">None assigned.</p>
        ) : (
          <ul className="lines">
            {tasks.map((t) => (
              <li key={t.id}>
                <Mk m={t.state === 'submitted' ? 'passed' : t.state === 'returned' ? 'failed' : 'none'} /> {t.submissionId} {appName.get(t.submissionId)}{' '}
                <span className="small">{t.state === 'submitted' ? 'review submitted' : t.state === 'returned' ? 'returned (conflict)' : (judge.emailedTaskIds ?? []).includes(t.id) ? 'open, link emailed' : 'open, link not emailed'}</span>
              </li>
            ))}
          </ul>
        )}
        {judge.emailedAt && (
          <p className="small">
            Last marked sent {day(judge.emailedAt)}
            {judge.emailedBy && ` by ${judge.emailedBy}`}. {judge.lastSend && <button className="link" onClick={() => undoSend(judge)}>Undo</button>}
          </p>
        )}
      </section>
      <section className="danger">
        <button onClick={() => updateDoc(doc(db, 'judges', judge.id), { inactive: !judge.inactive })}>{judge.inactive ? 'Reactivate judge' : 'Set inactive'}</button>
        <span className="small"> Inactive judges get no new tasks. Their existing tasks stay.</span>
      </section>
    </div>
  );
}

const csvRow = (v: { name: string; email: string; tags: string; institution: string; conflicts: string; maxLoad: string }) =>
  [v.name, v.email, v.tags, v.institution, v.conflicts, v.maxLoad].map((x) => `"${x.replace(/"/g, '""')}"`).join(',');

function AddJudges({ existing }: { existing: Row[] }) {
  const empty = { name: '', email: '', tags: '', institution: '', conflicts: '', maxLoad: String(DEFAULT_MAX_LOAD) };
  const [one, setOne] = useState(empty);
  const [csv, setCsv] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  async function save(list: JudgeInput[]) {
    let added = 0;
    let updated = 0;
    for (const j of list) {
      const found = existing.find((e) => String(e.email).toLowerCase() === j.email);
      if (found) {
        await updateDoc(doc(db, 'judges', found.id), { ...j, conflicts: [...new Set([...(found.conflicts ?? []), ...j.conflicts])] });
        updated++;
      } else {
        await addDoc(collection(db, 'judges'), { ...j, createdAt: serverTimestamp() });
        added++;
      }
    }
    return `${added} added, ${updated} updated.`;
  }

  return (
    <div className="add-judges">
      <h3>Paste rows</h3>
      <p className="small">One judge per line: name, email, expertise (technical; ux; accessibility; other), institution, conflicts, max load. A judge whose email is already listed is updated.</p>
      <textarea aria-label="Paste judges" rows={5} value={csv} onChange={(e) => setCsv(e.target.value)} />
      <p>
        <button
          onClick={async () => {
            const { judges, errors } = parseRoster(csv);
            setMsg([await save(judges), ...errors].join(' '));
            if (!errors.length) setCsv('');
          }}
          disabled={!csv.trim()}
        >
          Add pasted judges
        </button>
      </p>
      <h3>Or add one</h3>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          const { judges, errors } = parseRoster(csvRow(one));
          if (errors.length) return setMsg(errors.join(' '));
          setMsg(await save(judges));
          setOne(empty);
        }}
      >
        <label>
          Name <input value={one.name} onChange={(e) => setOne({ ...one, name: e.target.value })} />
        </label>
        <label>
          Email <input value={one.email} onChange={(e) => setOne({ ...one, email: e.target.value })} />
        </label>
        <label>
          Expertise
          <select value={one.tags} onChange={(e) => setOne({ ...one, tags: e.target.value })}>
            <option value="">Choose…</option>
            {TAGS.map((t) => (
              <option key={t} value={t}>
                {TAG_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Institution <input value={one.institution} onChange={(e) => setOne({ ...one, institution: e.target.value })} />
        </label>
        <label>
          Conflicts <input placeholder="DX-004; DX-007" value={one.conflicts} onChange={(e) => setOne({ ...one, conflicts: e.target.value })} />
        </label>
        <label>
          Max load <input size={3} value={one.maxLoad} onChange={(e) => setOne({ ...one, maxLoad: e.target.value })} />
        </label>
        <div>
          <button className="primary">Add judge</button>
        </div>
      </form>
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

function Settings({ value }: { value: JudgingSettings }) {
  const [s, setS] = useState(value);
  const [saved, setSaved] = useState(false);
  const field = (k: keyof JudgingSettings, label: string, hint?: string) => (
    <label>
      {label}
      {hint && <span className="small"> {hint}</span>}
      <input value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
    </label>
  );
  return (
    <div className="form-grid settings">
      {field('siteUrl', 'Task link address', 'Only new links use a change; links already made keep their address.')}
      {field('deadline', 'Review deadline, as written in emails')}
      {field('guideUrl', "Judges' guide link")}
      {field('fromAddress', 'Send from')}
      {field('signature', 'Signature')}
      <div>
        <button
          onClick={async () => {
            await setDoc(doc(db, 'config/judging'), s, { merge: true });
            setSaved(true);
          }}
        >
          Save settings
        </button>{' '}
        {saved && <span className="small">Saved.</span>}
      </div>
    </div>
  );
}
