import { Fragment, useState } from 'react';
import { deleteField, doc, setDoc, updateDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { EmailCard } from './EmailCard';
import { DEFAULT_SETTINGS, reminderEmail, type JudgingSettings } from './emails';
import { Mk, type Mark } from './marks';
import { useCollection, useDoc, type Row } from './useCollection';
import { AppIcon } from '../AppIcon';

const who = () => auth.currentUser?.email ?? 'chair';
const when = (ts: { toDate?: () => Date } | null | undefined) => (ts?.toDate ? ts.toDate().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null);
const day = (iso?: string) => (iso ? String(iso).replace('T', ' ').slice(0, 16) : '');

/** Where a task stands, as a mark and a sentence for the hover text. */
function taskState(t: Row): { mark: Mark; label: string } {
  if (t.state === 'submitted') return { mark: 'passed', label: 'review submitted' };
  if (t.state === 'returned') return { mark: 'failed', label: `returned${t.returnNote ? `: ${t.returnNote}` : ''}` };
  const opened = when(t.lastOpenedAt);
  if (!opened) return { mark: 'warning', label: 'link never opened' };
  return t.conflictCheck ? { mark: 'running', label: `in progress, last opened ${opened}` } : { mark: 'none', label: `opened ${opened}, not started` };
}

async function markReminded(j: Row) {
  await updateDoc(doc(db, 'judges', j.id), {
    remindedAt: new Date().toISOString(),
    remindedBy: who(),
    lastRemind: { at: j.remindedAt ?? null, by: j.remindedBy ?? null },
  });
}
async function undoRemind(j: Row) {
  const prev = j.lastRemind;
  await updateDoc(doc(db, 'judges', j.id), { remindedAt: prev?.at ?? deleteField(), remindedBy: prev?.by ?? deleteField(), lastRemind: deleteField() });
}

/** Spec §9: who to chase, reviews against target per entry, and closing judging. */
export default function TrackingPage() {
  const subs = useCollection('submissions');
  const tasks = useCollection('tasks');
  const judges = useCollection('judges');
  const links = useCollection('taskLinks');
  const settingsDoc = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  const [justReminded, setJustReminded] = useState<string[]>([]);
  if (!subs || !tasks || !judges || !links || settingsDoc === undefined) return <p>Loading…</p>;

  const settings: JudgingSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc ?? {}) };
  const live = tasks.filter((t) => t.state !== 'cancelled');
  const judgeName = new Map(judges.map((j) => [j.id, String(j.name ?? j.id)]));
  const appName = new Map(subs.map((s) => [s.id, String(s.app_name ?? '')]));
  const linkOf = new Map(links.map((l) => [l.id, String(l.url)]));
  const assigned = subs.filter((s) => live.some((t) => t.submissionId === s.id));
  const closed = settingsDoc?.closed === true;
  const withTasks = judges.filter((j) => live.some((t) => t.judgeId === j.id));
  const chase = withTasks.filter((j) => live.some((t) => t.judgeId === j.id && t.state === 'open'));
  const done = withTasks.filter((j) => !chase.includes(j));

  const tasksOf = (jid: string) => live.filter((t) => t.judgeId === jid);
  const judgeRow = (j: Row, remind: boolean) => {
    const ts = tasksOf(j.id);
    const counted = ts.filter((t) => t.state !== 'returned');
    const submitted = ts.filter((t) => t.state === 'submitted').length;
    const isOpen = open === j.id;
    return (
      <Fragment key={j.id}>
        <tr className={isOpen ? 'open' : ''}>
          <td>
            {j.name}
            <div className="small">{j.email}</div>
          </td>
          <td>
            {submitted} / {counted.length}
          </td>
          <td>
            <span className="task-marks">
              {ts.map((t) => {
                const st = taskState(t);
                return (
                  <span key={t.id} className="task-mark" title={`${t.submissionId} ${appName.get(t.submissionId) ?? ''}: ${st.label}`}>
                    <Mk m={st.mark} />
                    <span className="small">{t.submissionId}</span>
                    <span className="sr-only">{st.label}</span>
                  </span>
                );
              })}
            </span>
          </td>
          {remind && (
            <>
              <td className="small">{j.remindedAt ? `${day(j.remindedAt)} by ${j.remindedBy}` : 'Never'}</td>
              <td>
                <button aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : j.id)}>
                  {isOpen ? 'Close' : 'Remind'}
                </button>
              </td>
            </>
          )}
        </tr>
        {remind && isOpen && (
          <tr className="detail">
            <td colSpan={5}>
              <EmailCard
                name={String(j.name ?? '')}
                email={String(j.email ?? '')}
                info={`${ts.filter((t) => t.state === 'open').length} open: ${ts
                  .filter((t) => t.state === 'open')
                  .map((t) => t.submissionId)
                  .join(', ')}`}
                draft={reminderEmail(
                  String(j.name ?? ''),
                  ts.filter((t) => t.state === 'open').map((t) => ({ submissionId: t.submissionId, appName: appName.get(t.submissionId) ?? '', url: linkOf.get(t.id) ?? '(no link)' })),
                  settings,
                )}
                fromAddress={settings.fromAddress}
                actionLabel="Mark reminded"
                onMark={async () => {
                  await markReminded(j);
                  setOpen(null);
                  setJustReminded((l) => [...l.filter((x) => x !== j.id), j.id]);
                }}
              />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <>
      {closed && (
        <p className="notice error" role="status">
          Judging is closed: task links no longer open, and judges cannot save or submit. Reopen it at the bottom of this page.
        </p>
      )}
      <h1>Tracking</h1>
      <p className="small">Reviews due {settings.deadline}.</p>

      <h2>Judges to chase</h2>
      <p className="small legend">
        {(['warning', 'none', 'running', 'passed', 'failed'] as Mark[]).map((m) => (
          <span key={m}>
            <Mk m={m} /> {{ warning: 'Never opened', none: 'Opened, not started', running: 'In progress', passed: 'Submitted', failed: 'Returned' }[m as string]}
          </span>
        ))}
      </p>
      {judges
        .filter((j) => justReminded.includes(j.id))
        .map((j) => (
          <p key={j.id} className="sent-note" role="status">
            <Mk m="passed" /> Marked reminded: {j.name}, by {j.remindedBy}.{' '}
            <button
              className="link"
              onClick={async () => {
                await undoRemind(j);
                setJustReminded((l) => l.filter((x) => x !== j.id));
              }}
            >
              Undo
            </button>
          </p>
        ))}
      {chase.length === 0 ? (
        <p className="muted">{withTasks.length ? 'Every judge has submitted every review.' : 'No tasks yet.'}</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Judge</th>
              <th>Done</th>
              <th>Tasks</th>
              <th>Last reminded</th>
              <th></th>
            </tr>
          </thead>
          <tbody>{chase.map((j) => judgeRow(j, true))}</tbody>
        </table>
      )}
      {done.length > 0 && (
        <details>
          <summary>All done ({done.length})</summary>
          <table className="grid">
            <thead>
              <tr>
                <th>Judge</th>
                <th>Done</th>
                <th>Tasks</th>
              </tr>
            </thead>
            <tbody>{done.map((j) => judgeRow(j, false))}</tbody>
          </table>
        </details>
      )}

      <h2>Entries</h2>
      {assigned.length === 0 ? (
        <p className="muted">No entries assigned yet.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>App</th>
              <th>Reviews</th>
              <th>Judges</th>
            </tr>
          </thead>
          <tbody>
            {assigned.map((s) => {
              const ts = live.filter((t) => t.submissionId === s.id);
              const submitted = ts.filter((t) => t.state === 'submitted').length;
              const target = s.reviewTarget === 3 ? 3 : 2;
              const short = target - ts.filter((t) => t.state !== 'returned').length;
              return (
                <tr key={s.id}>
                  <td>
                    <AppIcon id={s.id} name={s.app_name ?? ''} sha={s.icon_copy?.sha} size="sm" /><Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> {s.app_name}
                    <div className="small">{s.team}</div>
                  </td>
                  <td>
                    <div className="status-line">
                      <Mk m={short > 0 ? 'warning' : submitted >= target ? 'passed' : 'none'} />
                      <span>
                        {submitted} / {target}
                      </span>
                    </div>
                    {short > 0 && (
                      <div className="small">
                        Short by {short}: <Link to="/admin/assign">assign {short === 1 ? 'a judge' : 'judges'}</Link>
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="task-marks">
                      {ts.map((t) => {
                        const st = taskState(t);
                        return (
                          <span key={t.id} className="task-mark" title={`${judgeName.get(t.judgeId) ?? t.judgeId}: ${st.label}`}>
                            <Mk m={st.mark} />
                            <span className={t.state === 'returned' ? 'returned' : ''}>{judgeName.get(t.judgeId) ?? t.judgeId}</span>
                            <span className="sr-only">{st.label}</span>
                          </span>
                        );
                      })}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <h2>{closed ? 'Reopen judging' : 'Close judging'}</h2>
      <section className="danger close-judging">
        <p className="small">
          {closed
            ? 'Judging is closed. Reopening makes every task link work again, so judges can finish drafts.'
            : 'When the review period ends, close judging. Every task link stops working, including drafts not yet submitted. You can reopen it.'}
        </p>
        <button
          onClick={async () => {
            if (!window.confirm(closed ? 'Reopen judging? Task links will work again.' : 'Close judging? Every task link stops working, including drafts not yet submitted.')) return;
            await setDoc(doc(db, 'config/judging'), { closed: !closed }, { merge: true });
          }}
        >
          {closed ? 'Reopen judging' : 'Close judging'}
        </button>
      </section>
    </>
  );
}
