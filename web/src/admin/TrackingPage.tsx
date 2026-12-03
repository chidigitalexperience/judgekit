import { useState } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { db } from '../firebase';
import { Copy } from './Copy';
import { DEFAULT_SETTINGS, reminderEmail, type JudgingSettings } from './emails';
import { useCollection, useDoc, type Row } from './useCollection';

const when = (ts: { toDate?: () => Date } | null | undefined) => (ts?.toDate ? ts.toDate().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null);

/** Spec §9: reviews against target per submission, and each judge's tasks with reminders. */
export default function TrackingPage() {
  const subs = useCollection('submissions');
  const tasks = useCollection('tasks');
  const judges = useCollection('judges');
  const links = useCollection('taskLinks');
  const settingsDoc = useDoc('config/judging');
  const [reminder, setReminder] = useState<string | null>(null);
  if (!subs || !tasks || !judges || !links || settingsDoc === undefined) return <p>Loading…</p>;

  const settings: JudgingSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc ?? {}) };
  const live = tasks.filter((t) => t.state !== 'cancelled');
  const judgeName = new Map(judges.map((j) => [j.id, String(j.name ?? j.id)]));
  const appName = new Map(subs.map((s) => [s.id, String(s.app_name ?? '')]));
  const linkOf = new Map(links.map((l) => [l.id, String(l.url)]));
  const assigned = subs.filter((s) => live.some((t) => t.submissionId === s.id));
  const count = (state: string) => live.filter((t) => t.state === state).length;
  const closed = settingsDoc?.closed === true;
  const unopened = live.filter((t) => t.state === 'open' && !t.lastOpenedAt).length;

  return (
    <>
      <h1>Tracking</h1>
      <p>
        {count('submitted')} of {count('submitted') + count('open')} reviews submitted · {count('open')} open ({unopened} link{unopened === 1 ? '' : 's'} never opened) · {count('returned')} sent back
      </p>
      <p className={`notice ${closed ? 'error' : ''}`}>
        {closed ? 'Judging is closed: task links no longer open, and judges cannot save or submit.' : 'Judging is open.'}{' '}
        <button
          onClick={async () => {
            if (!window.confirm(closed ? 'Reopen judging? Task links will work again.' : 'Close judging? Every task link stops working, including drafts not yet submitted.')) return;
            await setDoc(doc(db, 'config/judging'), { closed: !closed }, { merge: true });
          }}
        >
          {closed ? 'Reopen judging' : 'Close judging'}
        </button>
      </p>

      <h2>Submissions</h2>
      <table>
        <thead>
          <tr>
            <th>Submission</th>
            <th>Reviews</th>
            <th>Judges</th>
          </tr>
        </thead>
        <tbody>
          {assigned.map((s) => {
            const ts = live.filter((t) => t.submissionId === s.id);
            const done = ts.filter((t) => t.state === 'submitted').length;
            const target = s.reviewTarget === 3 ? 3 : 2;
            const active = ts.filter((t) => t.state !== 'returned').length;
            return (
              <tr key={s.id}>
                <td>
                  <Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> {s.app_name}
                </td>
                <td>
                  <span className={`tag ${done >= target ? 'passed' : 'none'}`}>
                    {done} / {target}
                  </span>
                  {active < target && (
                    <div className="small error">
                      {target - active} judge{target - active === 1 ? '' : 's'} short: run a dry run on the <Link to="/admin/assign">Assign</Link> page to propose a replacement.
                    </div>
                  )}
                </td>
                <td className="small">
                  {ts.map((t) => (
                    <div key={t.id}>
                      {judgeName.get(t.judgeId) ?? t.judgeId}: <State t={t} />
                    </div>
                  ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Judges</h2>
      <table>
        <thead>
          <tr>
            <th>Judge</th>
            <th>Tasks</th>
            <th>Reminder</th>
          </tr>
        </thead>
        <tbody>
          {judges
            .filter((j) => live.some((t) => t.judgeId === j.id))
            .map((j) => {
              const ts = live.filter((t) => t.judgeId === j.id);
              const open = ts.filter((t) => t.state === 'open');
              const draft = reminderEmail(String(j.name ?? ''), open.map((t) => ({ submissionId: t.submissionId, appName: appName.get(t.submissionId) ?? '', url: linkOf.get(t.id) ?? '(no link)' })), settings);
              return (
                <tr key={j.id}>
                  <td>
                    {j.name}
                    <div className="small">{j.email}</div>
                  </td>
                  <td className="small">
                    {ts.map((t) => (
                      <div key={t.id}>
                        {t.submissionId} {appName.get(t.submissionId)}: <State t={t} />
                      </div>
                    ))}
                  </td>
                  <td>
                    {open.length ? (
                      <>
                        <button onClick={() => setReminder(reminder === j.id ? null : j.id)}>{reminder === j.id ? 'Close' : `Reminder (${open.length} open)`}</button>
                        {reminder === j.id && (
                          <div className="small">
                            <p>
                              To {j.email} <Copy text={String(j.email ?? '')} label="Copy address" />
                            </p>
                            <p>
                              <Copy text={draft.subject} label="Copy subject" /> <Copy text={draft.body} label="Copy body" />
                            </p>
                            <pre style={{ whiteSpace: 'pre-wrap' }}>{draft.body}</pre>
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="small">Nothing open</span>
                    )}
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </>
  );
}

function State({ t }: { t: Row }) {
  if (t.state === 'submitted') return <span className="tag passed">submitted</span>;
  if (t.state === 'returned') return <span className="tag failed">sent back{t.returnNote ? `: ${t.returnNote}` : ''}</span>;
  const opened = when(t.lastOpenedAt);
  return (
    <>
      <span className="tag none">{t.conflictCheck ? 'in progress' : 'not started'}</span> {opened ? `last opened ${opened}` : 'never opened'}
    </>
  );
}
