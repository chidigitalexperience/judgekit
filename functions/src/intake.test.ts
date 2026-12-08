import { describe, expect, it } from 'vitest';
import { isPublicAddress, type FetchResult } from './safeFetch.js';
import { FetchError } from './safeFetch.js';
import {
  checkApp,
  checkIcon,
  checkVideo,
  iconInRepo,
  isSignInUrl,
  youTubeId,
  type Fetcher,
} from './urlChecks.js';
import { checksToRun, packFrom, PACK_FIELDS, planReruns } from './intake.js';

// ------------------------------------------------------------ helpers

function res(status: number, body: string | Buffer = '', opts: { hops?: string[]; type?: string; url?: string } = {}): FetchResult {
  const url = opts.url ?? 'https://example.test/';
  const hops = (opts.hops ?? []).map((u) => ({ url: u, status: 302 })).concat({ url, status });
  return {
    ok: status >= 200 && status < 300,
    status,
    finalUrl: url,
    hops,
    headers: new Headers(opts.type ? { 'content-type': opts.type } : {}),
    body: Buffer.isBuffer(body) ? body : Buffer.from(body),
    truncated: false,
  };
}

/** Fetcher answering by URL prefix; records what was asked. */
function fake(routes: [string, FetchResult | Error][]): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const hit = routes.find(([p]) => url.startsWith(p));
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  }) as Fetcher & { calls: string[] };
  f.calls = calls;
  return f;
}

