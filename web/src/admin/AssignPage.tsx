import { useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { db } from '../firebase';
import { cancelTask, confirmAssignment, planAssignment, type Pair, type PlanResult } from './callables';
import { eligible } from './hurdles';
import { TAG_LABEL } from './roster';
import { useCollection } from './useCollection';

const same = (a: Pair, b: Pair) => a.submissionId === b.submissionId && a.judgeId === b.judgeId;

/** Assignment: targets, a dry run with pins and blocks, confirm, and current tasks with their links. */
export default function AssignPage() {
  const subs = useCollection('submissions');
  const judges = useCollection('judges');
  const tasks = useCollection('tasks');
  const links = useCollection('taskLinks');
  const [result, setResult] = useState<PlanResult | null>(null);
  const [pins, setPins] = useState<Pair[]>([]);
  const [blocks, setBlocks] = useState<Pair[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (!subs || !judges || !tasks || !links) return <p>Loading…</p>;

  const judge = new Map(judges.map((j) => [j.id, j]));
  const link = new Map(links.map((l) => [l.id, l.url]));
  const ready = subs.filter(eligible);

  async function dryRun(p = pins, b = blocks) {
    setBusy(true);
    setMsg(null);
    try {
      setResult((await planAssignment({ pins: p, blocks: b })).data);
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!result) return;
    setBusy(true);
    try {
      const { data } = await confirmAssignment({ pairs: result.proposals.map(({ submissionId, judgeId }) => ({ submissionId, judgeId })), pinned: pins });
      setMsg(`Created ${data.created} task${data.created === 1 ? '' : 's'}.${data.refused.length ? ` Refused: ${data.refused.map((r) => `${r.submissionId}/${judge.get(r.judgeId)?.name}: ${r.why}`).join('; ')}` : ''}`);
      setResult(null);
      setPins([]);
      setBlocks([]);
    } catch (err) {
      setMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Assignment</h1>
      <p>
        {ready.length} submissions passed the hurdles · {judges.filter((j) => !j.inactive).length} active judges ·{' '}
        {tasks.filter((t) => t.state === 'open' || t.state === 'submitted').length} tasks
      </p>
      <p>
        <button className="primary" onClick={() => dryRun()} disabled={busy}>
          {busy ? 'Working…' : 'Dry run'}
        </button>
      </p>
      {msg && <p className="notice">{msg}</p>}

      {result && (
        <section>
          <h2>Dry run: {result.proposals.length} new pairings</h2>
          {result.unfilled.length > 0 && (
            <div className="notice error">
              Short of judges:
              <ul>
                {result.unfilled.map((u) => (
                  <li key={u.submissionId}>
                    {u.submissionId}: {u.missing} more needed ({u.why})
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.pinErrors.length > 0 && <p className="notice error">Pins refused: {result.pinErrors.map((p) => `${p.submissionId}/${judge.get(p.judgeId)?.name}: ${p.why}`).join('; ')}</p>}
          {result.noMix.length > 0 && <p className="small">Without both a technical and a UX/accessibility judge: {result.noMix.join(', ')}</p>}
          <table>
            <thead>
              <tr>
                <th>Submission</th>
                <th>Judge</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {result.proposals.map((p) => {
                const j = judge.get(p.judgeId);
                const pinned = pins.some((x) => same(x, p));
                return (
                  <tr key={`${p.submissionId}${p.judgeId}`}>
                    <td>{p.submissionId}</td>
                    <td>
                      {j?.name} <span className="small">{(j?.tags ?? []).map((t: string) => TAG_LABEL[t]).join(', ')} · {j?.institution}</span>
                      {p.warnings?.map((w) => (
                        <div key={w} className="small flag">
                          {w}
                        </div>
                      ))}
                    </td>
                    <td>
                      <button className="link" onClick={() => setPins(pinned ? pins.filter((x) => !same(x, p)) : [...pins, p])}>
                        {pinned ? 'Unpin' : 'Pin'}
                      </button>
                      <button
                        className="link"
                        onClick={() => {
                          const b = [...blocks, p];
                          const pp = pins.filter((x) => !same(x, p));
                          setBlocks(b);
                          setPins(pp);
                          dryRun(pp, b);
                        }}
                      >
                        Block and re-plan
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            <button className="primary" onClick={confirm} disabled={busy || !result.proposals.length}>
              Confirm {result.proposals.length} pairings and create links
            </button>{' '}
            <button onClick={() => dryRun()} disabled={busy}>
              Re-plan with pins
            </button>
          </p>
        </section>
      )}

      <h2>Submissions and their judges</h2>
      <table>
        <thead>
          <tr>
            <th>Submission</th>
            <th>Judges wanted</th>
            <th>Tasks</th>
          </tr>
        </thead>
        <tbody>
          {ready.map((s) => (
            <tr key={s.id}>
              <td>
                <Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> <span className="small">{s.app_name}</span>
              </td>
              <td>
                <select aria-label={`Judges wanted for ${s.id}`} value={s.reviewTarget === 3 ? 3 : 2} onChange={(e) => updateDoc(doc(db, 'submissions', s.id), { reviewTarget: Number(e.target.value) })}>
                  <option value={2}>2</option>
                  <option value={3}>3</option>
                </select>
              </td>
              <td>
                {tasks
                  .filter((t) => t.submissionId === s.id && t.state !== 'cancelled')
                  .map((t) => (
                    <div key={t.id}>
                      {judge.get(t.judgeId)?.name ?? t.judgeId} <span className="tag none">{t.state}</span>
                      {link.get(t.id) && (
                        <button className="link" onClick={() => navigator.clipboard.writeText(link.get(t.id))}>
                          Copy link
                        </button>
                      )}
                      {t.state === 'open' && (
                        <button
                          className="link"
                          onClick={async () => {
                            if (window.confirm(`Cancel ${judge.get(t.judgeId)?.name}'s task for ${s.id}? Their link stops working.`)) await cancelTask({ taskId: t.id });
                          }}
                        >
                          Cancel task
                        </button>
                      )}
                    </div>
                  ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
