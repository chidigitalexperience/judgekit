import { describe, expect, it } from 'vitest';
import {
  applyCheck,
  cleanFingerprint,
  compareFingerprint,
  isListed,
  isShowcaseApp,
  windowHours,
  type Check,
  type Fingerprint,
  type Freeze,
} from './freezeLogic';

const H = (c: string) => c.repeat(64);
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

const fp = (over: Partial<Fingerprint> = {}): Fingerprint => ({
  finalHost: 'team.example.org',
  assets: [
    { key: 'document /', sha256: H('1') },
    { key: 'script /assets/app.js', sha256: H('2') },
    { key: 'stylesheet /assets/app.css', sha256: H('3') },
  ],
  thirdParty: ['fonts.example.net'],
  trackers: [],
  ...over,
});

const check = (over: Partial<Check> = {}): Check => ({
  runId: 'gh-1-1',
  attempt: 1,
  at: '2027-05-10T10:00:00Z',
  online: true,
  fingerprint: fp(),
  headSha: SHA,
  ...over,
});

const frozen = (over: Partial<Freeze> = {}): Freeze => ({
  baseline: { fingerprint: fp(), unstable: [], sha: SHA, runId: 'gh-0-1', approvedBy: 'freeze start', approvedAt: '2027-05-01T00:00:00Z' },
  ...over,
});

const NOW = Date.parse('2027-05-10T10:00:00Z');
const changedJs = fp({ assets: [...fp().assets.filter((a) => a.key !== 'script /assets/app.js'), { key: 'script /assets/app.js', sha256: H('9') }] });

describe('cleanFingerprint', () => {
  it('keeps valid assets, sorted, and drops the rest', () => {
    const f = cleanFingerprint({
      finalHost: 'Team.Example.org',
      assets: [
        { key: 'script /b.js', sha256: H('2') },
        { key: 'document /', sha256: H('1') },
        { key: 'xhr /api', sha256: H('3') },
        { key: 'script /b.js', sha256: H('4') },
        { key: 'script /c.js', sha256: 'nothex' },
      ],
      thirdParty: ['cdn.example.net', 'bad host'],
      trackers: [],
    });
    expect(f).toEqual({
      finalHost: 'team.example.org',
      assets: [
        { key: 'document /', sha256: H('1') },
        { key: 'script /b.js', sha256: H('2') },
      ],
      thirdParty: ['cdn.example.net'],
      trackers: [],
    });
  });
  it('rejects a fingerprint without a host', () => {
    expect(cleanFingerprint({ assets: [] })).toBeNull();
    expect(cleanFingerprint(null)).toBeNull();
  });
});

describe('compareFingerprint', () => {
  const base = { fingerprint: fp(), unstable: [] as string[] };
  it('same fingerprint, same', () => {
    expect(compareFingerprint(base, fp())).toEqual({ deployed: 'same', changes: [], info: [] });
  });
  it('a changed script is a change', () => {
    const d = compareFingerprint(base, changedJs);
    expect(d.deployed).toBe('changed');
    expect(d.changes).toEqual(['changed: script /assets/app.js']);
  });
  it('an added or removed file is a change', () => {
    const d = compareFingerprint(base, fp({ assets: [...fp().assets.slice(0, 2), { key: 'script /assets/new.js', sha256: H('5') }] }));
    expect(d.changes).toEqual(['new file: script /assets/new.js', 'no longer loaded: stylesheet /assets/app.css']);
  });
  it('files that change on every load are ignored', () => {
    const d = compareFingerprint({ fingerprint: fp(), unstable: ['document /'] }, fp({ assets: [{ key: 'document /', sha256: H('8') }, ...fp().assets.slice(1)] }));
    expect(d.deployed).toBe('same');
    expect(d.info).toEqual(['changed (changes on every load): document /']);
  });
  it('a new tracker or a different site is a change; a new font host is not', () => {
    expect(compareFingerprint(base, fp({ trackers: ['google-analytics.com'], thirdParty: ['fonts.example.net', 'google-analytics.com'] })).changes).toEqual([
      'new tracker: google-analytics.com',
    ]);
    expect(compareFingerprint(base, fp({ finalHost: 'other.example.com' })).deployed).toBe('changed');
    const d = compareFingerprint(base, fp({ thirdParty: ['fonts.example.net', 'cdn.example.com'] }));
    expect(d).toEqual({ deployed: 'same', changes: [], info: ['new third-party host: cdn.example.com'] });
  });
  it('repository-only monitoring never reports a deployed change', () => {
    const d = compareFingerprint(base, changedJs, 'repo');
    expect(d.deployed).toBe('same');
    expect(d.info[0]).toMatch(/^ignored \(repository-only monitoring\)/);
  });
});

