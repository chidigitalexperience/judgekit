// Invented data only. Never use values from the real export here.
import { describe, expect, it } from 'vitest';
import { cut, https, mapEntry, youtubeId, checksOf, included } from './map.mjs';

const base = {
  app_name: 'Example Planner',
  tagline: 'Plan a day',
  one_liner: 'Picks sessions for you.',
  description: 'A made-up app.\n\nSecond paragraph.',
  app_url: 'https://planner.example.com/',
  video_url: 'https://www.youtube.com/watch?v=abcdefghijk',
  repo_url: 'https://github.com/example/planner',
  licence_declared: 'MIT',
  team: 'Team Example',
  country: 'Nowhere',
  members: [{ name: 'Ada Example', affiliation: 'Example University' }, { name: 'Bo Example', affiliation: null }],
  audience: ['First-timers', 'Everyone', 'Everyone', 'A very long audience label that goes over thirty'],
  third_party: '- React\n- Leaflet (maps, tiles), OpenStreetMap; Vite',
  personal_data: 'None.',
  accessibility: 'Large text.',
  ai_components: '',
  icon_copy: { sha: 'x', type: 'image/png' },
  checks: { app: { status: 'passed', ranAt: '2026-12-05T13:00:00Z' } },
  hurdles: { open_source: { decision: 'pass' }, security: { decision: 'concern' }, data_protection: { decision: 'pass' } },
  // Never read by the mapper:
  lead_email: 'lead@example.com',
  lead_name: 'Lead Example',
  coi_details: 'secret',
};
const audit = { scan: { status: 'passed', ranAt: '2026-12-06T10:00:00Z', checks: { licence: { status: 'passed' } } }, live: { status: 'passed', ranAt: '2026-12-07T09:00:00Z' } };

describe('cut', () => {
  it('leaves short text', () => expect(cut(' hi ', 10)).toEqual({ text: 'hi', cut: false }));
  it('cuts at a word with an ellipsis', () => {
    const r = cut('one two three four five', 12);
    expect(r.cut).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(12);
    expect(r.text).toBe('one two…');
  });
});

describe('https', () => {
  it('upgrades http', () => expect(https('http://a.example.com/x')).toBe('https://a.example.com/x'));
  it('rejects other schemes and junk', () => {
    expect(https('ftp://a.example.com')).toBeNull();
    expect(https('javascript:alert(1)')).toBeNull();
    expect(https('not a url')).toBeNull();
    expect(https('')).toBeNull();
  });
});

it('finds YouTube ids', () => {
  expect(youtubeId('https://youtu.be/abcdefghijk')).toBe('abcdefghijk');
  expect(youtubeId('https://www.youtube.com/shorts/abcdefghijk')).toBe('abcdefghijk');
  expect(youtubeId('https://drive.google.com/file/d/x/view')).toBeNull();
});

