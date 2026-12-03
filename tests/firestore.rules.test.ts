import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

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
  });
});

describe('signed out', () => {
  it('cannot read anything', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'config/admins')));
    await assertFails(getDoc(doc(db, 'submissions/DX-001')));
    await assertFails(getDoc(doc(db, 'packs/DX-001')));
    await assertFails(getDoc(doc(db, 'audits/DX-001')));
  });
});

describe('chair on the allowed list', () => {
  it('can read config/admins but not change it', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertSucceeds(getDoc(doc(db, 'config/admins')));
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

  it('cannot yet touch collections from later milestones', async () => {
    const db = env.authenticatedContext('chair', chair).firestore();
    await assertFails(setDoc(doc(db, 'tasks/t1'), { judgeId: 'j1' }));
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
  });
});