describe('applyCheck', () => {
  it('outside the freeze, only records the last check', () => {
    const o = applyCheck(frozen(), check({ fingerprint: changedJs, attempt: 2 }), false, NOW);
    expect(o.freeze.hidden).toBeUndefined();
    expect(o.freeze.last?.deployed).toBe('changed');
    expect(o.recheck).toBe(false);
  });

  it('start of freeze: asks for a second load, then records the baseline', () => {
    const first = applyCheck({ awaitingBaseline: true }, check(), true, NOW);
    expect(first.recheck).toBe(true);
    expect(first.freeze.baseline).toBeUndefined();
    const second = applyCheck(first.freeze, check({ attempt: 2, unstable: ['document /'] }), true, NOW);
    expect(second.freeze.baseline?.unstable).toEqual(['document /']);
    expect(second.freeze.baseline?.sha).toBe(SHA);
    expect(second.freeze.awaitingBaseline).toBe(false);
    expect(second.events.map((e) => e.event)).toEqual(['baseline']);
  });

  it('an app accepted after the freeze started has no baseline and is never hidden', () => {
    const o = applyCheck({}, check({ attempt: 2 }), true, NOW);
    expect(o.freeze.baseline).toBeUndefined();
    expect(o.freeze.hidden).toBeUndefined();
  });

  it('unchanged app: nothing happens', () => {
    const o = applyCheck(frozen(), check(), true, NOW);
    expect(o).toMatchObject({ recheck: false, hiddenNow: false, events: [] });
    expect(o.freeze.last?.deployed).toBe('same');
  });

  it('a change is re-checked before it hides the app', () => {
    const first = applyCheck(frozen(), check({ fingerprint: changedJs }), true, NOW);
    expect(first.recheck).toBe(true);
    expect(first.freeze.hidden).toBeUndefined();
    const second = applyCheck(first.freeze, check({ fingerprint: changedJs, attempt: 2 }), true, NOW);
    expect(second.hiddenNow).toBe(true);
    expect(second.freeze.hidden).toMatchObject({ reason: 'unapproved-change', by: 'monitor' });
    // Seen again: stays hidden, no second deploy.
    const third = applyCheck(second.freeze, check({ fingerprint: changedJs, attempt: 2 }), true, NOW);
    expect(third.hiddenNow).toBe(false);
    expect(third.events).toEqual([]);
  });

  it('a one-off difference that the second load does not show is not a change', () => {
    const second = applyCheck(frozen(), check({ attempt: 2 }), true, NOW);
    expect(second.freeze.hidden).toBeUndefined();
  });

  it('inside a fix window, a change waits for approval', () => {
    const f = frozen({ window: { until: '2027-05-10T12:00:00Z', by: 'chair@example.org', openedAt: '2027-05-10T09:00:00Z' } });
    const o = applyCheck(f, check({ fingerprint: changedJs }), true, NOW);
    expect(o.recheck).toBe(false);
    expect(o.freeze.hidden).toBeUndefined();
    expect(o.freeze.pending).toEqual({ runId: 'gh-1-1', at: '2027-05-10T10:00:00Z' });
    expect(o.events.map((e) => e.event)).toEqual(['change-in-window']);
  });

  it('a window that ends with the change unapproved hides the app', () => {
    const f = frozen({
      window: { until: '2027-05-10T09:30:00Z', by: 'chair@example.org', openedAt: '2027-05-10T07:30:00Z' },
      pending: { runId: 'gh-0-1', at: '2027-05-10T08:00:00Z' },
    });
    const first = applyCheck(f, check({ fingerprint: changedJs }), true, NOW);
    expect(first.recheck).toBe(true);
    expect(first.freeze.window).toBeNull();
    const second = applyCheck(first.freeze, check({ fingerprint: changedJs, attempt: 2 }), true, NOW);
    expect(second.freeze.hidden?.reason).toBe('window-expired');
  });

  it('a window that ends with nothing changed just closes', () => {
    const f = frozen({ window: { until: '2027-05-10T09:30:00Z', by: 'chair@example.org', openedAt: '2027-05-10T07:30:00Z' } });
    const o = applyCheck(f, check(), true, NOW);
    expect(o.freeze.window).toBeNull();
    expect(o.freeze.hidden).toBeUndefined();
  });

  it('a new commit alone is flagged once, not hidden', () => {
    const o = applyCheck(frozen(), check({ headSha: SHA2 }), true, NOW);
    expect(o.freeze.last?.repo).toBe('changed');
    expect(o.freeze.hidden).toBeUndefined();
    expect(o.events.map((e) => e.event)).toEqual(['repo-changed']);
    expect(applyCheck(o.freeze, check({ headSha: SHA2 }), true, NOW).events).toEqual([]);
  });

  it('an app that did not load changes nothing but its online status', () => {
    const o = applyCheck(frozen(), check({ fingerprint: null, online: false, attempt: 2 }), true, NOW);
    expect(o.freeze.last).toMatchObject({ online: false, deployed: 'unknown' });
    expect(o.freeze.hidden).toBeUndefined();
  });
});

describe('listing', () => {
  it('lists an app only if it is neither pulled nor hidden', () => {
    expect(isListed({})).toBe(true);
    expect(isListed({ pulled: { by: 'c', at: 't', note: 'n' } })).toBe(false);
    expect(isListed({ freeze: { hidden: { reason: 'unapproved-change', at: 't', by: 'monitor' } } })).toBe(false);
    expect(isListed({ pulled: null, freeze: { hidden: null } })).toBe(true);
  });
  it('the showcase is accepted, not withdrawn, entries', () => {
    expect(isShowcaseApp({ outcome: 'accept' })).toBe(true);
    expect(isShowcaseApp({ outcome: 'accept', withdrawn: true })).toBe(false);
    expect(isShowcaseApp({ outcome: 'decline' })).toBe(false);
    expect(isShowcaseApp({})).toBe(false);
  });
  it('fix windows are 15 minutes to 24 hours, default 2', () => {
    expect(windowHours(4)).toBe(4);
    expect(windowHours(0)).toBe(2);
    expect(windowHours(48)).toBe(2);
    expect(windowHours('x')).toBe(2);
  });
});
