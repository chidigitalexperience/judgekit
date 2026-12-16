import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

let env: RulesTestEnvironment;

const chair = { email: 'chair@example.org', email_verified: true, firebase: { sign_in_provider: 'google.com' } };

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'judgekit-rules-test',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'config/admins'), { emails: ['chair@example.org'] });
    await setDoc(doc(db, 'submissions/DX-001'), { team: 'Team Alpha', lead_email: 'lead@example.org' });
    await setDoc(doc(db, 'submissions/DX-001/runs/r1'), { kind: 'snapshot', status: 'passed' });
    await setDoc(doc(db, 'packs/DX-001'), { app_name: 'Alpha App' });
    await setDoc(doc(db, 'audits/DX-001'), { scan: { status: 'passed' } });
    await setDoc(doc(db, 'audits/DX-001/runs/scan-r1'), { kind: 'scan', status: 'passed' });
    await setDoc(doc(db, 'tasks/t1'), { submissionId: 'DX-001', judgeId: 'judge-1', state: 'open', tokenHash: 'h' });
    await setDoc(doc(db, 'taskLinks/t1'), { url: 'https://judge.example/t/x' });
    await setDoc(doc(db, 'judges/judge-1'), { name: 'Ada', email: 'ada@example.org' });
  });
});

describe('signed out', () => {
  it('cannot read anything', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'config/admins')));
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
    await assertFails(getDoc(doc(db, 'packs/DX-001')));
    await assertFails(getDoc(doc(db, 'audits/DX-001')));
    await assertFails(getDoc(doc(db, 'judges/judge-1')));
    await assertFails(getDoc(doc(db, 'taskLinks/t1')));
    await assertFails(getDoc(doc(db, 'config/judging')));
    await assertFails(getDoc(doc(db, 'config/preview')));
  });
});

describe('chair on the allowed list', () => {
  it('can read config/admins but not change it', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'config/admins')));
    await assertSucceeds(getDoc(doc(db, 'config/preview')));
    await assertFails(setDoc(doc(db, 'config/preview'), { entries: 1 }));
    await assertFails(setDoc(doc(db, 'config/admins'), { emails: ['chair@example.org', 'x@example.org'] }));
  });

  it('matches the email case-insensitively', async () => {
    const db = env.authenticatedContext('chair', { ...chair, email: 'Chair@Example.org' }).firestore();
    await assertSucceeds(getDoc(doc(db, 'config/admins')));
  });

  it('can read and write submissions and the counter', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'submissions/DX-001')));
    await assertSucceeds(setDoc(doc(db, 'submissions/DX-002'), { team: 'New' }));
    await assertSucceeds(setDoc(doc(db, 'meta/counters'), { submissions: 2 }));
  });

  it('can read run history but not write it', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'submissions/DX-001/runs/r1')));
    await assertFails(setDoc(doc(db, 'submissions/DX-001/runs/r2'), { status: 'passed' }));
  });

  it('can read packs but not write them (functions only)', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'packs/DX-001')));
    await assertFails(setDoc(doc(db, 'packs/DX-001'), { app_name: 'x' }));
  });

  it('can read audits and their history but not write them (functions only)', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'audits/DX-001')));
    await assertSucceeds(getDoc(doc(db, 'audits/DX-001/runs/scan-r1')));
    await assertFails(setDoc(doc(db, 'audits/DX-001'), { scan: { status: 'passed', wanted: true } }));
    await assertFails(setDoc(doc(db, 'audits/DX-001/runs/x'), { kind: 'scan' }));
  });

  it('manages judges and judging settings; reads tasks and links but never writes them', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(setDoc(doc(db, 'judges/judge-2'), { name: 'Grace', email: 'grace@example.org' }));
    await assertSucceeds(setDoc(doc(db, 'config/judging'), { deadline: '15 January 2027' }));
    await assertSucceeds(getDoc(doc(db, 'tasks/t1')));
    await assertSucceeds(getDoc(doc(db, 'taskLinks/t1')));
    await assertFails(setDoc(doc(db, 'tasks/t2'), { judgeId: 'judge-1' }));
    await assertFails(setDoc(doc(db, 'taskLinks/t1'), { url: 'x' }));
  });

  it('reads the showcase state but changes it only through functions', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'submissions/DX-003'), { team: 'Gamma', outcome: 'accept', freeze: { hidden: null }, pulled: null });
      await setDoc(doc(db, 'submissions/DX-003/freezeLog/l1'), { event: 'pulled' });
      await setDoc(doc(db, 'monitor/DX-003'), { online: true });
      await setDoc(doc(db, 'monitor/DX-003/checks/r1-1'), { online: true });
      await setDoc(doc(db, 'config/freeze'), { active: true });
    });
    const db = env.authenticatedContext('chair', chair).firestore();
    for (const p of ['submissions/DX-003/freezeLog/l1', 'monitor/DX-003', 'monitor/DX-003/checks/r1-1', 'config/freeze']) {
      await assertSucceeds(getDoc(doc(db, p)));
    }
    // Other fields of an accepted entry stay editable.
    await assertSucceeds(updateDoc(doc(db, 'submissions/DX-003'), { team: 'Gamma 2' }));
    // Taking an app down, putting it back or approving a version is a logged function call.
    await assertFails(updateDoc(doc(db, 'submissions/DX-003'), { pulled: { by: 'chair@example.org', at: 'now', note: 'x' } }));
    await assertFails(updateDoc(doc(db, 'submissions/DX-003'), { 'freeze.hidden': { reason: 'chair' } }));
    await assertFails(updateDoc(doc(db, 'submissions/DX-003'), { repin: { sha: 'a' } }));
    await assertFails(setDoc(doc(db, 'submissions/DX-004'), { team: 'New', pulled: null }));
    await assertFails(setDoc(doc(db, 'config/freeze'), { active: false }));
    await assertFails(setDoc(doc(db, 'monitor/DX-003'), { online: false }));
    await assertFails(setDoc(doc(db, 'submissions/DX-003/freezeLog/l2'), { event: 'x' }));
  });

  it('cannot yet touch collections from later milestones', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertFails(setDoc(doc(db, 'reviews/t1'), { judgeId: 'j1' }));
  });
});

