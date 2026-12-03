import { useState } from 'react';
import { AUDIT_JOBS, requestAudit, type AuditKind } from './callables';
import { when } from './CheckCell';

export type Job = {
  status?: 'running' | 'passed' | 'warning' | 'failed' | 'errored';
  detail?: string;
  error?: string;
  wanted?: boolean;
  ranAt?: string;
  startedAt?: string;
  attempts?: number;
  logUrl?: string;
  sha?: string;
};

/** One audit job: status, detail, and a button that queues a re-run. */
export function AuditCell({ id, kind, job, compact }: { id: string; kind: AuditKind; job?: Job; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hint = AUDIT_JOBS.find((j) => j.kind === kind)!.queuedHint;
  const status = job?.status ?? 'none';
  const text = job?.status === 'errored' ? job.error : job?.detail;

  async function queue() {
    setBusy(true);
    setError(null);
    try {
      await requestAudit({ ids: [id], kinds: [kind] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check">
      <span className={`tag ${status}`}>{status === 'none' ? 'not run' : status}</span>
      {job?.wanted && <span className="tag flag" title={hint}>queued</span>}
      {text && (!compact || status !== 'passed') && <div className="small">{compact ? text.slice(0, 120) : text}</div>}
      {!compact && job?.wanted && <div className="small">{hint}</div>}
      {!compact && (job?.ranAt || job?.startedAt) && (
        <div className="small">
          {when(job.ranAt ?? job.startedAt)}
          {job.attempts && job.attempts > 1 ? ' (retried)' : ''}
          {job.logUrl && (
            <>
              {' · '}
              <a href={job.logUrl} target="_blank" rel="noreferrer noopener">log</a>
            </>
          )}
        </div>
      )}
      <button className="link" onClick={queue} disabled={busy || job?.wanted || job?.status === 'running'} aria-label={`Queue ${kind} re-run for ${id}`}>
        {job?.wanted ? 'Queued' : 'Re-run'}
      </button>
      {error && <div className="small error">{error}</div>}
    </div>
  );
}
