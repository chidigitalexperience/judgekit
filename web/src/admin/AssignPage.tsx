import { useState } from 'react';
import { doc, updateDoc, writeBatch } from 'firebase/firestore';
import { Link } from 'react-router';
import { db } from '../firebase';
import { cancelTask, confirmAssignment, planAssignment, type Pair, type PlanResult } from './callables';
import { Copy } from './Copy';
import { eligible } from './hurdles';
import { Mk, type Mark } from './marks';
import { TAG_LABEL } from './roster';
import { useCollection, type Row } from './useCollection';
import { AppIcon } from '../AppIcon';

const same = (a: Pair, b: Pair) => a.submissionId === b.submissionId && a.judgeId === b.judgeId;
const isTech = (j?: Row) => (j?.tags ?? []).includes('technical');
const isUx = (j?: Row) => (j?.tags ?? []).some((t: string) => t === 'ux' || t === 'accessibility');

const STATE: Record<string, { mark: Mark; label: string }> = {
  open: { mark: 'none', label: 'open' },
  submitted: { mark: 'passed', label: 'review submitted' },
  returned: { mark: 'failed', label: 'returned: does not count' },
};

/** Assignment: one row per assignable entry with its judges; plan, adjust, then create the tasks and links. */
export default function AssignPage() {
  const subs = useCollection('submissions');
  const judges = useCollection('judges');
  const tasks = useCollection('tasks');
  const links = useCollection('taskLinks');
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [pins, setPins] = useState<Pair[]>([]);
  const [blocks, setBlocks] = useState<Pair[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (!subs || !judges || !tasks || !links) return <p>Loading…</p>;

  const judge = new Map(judges.map((j) => [j.id, j]));
  const link = new Map(links.map((l) => [l.id, String(l.url)]));
  const ready = subs.filter(eligible);
  const live = tasks.filter((t) => t.state === 'open' || t.state === 'submitted');
  const proposals = plan?.proposals ?? [];
  const loadOf = (jid: string) => live.filter((t) => t.judgeId === jid).length + proposals.filter((p) => p.judgeId === jid).length;
  const jname = (jid: string) => String(judge.get(jid)?.name ?? jid);

  async function replan(p = pins, b = blocks) {
    setBusy(true);
    setMsg(null);
    try {
      setPlan((await planAssignment({ pins: p, blocks: b })).data);
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function discard() {
    setPlan(null);
    setPins([]);
    setBlocks([]);
  }
  async function create() {
    if (!plan) return;
    setBusy(true);
    try {
      const { data } = await confirmAssignment({ pairs: plan.proposals.map(({ submissionId, judgeId }) => ({ submissionId, judgeId })), pinned: pins });
      setMsg(
        `Created ${data.created} task${data.created === 1 ? '' : 's'} and ${data.created === 1 ? 'its link' : 'their links'}. Email them from the Judges page.` +
          (data.refused.length ? ` Not created: ${data.refused.map((r) => `${r.submissionId} / ${jname(r.judgeId)}: ${r.why}`).join('; ')}.` : ''),
      );
      discard();
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Set every ready entry's target at once, then re-plan if a plan is showing. */
  async function setAll(n: 2 | 3) {
    setBusy(true);
    setMsg(null);
    try {
      const b = writeBatch(db);
      for (const s of ready) b.update(doc(db, 'submissions', s.id), { reviewTarget: n });
      await b.commit();
    } catch (err) {
      setMsg((err as Error).message);
      setBusy(false);
      return;
    }
    // replan sets and clears busy itself.
    if (plan) await replan();
    else setBusy(false);
  }
  const keep = (p: Pair) => {
    const kept = pins.some((x) => same(x, p));
    const next = kept ? pins.filter((x) => !same(x, p)) : [...pins, p];
    setPins(next);
    if (kept) replan(next, blocks);
  };
  const notThis = (p: Pair) => {
    const b = [...blocks, p];
    const pp = pins.filter((x) => !same(x, p));
    setBlocks(b);
    setPins(pp);
    replan(pp, b);
  };
  const addJudge = (submissionId: string, judgeId: string) => {
    const p = { submissionId, judgeId };
    const next = [...pins.filter((x) => !same(x, p)), p];
    const b = blocks.filter((x) => !same(x, p));
    setPins(next);
    setBlocks(b);
    replan(next, b);
  };

  return (
    <>
      <div className="page-head">
        <h1>Assignment</h1>
        <button className="primary" onClick={() => replan()} disabled={busy}>
          {busy ? 'Working…' : plan ? 'Plan again' : 'Plan assignments'}
        </button>
      </div>
      <p className="small">
        Entries that passed hurdle review. Planning proposes judges for every entry below its target; nothing is created until you confirm.
      </p>
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
      {ready.length === 0 ? (
        <p className="muted">
          No entries are ready yet. Decide them on <Link to="/admin/hurdles">Hurdles</Link>.
        </p>
      ) : (
        <>
        <p className="small">
          Judges wanted for every entry:{' '}
          <span className="seg" role="group" aria-label="Judges wanted for every entry">
            {([2, 3] as const).map((n) => (
              <button key={n} disabled={busy} aria-pressed={ready.every((s) => (s.reviewTarget === 3 ? 3 : 2) === n)} onClick={() => setAll(n)}>
                {n}
              </button>
            ))}
          </span>{' '}
          You can still change single entries below.
        </p>
        <table className="grid assign">
          <thead>
            <tr>
              <th>App</th>
              <th>Judges wanted</th>
              <th>Judges</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {ready.map((s) => {
              const target = s.reviewTarget === 3 ? 3 : 2;
              const mine = tasks.filter((t) => t.submissionId === s.id && t.state !== 'cancelled');
              const props = proposals.filter((p) => p.submissionId === s.id);
              const counted = [...mine.filter((t) => t.state !== 'returned').map((t) => t.judgeId), ...props.map((p) => p.judgeId)];
              const short = target - counted.length;
              const unfilled = plan?.unfilled.find((u) => u.submissionId === s.id);
              const pinErrors = plan?.pinErrors.filter((e) => e.submissionId === s.id) ?? [];
              const onIt = new Set([...mine.map((t) => t.judgeId), ...props.map((p) => p.judgeId)]);
              const noTech = counted.length >= 2 && !counted.some((j) => isTech(judge.get(j)));
              const noUx = counted.length >= 2 && !counted.some((j) => isUx(judge.get(j)));
              const handWarn = props.some((p) => p.warnings?.length);
              const status: Mark = short > 0 || noTech || noUx || handWarn ? 'warning' : 'passed';
              return (
                <tr key={s.id}>
                  <td>
                    <AppIcon id={s.id} name={s.app_name ?? ''} sha={s.icon_copy?.sha} size="sm" /><Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> {s.app_name}
                    <div className="small">{s.team}</div>
                  </td>
                  <td>
                    <div className="seg" role="group" aria-label={`Judges wanted for ${s.id}`}>
                      {[2, 3].map((n) => (
                        <button key={n} aria-pressed={target === n} onClick={() => updateDoc(doc(db, 'submissions', s.id), { reviewTarget: n })}>
                          {n}
                        </button>
                      ))}
                    </div>
                  </td>
                  <td>
                    <ul className="lines judges">
                      {mine.map((t) => (
                        <li key={t.id} className={t.state === 'returned' ? 'returned' : ''}>
                          <Mk m={STATE[t.state]?.mark ?? 'none'} />
                          <span className="who">{jname(t.judgeId)}</span>
                          <span className="small">{STATE[t.state]?.label ?? t.state}</span>
                          <span className="acts">
                            {link.get(t.id) && t.state === 'open' && <Copy text={link.get(t.id)!} label="Copy link" />}
                            {t.state === 'open' && (
                              <button
                                className="link"
                                onClick={async () => {
                                  if (window.confirm(`Cancel ${jname(t.judgeId)}'s task for ${s.id}? Their link stops working.`)) await cancelTask({ taskId: t.id });
                                }}
                              >
                                Cancel task
                              </button>
                            )}
                          </span>
                        </li>
                      ))}
                      {props.map((p) => {
                        const kept = pins.some((x) => same(x, p));
                        const j = judge.get(p.judgeId);
                        return (
                          <li key={p.judgeId} className="proposed">
                            <span className="new-tag">new</span>
                            <span className="who">{jname(p.judgeId)}</span>
                            <span className="small">
                              {(j?.tags ?? []).map((t: string) => TAG_LABEL[t] ?? t).join(', ')} · {j?.institution}
                            </span>
                            <span className="acts">
                              <button className="link" aria-pressed={kept} onClick={() => keep(p)} title="Keep this judge when planning again">
                                {kept ? 'Kept' : 'Keep'}
                              </button>
                              <button className="link" onClick={() => notThis(p)} disabled={busy}>
                                Not this judge
                              </button>
                            </span>
                            {p.warnings?.length ? (
                              <span className="warn-line">
                                <Mk m="warning" /> Added by hand despite: {p.warnings.join('; ')}
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                    {pinErrors.map((e) => (
                      <p key={e.judgeId} className="small flag">
                        Can't add {jname(e.judgeId)}: {e.why}.
                      </p>
                    ))}
                    <select
                      aria-label={`Add a judge to ${s.id}`}
                      value=""
                      disabled={busy}
                      onChange={(e) => e.target.value && addJudge(s.id, e.target.value)}
                    >
                      <option value="">Add a judge…</option>
                      {judges
                        .filter((j) => !j.inactive && !onIt.has(j.id))
                        .map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.name} ({loadOf(j.id)}/{j.maxLoad}) {(j.tags ?? []).map((t: string) => TAG_LABEL[t] ?? t).join(', ')}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td>
                    <div className="status-line">
                      <Mk m={status} />
                      <span>{short > 0 ? `Short by ${short}` : 'Covered'}</span>
                    </div>
                    {(noTech || noUx) && <div className="small">No {noTech ? 'technical' : 'UX or accessibility'} judge.</div>}
                    {handWarn && <div className="small">A judge added by hand breaks a rule: see the warning.</div>}
                    {short > 0 && !plan && <div className="small">Plan to propose judges.</div>}
                    {short > 0 && unfilled?.ruledOut && (
                      <div className="small">
                        {unfilled.ruledOut.length === 0
                          ? 'No other active judges.'
                          : `Ruled out: ${unfilled.ruledOut.map((r) => `${jname(r.judgeId)} (${r.why})`).join(', ')}.`}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </>
      )}

      {plan && (
        <div className="plan-bar">
          <span>
            {proposals.length === 0
              ? 'The plan proposes nothing new.'
              : `${proposals.length} new pairing${proposals.length === 1 ? '' : 's'} proposed${plan.unfilled.length ? `; ${plan.unfilled.length} ${plan.unfilled.length === 1 ? 'entry' : 'entries'} still short` : ''}.`}
          </span>
          <button onClick={discard} disabled={busy}>
            Discard plan
          </button>
          <button className="primary" onClick={create} disabled={busy || proposals.length === 0}>
            Create {proposals.length} task{proposals.length === 1 ? '' : 's'} and {proposals.length === 1 ? 'its link' : 'their links'}
          </button>
        </div>
      )}
    </>
  );
}