describe('not a chair', () => {
  it('rejects an email not on the list', async () => {
    const db = env
      .authenticatedContext('other', { ...chair, email: 'someone@example.org' })
      .firestore();
    await assertFails(getDoc(doc(db, 'config/admins')));
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
  });

  it('rejects a listed email that is not verified', async () => {
    const db = env.authenticatedContext('chair', { ...chair, email_verified: false }).firestore();
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
  });

  it('rejects a listed email from a non-Google provider', async () => {
    const db = env
      .authenticatedContext('chair', { ...chair, firebase: { sign_in_provider: 'password' } })
      .firestore();
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
  });

  it('rejects a judge custom token', async () => {
    const db = env
      .authenticatedContext('judge-1', { judgeId: 'judge-1', firebase: { sign_in_provider: 'custom' } })
      .firestore();
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
    await assertFails(getDoc(doc(db, 'config/admins')));
    await assertFails(getDoc(doc(db, 'packs/DX-001')));
    await assertFails(getDoc(doc(db, 'audits/DX-001')));
    await assertFails(getDoc(doc(db, 'judges/judge-1')));
    await assertFails(getDoc(doc(db, 'taskLinks/t1')));
    await assertFails(getDoc(doc(db, 'config/judging')));
  });
});

describe('judges (custom token from a task link)', () => {
  const judge = (id: string) =>
    env.authenticatedContext(id, { judgeId: id, firebase: { sign_in_provider: 'custom' } }).firestore();
  const draft = { taskId: 't1', judgeId: 'judge-1', submissionId: 'DX-001', status: 'draft', scores: {} };

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'packs/DX-001'), { app_name: 'Alpha App', allowedJudges: ['judge-1'] });
      await setDoc(doc(db, 'packs/DX-002'), { app_name: 'Beta App', allowedJudges: ['judge-2'] });
      await setDoc(doc(db, 'tasks/t2'), { submissionId: 'DX-002', judgeId: 'judge-2', state: 'open', tokenHash: 'h2' });
      await setDoc(doc(db, 'tasks/t3'), { submissionId: 'DX-002', judgeId: 'judge-1', state: 'submitted' });
      await setDoc(doc(db, 'reviews/t1'), draft);
      await setDoc(doc(db, 'reviews/t2'), { ...draft, taskId: 't2', judgeId: 'judge-2', submissionId: 'DX-002' });
      await setDoc(doc(db, 'reviews/t3'), { ...draft, taskId: 't3', submissionId: 'DX-002', status: 'submitted' });
      await setDoc(doc(db, 'reviewTotals/t1'), { weightedTotal: 80 });
    });
  });

  it('reads only their own tasks and reviews, and packs they are allowed', async () => {
    const db = judge('judge-1');
    await assertSucceeds(getDoc(doc(db, 'tasks/t1')));
    await assertSucceeds(getDoc(doc(db, 'reviews/t1')));
    await assertSucceeds(getDoc(doc(db, 'packs/DX-001')));
    await assertFails(getDoc(doc(db, 'tasks/t2')));
    await assertFails(getDoc(doc(db, 'reviews/t2')));
    await assertFails(getDoc(doc(db, 'packs/DX-002')));
    await assertFails(getDoc(doc(db, 'reviewTotals/t1')));
    await assertFails(getDoc(doc(db, 'judges/judge-1')));
  });

  it('edits their own draft with whole scores 1-5', async () => {
    const db = judge('judge-1');
    await assertSucceeds(updateDoc(doc(db, 'reviews/t1'), { scores: { ux: 4, tech: null }, toTeam: 'Nice', recommendation: 'accept' }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { scores: { ux: 6 } }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { scores: { ux: 0 } }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { scores: { ux: 3.5 } }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { scores: { weight: 3 } }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { toTeam: 'x'.repeat(20001) }));
  });

  it('cannot submit, re-own, create or delete a review', async () => {
    const db = judge('judge-1');
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { status: 'submitted' }));
    await assertFails(updateDoc(doc(db, 'reviews/t1'), { judgeId: 'judge-2' }));
    await assertFails(setDoc(doc(db, 'reviews/t9'), { ...draft, taskId: 't9' }));
    await assertFails(deleteDoc(doc(db, 'reviews/t1')));
  });

  it("cannot edit another judge's draft or a submitted review", async () => {
    const db = judge('judge-1');
    await assertFails(updateDoc(doc(db, 'reviews/t2'), { toTeam: 'x' }));
    await assertFails(updateDoc(doc(db, 'reviews/t3'), { toTeam: 'changed' }));
  });

  it('cannot edit a draft once the task is no longer open', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'tasks/t1'), { state: 'cancelled' });
    });
    await assertFails(updateDoc(doc(judge('judge-1'), 'reviews/t1'), { toTeam: 'late' }));
  });

  it('cannot write tasks or packs', async () => {
    const db = judge('judge-1');
    await assertFails(updateDoc(doc(db, 'tasks/t1'), { state: 'submitted' }));
    await assertFails(updateDoc(doc(db, 'packs/DX-002'), { allowedJudges: ['judge-1'] }));
  });
});

