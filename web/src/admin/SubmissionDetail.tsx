import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { collection, doc, limit, onSnapshot, orderBy, query, type DocumentData } from 'firebase/firestore';
import { Link, useParams } from 'react-router';
import { db } from '../firebase';
import { AUDIT_JOBS, SCAN_WORKFLOW_URL, requestAudit, rerunChecks, type AuditKind } from './callables';
import { Artifact, Where, type Loc } from './auditParts';
import { ExtLink, safeHref } from './ExtLink';
import { MARK, Mk, type Mark } from './marks';
import { AiPassHelp } from './AiPassHelp';
import { plannedRows } from './planned';
import { copyLength, fmtLength } from './videoCopy';

/** The repository as it was at the pinned commit (GitHub, GitLab, Codeberg). */
function pinnedTreeUrl(repoUrl: string | undefined, sha: string): string | null {
  try {
    const u = new URL(String(repoUrl));
    const p = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
    if (p.length < 2) return null;
    if (u.hostname === 'github.com') return `https://github.com/${p[0]}/${p[1]}/tree/${sha}`;
    if (u.hostname === 'codeberg.org') return `https://codeberg.org/${p[0]}/${p[1]}/src/commit/${sha}`;
    if (u.hostname === 'gitlab.com') return `https://gitlab.com/${p.join('/')}/-/tree/${sha}`;
  } catch {
    /* not a URL */
  }
  return null;
}

const fmtTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : null;

type Item = { mark: Mark; check: string; result: ReactNode; evidence?: ReactNode };
type Group = { key: string; title: string; status: Mark; ran?: string | null; action?: ReactNode; note?: ReactNode; items: Item[] };

const asMark = (s: unknown): Mark => (typeof s === 'string' && s in MARK ? (s as Mark) : 'none');
const jobMark = (job: DocumentData | undefined): Mark => (job?.wanted && job?.status !== 'running' ? 'queued' : asMark(job?.status));
const notRun = (job: DocumentData | undefined, what: string): Item[] =>
  !job?.status || job.status === 'running' || job.status === 'errored'
    ? [{ mark: jobMark(job), check: what, result: job?.status === 'errored' ? String(job.error ?? 'The job could not run.') : job?.status === 'running' ? 'Running now.' : job?.wanted ? 'Queued.' : 'Not run yet.' }]
    : [];