describe('mapEntry', () => {
  const { entry, media, notes } = mapEntry('DX-901', base, audit);

  it('builds the allowlisted fields only', () => {
    expect(Object.keys(entry).sort()).toEqual(
      ['accessibility', 'ai', 'audience', 'award', 'checks', 'data', 'description', 'icon', 'id', 'name', 'repo', 'screenshots', 'summary', 'tagline', 'team', 'url', 'video'].sort(),
    );
    expect(JSON.stringify(entry)).not.toMatch(/lead@example|Lead Example|secret/);
  });

  it('maps text, links, team and libraries', () => {
    expect(entry.url).toBe('https://planner.example.com/');
    expect(entry.team.members).toEqual([
      { name: 'Ada Example', affiliation: 'Example University', profileUrl: null },
      { name: 'Bo Example', affiliation: null, profileUrl: null },
    ]);
    expect(entry.audience).toEqual(['First-timers', 'Everyone']);
    expect(entry.repo.libraries).toEqual(['React', 'Leaflet (maps, tiles)', 'OpenStreetMap', 'Vite']);
    expect(entry.ai).toBe('Not stated.');
    expect(notes).toContain('ai empty');
    expect(entry.data).toEqual([]);
  });

  it('uses hurdle decisions, then the audit, for checks', () => {
    expect(entry.checks.items).toEqual([
      { id: 'online', passed: true },
      { id: 'open-source', passed: true },
      { id: 'security-scan', passed: false },
      { id: 'data-matches', passed: true },
    ]);
    expect(entry.checks.lastRun).toBe('2026-12-07');
  });

  it('names media and where it comes from', () => {
    expect(entry.icon).toBe('icons/dx-901.png');
    expect(media['icons/dx-901.png']).toEqual({ from: 'storage', path: 'icons/DX-901', kind: 'icon' });
    expect(entry.video.poster).toBe('posters/dx-901.jpg');
    expect(media['posters/dx-901.jpg']).toMatchObject({ from: 'youtube', videoId: 'abcdefghijk' });
  });

  it('prefers approved results-page values', () => {
    const r = mapEntry('DX-902', {
      ...base,
      production_url: 'https://prod.example.com/',
      team_members: [{ name: 'Cy Example', affiliation: 'Lab', profileUrl: 'https://orcid.org/0000', show: false }],
      icon_file: 'icon/0123456789abcdef.png',
      screenshots: [{ file: 'screenshot/0123456789abcdef.png', alt: 'Home screen' }],
      poster_file: 'poster/0123456789abcdef.jpg',
    }, audit);
    expect(r.entry.url).toBe('https://prod.example.com/');
    expect(r.entry.team.members).toEqual([{ name: 'Cy Example', affiliation: 'Lab', profileUrl: 'https://orcid.org/0000' }]);
    expect(r.media['icons/dx-902.png'].path).toBe('team/DX-902/icon/0123456789abcdef.png');
    expect(r.entry.screenshots).toEqual([{ src: 'shots/dx-902-1.png', alt: 'Home screen' }]);
    expect(r.media['posters/dx-902.jpg'].path).toBe('team/DX-902/poster/0123456789abcdef.jpg');
  });

  it('falls back to the live check\'s phone screenshot when the team has none', () => {
    const shot = 'audits/DX-904/live-r1/screenshot-mobile.png';
    const withShot = { ...audit, live: { ...audit.live, artifacts: { 'screenshot-mobile_png': shot } } };
    const r = mapEntry('DX-904', base, withShot);
    expect(r.entry.screenshots).toEqual([{ src: 'shots/dx-904-auto.png', alt: expect.stringMatching(/when it first opens on a phone$/) }]);
    expect(r.media['shots/dx-904-auto.png']).toEqual({ from: 'storage', path: shot, kind: 'screenshot' });
    // Team screenshots win; a failed live check or a store app gets none.
    expect(mapEntry('DX-904', { ...base, screenshots: [{ file: 'screenshot/0123456789abcdef.png', alt: 'x' }] }, withShot).entry.screenshots).toHaveLength(1);
    expect(mapEntry('DX-904', base, { ...withShot, live: { ...withShot.live, status: 'failed' } }).entry.screenshots).toEqual([]);
    expect(mapEntry('DX-904', { ...base, app_url: 'https://apps.apple.com/app/id1' }, withShot).entry?.screenshots ?? []).toEqual([]);
  });

  it('turns a store link into a native entry without an online check', () => {
    const r = mapEntry('DX-903', { ...base, app_url: 'https://apps.apple.com/app/id1' }, audit);
    expect(r.entry.url).toBeNull();
    expect(r.entry.stores).toEqual([{ store: 'App Store', url: 'https://apps.apple.com/app/id1' }]);
    expect(r.entry.checks.items.map((c) => c.id)).not.toContain('online');
  });

  it('leaves out what the schema cannot take', () => {
    expect(mapEntry('DX-904', { ...base, app_url: 'https://testflight.apple.com/join/x' }, audit).skip).toMatch(/not a web app/);
    expect(mapEntry('DX-905', { ...base, video_url: '' }, audit).skip).toMatch(/video/);
    expect(mapEntry('DX-906', { ...base, app_url: 'ftp://x.example.com' }, audit).skip).toMatch(/app link/);
  });

  it('keeps a rough personal data row when the team collects something', () => {
    const r = mapEntry('DX-907', { ...base, personal_data: 'Email address for sign-in.' }, audit);
    expect(r.entry.data).toEqual([{ item: 'Personal data', handling: 'Email address for sign-in.', where: 'team' }]);
  });

  it('falls back when text is missing', () => {
    const r = mapEntry('DX-908', { ...base, app_name: '', team: '', tagline: '' }, audit);
    expect(r.entry.name).toBe('DX-908');
    expect(r.entry.team.name).toBe('Team DX-908');
    expect(r.entry.tagline).toBe('No tagline given.');
  });
});

it('checksOf with nothing run gives no items', () => {
  expect(checksOf({}, {}, false).items).toEqual([]);
});

it('included', () => {
  expect(included({ withdrawn: true }, false)).toBe(false);
  expect(included({}, false)).toBe(true);
  expect(included({ outcome: 'decline' }, true)).toBe(false);
  expect(included({ outcome: 'accept' }, true)).toBe(true);
});
