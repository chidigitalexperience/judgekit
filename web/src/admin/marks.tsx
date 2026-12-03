// Status marks shared by the submissions grid and the submission checklist.
// Each state differs in shape and symbol as well as colour.

/** Status as shown in the grid (decided 3 Dec: passed / warning / failed / errored, reason on hover or click). */
export type Mark = 'passed' | 'warning' | 'failed' | 'errored' | 'running' | 'queued' | 'none' | 'info';
export const MARK: Record<Mark, { symbol: string; label: string }> = {
  passed: { symbol: '✓', label: 'Passed' },
  warning: { symbol: '!', label: 'Warning' },
  failed: { symbol: '✕', label: 'Failed' },
  errored: { symbol: '?', label: "Errored: the check couldn't run" },
  running: { symbol: '…', label: 'Running' },
  queued: { symbol: '⏱', label: 'Queued' },
  none: { symbol: '–', label: 'Not run' },
  info: { symbol: 'i', label: 'For information' },
};


export function Mk({ m }: { m: Mark }) {
  return (
    <span className={`mark ${m}`} aria-hidden="true">
      {MARK[m].symbol}
    </span>
  );
}
