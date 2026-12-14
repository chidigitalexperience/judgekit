import { Fragment, useState } from 'react';
import { addDoc, collection, deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { DEFAULT_SETTINGS, DEFAULT_TASK_BODY, DEFAULT_TASK_SUBJECT, TASK_PLACEHOLDERS, mergeCsv, taskEmail, templateProblems, type JudgingSettings, type TaskLine } from './emails';
import { Mk, type Mark } from './marks';
import { DEFAULT_MAX_LOAD, TAGS, TAG_LABEL, parseRoster, type JudgeInput } from './roster';
import { useCollection, useDoc, type Row } from './useCollection';
import { EmailCard } from './EmailCard';
import { AppIcon } from '../AppIcon';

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
  // What the last download held: judge id → the task ids its email listed.
  const [exported, setExported] = useState<{ id: string; ids: string[] }[] | null>(null);
  if (!judges || !tasks || !links || !subs || settingsDoc === undefined) return <p>Loading…</p>;
  const settings: JudgingSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc ?? {}) };
  const appName = new Map(subs.map((s) => [s.id, String(s.app_name ?? '')]));
  const iconSha = new Map(subs.map((s) => [s.id, s.icon_copy?.sha as string | undefined]));
  const linkOf = new Map(links.map((l) => [l.id, String(l.url)]));
  const tasksOf = (jid: string) => tasks.filter((t) => t.judgeId === jid && t.state !== 'cancelled');
  const openTasksOf = (jid: string) => tasksOf(jid).filter((t) => t.state === 'open');
  const unsentOf = (j: Row) => openTasksOf(j.id).filter((t) => !(j.emailedTaskIds ?? []).includes(t.id));
  const lineOf = (t: Row): TaskLine => ({ submissionId: t.submissionId, appName: appName.get(t.submissionId) ?? '', url: linkOf.get(t.id) ?? '(no link)' });
  const active = judges.filter((j) => !j.inactive);
  const inactive = judges.filter((j) => j.inactive);
  const toSend = active.filter((j) => unsentOf(j).length > 0);
  const hasTasks = tasks.some((t) => t.state !== 'cancelled');

  function downloadMerge() {
    const csv = mergeCsv(toSend.map((j) => ({ name: j.name, email: j.email, draft: taskEmail(j.name, openTasksOf(j.id).map(lineOf), settings) })));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `task-emails-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    setExported(toSend.map((j) => ({ id: j.id, ids: openTasksOf(j.id).map((t) => t.id) })));
  }

  /** Mark sent only what the downloaded file held, so a task added since stays unsent. */
  async function markExportedSent() {
    if (!exported) return;
    const at = new Date().toISOString();
    for (const e of exported) {
      const j = judges!.find((x) => x.id === e.id);
      if (!j) continue;
      await updateDoc(doc(db, 'judges', j.id), {
        emailedAt: at,
        emailedBy: who(),
        emailedTaskIds: [...new Set([...(j.emailedTaskIds ?? []), ...e.ids])],
        lastSend: { at: j.emailedAt ?? null, by: j.emailedBy ?? null, ids: j.emailedTaskIds ?? [] },
      });
    }
    setJustSent((l) => [...l, ...exported.map((e) => e.id)]);
    setExported(null);
  }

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
                      <AppIcon id={c} name={appName.get(c) ?? ''} sha={iconSha.get(c)} size="sm" />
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
                    <JudgePanel judge={j} tasks={ts} appName={appName} iconSha={iconSha} existing={judges} />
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
            <>
              <div className="merge-bar">
                <p>
                  <button onClick={downloadMerge}>Download all {toSend.length} as CSV for mail merge</button>{' '}
                  <span className="small">One row per judge: name, first_name, email, subject, body. It holds every judge's personal links: keep it on your machine and delete it after sending.</span>
                </p>
                {exported && (
                  <p role="status">
                    Downloaded {exported.length} email{exported.length === 1 ? '' : 's'}. Once the merge has sent them:{' '}
                    <button className="primary" onClick={markExportedSent}>
                      Mark all {exported.length} sent
                    </button>
                  </p>
                )}
              </div>
              {toSend.map((j) => <SendRow key={j.id} onSent={() => setJustSent((l) => [...l, j.id])} judge={j} unsent={unsentOf(j)} open={openTasksOf(j.id)} lineOf={lineOf} settings={settings} />)}
            </>
          )}
        </section>
      )}

      <details className="history">
        <summary>Edit the email text{settings.taskBody?.trim() || settings.taskSubject?.trim() ? ' (edited)' : ''}</summary>
        <EmailText value={settings} sample={toSend[0] ? { name: toSend[0].name, tasks: openTasksOf(toSend[0].id).map(lineOf) } : undefined} />
      </details>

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
    <EmailCard
      name={judge.name}
      email={judge.email}
      info={
        <>
          {unsent.length} new link{unsent.length === 1 ? '' : 's'}: {unsent.map((t) => t.submissionId).join(', ')}
          {already > 0 && ` (the email also repeats ${already} already sent)`}
        </>
      }
      draft={draft}
      fromAddress={settings.fromAddress}
      actionLabel="Mark sent"
      onMark={markSent}
    />
  );
}

/** Row panel: edit a judge, see their tasks, undo a send, set inactive. */
function JudgePanel({ judge, tasks, appName, iconSha, existing }: { judge: Row; tasks: Row[]; appName: Map<string, string>; iconSha: Map<string, string | undefined>; existing: Row[] }) {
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
                <Mk m={t.state === 'submitted' ? 'passed' : t.state === 'returned' ? 'failed' : 'none'} /> <AppIcon id={t.submissionId} name={appName.get(t.submissionId) ?? ''} sha={iconSha.get(t.submissionId)} size="sm" />
                {t.submissionId} {appName.get(t.submissionId)}{' '}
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
      {field('fromAddress', 'Send from')}
      {field('signature', 'Signature')}
      <div>
        <button
          onClick={async () => {
            const { siteUrl, deadline, fromAddress, signature } = s;
            await setDoc(doc(db, 'config/judging'), { siteUrl, deadline, fromAddress, signature }, { merge: true });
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

/** The task email's subject and text, with placeholders and a preview. */
function EmailText({ value, sample }: { value: JudgingSettings; sample?: { name: string; tasks: TaskLine[] } }) {
  const [subject, setSubject] = useState(value.taskSubject?.trim() || DEFAULT_TASK_SUBJECT);
  const [body, setBody] = useState(value.taskBody?.trim() ? value.taskBody : DEFAULT_TASK_BODY);
  const [msg, setMsg] = useState<string | null>(null);
  const problems = templateProblems(subject, body);
  const blocking = !subject.trim() || !/\{tasks\}/.test(body);
  const ex = sample ?? {
    name: 'Ada Lovelace',
    tasks: [
      { submissionId: 'DX-001', appName: 'Example App', url: `${value.siteUrl}/t/…` },
      { submissionId: 'DX-002', appName: 'Another App', url: `${value.siteUrl}/t/…` },
    ],
  };
  const preview = taskEmail(ex.name, ex.tasks, { ...value, taskSubject: subject, taskBody: body });
  const isDefault = subject === DEFAULT_TASK_SUBJECT && body === DEFAULT_TASK_BODY;
  async function save() {
    // Store nothing when it matches the default, so later changes to the default still apply.
    await setDoc(doc(db, 'config/judging'), isDefault ? { taskSubject: deleteField(), taskBody: deleteField() } : { taskSubject: subject, taskBody: body }, { merge: true });
    setMsg('Saved. Every draft, copy button and CSV download now uses this text.');
  }
  return (
    <div className="email-text">
      <p className="small">
        Words in braces are filled in for each judge:{' '}
        {TASK_PLACEHOLDERS.map(([k, what], i) => (
          <span key={k}>
            {i > 0 && '; '}
            <code>{`{${k}}`}</code> {what}
          </span>
        ))}
        .
      </p>
      <label>
        Subject <input value={subject} onChange={(e) => (setSubject(e.target.value), setMsg(null))} />
      </label>
      <label>
        Text <textarea rows={22} value={body} onChange={(e) => (setBody(e.target.value), setMsg(null))} />
      </label>
      {problems.length > 0 && (
        <ul className="notice">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <p>
        <button className="primary" onClick={save} disabled={blocking}>
          Save email text
        </button>{' '}
        <button disabled={isDefault} onClick={() => (setSubject(DEFAULT_TASK_SUBJECT), setBody(DEFAULT_TASK_BODY), setMsg(null))}>
          Back to the default text
        </button>{' '}
        {msg && (
          <span className="small" role="status">
            {msg}
          </span>
        )}
      </p>
      <div className="draft">
        <p className="small">
          <strong>Preview{sample ? ` for ${sample.name}` : ' (example judge)'}. Subject:</strong> {preview.subject}
        </p>
        <pre>{preview.body}</pre>
      </div>
    </div>
  );
}
