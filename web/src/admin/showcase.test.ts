import { describe, expect, it } from 'vitest';
import { ago, freezeActive, latestCheck, minutesSince, showcaseState } from './showcase';

const NOW = Date.parse('2027-05-10T10:00:00Z');
const base = { baseline: { sha: 'a' } };
const ok = { at: '2027-05-10T09:45:00Z', online: true, last: { deployed: 'same', repo: 'same' } };

describe('showcaseState', () => {
  it('worst first: taken down, then hidden, then waiting', () => {
    expect(showcaseState({ pulled: { note: 'x' }, freeze: { hidden: { reason: 'unapproved-change' } } }, ok, true, NOW)).toBe('pulled');
    expect(showcaseState({ freeze: { ...base, hidden: { reason: 'unapproved-change' } } }, ok, true, NOW)).toBe('hidden');
    expect(showcaseState({ freeze: { ...base, pending: { runId: 'r' } } }, ok, true, NOW)).toBe('awaiting');
  });
  it('fix window: open, or waiting once the app changed in it', () => {
    const window = { until: '2027-05-10T11:00:00Z' };
    expect(showcaseState({ freeze: { ...base, window } }, ok, true, NOW)).toBe('window');
    expect(showcaseState({ freeze: { ...base, window } }, { ...ok, last: { deployed: 'changed' } }, true, NOW)).toBe('awaiting');
    expect(showcaseState({ freeze: { ...base, window: { until: '2027-05-10T09:00:00Z' } } }, ok, true, NOW)).toBe('ok');
  });
  it('during the freeze, an app needs an approved version', () => {
    expect(showcaseState({ freeze: { awaitingBaseline: true } }, ok, true, NOW)).toBe('waiting-baseline');
    expect(showcaseState({}, ok, true, NOW)).toBe('no-baseline');
    expect(showcaseState({}, ok, false, NOW)).toBe('ok');
  });
  it('offline, new commit, never checked', () => {
    expect(showcaseState({ freeze: base }, { ...ok, online: false }, true, NOW)).toBe('offline');
    expect(showcaseState({ freeze: base }, { ...ok, headSha: 'c' }, true, NOW)).toBe('repo-changed');
    expect(showcaseState({}, undefined, false, NOW)).toBe('unchecked');
  });
});

describe('freshness', () => {
  it('reports how long since the last check', () => {
    expect(minutesSince('2027-05-10T09:30:00Z', NOW)).toBe(30);
    expect(minutesSince(undefined, NOW)).toBeNull();
    expect(ago(null)).toBe('never');
    expect(ago(30)).toBe('30 min ago');
    expect(ago(180)).toBe('3 h ago');
    expect(latestCheck([{ at: '2027-05-10T09:00:00Z' }, { at: '2027-05-10T09:30:00Z' }, {}])).toBe('2027-05-10T09:30:00Z');
  });
  it('the freeze is on until it is ended or its end date passes', () => {
    expect(freezeActive({ active: true }, NOW)).toBe(true);
    expect(freezeActive({ active: true, endsAt: '2027-05-01T00:00:00Z' }, NOW)).toBe(false);
    expect(freezeActive({ active: false }, NOW)).toBe(false);
    expect(freezeActive(null, NOW)).toBe(false);
  });
});

describe('after an approval', () => {
  it('compares the repository with the current approved commit', async () => {
    const { repoChanged, currentChanges } = await import('./showcase');
    const sub = { freeze: { baseline: { sha: 'b', approvedAt: '2027-05-10T09:50:00Z' } } };
    const mon = { at: '2027-05-10T09:45:00Z', online: true, headSha: 'b', last: { at: '2027-05-10T09:45:00Z', repo: 'changed', changes: ['changed: script /a.js'], info: [] } };
    expect(repoChanged(sub, mon)).toBe(false);
    expect(showcaseState(sub, mon, true, NOW)).toBe('ok');
    expect(currentChanges(sub, mon).changes).toEqual([]);
    expect(currentChanges({ freeze: { baseline: { sha: 'a', approvedAt: '2027-05-10T09:00:00Z' } } }, mon).changes).toEqual(['changed: script /a.js']);
  });
});
