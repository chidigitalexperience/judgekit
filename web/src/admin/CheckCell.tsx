import { useState } from 'react';
import { rerunChecks, type CheckName } from './callables';
import { CHECK_URL_LABEL, ExtLink, safeHref } from './ExtLink';

export type CheckState = {
  status?: 'running' | 'passed' | 'warning' | 'failed' | 'errored';
  detail?: string;
  manual?: string;
  ranAt?: string;
  attempts?: number;
};

export const when = (iso?: string) => (iso ? iso.replace('T', ' ').slice(0, 16) + ' UTC' : '');

/** One check's status, detail and a re-run button. */
export function CheckCell({ id, name, check, compact, url }: { id: string; name: CheckName; check?: CheckState; compact?: boolean; url?: unknown }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = busy ? 'running' : (check?.status ?? 'none');

  async function rerun() {
    setBusy(true);
    setError(null);
    try {
      await rerunChecks({ ids: [id], checks: [name] });
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="check">
      <span className={`tag ${status}`}>{status === 'none' ? 'not run' : status}</span>
      {check?.manual && status !== 'running' && <span className="tag flag" title={check.manual}>check by hand</span>}
      {safeHref(url) && (
        <ExtLink href={url} className="small">
          {CHECK_URL_LABEL[name]} ↗
        </ExtLink>
      )}
      {!compact && check?.detail && <div className="small">{check.detail}</div>}
      {compact && check?.detail && status !== 'passed' && status !== 'running' && <div className="small">{check.detail}</div>}
      {check?.manual && status !== 'running' && <div className="small flag">{check.manual}</div>}
      {!compact && check?.ranAt && (
        <div className="small">
          {when(check.ranAt)}
          {check.attempts && check.attempts > 1 ? ' (retried)' : ''}
        </div>
      )}
      <button className="link" onClick={rerun} disabled={busy || check?.status === 'running'} aria-label={`Re-run ${name} check for ${id}`}>
        Re-run
      </button>
      {error && <div className="small error">{error}</div>}
    </div>
  );
}
