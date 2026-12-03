import { useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { DECISIONS, HURDLES, eligible, suggest, type HurdleKey } from './hurdles';
import { useCollection } from './useCollection';

/** Hurdle review: audit suggestion per hurdle, chair decision and note, or an override. */
export default function HurdlesPage() {
  const subs = useCollection('submissions');
  const audits = useCollection('audits');
  const [msg, setMsg] = useState<string | null>(null);
  if (!subs || !audits) return <p>Loading…</p>;
  const auditOf = new Map(audits.map((a) => [a.id, a]));
  const live = subs.filter((s) => !s.withdrawn);
  const who = () => auth.currentUser?.email ?? 'chair';

  async function decide(id: string, h: HurdleKey, decision: string, note: string) {
    await updateDoc(doc(db, 'submissions', id), { [`hurdles.${h}`]: decision ? { decision, note, by: who(), at: new Date().toISOString() } : null });
  }
  async function override(id: string, note: string) {
    await updateDoc(doc(db, 'submissions', id), { 'hurdles.override': note ? { note, by: who(), at: new Date().toISOString() } : null });
  }
  async function acceptPasses() {
    let n = 0;
    for (const s of live) {
      const sug = suggest(auditOf.get(s.id));
      for (const h of HURDLES) {
        if (sug[h.key].status === 'pass' && !s.hurdles?.[h.key]?.decision) {
          await decide(s.id, h.key, 'pass', 'Audit found no concern.');
          n++;
        }
      }
    }
    setMsg(`Recorded ${n} pass decision${n === 1 ? '' : 's'} where the audit found no concern.`);
  }

  return (
    <>
      <h1>Hurdle review</h1>
      <p>
        {live.filter(eligible).length} of {live.length} submissions can go to assignment.{' '}
        <button onClick={acceptPasses}>Accept every suggested pass</button>
      </p>
      {msg && <p className="notice">{msg}</p>}
      <table>
        <thead>
          <tr>
            <th>Submission</th>
            {HURDLES.map((h) => (
              <th key={h.key}>{h.label}</th>
            ))}
            <th>Override</th>
            <th>Assignable</th>
          </tr>
        </thead>
        <tbody>
          {live.map((s) => {
            const sug = suggest(auditOf.get(s.id));
            return (
              <tr key={s.id}>
                <td>
                  <Link to={`/admin/submissions/${s.id}`}>{s.id}</Link>
                  <div className="small">{s.app_name}</div>
                </td>
                {HURDLES.map((h) => (
                  <td key={h.key}>
                    <span className={`tag ${sug[h.key].status === 'pass' ? 'passed' : sug[h.key].status === 'concern' ? 'failed' : 'none'}`}>suggested: {sug[h.key].status}</span>
                    {sug[h.key].reasons.map((r, i) => (
                      <div key={i} className="small">
                        {r}
                      </div>
                    ))}
                    <Decision value={s.hurdles?.[h.key]} onChange={(d, n) => decide(s.id, h.key, d, n)} />
                  </td>
                ))}
                <td>
                  <NoteField label="Override note" value={s.hurdles?.override?.note ?? ''} onSave={(n) => override(s.id, n)} />
                  {s.hurdles?.override?.by && <div className="small">by {s.hurdles.override.by}</div>}
                </td>
                <td>{eligible(s) ? <span className="tag passed">yes</span> : <span className="tag none">no</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function Decision({ value, onChange }: { value?: { decision?: string; note?: string; by?: string }; onChange: (d: string, note: string) => void }) {
  const [note, setNote] = useState(value?.note ?? '');
  return (
    <div>
      <select aria-label="Decision" value={value?.decision ?? ''} onChange={(e) => onChange(e.target.value, note)}>
        <option value="">— decide —</option>
        {DECISIONS.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </select>
      <input aria-label="Note" placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => value?.decision && note !== (value.note ?? '') && onChange(value.decision, note)} />
      {value?.by && <div className="small">by {value.by}</div>}
    </div>
  );
}

function NoteField({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return <input aria-label={label} placeholder="Reason (overrides all hurdles)" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v.trim())} />;
}