describe('team result pages', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'results/DX-001'), { tokenHash: 'h', published: false, details: { running: { incident: { email: 'x@example.org' } } } });
      await setDoc(doc(db, 'results/DX-001/items/i1'), { text: 'Implement sign-in', status: 'done', teamNote: 'Done in v2' });
      await setDoc(doc(db, 'results/DX-001/changes/tagline'), { field: 'tagline', value: 'x', status: 'pending' });
      await setDoc(doc(db, 'results/DX-001/requests/r1'), { reason: 'bug', status: 'pending' });
      await setDoc(doc(db, 'resultLinks/DX-001'), { url: 'https://judge.example/r/x' });
      await setDoc(doc(db, 'config/results'), { released: false });
    });
  });

  it('are closed to anyone signed out and to judges', async () => {
    const judgeDb = env.authenticatedContext('judge-1', { judgeId: 'judge-1', firebase: { sign_in_provider: 'custom' } }).firestore();
    for (const db of [env.unauthenticatedContext().firestore(), judgeDb]) {
      for (const p of ['results/DX-001', 'results/DX-001/items/i1', 'results/DX-001/changes/tagline', 'results/DX-001/requests/r1', 'resultLinks/DX-001', 'config/results']) {
        await assertFails(getDoc(doc(db, p)));
      }
      await assertFails(updateDoc(doc(db, 'results/DX-001'), { published: true }));
    }
  });

  it('let a chair publish, edit settings and the checklist, but not the token, details, proposals or requests', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'results/DX-001')));
    await assertSucceeds(getDoc(doc(db, 'resultLinks/DX-001')));
    await assertSucceeds(updateDoc(doc(db, 'results/DX-001'), { published: true }));
    await assertFails(updateDoc(doc(db, 'results/DX-001'), { tokenHash: 'other' }));
    await assertFails(updateDoc(doc(db, 'results/DX-001'), { 'details.running': null }));
    await assertSucceeds(setDoc(doc(db, 'config/results'), { released: true }));
    await assertSucceeds(setDoc(doc(db, 'results/DX-001/items/i2'), { text: 'Update your data statement', source: 'chairs', order: 2, status: 'open' }));
    await assertFails(setDoc(doc(db, 'results/DX-001/items/i3'), { text: 'x', status: 'confirmed' }));
    await assertSucceeds(updateDoc(doc(db, 'results/DX-001/items/i1'), { status: 'returned', chairNote: 'Not yet live' }));
    await assertFails(updateDoc(doc(db, 'results/DX-001/items/i1'), { teamNote: 'rewritten' }));
    await assertFails(updateDoc(doc(db, 'results/DX-001/changes/tagline'), { status: 'approved' }));
    await assertFails(updateDoc(doc(db, 'results/DX-001/requests/r1'), { status: 'granted' }));
    await assertFails(setDoc(doc(db, 'resultLinks/DX-002'), { url: 'x' }));
  });
});
