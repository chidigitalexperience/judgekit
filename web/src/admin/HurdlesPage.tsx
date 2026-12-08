import { Fragment, useState } from 'react';
import { doc, updateDoc, type DocumentData } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { ExtLink, safeHref } from './ExtLink';
import { DECISIONS, HURDLES, blockers, standing, suggest, type HurdleKey, type HurdleStatus, type Suggestion } from './hurdles';
import { MARK, Mk, type Mark } from './marks';
import { useCollection } from './useCollection';
import { AppIcon } from '../AppIcon';

const STATUS: Record<HurdleStatus, { label: string; mark: Mark }> = {
  decide: { label: 'Needs a decision', mark: 'warning' },
  blocked: { label: 'Blocked by failed checks', mark: 'failed' },
  held: { label: 'Not passed', mark: 'failed' },
  ready: { label: 'Ready', mark: 'passed' },
  overridden: { label: 'Overridden', mark: 'info' },
  withdrawn: { label: 'Withdrawn', mark: 'none' },
};
const FILTERS: (HurdleStatus | 'all')[] = ['decide', 'blocked', 'held', 'ready', 'overridden', 'all'];

const SUGGESTED: Record<Suggestion['status'], Mark> = { pass: 'passed', concern: 'warning', pending: 'none' };
const DECIDED: Record<string, Mark> = { pass: 'passed', concern: 'warning', fail: 'failed' };
const DECISION_LABEL: Record<string, string> = { pass: 'Pass', concern: 'Concern', fail: 'Fail' };

type Decision = { decision?: string; note?: string; by?: string; at?: string };

const who = () => auth.currentUser?.email ?? 'chair';
const fmt = (iso?: string) => (iso ? iso.replace('T', ' ').slice(0, 16) : '');

async function decide(id: string, h: HurdleKey, decision: string, note: string) {
  await updateDoc(doc(db, 'submissions', id), { [`hurdles.${h}`]: decision ? { decision, note, by: who(), at: new Date().toISOString() } : null });
}
async function override(id: string, note: string) {
  await updateDoc(doc(db, 'submissions', id), { 'hurdles.override': note ? { note, by: who(), at: new Date().toISOString() } : null });
}

