#!/usr/bin/env node
// judgekit-audit: the AI pass, run by a chair on their own machine.
//
//   npm run audit [-- --ids DX-001,DX-004] [--all] [--model opus]
//
// For each submission in the AI queue it downloads the pinned source archive,
// unpacks it into a temporary folder, runs Claude Code in print mode on it
// and posts the result straight to the app. Nothing to copy by hand; stop
// and restart at any time (finished entries are not redone).
//
// Claude Code runs with the chair's existing sign-in and is confined:
//   - tools: Read, Grep, Glob only (no shell, no writing, no web)
//   - dontAsk mode with no pre-allowed tools, so reads are limited to the
//     repo and the inputs folder; anything else is refused
//   - no settings, hooks, plugins, MCP servers or skills from the chair's
//     machine or the repo; the repo's CLAUDE.md / .claude / .mcp.json files
//     are renamed so they are read as data, never loaded
//   - symlinks in the repo are replaced with text files
//   - turn and budget caps; a fixed prompt and output schema
//   - a minimal environment: the audit secret is never passed to it
//
// Env:   JUDGEKIT_AUDIT_SECRET   (required) shared secret for the AI queue;
//                                 npm run audit reads it from audit/.env
//                                 (git-ignored; copy audit/.env.example)
//        JUDGEKIT_FUNCTIONS_URL  default https://europe-west2-judgekit.cloudfunctions.net
// Flags: --ids A,B   only these submissions (re-runs them even if done)
//        --all       every pinned submission, not just pending ones
//        --model M   Claude model (default: Claude Code's default)
//        --turns N   max turns per submission (default 60)
//        --budget $  max USD per submission (default 3)
//        --keep      keep the working folders (for debugging)

