import { useEffect, useState } from 'react';
import { collection, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { Link } from 'react-router';
import { db } from '../firebase';
import { CHECKS, rerunChecks } from './callables';
import { CheckCell } from './CheckCell';

type Row = { id: string } & DocumentData;

/** Live list: intake results and whether each repo is pinned. */
export default function SubmissionsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);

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
  const errored = rows.reduce((n, r) => n + CHECKS.filter((c) => r.checks?.[c.name]?.status === 'errored').length, 0);

  async function rerunErrored() {
    setBulk('Re-running errored checks…');
    try {
      const { data } = await rerunChecks({ onlyErrored: true });
      setBulk(`Re-ran ${data.ran}: ${data.passed} passed, ${data.failed} failed, ${data.errored} still errored.`);
    } catch (err) {
      setBulk(`Re-run failed: ${(err as Error).message}`);
    }
  }

  return (
    <>
      <h1>Submissions</h1>
      <p>
        {rows.length} submissions · {pinned} pinned · {errored} errored check{errored === 1 ? '' : 's'}{' '}
        <button onClick={rerunErrored} disabled={errored === 0 || bulk === 'Re-running errored checks…'}>
          Re-run all errored
        </button>
      </p>
      {bulk && <p className="notice" role="status">{bulk}</p>}
      {rows.length === 0 && <p className="muted">Nothing imported yet. Start with Import.</p>}
      {rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Team / app</th>
              <th>Form</th>
              {CHECKS.map((c) => (
                <th key={c.name}>{c.label}</th>
              ))}
              <th>Repo snapshot</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link to={`/admin/submissions/${r.id}`}>{r.id}</Link>
                </td>
                <td>
                  {r.team}
                  <div className="small">{r.app_name}</div>
                  {r.flags?.coi && <span className="tag flag">COI declared</span>}
                </td>
                <td>
                  <span className={`tag ${r.intake?.form?.status ?? 'none'}`}>{r.intake?.form?.status ?? '—'}</span>
                  {r.intake?.form?.issues
                    ?.filter((i: { level: string }) => i.level === 'fail')
                    .map((i: { message: string }, k: number) => (
                      <div key={k} className="small">
                        {i.message}
                      </div>
                    ))}
                </td>
                {CHECKS.map((c) => (
                  <td key={c.name}>
                    <CheckCell id={r.id} name={c.name} check={r.checks?.[c.name]} compact />
                  </td>
                ))}
                <td>
                  {r.snapshot ? (
                    <>
                      <span className={`tag ${r.snapshot.status}`}>{r.snapshot.status}</span>
                      {r.pinnedSha && <code className="small">{String(r.pinnedSha).slice(0, 10)}</code>}
                      {r.snapshot.status !== 'passed' && r.snapshot.error && (
                        <div className="small">{String(r.snapshot.error).split('\n')[0].slice(0, 80)}</div>
                      )}
                    </>
                  ) : (
                    <span className="tag none">not run</span>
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
