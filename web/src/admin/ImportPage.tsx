import { useState } from 'react';
import { Link } from 'react-router';
import { db } from '../firebase';
import { mapExport, type Parsed } from '../import/mapExport';
import { planImport, type PlanItem } from '../import/plan';
import { readExport } from '../import/readExport';
import { applyActions, loadExisting, resolveActions, type Action } from '../import/write';
import { Mk, MARK, type Mark } from './marks';

type Stage =
  | { s: 'pick' }
  | { s: 'reading' }
  | { s: 'preview'; fileName: string; parsed: Parsed; plan: PlanItem[] }
  | { s: 'writing' }
  | { s: 'done'; created: string[]; updated: string[] }
  | { s: 'error'; message: string };


export default function ImportPage() {
  const [stage, setStage] = useState<Stage>({ s: 'pick' });
  const [declined, setDeclined] = useState<Set<number>>(new Set());

  async function onFile(file: File | undefined) {
    if (!file) return;
    setStage({ s: 'reading' });
    setDeclined(new Set());
    try {
      const parsed = mapExport(await readExport(await file.arrayBuffer()));
      const plan = planImport(parsed.entries, await loadExisting(db));
      setStage({ s: 'preview', fileName: file.name, parsed, plan });
    } catch (err) {
      setStage({ s: 'error', message: String(err) });
    }
  }

  async function onConfirm(plan: PlanItem[]) {
    setStage({ s: 'writing' });
    try {
      const result = await applyActions(db, resolveActions(plan, declined));
      setStage({ s: 'done', ...result });
    } catch (err) {
      setStage({ s: 'error', message: String(err) });
    }
  }

  const toggle = (row: number) =>
    setDeclined((d) => {
      const n = new Set(d);
      if (n.has(row)) n.delete(row);
      else n.add(row);
      return n;
    });

  return (
    <>
      <h1>Import form export</h1>
      <p className="muted">
        Upload the Microsoft Forms .xlsx export. Nothing is written until you confirm. Columns are matched by header text.
      </p>
      <p>
        <label className="file">
          Choose export (.xlsx){' '}
          <input type="file" accept=".xlsx" onChange={(e) => {
              onFile(e.target.files?.[0]);
              // Clear so choosing the same file again (e.g. a re-download) still triggers a read.
              e.target.value = '';
            }} disabled={stage.s === 'reading' || stage.s === 'writing'} />
        </label>
      </p>

      {stage.s === 'reading' && <p>Reading…</p>}
      {stage.s === 'writing' && <p>Writing…</p>}
      {stage.s === 'error' && (
        <p className="notice error" role="alert">
          {stage.message}
        </p>
      )}
      {stage.s === 'done' && (
        <p className="notice ok" role="status">
          Imported. Added: {stage.created.join(', ') || 'none'}. Updated: {stage.updated.join(', ') || 'none'}.{' '}
          <Link to="/admin/submissions">See submissions</Link>
        </p>
      )}
      {stage.s === 'preview' && <Preview stage={stage} declined={declined} toggle={toggle} onConfirm={onConfirm} />}
    </>
  );
}

const rowMark = (p: PlanItem): Mark =>
  p.issues.some((i) => i.level === 'fail') ? 'failed' : p.issues.length ? 'warning' : 'passed';

const when = (iso: string | null) => (iso ? iso.replace('T', ' ').slice(0, 16) : '—');

const matched = (on?: ('repo' | 'team')[]) => (on?.length ? `same ${on.join(' and ')}` : 'matched');

