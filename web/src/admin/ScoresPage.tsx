import { Fragment, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { AWARDS, CRITERIA, PRIVACY, RECOMMENDATIONS } from '../judge/rubric';
import { reopenReview } from './callables';
import { DEFAULT_SCORE_SETTINGS, FLAG_LABEL, OUTCOMES, feedbackCsv, judgeStats, scoreRows, type JudgeStats, type ReviewIn, type Row as ScoreRow, type ScoreSettings } from './scores';
import { Mk } from './marks';
import { useCollection, useDoc, type Row } from './useCollection';
import { AppIcon } from '../AppIcon';

const REC_LABEL = Object.fromEntries(RECOMMENDATIONS) as Record<string, string>;
const AWARD_LABEL = Object.fromEntries(AWARDS) as Record<string, string>;
const AWARD_SHORT: Record<string, string> = { ux: 'Best UX', innovative: 'Most innovative', inclusion: 'Inclusion' };
const PRIVACY_LABEL = (k: string, v: string | null | undefined) => {
  const g = PRIVACY.find((p) => p.key === k);
  return (g?.options.find(([o]) => o === v)?.[1] as string | undefined) ?? '—';
};

type Filter = 'discuss' | 'undecided' | 'all';
const FILTER_LABEL: Record<Filter, string> = { discuss: 'For discussion', undecided: 'Undecided', all: 'All' };
const QUIET: string[] = ['single_review_judge', 'missing_reviews'];
const discuss = (r: ScoreRow) => r.flags.some((f) => !QUIET.includes(f));
/** How this total compares with the judge's own average across their reviews. */
function usual(st: JudgeStats | undefined, total: number) {
  if (!st || st.n < 2) return 'Their only review so far.';
  const avg = Math.round(st.mean);
  const d = Math.round(total - st.mean);
  return `Their average across ${st.n} reviews: ${avg} (this one ${d === 0 ? 'matches it' : `${Math.abs(d)} ${d > 0 ? 'above' : 'below'}`}).`;
}

/** Spec §10: ranked scores with normalisation and discussion flags, decisions, award shortlist, feedback export. */
export default function ScoresPage() {
  const subs = useCollection('submissions');
  const tasks = useCollection('tasks');
  const totals = useCollection('reviewTotals');
  const reviews = useCollection('reviews');
  const judges = useCollection('judges');
  const settingsDoc = useDoc('config/judging');
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  if (!subs || !tasks || !totals || !reviews || !judges || settingsDoc === undefined) return <p>Loading…</p>;

  const settings: ScoreSettings = { ...DEFAULT_SCORE_SETTINGS, ...pick(settingsDoc) };
  const live = tasks.filter((t) => t.state !== 'cancelled' && t.state !== 'returned');
  const inPlay = subs.filter((s) => !s.withdrawn && (live.some((t) => t.submissionId === s.id) || s.outcome));
  const reviewOf = new Map(reviews.map((r) => [r.id, r]));
  const judgeName = new Map(judges.map((j) => [j.id, String(j.name ?? j.id)]));
  const input: ReviewIn[] = totals.map((t) => {
    const rv = reviewOf.get(t.id);
    return {
      taskId: t.id,
      submissionId: t.submissionId,
      judgeId: t.judgeId,
      total: Number(t.weightedTotal),
      recommendation: rv?.recommendation,
      fixable: rv?.privacy?.fixable,
      concern: rv?.concern?.has === true,
      awards: rv?.awards ?? [],
    };
  });
  const rows = scoreRows(
    inPlay.map((s) => ({ id: s.id, target: s.reviewTarget === 3 ? 3 : 2 })),
    input,
    settings,
  );
  const stats = judgeStats(input);
  const subOf = new Map(subs.map((s) => [s.id, s]));
  const matches = (r: ScoreRow) => filter === 'all' || r.submissionId === open || (filter === 'discuss' ? discuss(r) : !subOf.get(r.submissionId)?.outcome);
  const count = (f: Filter) => (f === 'all' ? rows.length : f === 'discuss' ? rows.filter(discuss).length : rows.filter((r) => !subOf.get(r.submissionId)?.outcome).length);
  const ranked = rows.filter((r) => r.rank && matches(r));
  const waiting = rows.filter((r) => !r.rank && matches(r));
  const undecided = inPlay.filter((s) => !s.outcome).length;

  const allTotals = totals;
  function exportCsv() {
    const csv = feedbackCsv(
      inPlay.map((s) => ({
        submissionId: s.id,
        team: String(s.team ?? ''),
        appName: String(s.app_name ?? ''),
        leadName: String(s.lead_name ?? ''),
        leadEmail: String(s.lead_email ?? ''),
        outcome: s.outcome ?? null,
        awards: s.awardShortlist ?? [],
        comments: allTotals
          .filter((t) => t.submissionId === s.id)
          .map((t) => String(reviewOf.get(t.id)?.toTeam ?? ''))
          .filter((c) => c.trim()),
      })),
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const table = (list: ScoreRow[], showRank: boolean) => (
    <table className="grid scores">
      <thead>
        <tr>
          {showRank && <th>Rank</th>}
          <th>App</th>
          <th>Score</th>
          <th>Reviews</th>
          <th>Recommendations</th>
          <th>For discussion</th>
          <th>Decision</th>
        </tr>
      </thead>
      <tbody>
        {list.map((r) => {
          const s = subOf.get(r.submissionId)!;
          const isOpen = open === s.id;
          const flags = r.flags.filter((f) => f !== 'missing_reviews' || showRank);
          return (
            <Fragment key={r.submissionId}>
              <tr className={isOpen ? 'open' : ''}>
                {showRank && <td className="rank">{r.rank}</td>}
                <td>
                  <AppIcon id={s.id} name={s.app_name ?? ''} sha={s.icon_copy?.sha} size="sm" /><Link to={`/admin/submissions/${s.id}`}>{s.id}</Link>{' '}
                  <button className="row-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
                    {s.app_name || 'Reviews'}
                  </button>
                  <div className="small">{s.team}</div>
                </td>
                <td>
                  <strong>{r.meanRaw ?? '—'}</strong>
                </td>
                <td>
                  {r.reviews.length} / {r.target}
                </td>
                <td>
                  {Object.entries(r.recommendations)
                    .map(([k, n]) => `${REC_LABEL[k] ?? k}${n > 1 ? ` ×${n}` : ''}`)
                    .join(' · ') || '—'}
                  {Object.keys(r.nominations).length > 0 && (
                    <div className="small">
                      Nominated:{' '}
                      {Object.entries(r.nominations)
                        .map(([k, n]) => `${AWARD_LABEL[k] ?? k}${n > 1 ? ` ×${n}` : ''}`)
                        .join(', ')}
                    </div>
                  )}
                </td>
                <td>
                  <ul className="flag-list">
                    {flags.map((f) => (
                      <li key={f} className={QUIET.includes(f) ? 'quiet' : ''}>
                        <Mk m={QUIET.includes(f) ? 'info' : 'warning'} /> {FLAG_LABEL[f]}
                        {f === 'spread' && ` (${r.spread} points)`}
                        {f === 'judge_effect' && r.shift !== null && `: ${Math.abs(r.shift)} places ${r.shift > 0 ? 'higher' : 'lower'} once each judge's usual marking is allowed for`}
                      </li>
                    ))}
                  </ul>
                </td>
                <td>
                  <Decision sub={s} />
                </td>
              </tr>
              {isOpen && (
                <tr className="detail">
                  <td colSpan={showRank ? 7 : 6}>
                    <Reviews row={r} reviewOf={reviewOf} judgeName={judgeName} stats={stats} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <>
      <h1>Scores and decisions</h1>
      <div className="toolbar">
        <div className="filters" role="group" aria-label="Show">
          {(['discuss', 'undecided', 'all'] as Filter[]).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {FILTER_LABEL[f]} ({count(f)})
            </button>
          ))}
        </div>
      </div>
      <p className="small">
        Ranked by the average of the judges' totals (out of 100). Click an app's name to read its reviews.
      </p>
      {ranked.length ? table(ranked, true) : <p className="muted">{rows.some((r) => r.rank) ? 'None match.' : 'No entry has all its reviews yet.'}</p>}

      {waiting.length > 0 && (
        <>
          <h2>Waiting for reviews ({waiting.length})</h2>
          <p className="small">Not ranked until every review is in. Chase judges on <Link to="/admin/tracking">Tracking</Link>.</p>
          {table(waiting, false)}
        </>
      )}

      <h2>Feedback export</h2>
      <p className="small">
        One row per entry: team, lead contact, decision, award shortlist and every review's comments for the team. Comments for the chairs are never included.
      </p>
      {undecided > 0 && (
        <p className="warn-line">
          <Mk m="warning" /> {undecided} {undecided === 1 ? 'entry has' : 'entries have'} no decision yet.
        </p>
      )}
      <p>
        <button className="primary" onClick={exportCsv}>
          Download feedback CSV
        </button>
      </p>
      <p className="small">The file holds team contact details: keep it out of shared folders and delete it once the emails are sent.</p>

      <details className="settings">
        <summary>Flag settings</summary>
        <Settings value={settings} />
      </details>
    </>
  );
}

function pick(d: Record<string, unknown> | null): Partial<ScoreSettings> {
  const out: Partial<ScoreSettings> = {};
  for (const k of ['spreadThreshold', 'cutLine', 'cutBand', 'rankShift'] as const) if (typeof d?.[k] === 'number') out[k] = d[k] as number;
  return out;
}

function Settings({ value }: { value: ScoreSettings }) {
  const [s, setS] = useState(value);
  const [saved, setSaved] = useState(false);
  const num = (k: keyof ScoreSettings, label: string, unit: string) => (
    <label>
      {label}{' '}
      <input
        type="number"
        min={0}
        max={100}
        style={{ width: '5rem' }}
        value={s[k]}
        onChange={(e) => {
          setS({ ...s, [k]: Number(e.target.value) });
          setSaved(false);
        }}
      />{' '}
      {unit}
    </label>
  );
  return (
    <div className="form-grid">
      {num('spreadThreshold', 'Judges disagree when totals differ by more than', 'points')}
      {num('cutLine', 'Cut line (raw total)', '')}
      {num('cutBand', 'Near the cut line: within', 'points of it')}
      {num('rankShift', "Flag when allowing for judges' usual marking moves an entry by", 'places or more')}
      <p>
        <button
          onClick={async () => {
            await setDoc(doc(db, 'config/judging'), s, { merge: true });
            setSaved(true);
          }}
        >
          Save
        </button>{' '}
        {saved && <span className="small">Saved.</span>}
      </p>
    </div>
  );
}

function Decision({ sub }: { sub: Row }) {
  const save = (patch: Record<string, unknown>) => updateDoc(doc(db, 'submissions', sub.id), { ...patch, decidedBy: auth.currentUser?.email ?? '', decidedAt: serverTimestamp() });
  const shortlist: string[] = sub.awardShortlist ?? [];
  return (
    <div className="decision">
      <div className="seg" role="group" aria-label={`Decision for ${sub.id}`}>
        {OUTCOMES.map(([v, l]) => (
          <button key={v} className={v === 'accept' ? 'seg-pass' : 'seg-fail'} aria-pressed={sub.outcome === v} onClick={() => save({ outcome: sub.outcome === v ? null : v })}>
            {l}
          </button>
        ))}
      </div>
      <div className="chips" role="group" aria-label={`Award shortlist for ${sub.id}`}>
        {AWARDS.map(([k, l]) => (
          <button
            key={k}
            className="chip"
            aria-pressed={shortlist.includes(k)}
            title={`Shortlist for ${l}`}
            onClick={() => save({ awardShortlist: shortlist.includes(k) ? shortlist.filter((x) => x !== k) : [...shortlist, k] })}
          >
            {AWARD_SHORT[k] ?? l}
          </button>
        ))}
      </div>
    </div>
  );
}

function Reviews({ row, reviewOf, judgeName, stats }: { row: ScoreRow; reviewOf: Map<string, Row>; judgeName: Map<string, string>; stats: Map<string, JudgeStats> }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!row.reviews.length) return <p className="small">No submitted reviews yet.</p>;
  return (
    <div className="review-cards">
      {row.reviews.map((r) => {
        const rv = reviewOf.get(r.taskId);
        return (
          <section key={r.taskId} className="review-card">
            <h3>
              {judgeName.get(r.judgeId) ?? r.judgeId}
              <span className="small">
                {REC_LABEL[rv?.recommendation] ?? '—'} · total {r.total}
              </span>
              <span className="small muted">{usual(stats.get(r.judgeId), r.total)}</span>
            </h3>
            <table className="criteria">
              <tbody>
                {CRITERIA.map((c) => (
                  <tr key={c.key}>
                    <th scope="row">{c.label}</th>
                    <td>{rv?.scores?.[c.key] ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(rv?.awards ?? []).length > 0 && <p className="small">Nominated: {rv!.awards.map((a: string) => AWARD_LABEL[a] ?? a).join(', ')}</p>}
            <p className="small">
              Data matches declaration: {PRIVACY_LABEL('match', rv?.privacy?.match)} · Attendees would understand: {PRIVACY_LABEL('clear', rv?.privacy?.clear)} · Could be adjusted:{' '}
              {PRIVACY_LABEL('fixable', rv?.privacy?.fixable)}
              {rv?.privacy?.notes ? ` · ${rv.privacy.notes}` : ''}
            </p>
            {rv?.concern?.has && (
              <p className="warn-line">
                <Mk m="warning" /> Concern: {rv.concern.details}
              </p>
            )}
            <p className="small">
              <strong>For the team</strong>
            </p>
            <p className="comment">{rv?.toTeam || '—'}</p>
            {rv?.toChairs && (
              <>
                <p className="small">
                  <strong>For the chairs only</strong>
                </p>
                <p className="comment">{rv.toChairs}</p>
              </>
            )}
            <button
              className="link"
              disabled={busy === r.taskId}
              onClick={async () => {
                const note = window.prompt('Reopen this review so the judge can change it from the same link? Its score is removed until they submit again. Note (optional):');
                if (note === null) return;
                setBusy(r.taskId);
                try {
                  await reopenReview({ taskId: r.taskId, note });
                } catch (e) {
                  window.alert((e as Error).message);
                } finally {
                  setBusy(null);
                }
              }}
            >
              Reopen review
            </button>
          </section>
        );
      })}
    </div>
  );
}