/** Hurdle review: failed checks and audit suggestions per entry; the chair decides each hurdle or overrides. */
export default function HurdlesPage() {
  const subs = useCollection('submissions');
  const audits = useCollection('audits');
  const [filter, setFilter] = useState<HurdleStatus | 'all'>('decide');
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (!subs || !audits) return <p>Loading…</p>;
  const auditOf = new Map(audits.map((a) => [a.id, a]));
  const rows = subs.map((s) => ({ s, st: standing(s), sug: suggest(auditOf.get(s.id)) }));
  const count = (f: HurdleStatus | 'all') => (f === 'all' ? rows.length : rows.filter((r) => r.st === f).length);
  // The open row stays visible while a chair works on it, even once it no longer matches the filter.
  const shown = rows.filter((r) => filter === 'all' || r.st === filter || r.s.id === open);

  const clean = rows.flatMap(({ s, sug }) =>
    s.withdrawn ? [] : HURDLES.filter((h) => sug[h.key].status === 'pass' && !s.hurdles?.[h.key]?.decision).map((h) => ({ id: s.id as string, h: h.key })),
  );
  async function acceptPasses() {
    for (const c of clean) await decide(c.id, c.h, 'pass', 'Audit found no concern.');
    setMsg(`Recorded ${clean.length} pass decision${clean.length === 1 ? '' : 's'} where nothing was flagged.`);
  }

  return (
    <>
      <h1>Hurdle review</h1>
      <div className="toolbar">
        <div className="filters" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : STATUS[f].label} ({count(f)})
            </button>
          ))}
        </div>
        {clean.length > 0 && (
          <button onClick={acceptPasses}>
            Pass {clean.length} hurdle{clean.length === 1 ? '' : 's'} with nothing flagged
          </button>
        )}
      </div>
      {msg && (
        <p className="notice" role="status">
          {msg}
        </p>
      )}
      <p className="small legend">
        <span>
          <Mk m="failed" /> Failed check: blocks judging until fixed or overridden
        </span>
        <span>
          <Mk m="warning" /> Flagged by the audit
        </span>
        <span>
          <Mk m="none" /> Audit not run yet
        </span>
        <span>Outlined: what the audit suggests. Filled: a chair has decided.</span>
      </p>
      {shown.length === 0 ? (
        <p className="muted">{filter === 'decide' ? 'Nothing waiting for a decision.' : 'None.'}</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>App</th>
              <th>Links</th>
              <th className="mark-col">Failed checks</th>
              {HURDLES.map((h) => (
                <th key={h.key} className="mark-col">
                  {h.label}
                </th>
              ))}
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ s, st, sug }) => {
              const isOpen = open === s.id;
              const blocks = blockers(s);
              const toggle = () => setOpen(isOpen ? null : s.id);
              return (
                <Fragment key={s.id}>
                  <tr className={isOpen ? 'open' : ''}>
                    <td>
                      <AppIcon id={s.id} name={s.app_name ?? ''} sha={s.icon_copy?.sha} size="sm" /><Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> {s.app_name}
                      <div className="small">{s.team}</div>
                    </td>
                    <td className="links">
                      <ExtLink href={s.app_url}>App</ExtLink>
                      {safeHref(s.repo_url) && <ExtLink href={s.repo_url}>Repo</ExtLink>}
                      {safeHref(s.video_url) && <ExtLink href={s.video_url}>Video</ExtLink>}
                    </td>
                    <td className="mark-col">
                      <CellButton
                        mark={blocks.length ? 'failed' : 'passed'}
                        decided={false}
                        title={blocks.length ? blocks.join('\n') : 'No failed checks.'}
                        label={`${s.id} failed checks`}
                        open={isOpen}
                        onClick={toggle}
                      />
                    </td>
                    {HURDLES.map((h) => {
                      const d: Decision | undefined = s.hurdles?.[h.key];
                      const mark = d?.decision ? DECIDED[d.decision] : SUGGESTED[sug[h.key].status];
                      const title = d?.decision ? `Decided: ${DECISION_LABEL[d.decision]}${d.note ? ` (${d.note})` : ''}` : `Suggested: ${sug[h.key].reasons.join(' ')}`;
                      return (
                        <td key={h.key} className="mark-col">
                          <CellButton mark={mark} decided={!!d?.decision} title={title} label={`${s.id} ${h.label}`} open={isOpen} onClick={toggle} />
                        </td>
                      );
                    })}
                    <td>
                      <Mk m={STATUS[st].mark} /> {STATUS[st].label}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="detail">
                      <td colSpan={4 + HURDLES.length}>
                        <Panel s={s} sug={sug} blocks={blocks} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

function CellButton({ mark, decided, title, label, open, onClick }: { mark: Mark; decided: boolean; title: string; label: string; open: boolean; onClick: () => void }) {
  return (
    <button
      className={`mark ${mark}${decided ? ' decided' : ''}`}
      title={title}
      aria-label={`${label}: ${decided ? 'decided' : MARK[mark].label}. ${title}`}
      aria-expanded={open}
      onClick={onClick}
    >
      {MARK[mark].symbol}
    </button>
  );
}

function Panel({ s, sug, blocks }: { s: DocumentData; sug: Record<HurdleKey, Suggestion>; blocks: string[] }) {
  return (
    <div className="detail-panel hurdle-panel">
      {blocks.length > 0 && (
        <section>
          <h3>
            <Mk m="failed" /> Failed checks
          </h3>
          <ul className="lines">
            {blocks.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
          <p className="small">These block judging. Ask the team to fix them and re-run the check, or override below.</p>
        </section>
      )}
      {HURDLES.map((h) => (
        <HurdleDecision key={h.key} id={s.id} label={h.label} hk={h.key} sug={sug[h.key]} value={s.hurdles?.[h.key]} />
      ))}
      <Override id={s.id} value={s.hurdles?.override} />
      <p className="meta">
        <Link to={`/admin/submissions/${s.id}`}>Full checklist and audit report</Link>
      </p>
    </div>
  );
}

function HurdleDecision({ id, label, hk, sug, value }: { id: string; label: string; hk: HurdleKey; sug: Suggestion; value?: Decision }) {
  const [note, setNote] = useState(value?.note ?? '');
  const mark = SUGGESTED[sug.status];
  return (
    <section>
      <h3>
        <Mk m={mark} /> {label}
        <span className="small">{sug.status === 'pending' ? 'audit not run yet' : sug.status === 'pass' ? 'nothing flagged' : 'flagged'}</span>
      </h3>
      <ul className="lines">
        {sug.reasons.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
      <div className="decide">
        <div role="group" aria-label={`${label} decision`} className="seg">
          {DECISIONS.map((d) => (
            <button key={d} className={`seg-${d}`} aria-pressed={value?.decision === d} onClick={() => decide(id, hk, value?.decision === d ? '' : d, note)}>
              {DECISION_LABEL[d]}
            </button>
          ))}
        </div>
        <input
          aria-label={`${label} note`}
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => value?.decision && note !== (value.note ?? '') && decide(id, hk, value.decision, note)}
        />
        {value?.by && (
          <span className="meta">
            {DECISION_LABEL[value.decision ?? ''] ?? ''} by {value.by} {fmt(value.at)}
          </span>
        )}
      </div>
    </section>
  );
}

function Override({ id, value }: { id: string; value?: { note?: string; by?: string; at?: string } }) {
  const [v, setV] = useState(value?.note ?? '');
  const saved = value?.note ?? '';
  return (
    <section>
      <h3>
        <Mk m="info" /> Override
      </h3>
      <p className="small">Sends this entry to assignment whatever the failed checks and hurdle decisions say. Give the reason.</p>
      <div className="decide">
        <input aria-label="Override reason" placeholder="Reason" value={v} onChange={(e) => setV(e.target.value)} />
        <button disabled={v.trim() === saved} onClick={() => override(id, v.trim())}>
          {saved ? 'Update override' : 'Override'}
        </button>
        {saved && (
          <button
            onClick={() => {
              setV('');
              override(id, '');
            }}
          >
            Remove override
          </button>
        )}
        {value?.by && (
          <span className="meta">
            by {value.by} {fmt(value.at)}
          </span>
        )}
      </div>
    </section>
  );
}