/** What the import will do with a row, in words, given the chair's choices. */
function outcome(a: Action, byRow: Map<number, PlanItem>, declined: Set<number>, toggle: (row: number) => void) {
  const p = a.item;
  const choice = (label: string) => (
    <label className="choice">
      <input type="checkbox" checked={!declined.has(p.row)} onChange={() => toggle(p.row)} /> {label}
    </label>
  );
  if (p.kind === 'resubmission') {
    const what = p.targetId ? `Replace ${p.targetId}` : `Replace the earlier response from ${byRow.get(p.relatedRows![0])?.entry.team ?? 'this team'}`;
    return (
      <>
        {choice(`${what} (${matched(p.matchedOn)})`)}
        {declined.has(p.row) && <div className="small">Will be added as a separate entry.</div>}
      </>
    );
  }
  if (a.op === 'update') return <>Update {a.targetId}: the response was edited</>;
  if (a.op === 'create') return p.kind === 'superseded' ? <>Add as a separate entry</> : <>Add</>;
  if (p.kind === 'unchanged') return <>No change: already imported as {p.targetId}</>;
  const keeper = p.relatedRows?.length ? byRow.get(p.relatedRows[0]) : undefined;
  return keeper ? <>Skip: older response, replaced by the one from {when(keeper.entry.completed)}</> : <>Skip: {p.targetId} already has a later response</>;
}

function Row({ a, children }: { a: Action; children: React.ReactNode }) {
  const p = a.item;
  const m = rowMark(p);
  return (
    <tr className={`row-${m}`}>
      <td className="mark-col">
        <Mk m={m} />
        <span className="sr-only">{MARK[m].label}</span>
      </td>
      <td>
        <strong>{p.entry.app_name || '(no app name)'}</strong>
        <div className="small muted">{p.entry.team}</div>
      </td>
      <td className="nowrap">
        {when(p.entry.completed)}
        <div className="small muted">Response {p.entry.form_id}</div>
      </td>
      <td>{children}</td>
      <td>
        {p.issues.length > 0 && (
          <ul className="lines">
            {p.issues.map((i, k) => (
              <li key={k}>
                <Mk m={i.level === 'fail' ? 'failed' : 'warning'} /> {i.message}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}

function Head() {
  return (
    <thead>
      <tr>
        <th className="mark-col">Intake</th>
        <th>App / team</th>
        <th>Completed (UTC)</th>
        <th>What happens</th>
        <th>Intake problems</th>
      </tr>
    </thead>
  );
}

function Preview({
  stage,
  declined,
  toggle,
  onConfirm,
}: {
  stage: Extract<Stage, { s: 'preview' }>;
  declined: Set<number>;
  toggle: (row: number) => void;
  onConfirm: (plan: PlanItem[]) => void;
}) {
  const { parsed, plan, fileName } = stage;
  const blocking = parsed.missingHeaders.length > 0;
  const actions = resolveActions(plan, declined);
  const byRow = new Map(plan.map((p) => [p.row, p]));
  const writes = actions.filter((a) => a.op !== 'skip');
  const skips = actions.filter((a) => a.op === 'skip');
  const notImported = skips.length + parsed.dropped.length;

  return (
    <section className="import-preview">
      <h2>Preview: {fileName}</h2>
      {blocking && (
        <div className="notice error" role="alert">
          <p>These columns were not found, so nothing can be imported. Has the form changed?</p>
          <ul>{parsed.missingHeaders.map((h) => <li key={h}>{h}</li>)}</ul>
        </div>
      )}
      {writes.length > 0 ? (
        <table className="checklist">
          <Head />
          <tbody>
            {writes.map((a) => (
              <Row key={a.item.row} a={a}>
                {outcome(a, byRow, declined, toggle)}
              </Row>
            ))}
          </tbody>
        </table>
      ) : (
        <p>Nothing new to import: every response in this file is already in.</p>
      )}
      <p className="actions">
        <button className="primary" disabled={blocking || writes.length === 0} onClick={() => onConfirm(plan)}>
          Import {writes.length} {writes.length === 1 ? 'entry' : 'entries'}
        </button>
      </p>
      {notImported > 0 && (
        <details className="history">
          <summary>Not imported ({notImported})</summary>
          {skips.length > 0 && (
            <table className="checklist">
              <Head />
              <tbody>
                {skips.map((a) => (
                  <Row key={a.item.row} a={a}>
                    {outcome(a, byRow, declined, toggle)}
                  </Row>
                ))}
              </tbody>
            </table>
          )}
          {parsed.dropped.length > 0 && (
            <ul className="lines">
              {parsed.dropped.map((d) => (
                <li key={d.row}>
                  <Mk m="none" /> Spreadsheet row {d.row}: {d.reason}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </section>
  );
}
