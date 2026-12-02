import { useState } from 'react';
import { Link } from 'react-router';
import { db } from '../firebase';
import { mapExport, type Parsed } from '../import/mapExport';
import { planImport, type PlanItem } from '../import/plan';
import { readExport } from '../import/readExport';
import { applyActions, loadExisting, resolveActions } from '../import/write';

type Stage =
  | { s: 'pick' }
  | { s: 'reading' }
  | { s: 'preview'; fileName: string; parsed: Parsed; plan: PlanItem[] }
  | { s: 'writing' }
  | { s: 'done'; created: string[]; updated: string[] }
  | { s: 'error'; message: string };

const KIND_LABEL: Record<PlanItem['kind'], string> = {
  new: 'New',
  changed: 'Changed',
  unchanged: 'Unchanged',
  resubmission: 'Resubmission',
  superseded: 'Superseded',
};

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
          Imported. Created: {stage.created.join(', ') || 'none'}. Updated: {stage.updated.join(', ') || 'none'}.{' '}
          <Link to="/admin/submissions">See submissions</Link>
        </p>
      )}
      {stage.s === 'preview' && <Preview stage={stage} declined={declined} toggle={toggle} onConfirm={onConfirm} />}
    </>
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
  const count = (k: PlanItem['kind']) => plan.filter((p) => p.kind === k).length;
  const blocking = parsed.missingHeaders.length > 0;
  const writes = plan.filter((p) => p.kind !== 'unchanged' && !(p.kind === 'superseded' && !declined.has(p.relatedRows?.[0] ?? -1))).length;

  return (
    <section>
      <h2>Preview: {fileName}</h2>
      {blocking && (
        <div className="notice error" role="alert">
          <p>These columns were not found, so nothing can be imported. Has the form changed?</p>
          <ul>{parsed.missingHeaders.map((h) => <li key={h}>{h}</li>)}</ul>
        </div>
      )}
      <p>
        {count('new')} new · {count('changed')} changed · {count('resubmission')} resubmission · {count('superseded')} superseded ·{' '}
        {count('unchanged')} unchanged · {parsed.dropped.length} dropped
      </p>
      {parsed.dropped.length > 0 && (
        <p className="muted">Dropped: {parsed.dropped.map((d) => `row ${d.row} (${d.reason})`).join('; ')}</p>
      )}
      <table>
        <thead>
          <tr>
            <th>Row</th>
            <th>Response</th>
            <th>Completed (UTC)</th>
            <th>Team</th>
            <th>App</th>
            <th>Result</th>
            <th>Intake</th>
          </tr>
        </thead>
        <tbody>
          {plan.map((p) => (
            <tr key={p.row} className={p.kind === 'superseded' || p.kind === 'unchanged' ? 'dim' : ''}>
              <td>{p.row}</td>
              <td>{p.entry.form_id}</td>
              <td>{p.entry.completed?.replace('T', ' ').slice(0, 16) ?? '—'}</td>
              <td>{p.entry.team}</td>
              <td>{p.entry.app_name}</td>
              <td>
                <span className={`tag ${p.kind}`}>{KIND_LABEL[p.kind]}</span>
                {p.targetId && <> of {p.targetId}</>}
                {p.kind === 'resubmission' && (
                  <div>
                    <label>
                      <input type="checkbox" checked={!declined.has(p.row)} onChange={() => toggle(p.row)} /> Replace{' '}
                      {p.targetId ?? `row ${p.relatedRows?.join(', ')}`} (matched on {p.matchedOn?.join(' and ')})
                    </label>
                  </div>
                )}
                {p.kind === 'superseded' && p.relatedRows && <> by row {p.relatedRows.join(', ')}</>}
              </td>
              <td>
                {p.issues.length === 0 ? (
                  <span className="tag passed">Passed</span>
                ) : (
                  <ul className="issues">
                    {p.issues.map((i, k) => (
                      <li key={k} className={i.level}>
                        {i.message}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <button className="primary" disabled={blocking || writes === 0} onClick={() => onConfirm(plan)}>
          Confirm import ({writes} to write)
        </button>
      </p>
      <p className="muted">
        Intake failures are recorded on the submission, not blocking: chairs decide at hurdle review. Un-tick a resubmission to
        import it as a separate submission instead.
      </p>
    </section>
  );
}