/** One submission as a checklist: a status mark first on every row, grouped by type. */
export default function SubmissionDetail() {
  const { id = '' } = useParams();
  const [sub, setSub] = useState<DocumentData | null | undefined>(undefined);
  const [audit, setAudit] = useState<DocumentData | undefined>(undefined);
  const [runs, setRuns] = useState<({ id: string } & DocumentData)[]>([]);
  const [auditRuns, setAuditRuns] = useState<({ id: string } & DocumentData)[]>([]);

  useEffect(() => onSnapshot(doc(db, 'submissions', id), (d) => setSub(d.exists() ? d.data() : null)), [id]);
  useEffect(() => onSnapshot(doc(db, 'audits', id), (d) => setAudit(d.data())), [id]);
  useEffect(
    () => onSnapshot(query(collection(db, 'submissions', id, 'runs'), orderBy('at', 'desc'), limit(200)), (s) => setRuns(s.docs.map((d) => ({ id: d.id, ...d.data() })))),
    [id],
  );
  useEffect(
    () => onSnapshot(query(collection(db, 'audits', id, 'runs'), orderBy('at', 'desc'), limit(200)), (s) => setAuditRuns(s.docs.map((d) => ({ id: d.id, ...d.data() })))),
    [id],
  );

  if (sub === undefined) return <p>Loading…</p>;
  if (sub === null)
    return (
      <p>
        No submission {id}. <Link to="/admin/submissions">Back</Link>
      </p>
    );

  const groups = buildGroups(id, sub, audit);
  const worst = (m: Mark) => groups.reduce((n, g) => n + g.items.filter((i) => i.mark === m).length, 0);

  return (
    <>
      <p>
        <Link to="/admin/submissions">← Submissions</Link>
      </p>
      <h1>
        {id}: {sub.app_name}
      </h1>
      <p className="muted">
        {sub.team}
        {sub.country ? ` · ${sub.country}` : ''}
        {sub.form_ids?.length > 1 && ` · resubmitted (replaces response ${sub.form_ids.filter((f: string) => f !== sub.form_id).join(', ')})`}
      </p>
      {sub.outcome === 'accept' && (
        <p className={sub.pulled || sub.freeze?.hidden ? 'notice error' : 'small'}>
          Showcase: {sub.pulled ? `taken down by ${sub.pulled.by}: ${sub.pulled.note}` : sub.freeze?.hidden ? 'hidden: changed without approval' : 'listed'}.{' '}
          <Link to="/admin/showcase">Take down, approve changes or open a fix window on the Showcase page</Link>.
        </p>
      )}
      <p className="links-row">
        <ExtLink href={sub.app_url}>Open app ↗</ExtLink>
        {safeHref(sub.video_url) && <ExtLink href={sub.video_url}>Watch video ↗</ExtLink>}
        {safeHref(sub.repo_url) && <ExtLink href={sub.repo_url}>Repository ↗</ExtLink>}
        {sub.pinnedSha && <ExtLink href={pinnedTreeUrl(sub.repo_url, sub.pinnedSha)}>Pinned commit {String(sub.pinnedSha).slice(0, 7)} ↗</ExtLink>}
        {safeHref(sub.icon_url) && <ExtLink href={sub.icon_url}>Icon ↗</ExtLink>}
        <Link to={`/admin/submissions/${id}/judge-view`}>Preview as judge</Link>
      </p>
      <p>
        <Mk m="failed" /> {worst('failed')} failed · <Mk m="warning" /> {worst('warning')} warnings · <Mk m="errored" /> {worst('errored')} errored
      </p>

      <table className="checklist">
        <thead>
          <tr>
            <th className="mark-col">Status</th>
            <th>Check</th>
            <th>Result</th>
            <th>Evidence</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              <tr className="group">
                <th colSpan={4}>
                  <div className="group-head">
                    <span>
                      <Mk m={g.status} /> {g.title}
                    </span>
                    {g.ran && <span className="meta">Last run {g.ran}</span>}
                    <span className="spacer" />
                    {g.action}
                  </div>
                  {g.note && <div className="meta">{g.note}</div>}
                </th>
              </tr>
              {g.items.map((it, k) => (
                <tr key={k} className={`row-${it.mark}`}>
                  <td className="mark-col">
                    <span title={MARK[it.mark].label}>
                      <Mk m={it.mark} />
                    </span>
                    <span className="sr-only">{MARK[it.mark].label}</span>
                  </td>
                  <td>{it.check}</td>
                  <td>{it.result}</td>
                  <td className="small">{it.evidence}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>

      <FormAnswers sub={sub} />

      <AiSummary sub={sub} audit={audit} />

      <details className="history">
        <summary>Run history ({runs.length + auditRuns.length})</summary>
        <History runs={runs} auditRuns={auditRuns} />
      </details>
    </>
  );
}

function RerunChecks({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await rerunChecks({ ids: [id] });
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Re-running…' : 'Re-run intake checks'}
    </button>
  );
}

function QueueJob({ id, kind, job }: { id: string; kind: AuditKind; job?: DocumentData }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = AUDIT_JOBS.find((j) => j.kind === kind)!.label;
  return (
    <>
      <button
        disabled={busy || job?.wanted || job?.status === 'running'}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await requestAudit({ ids: [id], kinds: [kind] });
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {job?.wanted ? 'Queued' : `Queue ${label === 'AI pass' ? label : label.toLowerCase()} re-run`}
      </button>
      {err && <span className="small error">{err}</span>}
    </>
  );
}

function worstOf(items: Item[]): Mark {
  for (const m of ['failed', 'errored', 'warning', 'running', 'queued', 'none', 'passed'] as Mark[]) if (items.some((i) => i.mark === m)) return m;
  return 'info';
}

function buildGroups(id: string, sub: DocumentData, audit: DocumentData | undefined): Group[] {
  const repo = sub.repo_url as string | undefined;
  const groups: Group[] = [];

  // Form
  const form = sub.intake?.form;
  const formItems: Item[] = ((form?.issues ?? []) as { level: string; message: string; field: string }[]).map((i) => ({
    mark: i.level === 'fail' ? 'failed' : 'warning',
    check: i.field === 'coi_declared' ? 'Conflict of interest' : i.field === 'completed' && i.level === 'flag' ? 'Late entry' : 'Form answer',
    result:
      i.field === 'coi_declared' ? (
        <>
          {i.message}: <span className="answer">{sub.coi_details || 'no details given'}</span>
        </>
      ) : (
        i.message
      ),
    evidence: i.field === 'coi_declared' || i.field === 'completed' ? <a href="#form-answers">Form answers ↓</a> : undefined,
  }));
  if (!formItems.length) formItems.push(form ? { mark: 'passed', check: 'Form answers', result: 'All required answers present and within limits.' } : { mark: 'none', check: 'Form answers', result: 'Not checked (imported before the checks existed).' });
  groups.push({ key: 'form', title: 'Form', status: worstOf(formItems), ran: fmtTime(form?.ranAt), items: formItems });

  // Intake checks
  const intake: Item[] = [];
  const urlLink: Record<string, ReactNode> = {
    app: <ExtLink href={sub.app_url}>Open app ↗</ExtLink>,
    icon: <ExtLink href={sub.icon_url}>Open icon ↗</ExtLink>,
    video: <ExtLink href={sub.video_url}>Open video ↗</ExtLink>,
  };
  for (const [name, label] of [
    ['app', 'App loads'],
    ['icon', 'Icon'],
    ['video', 'Video'],
  ] as const) {
    const c = sub.checks?.[name];
    const m = asMark(c?.status);
    if (m === 'warning' && c?.manual) {
      intake.push({ mark: 'passed', check: label, result: c.detail, evidence: urlLink[name] });
      intake.push({ mark: 'warning', check: `${label}: check by hand`, result: c.manual, evidence: urlLink[name] });
    } else {
      intake.push({ mark: m, check: label, result: c?.detail ?? (m === 'running' ? 'Running now.' : 'Not run yet.'), evidence: urlLink[name] });
      if (c?.manual) intake.push({ mark: 'warning', check: `${label}: check by hand`, result: c.manual, evidence: urlLink[name] });
    }
  }
  // Drive videos: our copy, played on the judge page (video workflow).
  if (/^https?:\/\/drive\.google\.com\//i.test(String(sub.video_url ?? '').trim())) {
    const copy = sub.video_copy;
    const job = sub.video_job;
    const current = copy?.sha && copy.forUrl === sub.video_url;
    const len = copy?.seconds ? fmtLength(copy.seconds) : 'length unknown';
    const length = copyLength(sub);
    intake.push(
      job?.status === 'errored'
        ? { mark: 'errored', check: 'Video copy for judges', result: `${job.detail ?? 'The copy failed.'} Re-run the video workflow.`, evidence: urlLink.video }
        : current
          ? length?.over
            ? { mark: 'warning', check: 'Video length', result: `${length.warning}. Judges play our copy (${copy.width}×${copy.height}).`, evidence: urlLink.video }
            : { mark: 'passed', check: 'Video copy for judges', result: `Judges play our copy (${len}, ${copy.width}×${copy.height}).`, evidence: urlLink.video }
          : { mark: job?.status === 'running' ? 'running' : 'queued', check: 'Video copy for judges', result: copy?.sha ? 'The team changed the link: run the video workflow to copy the new one.' : 'Not copied yet: run the video workflow.', evidence: urlLink.video },
    );
  }
  const lastIntake = ['app', 'icon', 'video'].map((n) => sub.checks?.[n]?.ranAt).filter(Boolean).sort().pop();
  groups.push({ key: 'intake', title: 'Intake checks', status: worstOf(intake), ran: fmtTime(lastIntake), action: <RerunChecks id={id} />, items: intake });

  // Repository snapshot
  const snap = sub.snapshot;
  const snapMark = asMark(snap?.status);
  groups.push({
    key: 'repo',
    title: 'Repository snapshot',
    status: snapMark,
    ran: fmtTime(sub.pinnedAt),
    note: 'Taken by the snapshot workflow at the deadline. Scanners and the AI pass read this commit.',
    items: [
      {
        mark: snapMark,
        check: 'Public repository pinned',
        result: snap ? (snapMark === 'passed' ? `Pinned at commit ${String(sub.pinnedSha ?? '').slice(0, 10)}.` : String(snap.error ?? snap.status).split('\n')[0]) : 'Snapshot not run yet.',
        evidence: sub.pinnedSha ? <ExtLink href={pinnedTreeUrl(repo, sub.pinnedSha)}>Browse commit ↗</ExtLink> : <ExtLink href={repo}>Repository ↗</ExtLink>,
      },
    ],
  });

  // Scanners
  const scan = audit?.scan;
  const scanItems: Item[] = notRun(scan, 'Scanners');
  if (scan?.checks) {
    const sm = scan.summary ?? {};
    const sha = scan.sha;
    const c = (k: string) => scan.checks[k] ?? {};
    scanItems.push({
      mark: asMark(c('licence').status),
      check: 'Licence',
      result: [c('licence').detail, c('licence').manual].filter(Boolean).join(' '),
      evidence: (
        <>
          Declared “{sub.licence_declared || '—'}” · found {sm.licences?.join(', ') || 'none'}
          {(sm.licenceFiles ?? []).map((f: string) => (
            <div key={f}>
              <Where loc={{ file: f }} repo={repo} sha={sha} />
            </div>
          ))}
        </>
      ),
    });
    scanItems.push({
      mark: asMark(c('secrets').status),
      check: 'Secrets in the code',
      result: c('secrets').detail,
      evidence: (sm.secrets ?? []).slice(0, 10).map((s: Loc & { rule: string }, i: number) => (
        <div key={i}>
          {s.rule}: <Where loc={s} repo={repo} sha={sha} />
        </div>
      )),
    });
    scanItems.push({
      mark: asMark(c('deps').status),
      check: 'Vulnerable dependencies',
      result: c('deps').detail,
      evidence: (sm.deps ?? [])
        .filter((d: { severity?: number }) => (d.severity ?? 0) >= 7)
        .slice(0, 10)
        .map((d: { package: string; version?: string; severity?: number; ids: string[] }, i: number) => (
          <div key={i}>
            {d.package}@{d.version} · CVSS {d.severity} · {d.ids.slice(0, 2).join(', ')}
          </div>
        )),
    });
    scanItems.push({
      mark: asMark(c('code').status),
      check: 'Code scan',
      result: c('code').detail,
      evidence: (sm.code ?? [])
        .filter((x: { severity: string }) => x.severity === 'ERROR')
        .slice(0, 10)
        .map((x: Loc & { rule: string }, i: number) => (
          <div key={i}>
            {x.rule.split('.').pop()}: <Where loc={x} repo={repo} sha={sha} />
          </div>
        )),
    });
  }
  groups.push({
    key: 'scan',
    title: 'Scanners',
    status: jobMark(scan) === 'queued' ? 'queued' : scanItems.length ? worstOf(scanItems) : 'none',
    ran: fmtTime(scan?.ranAt),
    action: <QueueJob id={id} kind="scan" job={scan} />,
    note: scan?.artifacts ? (
      <>
        Full output: <Artifact path={scan.artifacts.gitleaks_json} label="gitleaks" /> <Artifact path={scan.artifacts.osv_json} label="OSV" /> <Artifact path={scan.artifacts.semgrep_json} label="Semgrep" />{' '}
        <Artifact path={scan.artifacts.licence_json} label="licence" />
      </>
    ) : (
      <>
        Runs in the <a href={SCAN_WORKFLOW_URL} target="_blank" rel="noreferrer noopener">scan workflow</a>.
      </>
    ),
    items: scanItems,
  });

  // Live app
  const live = audit?.live;
  const ls = live?.summary;
  const liveItems: Item[] = notRun(live, 'Live app');
  if (ls) {
    liveItems.push({
      mark: asMark(live.status),
      check: 'Page loads in a browser',
      result: `HTTP ${ls.status ?? '?'} · ${ls.requests} requests${ls.title ? ` · “${ls.title}”` : ''}`,
      evidence: (
        <>
          <Artifact path={live.artifacts?.screenshot_png} label="Screenshot" />{' '}
          <Artifact path={live.artifacts?.['screenshot-mobile_png']} label="Phone screenshot" />
        </>
      ),
    });
    liveItems.push({
      mark: ls.trackers?.length ? 'warning' : 'info',
      check: 'Other sites contacted',
      result: ls.trackers?.length ? `Analytics or trackers: ${ls.trackers.join(', ')}.` : ls.thirdParty?.length ? `${ls.thirdParty.length} other domain${ls.thirdParty.length === 1 ? '' : 's'}, no known trackers.` : 'None.',
      evidence: ls.thirdParty?.join(', '),
    });
    liveItems.push({
      mark: 'info',
      check: 'Accessibility (axe)',
      result: `${ls.axe?.critical ?? 0} critical, ${ls.axe?.serious ?? 0} serious, ${ls.axe?.moderate ?? 0} moderate, ${ls.axe?.minor ?? 0} minor`,
      evidence: ls.axe?.violations?.slice(0, 6).map((v: { id: string; impact: string; nodes: number }) => `${v.id} (${v.impact})`).join(', '),
    });
    if (ls.lighthouse)
      liveItems.push({
        mark: 'info',
        check: 'Lighthouse',
        result: `Performance ${ls.lighthouse.performance ?? '—'} · accessibility ${ls.lighthouse.accessibility ?? '—'} · best practices ${ls.lighthouse.bestPractices ?? '—'}`,
      });
    if (ls.headers) {
      const missing = Object.entries(ls.headers).filter(([, ok]) => !ok).map(([h]) => h);
      liveItems.push({ mark: 'info', check: 'Security headers', result: missing.length ? `Missing: ${missing.join(', ')}` : 'All present.' });
    }
  }
  groups.push({
    key: 'live',
    title: 'Live app',
    status: jobMark(live) === 'queued' ? 'queued' : liveItems.length ? worstOf(liveItems) : 'none',
    ran: fmtTime(live?.ranAt),
    action: <QueueJob id={id} kind="live" job={live} />,
    note: live?.artifacts ? (
      <>
        Full output: <Artifact path={live.artifacts.requests_json} label="requests" /> <Artifact path={live.artifacts.axe_json} label="axe" /> <Artifact path={live.artifacts.lighthouse_json} label="Lighthouse" />{' '}
        <Artifact path={live.artifacts.headers_json} label="headers" />
      </>
    ) : undefined,
    items: liveItems,
  });

  // AI pass
  const ai = audit?.ai;
  const r = ai?.report;
  const aiItems: Item[] = notRun(ai, 'AI pass');
  if (r) {
    for (const l of (r.injection_attempts ?? []) as Loc[])
      aiItems.push({ mark: 'warning', check: 'Text aimed at AI reviewers', result: 'The repository contains text that tries to instruct an AI reviewer or judge.', evidence: <Where loc={l} repo={repo} sha={ai.sha} /> });
    for (const w of (r.worth_checking ?? []) as { summary: string; kind: string; location: Loc }[])
      aiItems.push({ mark: 'warning', check: `Worth checking: ${w.kind.replace('_', ' ')}`, result: w.summary, evidence: <Where loc={w.location} repo={repo} sha={ai.sha} /> });
    for (const p of (r.personal_data ?? []) as { data: string; declared: string; kept_where: string; sent_to: string[]; evidence: Loc[] }[])
      if (p.declared !== 'yes')
        aiItems.push({
          mark: 'warning',
          check: p.declared === 'no' ? 'Undeclared personal data' : 'Personal data: unclear if declared',
          result: `${p.data} (${p.kept_where.replace('_', ' ')}${p.sent_to.length ? `, sent to ${p.sent_to.join(', ')}` : ''})`,
          evidence: p.evidence.slice(0, 3).map((e, k) => (
            <div key={k}>
              <Where loc={e} repo={repo} sha={ai.sha} />
            </div>
          )),
        });
    for (const a of (r.ai_components ?? []) as { service: string; key_location: string; evidence?: Loc[] }[])
      if (a.key_location === 'client')
        aiItems.push({ mark: 'warning', check: 'AI key in client code', result: `API key for ${a.service} is in code sent to the browser.`, evidence: a.evidence?.[0] && <Where loc={a.evidence[0]} repo={repo} sha={ai.sha} /> });
    if (!aiItems.length) aiItems.push({ mark: 'passed', check: 'Nothing flagged', result: 'No undeclared data, client-side keys or items worth checking.' });
    // Programme data and paper PDFs (asked for 3 Dec). Same rules as functions/src/auditLogic.ts programmeFlags.
    const pd = r.programme_data;
    if (!pd) {
      aiItems.push({ mark: 'none', check: 'Programme data and paper PDFs', result: 'Not checked: this AI pass ran before the check was added. Queue a re-run.' });
    } else {
      const ev = (locs: Loc[] = []) =>
        locs.slice(0, 4).map((e, k) => (
          <div key={k}>
            <Where loc={e} repo={repo} sha={ai.sha} />
          </div>
        ));
      aiItems.push({
        mark: pd.source === 'official_feed' ? 'passed' : 'warning',
        check: 'Programme data source',
        result: `${PROGRAMME_SOURCE[pd.source] ?? pd.source}. ${pd.detail}`,
        evidence: (
          <>
            {(pd.feed_urls ?? []).slice(0, 4).map((u: string) => (
              <div key={u}>
                <code>{u}</code>
              </div>
            ))}
            {ev(pd.evidence)}
          </>
        ),
      });
      aiItems.push({
        mark: ['polls_version', 'refetches_latest', 'fetched_on_load'].includes(pd.updates) ? 'passed' : 'warning',
        check: 'Programme updates',
        result: PROGRAMME_UPDATES[pd.updates] ?? pd.updates,
      });
      aiItems.push({
        mark: ['none', 'links_only'].includes(pd.pdfs?.handling) ? 'passed' : 'warning',
        check: 'Paper PDFs',
        result: `${PDF_HANDLING[pd.pdfs?.handling] ?? pd.pdfs?.handling}${pd.pdfs?.detail ? ` ${pd.pdfs.detail}` : ''}`,
        evidence: ev(pd.pdfs?.evidence),
      });
    }
    for (const row of plannedRows(r.planned_beyond_prototype))
      aiItems.push({
        mark: row.mark,
        check: row.check,
        result: row.result,
        evidence: (
          <>
            {row.source && <div className="small">Source: {row.source}</div>}
            {row.evidence.slice(0, 3).map((e, k) => (
              <div key={k}>
                <Where loc={e} repo={repo} sha={ai.sha} />
              </div>
            ))}
          </>
        ),
      });
  }
  groups.push({
    key: 'ai',
    title: 'AI pass',
    status: jobMark(ai) === 'queued' ? 'queued' : aiItems.length ? worstOf(aiItems) : 'none',
    ran: fmtTime(ai?.ranAt),
    action: <QueueJob id={id} kind="ai" job={ai} />,
    note: (
      <>
        {ai?.usage && [ai.usage.model, ai.usage.turns && `${ai.usage.turns} turns`, ai.usage.costUsd && `about $${Number(ai.usage.costUsd).toFixed(2)}`].filter(Boolean).join(' · ')}
        <AiPassHelp />
      </>
    ),
    items: aiItems,
  });

  return groups;
}

const PROGRAMME_SOURCE: Record<string, string> = {
  official_feed: 'Uses the official programme feed',
  other_source: 'Gets programme data from somewhere other than the official feed',
  hardcoded: 'Programme is hard-coded in the repository',
  none: 'Does not use programme data',
  unclear: 'Not clear where programme data comes from',
};
const PROGRAMME_UPDATES: Record<string, string> = {
  polls_version: 'Polls version.json and fetches new revisions while running (recommended).',
  refetches_latest: 'Re-downloads latest.json on a timer while running.',
  fetched_on_load: 'Fetches the programme each time the app opens; picks up changes on reload.',
  bundled_at_build: 'Programme is copied in when the app is built: no updates during the conference.',
  none: 'Never refreshes the programme.',
  unclear: 'Not clear how the programme is kept up to date.',
};
const PDF_HANDLING: Record<string, string> = {
  none: 'Does not touch paper PDFs.',
  links_only: 'Links out to papers only (DOI / ACM DL).',
  downloads: 'Downloads paper PDFs.',
  stores: 'Stores paper PDFs or their text.',
  processes: 'Parses, summarises or sends on paper PDF content.',
  unclear: 'Not clear whether it handles paper PDFs.',
};

/** What the AI pass says about the app (reference for chairs; judges see the first parts). */
const ANSWERS: [string, string][] = [
  ['team', 'Team name'],
  ['lead_name', 'Lead contact name'],
  ['lead_email', 'Lead contact email'],
  ['members_raw', 'Team members'],
  ['country', 'Country or region'],
  ['coi_declared', 'CHI 2027 authors, committee members or organisers'],
  ['coi_details', 'Details'],
  ['app_name', 'App name'],
  ['tagline', 'Tagline'],
  ['one_liner', 'One-line description'],
  ['description', 'Full description'],
  ['audience', 'Intended audience'],
  ['app_url', 'App URL'],
  ['repo_url', 'Repository URL'],
  ['video_url', 'Walkthrough video'],
  ['icon_url', 'App icon'],
  ['licence_declared', 'Open source licence'],
  ['third_party', 'Third-party libraries, APIs, models and AI tools'],
  ['personal_data', 'Personal data collected or processed'],
  ['ip_confirmed', 'Intellectual property'],
  ['dp_committed', 'Data protection'],
  ['accessibility', 'Accessibility features'],
  ['ai_components', 'LLM or AI components'],
  ['notes', 'Anything else the judges should know'],
];
const URL_FIELDS = new Set(['app_url', 'repo_url', 'video_url', 'icon_url']);

/** Everything the team answered on the form, as imported. Chairs only: includes lead contact and conflict details. */
function FormAnswers({ sub }: { sub: DocumentData }) {
  const show = (k: string): ReactNode => {
    const v = sub[k];
    if (k === 'coi_declared') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.length ? v.join(', ') : null;
    if (!v) return null;
    if (URL_FIELDS.has(k)) return safeHref(v) ? <ExtLink href={v}>{String(v)}</ExtLink> : String(v);
    return String(v);
  };
  const late = (sub.intake?.form?.issues ?? []).some((i: { field: string; level: string }) => i.field === 'completed' && i.level === 'flag');
  return (
    <details className="history" id="form-answers" open>
      <summary>Form answers</summary>
      <dl className="answers">
        <dt>Response</dt>
        <dd>
          {sub.form_id}
          {sub.form_ids?.length > 1 && ` (replaces ${sub.form_ids.filter((f: string) => f !== sub.form_id).join(', ')})`}
        </dd>
        <dt>Completed</dt>
        <dd>
          {fmtTime(sub.completed) ?? '—'}
          {late && (
            <>
              {' '}
              <Mk m="warning" /> late
            </>
          )}
        </dd>
        {ANSWERS.map(([k, label]) =>
          k === 'coi_details' && !sub.coi_declared && !sub.coi_details ? null : (
            <Fragment key={k}>
              <dt>{label}</dt>
              <dd className="answer">{show(k) ?? <span className="muted">—</span>}</dd>
            </Fragment>
          ),
        )}
      </dl>
    </details>
  );
}

function AiSummary({ sub, audit }: { sub: DocumentData; audit: DocumentData | undefined }) {
  const ai = audit?.ai;
  const r = ai?.report;
  if (!r) return null;
  const repo = sub.repo_url as string | undefined;
  return (
    <details className="history" open>
      <summary>AI summary of the app</summary>
      <h3>How it works (judges see this)</h3>
      <p>{r.how_it_works}</p>
      <p className="small">Stack: {r.stack?.join(' · ')}</p>
      <h3>Personal data found (judges see the table, not the evidence)</h3>
      <p className="small">Team's declaration: “{sub.personal_data || '—'}”</p>
      {r.personal_data?.length ? (
        <table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Kept</th>
              <th>Sent to</th>
              <th>Declared</th>
              <th>Evidence</th>
            </tr>
          </thead>
          <tbody>
            {r.personal_data.map((p: { data: string; kept_where: string; kept_detail?: string; sent_to: string[]; declared: string; evidence: Loc[] }, i: number) => (
              <tr key={i}>
                <td>{p.data}</td>
                <td>
                  {p.kept_where.replace('_', ' ')}
                  {p.kept_detail && <div className="small">{p.kept_detail}</div>}
                </td>
                <td>{p.sent_to.join(', ') || '—'}</td>
                <td>{p.declared}</td>
                <td className="small">
                  {p.evidence.map((e, k) => (
                    <div key={k}>
                      <Where loc={e} repo={repo} sha={ai.sha} />
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">None found.</p>
      )}
      <h3>AI components</h3>
      {r.ai_components?.length ? (
        <ul>
          {r.ai_components.map((a: { service: string; user_data_sent: string; key_location: string }, i: number) => (
            <li key={i}>
              <strong>{a.service}</strong>: {a.user_data_sent} (key: {a.key_location})
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None found.</p>
      )}
      <h3>Working versus mocked</h3>
      <p className="small">Matches the team's notes: {r.functional_vs_mocked?.matches_team_notes?.replace('_', ' ')}</p>
      <ul>
        {r.functional_vs_mocked?.working?.map((w: string, i: number) => <li key={`w${i}`}>Working: {w}</li>)}
        {r.functional_vs_mocked?.mocked?.map((m: string, i: number) => <li key={`m${i}`}>Mocked: {m}</li>)}
      </ul>
    </details>
  );
}

const WHAT: Record<string, string> = { 'audit:scan': 'Scanners', 'audit:live': 'Live app', 'audit:ai': 'AI pass', snapshot: 'Repository snapshot' };

function History({ runs, auditRuns }: { runs: DocumentData[]; auditRuns: DocumentData[] }) {
  const all: DocumentData[] = [...runs, ...auditRuns.map((r): DocumentData => ({ ...r, kind: `audit:${r.kind}` }))].sort((a, b) => (b.at?.toMillis?.() ?? 0) - (a.at?.toMillis?.() ?? 0));
  if (!all.length) return <p className="muted">No runs yet.</p>;
  return (
    <table className="checklist">
      <thead>
        <tr>
          <th className="mark-col">Result</th>
          <th>What</th>
          <th>When</th>
          <th>Detail</th>
        </tr>
      </thead>
      <tbody>
        {all.map((r) => (
          <tr key={r.id}>
            <td className="mark-col">
              <span title={MARK[asMark(r.status)].label}>
                <Mk m={asMark(r.status)} />
              </span>
            </td>
            <td>{r.kind === 'check' ? `${{ app: 'App loads', icon: 'Icon', video: 'Video' }[r.name as string] ?? r.name} check` : (WHAT[r.kind] ?? r.kind)}</td>
            <td className="small">{r.at?.toDate ? fmtTime(r.at.toDate().toISOString()) : '—'}</td>
            <td className="small">
              {r.detail ?? r.error ?? (r.sha ? `commit ${String(r.archivedSha ?? r.sha).slice(0, 10)}` : '')}
              {r.manual && ` · ${r.manual}`}
              {r.attempts > 1 && ' · retried'}
              {r.logUrl && safeHref(r.logUrl) && (
                <>
                  {' · '}
                  <ExtLink href={r.logUrl}>log</ExtLink>
                </>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
