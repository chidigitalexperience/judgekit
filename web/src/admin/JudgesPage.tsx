import { useState } from 'react';
import { addDoc, collection, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { DEFAULT_SETTINGS, reminderEmail, taskEmail, type JudgingSettings, type TaskLine } from './emails';
import { DEFAULT_MAX_LOAD, TAGS, TAG_LABEL, normaliseTags, parseRoster, type JudgeInput } from './roster';
import { useCollection, useDoc, type Row } from './useCollection';
import { Copy } from './Copy';

/** Judge roster, email drafts and judging settings. */
export default function JudgesPage() {
  const judges = useCollection('judges');
  const tasks = useCollection('tasks');
  const links = useCollection('taskLinks');
  const subs = useCollection('submissions');
  const settingsDoc = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  if (!judges || !tasks || !links || !subs || settingsDoc === undefined) return <p>Loading…</p>;
  const settings: JudgingSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc ?? {}) };
  const appName = new Map(subs.map((s) => [s.id, String(s.app_name ?? '')]));
  const linkOf = new Map(links.map((l) => [l.id, String(l.url)]));
  const tasksOf = (jid: string) => tasks.filter((t) => t.judgeId === jid && t.state !== 'cancelled');
  const lineOf = (t: Row): TaskLine => ({ submissionId: t.submissionId, appName: appName.get(t.submissionId) ?? '', url: linkOf.get(t.id) ?? '(no link)' });

  return (
    <>
      <h1>Judges</h1>
      <p>
        {judges.length} judges · {tasks.filter((t) => t.state === 'open').length} open tasks
      </p>
      <table>
        <thead>
          <tr>
            <th>Judge</th>
            <th>Expertise</th>
            <th>Institution</th>
            <th>Max load</th>
            <th>Conflicts</th>
            <th>Tasks</th>
            <th>Email</th>
          </tr>
        </thead>
        <tbody>
          {judges.map((j) => {
            const ts = tasksOf(j.id);
            const unsent = ts.filter((t) => !(j.emailedTaskIds ?? []).includes(t.id) && t.state === 'open');
            return (
              <tr key={j.id} className={j.inactive ? 'dim' : ''}>
                <td>
                  {j.name}
                  <div className="small">{j.email}</div>
                </td>
                <td>{(j.tags ?? []).map((t: string) => TAG_LABEL[t] ?? t).join(', ')}</td>
                <td>{j.institution}</td>
                <td>{j.maxLoad}</td>
                <td className="small">{(j.conflicts ?? []).join(', ')}</td>
                <td className="small">
                  {ts.map((t) => (
                    <div key={t.id}>
                      {t.submissionId} <span className={`tag ${t.state === 'submitted' ? 'passed' : t.state === 'returned' ? 'failed' : 'none'}`}>{t.state}</span>
                    </div>
                  ))}
                </td>
                <td>
                  {unsent.length > 0 && <span className="tag flag">{unsent.length} not yet emailed</span>}
                  {j.emailedAt && <div className="small">sent {String(j.emailedAt).slice(0, 10)}</div>}
                  <button className="link" onClick={() => setOpen(open === j.id ? null : j.id)}>
                    {open === j.id ? 'Close' : 'Drafts'}
                  </button>
                  <button className="link" onClick={() => updateDoc(doc(db, 'judges', j.id), { inactive: !j.inactive })}>
                    {j.inactive ? 'Reactivate' : 'Set inactive'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {open && judges.find((j) => j.id === open) && (
        <Drafts judge={judges.find((j) => j.id === open)!} tasks={tasksOf(open)} lineOf={lineOf} settings={settings} />
      )}

      <AddJudge existing={judges} />
      <Settings value={settings} />
    </>
  );
}

function Drafts({ judge, tasks, lineOf, settings }: { judge: Row; tasks: Row[]; lineOf: (t: Row) => TaskLine; settings: JudgingSettings }) {
  const openTasks = tasks.filter((t) => t.state === 'open');
  const task = taskEmail(judge.name, openTasks.map(lineOf), settings);
  const reminder = reminderEmail(judge.name, openTasks.map(lineOf), settings);
  return (
    <section className="notice">
      <h2>Drafts for {judge.name}</h2>
      <p className="small">
        Send from {settings.fromAddress} to {judge.email} <Copy text={judge.email} label="Copy address" />
      </p>
      {openTasks.length === 0 ? (
        <p className="muted">No open tasks.</p>
      ) : (
        <>
          <h3>Task email</h3>
          <p>
            <Copy text={task.subject} label="Copy subject" /> <Copy text={task.body} label="Copy body" />{' '}
            <button
              onClick={() =>
                updateDoc(doc(db, 'judges', judge.id), {
                  emailedAt: new Date().toISOString(),
                  emailedTaskIds: [...new Set([...(judge.emailedTaskIds ?? []), ...openTasks.map((t) => t.id)])],
                })
              }
            >
              Mark sent
            </button>
          </p>
          <p className="small">{task.subject}</p>
          <textarea readOnly rows={18} cols={90} value={task.body} />
          <h3>Reminder</h3>
          <p>
            <Copy text={reminder.subject} label="Copy subject" /> <Copy text={reminder.body} label="Copy body" />
          </p>
          <textarea readOnly rows={10} cols={90} value={reminder.body} />
        </>
      )}
    </section>
  );
}

function AddJudge({ existing }: { existing: Row[] }) {
  const [one, setOne] = useState({ name: '', email: '', tags: '', institution: '', conflicts: '', maxLoad: String(DEFAULT_MAX_LOAD) });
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
    <>
      <h2>Add judges</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const row = [one.name, one.email, one.tags, one.institution, one.conflicts, one.maxLoad].map((v) => `"${v.replace(/"/g, '""')}"`).join(',');
          const { judges, errors } = parseRoster(row);
          if (errors.length) return setMsg(errors.join(' '));
          setMsg(await save(judges));
          setOne({ name: '', email: '', tags: '', institution: '', conflicts: '', maxLoad: String(DEFAULT_MAX_LOAD) });
        }}
      >
        <input aria-label="Name" placeholder="Name" value={one.name} onChange={(e) => setOne({ ...one, name: e.target.value })} />
        <input aria-label="Email" placeholder="Email" value={one.email} onChange={(e) => setOne({ ...one, email: e.target.value })} />
        <select aria-label="Expertise" value={normaliseTags(one.tags)[0] ?? ''} onChange={(e) => setOne({ ...one, tags: e.target.value })}>
          <option value="">Expertise…</option>
          {TAGS.map((t) => (
            <option key={t} value={t}>
              {TAG_LABEL[t]}
            </option>
          ))}
        </select>
        <input aria-label="Institution" placeholder="Institution" value={one.institution} onChange={(e) => setOne({ ...one, institution: e.target.value })} />
        <input aria-label="Conflicts" placeholder="Conflicts (DX-004; DX-007)" value={one.conflicts} onChange={(e) => setOne({ ...one, conflicts: e.target.value })} />
        <input aria-label="Max load" size={3} value={one.maxLoad} onChange={(e) => setOne({ ...one, maxLoad: e.target.value })} />
        <button className="primary">Add</button>
      </form>
      <p className="small">Or paste rows: name, email, expertise (technical; ux; accessibility; other), institution, conflicts, max load. Existing emails are updated.</p>
      <textarea aria-label="Paste judges" rows={5} cols={90} value={csv} onChange={(e) => setCsv(e.target.value)} />
      <p>
        <button
          onClick={async () => {
            const { judges, errors } = parseRoster(csv);
            setMsg([await save(judges), ...errors].join(' '));
            if (!errors.length) setCsv('');
          }}
          disabled={!csv.trim()}
        >
          Import pasted rows
        </button>
      </p>
      {msg && <p className="notice">{msg}</p>}
    </>
  );
}

function Settings({ value }: { value: JudgingSettings }) {
  const [s, setS] = useState(value);
  const [saved, setSaved] = useState(false);
  const field = (k: keyof JudgingSettings, label: string) => (
    <p>
      <label>
        {label}
        <br />
        <input size={60} value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
      </label>
    </p>
  );
  return (
    <>
      <h2>Judging settings</h2>
      {field('siteUrl', 'Task link address (new links only)')}
      {field('deadline', 'Review deadline, as written in emails')}
      {field('guideUrl', "Judges' guide link")}
      {field('fromAddress', 'Send from')}
      {field('signature', 'Signature')}
      <button
        onClick={async () => {
          await setDoc(doc(db, 'config/judging'), s, { merge: true });
          setSaved(true);
        }}
      >
        Save settings
      </button>{' '}
      {saved && <span className="small">Saved.</span>}
    </>
  );
}