/** Minimal PNG: signature + IHDR, enough for image-size. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 6;
  return b;
}

const REPO = 'https://github.com/test-org/alpha-app';

// ------------------------------------------------------------ safeFetch guard

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '151.101.1.69', '2606:4700::6810:84e5'])('allows %s', (ip) => expect(isPublicAddress(ip)).toBe(true));
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // metadata server
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isPublicAddress(ip)).toBe(false));
  it('does not block neighbours of private ranges', () => {
    expect(isPublicAddress('172.32.0.1')).toBe(true);
    expect(isPublicAddress('11.0.0.1')).toBe(true);
  });
});

// ------------------------------------------------------------ app

describe('checkApp', () => {
  it('passes a page that loads', async () => {
    const r = await checkApp('https://app.test/', fake([['https://app.test/', res(200, '<h1>hi</h1>')]]));
    expect(r.status).toBe('passed');
    expect(r.manual).toBeUndefined();
  });
  it('fails a redirect to a sign-in host', async () => {
    const r = await checkApp('https://app.test/', fake([['https://app.test/', res(200, '', { hops: ['https://app.test/', 'https://accounts.google.com/signin'] })]]));
    expect(r).toMatchObject({ status: 'failed' });
    expect(r.detail).toMatch(/sign-in.*accounts\.google\.com/);
  });
  it('fails a redirect to a /login path', async () => {
    const r = await checkApp('https://app.test/', fake([['https://app.test/', res(200, '', { hops: ['https://app.test/', 'https://app.test/login?next=/'] })]]));
    expect(r.status).toBe('failed');
  });
  it('fails 401/403/404 and errors on 5xx, timeouts and network trouble', async () => {
    expect((await checkApp('https://a.test/', fake([['https://a.test/', res(401)]]))).status).toBe('failed');
    expect((await checkApp('https://a.test/', fake([['https://a.test/', res(404)]]))).status).toBe('failed');
    expect((await checkApp('https://a.test/', fake([['https://a.test/', res(503)]]))).status).toBe('errored');
    expect((await checkApp('https://a.test/', fake([['https://a.test/', new FetchError('timed out', 'timeout')]]))).status).toBe('errored');
    expect((await checkApp('https://a.test/', fake([['https://a.test/', new FetchError('down', 'network')]]))).status).toBe('errored');
  });
  it('fails a URL that points at a private address', async () => {
    const r = await checkApp('http://10.0.0.1/', fake([['http://10.0.0.1/', new FetchError('non-public address', 'blocked')]]));
    expect(r.status).toBe('failed');
  });
  it('passes but asks for a manual look when the page has a password field', async () => {
    const r = await checkApp('https://a.test/', fake([['https://a.test/', res(200, '<input type="password">')]]));
    expect(r.status).toBe('passed');
    expect(r.manual).toMatch(/password/);
  });
  it('fails when no URL was given', async () => {
    expect((await checkApp('', fake([]))).status).toBe('failed');
  });
});

describe('isSignInUrl', () => {
  it.each([
    ['https://login.microsoftonline.com/x', true],
    ['https://github.com/login?return_to=x', true],
    ['https://myapp.test/auth/login', true],
    ['https://myapp.test/signin', true],
    ['https://myapp.test/blog/login-tips', false],
    ['https://myapp.test/', false],
  ])('%s → %s', (u, want) => expect(isSignInUrl(u)).toBe(want));
});

// ------------------------------------------------------------ icon

describe('iconInRepo', () => {
  it.each([
    ['https://raw.githubusercontent.com/test-org/alpha-app/main/icon.png', 'https://raw.githubusercontent.com/test-org/alpha-app/main/icon.png'],
    ['https://github.com/test-org/alpha-app/blob/main/assets/icon.png', 'https://raw.githubusercontent.com/test-org/alpha-app/main/assets/icon.png'],
    ['https://github.com/Test-Org/Alpha-App/raw/main/icon.png', 'https://raw.githubusercontent.com/Test-Org/Alpha-App/main/icon.png'],
    ['https://test-org.github.io/alpha-app/icon.png', 'https://test-org.github.io/alpha-app/icon.png'],
  ])('accepts %s', (icon, want) => expect(iconInRepo(icon, REPO)).toBe(want));

  it.each([
    'https://raw.githubusercontent.com/other-org/alpha-app/main/icon.png',
    'https://raw.githubusercontent.com/test-org/alpha-app-fork/main/icon.png',
    'https://imgur.com/abc.png',
    'not a url',
  ])('rejects %s', (icon) => expect(iconInRepo(icon, REPO)).toBeNull());

  it('handles GitLab blob links', () => {
    expect(iconInRepo('https://gitlab.com/grp/sub/app/-/blob/main/icon.png', 'https://gitlab.com/grp/sub/app')).toBe(
      'https://gitlab.com/grp/sub/app/-/raw/main/icon.png',
    );
  });
});

describe('checkIcon', () => {
  const url = 'https://raw.githubusercontent.com/test-org/alpha-app/main/icon.png';
  it('passes a square PNG of at least 512 px', async () => {
    const r = await checkIcon(url, REPO, fake([[url, res(200, png(1024, 1024))]]));
    expect(r).toMatchObject({ status: 'passed', data: { width: 1024, height: 1024, type: 'png' } });
  });
  it('fails a non-square icon', async () => {
    expect((await checkIcon(url, REPO, fake([[url, res(200, png(1024, 512))]]))).detail).toMatch(/not square/);
  });
  it('fails a small icon', async () => {
    expect((await checkIcon(url, REPO, fake([[url, res(200, png(256, 256))]]))).detail).toMatch(/under 512/);
  });
  it('fails something that is not an image', async () => {
    expect((await checkIcon(url, REPO, fake([[url, res(200, '<html>', { type: 'text/html' })]]))).detail).toMatch(/not return an image/);
  });
  it('returns the image to copy for judges, also when it is not square', async () => {
    const r = await checkIcon(url, REPO, fake([[url, res(200, png(1024, 512))]]));
    expect(r.copy?.type).toBe('png');
    expect(r.copy?.body.length).toBeGreaterThan(0);
  });
  it('never copies an SVG', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><script>alert(1)</script></svg>';
    const r = await checkIcon(url.replace('.png', '.svg'), REPO, fake([[url.replace('.png', '.svg'), res(200, svg, { type: 'image/svg+xml' })]]));
    expect(r.data?.type).toBe('svg');
    expect(r.copy).toBeUndefined();
  });
  it('warns on an icon outside the repo without fetching it', async () => {
    const f = fake([]);
    expect((await checkIcon('https://imgur.com/x.png', REPO, f)).status).toBe('warning');
    expect(f.calls).toEqual([]);
  });
});

// ------------------------------------------------------------ video

describe('youTubeId', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abc123', 'abc123'],
    ['https://youtu.be/abc123?t=4', 'abc123'],
    ['https://m.youtube.com/watch?v=abc123', 'abc123'],
    ['https://www.youtube.com/shorts/abc123', 'abc123'],
    ['https://www.youtube.com/embed/abc123', 'abc123'],
  ])('%s', (u, id) => expect(youTubeId(new URL(u))).toBe(id));
});

describe('checkVideo', () => {
  const oembed = 'https://www.youtube.com/oembed';
  const watch = 'https://www.youtube.com/watch?v=abc';
  it('passes a public YouTube video under 5 minutes', async () => {
    const r = await checkVideo('https://youtu.be/abc', fake([[oembed, res(200, '{}')], [watch, res(200, '..."lengthSeconds":"242",...')]]));
    expect(r).toMatchObject({ status: 'passed', data: { seconds: 242 } });
    expect(r.detail).toMatch(/4:02/);
  });
  it('warns on a YouTube video over 5 minutes', async () => {
    const r = await checkVideo('https://youtu.be/abc', fake([[oembed, res(200, '{}')], [watch, res(200, '"lengthSeconds":"301"')]]));
    expect(r.status).toBe('warning');
    expect(r.detail).toMatch(/5:01, over 5:00/);
  });
  it('fails a private YouTube video', async () => {
    expect((await checkVideo('https://youtu.be/abc', fake([[oembed, res(401)]]))).status).toBe('failed');
  });
  it('passes with a manual note when the length cannot be read', async () => {
    const r = await checkVideo('https://youtu.be/abc', fake([[oembed, res(200, '{}')], [watch, res(200, 'no length here')]]));
    expect(r).toMatchObject({ status: 'passed' });
    expect(r.manual).toMatch(/length/);
  });
  it('reads Vimeo duration from oEmbed', async () => {
    const r = await checkVideo('https://vimeo.com/123', fake([['https://vimeo.com/api/oembed.json', res(200, '{"duration":120}')]]));
    expect(r).toMatchObject({ status: 'passed', data: { seconds: 120 } });
  });
  it('fails a Drive video that redirects to sign-in', async () => {
    const r = await checkVideo(
      'https://drive.google.com/file/d/XYZ/view?usp=sharing',
      fake([['https://drive.google.com/file/d/XYZ/view', res(200, '', { hops: ['https://drive.google.com/file/d/XYZ/view', 'https://accounts.google.com/ServiceLogin'] })]]),
    );
    expect(r.status).toBe('failed');
  });
  it('passes an open Drive video with a manual duration note', async () => {
    const r = await checkVideo('https://drive.google.com/file/d/XYZ/view', fake([['https://drive.google.com/file/d/XYZ/view', res(200, '<html>')]]));
    expect(r.status).toBe('passed');
    expect(r.manual).toMatch(/5:00/);
  });
  it('errors (not fails) when YouTube is unreachable', async () => {
    expect((await checkVideo('https://youtu.be/abc', fake([[oembed, new FetchError('down', 'network')]]))).status).toBe('errored');
  });
});

// ------------------------------------------------------------ intake plumbing

describe('packFrom', () => {
  const sub = {
    team: 'Team Alpha', app_name: 'Alpha App', members: [{ name: 'Pat Testperson', affiliation: 'Test University' }],
    lead_name: 'Pat', lead_email: 'pat@example.invalid', coi_details: 'x', repo_url: REPO, licence_declared: 'MIT',
    ip_confirmed: 'yes', dp_committed: 'yes', form_id: '9', third_party: 'libs',
  };
  it('never includes contact details, COI, declarations or the repo link', () => {
    const p = packFrom(sub);
    for (const k of ['lead_name', 'lead_email', 'coi_details', 'coi_declared', 'repo_url', 'licence_declared', 'ip_confirmed', 'dp_committed', 'form_id', 'third_party']) {
      expect(p).not.toHaveProperty(k);
    }
    expect(Object.keys(p).sort()).toEqual([...PACK_FIELDS].sort());
    expect(p.team).toBe('Team Alpha');
  });
});

describe('checksToRun', () => {
  const base = { app_url: 'a', icon_url: 'i', repo_url: 'r', video_url: 'v', tagline: 't' };
  it('runs everything on create', () => expect(checksToRun(undefined, base)).toEqual(['app', 'icon', 'video']));
  it('runs only checks whose inputs changed', () => {
    expect(checksToRun(base, { ...base, video_url: 'v2' })).toEqual(['video']);
    expect(checksToRun(base, { ...base, repo_url: 'r2' })).toEqual(['icon']);
  });
  it('re-checks the app when a production URL or delivery is approved, and the icon when an upload is approved or undone', () => {
    expect(checksToRun(base, { ...base, production_url: 'https://prod' })).toEqual(['app']);
    expect(checksToRun(base, { ...base, delivery: 'store' })).toEqual(['app']);
    expect(checksToRun({ ...base, icon_file: 'icon/x.png' }, { ...base, icon_file: null })).toEqual(['icon']);
  });
  it('runs nothing for other edits, including check results being written', () => {
    expect(checksToRun(base, { ...base, tagline: 'x', checks: { app: { status: 'running' } } })).toEqual([]);
  });
});

describe('planReruns', () => {
  const subs = [
    { id: 'DX-001', checks: { app: { status: 'errored' }, icon: { status: 'passed' }, video: { status: 'failed' } } },
    { id: 'DX-002', checks: { app: { status: 'passed' }, icon: { status: 'errored' } } },
  ];
  it('re-runs only errored checks for "re-run all errored"', () => {
    expect(planReruns(subs, ['app', 'icon', 'video'], true)).toEqual([
      { id: 'DX-001', check: 'app' },
      { id: 'DX-002', check: 'icon' },
    ]);
  });
  it('re-runs every requested check otherwise', () => {
    expect(planReruns([subs[0]], ['video'], false)).toEqual([{ id: 'DX-001', check: 'video' }]);
  });
});

describe('withWarning', () => {
  it('turns a pass that needs a look by hand into a warning', async () => {
    const { withWarning } = await import('./urlChecks.js');
    expect(withWarning({ status: 'passed', detail: 'x', manual: 'check it' }).status).toBe('warning');
    expect(withWarning({ status: 'passed', detail: 'x' }).status).toBe('passed');
    expect(withWarning({ status: 'failed', detail: 'x', manual: 'y' }).status).toBe('failed');
  });
});
