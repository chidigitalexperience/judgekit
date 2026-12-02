import { useEffect, useState } from 'react';
import { collection, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { db } from '../firebase';

type Row = { id: string } & DocumentData;

/** Live list: what was imported and whether each repo is pinned yet. */
export default function SubmissionsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, 'submissions'), orderBy('__name__')),
        (snap) => setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        (err) => setError(String(err)),
      ),
    [],
  );

  if (error) return <p className="notice error">{error}</p>;
  if (!rows) return <p>Loading…</p>;

  const pinned = rows.filter((r) => r.pinnedSha).length;
  return (
    <>
      <h1>Submissions</h1>
      <p>
        {rows.length} submissions · {pinned} pinned · {rows.length - pinned} not pinned
      </p>
      {rows.length === 0 && <p className="muted">Nothing imported yet. Start with Import.</p>}
      {rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Team</th>
              <th>App</th>
              <th>Intake (form)</th>
              <th>Snapshot</th>
              <th>Pinned commit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.id}</td>
                <td>
                  {r.team}
                  {r.flags?.coi && <span className="tag flag" title={r.coi_details}>COI declared</span>}
                </td>
                <td>{r.app_name}</td>
                <td>
                  <span className={`tag ${r.intake?.form?.status ?? 'none'}`}>{r.intake?.form?.status ?? '—'}</span>
                  {r.intake?.form?.issues?.filter((i: { level: string }) => i.level === 'fail').map((i: { message: string }, k: number) => (
                    <div key={k} className="small">{i.message}</div>
                  ))}
                </td>
                <td>
                  {r.snapshot ? (
                    <>
                      <span className={`tag ${r.snapshot.status}`}>{r.snapshot.status}</span>
                      {r.snapshot.status === 'passed' && !r.snapshot.archive?.uploaded && <div className="small">archive not uploaded</div>}
                      {r.snapshot.error && <div className="small" title={r.snapshot.error}>{r.snapshot.stage}: {r.snapshot.error.split('\n')[0].slice(0, 80)}</div>}
                      {r.snapshot.note && <div className="small">{r.snapshot.note}</div>}
                    </>
                  ) : (
                    <span className="tag none">not run</span>
                  )}
                </td>
                <td>
                  {r.pinnedSha ? (
                    <>
                      <code>{String(r.pinnedSha).slice(0, 10)}</code>
                      <div className="small">{String(r.pinnedAt ?? '').replace('T', ' ').slice(0, 19)} UTC</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