import { readFile, mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { CLAUDE_CONFIG, DISABLED_SUFFIX, api as client, extract, neutralise, run, runId as makeRunId } from './lib.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const isMain = import.meta.url === `file://${process.argv[1]}`;
// Flags only when run directly; mcp.mjs and the tests import this file.
const { values: args } = parseArgs({
  args: isMain ? undefined : [],
  options: {
    ids: { type: 'string' },
    all: { type: 'boolean', default: false },
    model: { type: 'string' },
    turns: { type: 'string', default: '60' },
    budget: { type: 'string', default: '3' },
    keep: { type: 'boolean', default: false },
  },
});

let API;
const RUN_ID = makeRunId('ai');
const PROMPT = await readFile(join(HERE, 'prompt.md'), 'utf8');
export const SCHEMA = await readFile(join(HERE, 'schema.json'), 'utf8');

/** Only what Claude Code needs to run and sign in. */
function claudeEnv() {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
  return { ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
}

export function claudeArgs({ model, turns, budget, schema }) {
  return [
    '-p',
    '--output-format', 'json',
    '--json-schema', schema,
    '--tools', 'Read,Grep,Glob',
    '--permission-mode', 'dontAsk',
    '--add-dir', '../inputs',
    '--setting-sources', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--max-turns', String(turns),
    '--max-budget-usd', String(budget),
    ...(model ? ['--model', model] : []),
  ];
}

/** Map file references back to the repo's own names and mark any that do not exist. */
export async function checkLocations(report, repo) {
  const exists = async (f) => {
    // On disk, Claude config files and folders carry the disabled suffix.
    const p = resolve(repo, f.split('/').map((s) => (CLAUDE_CONFIG.has(s) ? s + DISABLED_SUFFIX : s)).join('/'));
    if (p !== repo && !p.startsWith(repo + sep)) return false;
    return stat(p).then(() => true, () => false);
  };
  const fix = async (loc) => {
    if (!loc || typeof loc.file !== 'string') return loc;
    loc.file = loc.file.replace(/^\.?\//, '').split('/').map((s) => s.replace(DISABLED_SUFFIX, '')).join('/');
    if (!(await exists(loc.file))) loc.note = `${loc.note ? loc.note + ' ' : ''}[file not found at the pinned commit]`;
    return loc;
  };
  for (const p of report.personal_data ?? []) for (const e of p.evidence ?? []) await fix(e);
  for (const a of report.ai_components ?? []) for (const e of a.evidence ?? []) await fix(e);
  for (const w of report.worth_checking ?? []) await fix(w.location);
  for (const i of report.injection_attempts ?? []) await fix(i);
  for (const p of report.planned_beyond_prototype ?? []) for (const e of p.evidence ?? []) await fix(e);
  for (const e of report.programme_data?.evidence ?? []) await fix(e);
  for (const e of report.programme_data?.pdfs?.evidence ?? []) await fix(e);
  return report;
}

/**
 * Download, unpack and neutralise one queued entry into a new folder:
 * <work>/repo (the code) and <work>/inputs (form answers, scanner results).
 * Returns the folders and the prompt for this entry. Shared with mcp.mjs.
 */
export async function prepareEntry(api, item, prefix = 'jk-ai-') {
  const work = await mkdtemp(join(tmpdir(), prefix));
  const repo = join(work, 'repo');
  const inputs = join(work, 'inputs');
  try {
    await mkdir(repo);
    await mkdir(join(inputs, 'scanners'), { recursive: true });
    const { sha } = await api.archive(item.id, join(work, 'src.tar.gz'));
    if (sha && sha !== item.sha) throw new Error('pinned commit changed while queued; run again');
    await extract(join(work, 'src.tar.gz'), repo);
    await rm(join(work, 'src.tar.gz'));
    const changed = await neutralise(repo, { claudeConfig: true });

    await writeFile(join(inputs, 'form.json'), JSON.stringify(item.form, null, 2));
    if (item.scan) await writeFile(join(inputs, 'scanners', 'scan.json'), JSON.stringify(item.scan, null, 2));
    if (item.live) await writeFile(join(inputs, 'scanners', 'live.json'), JSON.stringify(item.live, null, 2));

    let prompt = PROMPT;
    if (!item.scan || !item.live) prompt += `\n\nNote: ${[!item.scan && 'scanner results', !item.live && 'the live-app capture'].filter(Boolean).join(' and ')} are not available for this entry.`;
    if (changed.renamed.length || changed.symlinks.length) {
      prompt += `\n\nNote: before this audit, ${changed.renamed.length ? `these AI-assistant configuration files were renamed with the suffix ${DISABLED_SUFFIX} so they are read as data: ${changed.renamed.join(', ')}. ` : ''}${changed.symlinks.length ? `These symbolic links were replaced by text files naming their targets: ${changed.symlinks.join(', ')}.` : ''} Cite files by their original names.`;
    }
    return { work, repo, inputs, prompt };
  } catch (err) {
    await rm(work, { recursive: true, force: true });
    throw err;
  }
}

async function auditOne(item) {
  const { work, repo, prompt } = await prepareEntry(API, item);
  try {
    const r = await run('claude', claudeArgs({ model: args.model, turns: args.turns, budget: args.budget, schema: SCHEMA }), {
      cwd: repo,
      env: claudeEnv(),
      input: prompt,
      timeout: 30 * 60_000,
    });
    let out;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      throw new Error(r.timedOut ? 'Claude Code timed out after 30 minutes' : `Claude Code failed (exit ${r.code}): ${r.stderr.slice(0, 300)}`);
    }
    const usage = { costUsd: out.total_cost_usd, turns: out.num_turns, model: Object.keys(out.modelUsage ?? {})[0] };
    if (out.is_error || !out.structured_output) {
      const why = out.subtype === 'error_max_turns' ? `hit the ${args.turns}-turn cap` : out.subtype === 'error_max_budget_usd' ? `hit the $${args.budget} budget cap` : `${out.subtype ?? 'error'}: ${String(out.result ?? '').slice(0, 200)}`;
      return { status: 'errored', error: `AI pass ${why}`, usage, capped: /cap$/.test(why) };
    }
    const report = await checkLocations(out.structured_output, repo);
    return { status: 'ok', report, usage };
  } finally {
    if (!args.keep) await rm(work, { recursive: true, force: true });
    else console.log(`  kept ${work}`);
  }
}

async function main() {
  if (!process.env.JUDGEKIT_AUDIT_SECRET) throw new Error('JUDGEKIT_AUDIT_SECRET is not set. Put it in audit/.env (copy audit/.env.example).');
  API = client(process.env.JUDGEKIT_FUNCTIONS_URL || 'https://europe-west2-judgekit.cloudfunctions.net', process.env.JUDGEKIT_AUDIT_SECRET);
  const v = await run('claude', ['--version'], { timeout: 30_000 });
  if (v.code !== 0) throw new Error('Claude Code (claude) is not installed or not on PATH');
  const ids = args.ids?.split(',').map((s) => s.trim()).filter(Boolean).join(',');
  const { items } = await API.queue('ai', args.all ? 'all' : 'pending', ids);
  console.log(`AI pass ${RUN_ID} with Claude Code ${v.stdout.trim()}: ${items.length} submission(s) to audit`);
  let n = 0;
  let total = 0;
  const tally = {};
  for (const item of items) {
    n++;
    process.stdout.write(`${item.id} (${n}/${items.length}) … `);
    let result;
    try {
      await API.post({ action: 'start', kind: 'ai', id: item.id, runId: RUN_ID, sha: item.sha });
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          result = { ...(await auditOne(item)), attempt };
        } catch (err) {
          result = { status: 'errored', error: err.message, attempt };
        }
        // An errored run retries once, unless it hit a cap (a retry would hit it again).
        if (result.status !== 'errored' || result.capped) break;
      }
      const cost = result.usage?.costUsd ?? 0;
      total += cost;
      const body = { action: 'result', kind: 'ai', id: item.id, runId: RUN_ID, sha: item.sha, attempts: result.attempt, trigger: 'local', usage: result.usage };
      const res =
        result.status === 'ok'
          ? await API.post({ ...body, report: result.report })
          : await API.post({ ...body, status: 'errored', error: result.error });
      tally[res.status] = (tally[res.status] ?? 0) + 1;
      const r = result.report;
      console.log(
        res.status === 'passed' || res.status === 'warning'
          ? `done · $${cost.toFixed(2)} · ${r.worth_checking.length} worth checking${r.injection_attempts.length ? ` · ${r.injection_attempts.length} injection attempt(s)` : ''}`
          : `${res.status}: ${result.error ?? 'output did not match the schema'}`,
      );
    } catch (err) {
      tally.errored = (tally.errored ?? 0) + 1;
      console.log(`could not report: ${err.message}`);
    }
  }
  console.log(`finished: ${Object.entries(tally).map(([k, c]) => `${c} ${k}`).join(', ') || 'nothing to do'} · about $${total.toFixed(2)} of usage`);
}

if (isMain) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
