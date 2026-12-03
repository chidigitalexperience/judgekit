import { Fragment, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { Link } from 'react-router';
import { auth, db } from '../firebase';
import { AWARDS, CRITERIA, PRIVACY, RECOMMENDATIONS } from '../judge/rubric';
import { reopenReview } from './callables';
import { DEFAULT_SCORE_SETTINGS, FLAG_LABEL, OUTCOMES, feedbackCsv, scoreRows, type ReviewIn, type Row as ScoreRow, type ScoreSettings } from './scores';
import { useCollection, useDoc, type Row } from './useCollection';

const REC_LABEL = Object.fromEntries(RECOMMENDATIONS) as Record<string, string>;
const AWARD_LABEL = Object.fromEntries(AWARDS) as Record<string, string>;
const PRIVACY_LABEL = (k: string, v: string | null | undefined) => {
  const g = PRIVACY.find((p) => p.key === k);
  return (g?.options.find(([o]) => o === v)?.[1] as string | undefined) ?? '—';
};

/** Spec §10: ranked scores with normalisation and discussion flags, decisions, award shortlist, feedback export. */
export default function ScoresPage() {
  const subs = useCollection('submissions');
  const tasks = useCollection('tasks');
  const totals = useCollection('reviewTotals');
  const reviews = useCollection('reviews');
  const judges = useCollection('judges');
  const settingsDoc = useDoc('config/judging');
  const [byRaw, setByRaw] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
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
    byRaw,
  );
  const subOf = new Map(subs.map((s) => [s.id, s]));
  const shown = onlyFlagged ? rows.filter((r) => r.flags.some((f) => f !== 'single_review_judge')) : rows;
  const decided = inPlay.filter((s) => s.outcome).length;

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

  return (
    <>
      <h1>Scores and decisions</h1>
      <p>
        {totals.length} reviews submitted · {rows.filter((r) => r.rank).length} of {inPlay.length} submissions scored · {decided} decided
      </p>
      <Settings value={settings} />
      <p>
        <label>
          <input type="checkbox" checked={byRaw} onChange={(e) => setByRaw(e.target.checked)} /> Rank by raw total instead of normalised score
        </label>{' '}
        <label>
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} /> Only show entries flagged for discussion
        </label>
      </p>
      <p className="small">
        Normalised score: each review's total as a z-score within that judge's own reviews (how far above or below their average), averaged per submission. A judge with only one review counts as 0.
      </p>
      <table>
        <thead>
          <tr>
            <th>Rank</th>
            <th>Submission</th>
            <th>Raw total</th>
            <th>Normalised</th>
            <th>Spread</th>
            <th>Reviews</th>
            <th>Recommendations</th>
            <th>For discussion</th>
            <th>Decision</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const s = subOf.get(r.submissionId)!;
            return (
              <Fragment key={r.submissionId}>
                <tr>
                  <td>{r.rank ?? '—'}</td>
                  <td>
                    <Link to={`/admin/submissions/${s.id}`}>{s.id}</Link> {s.app_name}
                    <div>
                      <button className="link" onClick={() => setOpen(open === s.id ? null : s.id)}>
                        {open === s.id ? 'Hide reviews' : 'Show reviews'}
                      </button>
                    </div>
                  </td>
                  <td>{r.meanRaw ?? '—'}</td>
                  <td>{r.meanZ ?? '—'}</td>
                  <td>{r.spread ?? '—'}</td>
                  <td>
                    {r.reviews.length} / {r.target}
                  </td>
                  <td className="small">
                    {Object.entries(r.recommendations)
                      .map(([k, n]) => `${REC_LABEL[k] ?? k} ${n}`)
                      .join(', ') || '—'}
                    {Object.keys(r.nominations).length > 0 && (
                      <div>
                        Nominated:{' '}
                        {Object.entries(r.nominations)
                          .map(([k, n]) => `${AWARD_LABEL[k] ?? k} (${n})`)
                          .join(', ')}
                      </div>
                    )}
                  </td>
                  <td className="small">
                    {r.flags.map((f) => (
                      <div key={f} className={f === 'single_review_judge' ? '' : 'flag'}>
                        {FLAG_LABEL[f]}
                      </div>
                    ))}
                  </td>
                  <td>
                    <Decision sub={s} />
                  </td>
                </tr>
                {open === s.id && (
                  <tr>
                    <td />
                    <td colSpan={8}>
                      <Reviews row={r} reviewOf={reviewOf} judgeName={judgeName} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>

      <h2>Feedback export</h2>
      <p>
        One row per submission: team, lead contact, decision, award shortlist and every review's comments for the team (confidential comments are never included).
        {decided < inPlay.length && ` ${inPlay.length - decided} submission${inPlay.length - decided === 1 ? ' has' : 's have'} no decision yet.`}
      </p>
      <p>
        <button className="primary" onClick={exportCsv}>
          Download feedback CSV
        </button>
      </p>
      <p className="small">The file holds team contact details: keep it out of shared folders and delete it once the emails are sent.</p>
    </>
  );
}

function pick(d: Record<string, unknown> | null): Partial<ScoreSettings> {
  const out: Partial<ScoreSettings> = {};
  for (const k of ['spreadThreshold', 'cutLine', 'cutBand'] as const) if (typeof d?.[k] === 'number') out[k] = d[k] as number;
  return out;
}

function Settings({ value }: { value: ScoreSettings }) {
  const [s, setS] = useState(value);
  const [saved, setSaved] = useState(false);
  const num = (k: keyof ScoreSettings, label: string) => (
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
      />
    </label>
  );
  return (
    <p>
      {num('spreadThreshold', 'Flag when judges differ by more than')} {num('cutLine', 'points · Cut line')} {num('cutBand', '± band')}{' '}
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
  );
}

function Decision({ sub }: { sub: Row }) {
  const save = (patch: Record<string, unknown>) => updateDoc(doc(db, 'submissions', sub.id), { ...patch, decidedBy: auth.currentUser?.email ?? '', decidedAt: serverTimestamp() });
  const shortlist: string[] = sub.awardShortlist ?? [];
  return (
    <div className="small">
      <select value={sub.outcome ?? ''} onChange={(e) => save({ outcome: e.target.value || null })} aria-label={`Decision for ${sub.id}`}>
        <option value="">Undecided</option>
        {OUTCOMES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      {AWARDS.map(([k, l]) => (
        <div key={k}>
          <label>
            <input type="checkbox" checked={shortlist.includes(k)} onChange={(e) => save({ awardShortlist: e.target.checked ? [...shortlist, k] : shortlist.filter((x) => x !== k) })} /> {l}
          </label>
        </div>
      ))}
    </div>
  );
}

function Reviews({ row, reviewOf, judgeName }: { row: ScoreRow; reviewOf: Map<string, Row>; judgeName: Map<string, string> }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!row.reviews.length) return <p className="small">No submitted reviews yet.</p>;
  return (
    <>
      {row.reviews.map((r) => {
        const rv = reviewOf.get(r.taskId);
        return (
          <div key={r.taskId} className="notice" style={{ marginBottom: '0.75rem' }}>
            <p>
              <strong>{judgeName.get(r.judgeId) ?? r.judgeId}</strong> · total {r.total} · normalised {r.z} · {REC_LABEL[rv?.recommendation] ?? '—'}
              {(rv?.awards ?? []).length > 0 && ` · nominated: ${rv!.awards.map((a: string) => AWARD_LABEL[a] ?? a).join(', ')}`}
            </p>
            <p className="small">
              {CRITERIA.map((c) => `${c.label} ${rv?.scores?.[c.key] ?? '—'}`).join(' · ')}
            </p>
            <p className="small">
              Data matches declaration: {PRIVACY_LABEL('match', rv?.privacy?.match)} · Attendees would understand: {PRIVACY_LABEL('clear', rv?.privacy?.clear)} · Could be adjusted: {PRIVACY_LABEL('fixable', rv?.privacy?.fixable)}
              {rv?.privacy?.notes ? ` · Notes: ${rv.privacy.notes}` : ''}
            </p>
            {rv?.concern?.has && <p className="small flag">Concern: {rv.concern.details}</p>}
            <p>
              <strong>For the team:</strong> <span style={{ whiteSpace: 'pre-wrap' }}>{rv?.toTeam}</span>
            </p>
            {rv?.toChairs && (
              <p>
                <strong>For the chairs:</strong> <span style={{ whiteSpace: 'pre-wrap' }}>{rv.toChairs}</span>
              </p>
            )}
            <button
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
          </div>
        );
      })}
    </>
  );
}
