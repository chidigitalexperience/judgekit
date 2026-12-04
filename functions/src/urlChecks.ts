// Intake URL checks. Each returns passed / warning / failed / errored with a
// short detail line for chairs. "failed" blocks judging until fixed or
// overridden; "warning" is worth a look but not disqualifying (decided 3 Dec:
// icon problems, video over 5:00, anything to check by hand); "errored" means
// the check could not finish (never a failure).

import { imageSize } from 'image-size';
import { FetchError, type FetchResult, type Options } from './safeFetch.js';

export type CheckName = 'app' | 'icon' | 'video';
export const CHECK_NAMES: CheckName[] = ['app', 'icon', 'video'];

export type CheckResult = {
  status: 'passed' | 'warning' | 'failed' | 'errored';
  detail: string;
  /** Something a chair should look at by hand, even if the check passed. */
  manual?: string;
  data?: Record<string, string | number | boolean>;
  /** Icon check only: the image itself, to copy for judges (never stored on the record). */
  copy?: { body: Buffer; type: IconType };
};

/** Raster formats we copy and serve to judges. SVG is never served (it can carry script). */
export const ICON_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const;
export type IconType = keyof typeof ICON_TYPES;
const isIconType = (t: string): t is IconType => t in ICON_TYPES;

export type Fetcher = (url: string, opts?: Options) => Promise<FetchResult>;

const MAX_VIDEO_SECONDS = 5 * 60;
const MIN_ICON_PX = 512;

/** Hosts and paths that mean "you must sign in to see this". */
const SIGN_IN_HOSTS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'auth0.com',
  'okta.com',
  'clerk.accounts.dev',
];
const SIGN_IN_PATH = /\/(login|log-in|signin|sign-in|sign_in|auth\/login|users\/sign_in|session\/new)(\/|$|\?)/i;

export function isSignInUrl(u: string): boolean {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (SIGN_IN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  if (host === 'github.com' && /^\/(login|session)/.test(url.pathname)) return true;
  return SIGN_IN_PATH.test(url.pathname);
}

/** Map a fetch exception to a result: refusals fail, network trouble errors. */
function fromError(err: unknown, what: string): CheckResult {
  if (err instanceof FetchError) {
    if (err.kind === 'blocked') return { status: 'failed', detail: `${what}: ${err.message}` };
    if (err.kind === 'too-many-redirects') return { status: 'failed', detail: `${what}: ${err.message}` };
    return { status: 'errored', detail: `${what}: ${err.message}` };
  }
  return { status: 'errored', detail: `${what}: ${String(err)}` };
}

function httpResult(r: FetchResult, what: string): CheckResult | null {
  const signIn = r.hops.find((h) => isSignInUrl(h.url));
  if (signIn) return { status: 'failed', detail: `${what} redirects to a sign-in page (${new URL(signIn.url).hostname})` };
  if (r.status === 401 || r.status === 403) return { status: 'failed', detail: `${what} needs sign-in or is forbidden (HTTP ${r.status})` };
  if (r.status === 404 || r.status === 410) return { status: 'failed', detail: `${what} not found (HTTP ${r.status})` };
  if (r.status === 429 || r.status >= 500) return { status: 'errored', detail: `${what} returned HTTP ${r.status}; try again later` };
  if (!r.ok) return { status: 'failed', detail: `${what} returned HTTP ${r.status}` };
  return null;
}

// ---------------------------------------------------------------- app

export async function checkApp(appUrl: string, get: Fetcher): Promise<CheckResult> {
  if (!appUrl) return { status: 'failed', detail: 'No app URL given' };
  let r: FetchResult;
  try {
    r = await get(appUrl, { maxBytes: 2 * 1024 * 1024 });
  } catch (err) {
    return fromError(err, 'App');
  }
  const bad = httpResult(r, 'App');
  if (bad) return bad;
  const html = r.body.toString('utf8');
  const redirected = r.hops.length > 1 ? ` after ${r.hops.length - 1} redirect(s)` : '';
  const result: CheckResult = { status: 'passed', detail: `App loads (HTTP ${r.status}${redirected})`, data: { finalUrl: r.finalUrl } };
  if (/<input[^>]+type=["']?password/i.test(html)) {
    result.manual = 'Page has a password field: check the app is usable without an account';
  }
  return result;
}

// ---------------------------------------------------------------- icon

/** Owner/repo path of a repository URL on a known forge, lower-cased. */
export function repoPath(repoUrl: string): { host: string; path: string } | null {
  try {
    const u = new URL(repoUrl.trim());
    const parts = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
    const cut = parts.findIndex((p) => ['-', 'tree', 'blob', 'src'].includes(p));
    if (cut !== -1) parts.length = cut;
    if (parts.length < 2) return null;
    return { host: u.hostname.toLowerCase(), path: parts.join('/').toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Is the icon URL a file in the team's repository? Accepts raw and blob
 * links on GitHub/GitLab/Codeberg and the repo's GitHub Pages site.
 * Returns the URL to fetch the raw bytes from, or null.
 */
export function iconInRepo(iconUrl: string, repoUrl: string): string | null {
  const repo = repoPath(repoUrl);
  if (!repo) return null;
  let u: URL;
  try {
    u = new URL(iconUrl.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const lower = path.toLowerCase();
  const [owner, name] = repo.path.split('/');

  if (repo.host === 'github.com') {
    if (host === 'raw.githubusercontent.com' && lower.startsWith(`/${owner}/${name}/`)) return u.href;
    if (host === 'github.com' && lower.startsWith(`/${owner}/${name}/`)) {
      const m = path.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
      if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
    }
    if (host === `${owner}.github.io` && (lower.startsWith(`/${name}/`) || name === `${owner}.github.io`)) return u.href;
    return null;
  }
  if (host === repo.host && lower.startsWith(`/${repo.path}/`)) {
    // GitLab /-/blob/ → /-/raw/, Codeberg /src/ → /raw/
    return u.href.replace('/-/blob/', '/-/raw/').replace(/\/src\/(branch|commit|tag)\//, '/raw/$1/');
  }
  return null;
}

async function iconResult(iconUrl: string, repoUrl: string, get: Fetcher): Promise<CheckResult> {
  if (!iconUrl) return { status: 'failed', detail: 'No icon URL given' };
  const raw = iconInRepo(iconUrl, repoUrl);
  if (!raw) return { status: 'failed', detail: 'Icon is not hosted in the team repository' };
  let r: FetchResult;
  try {
    r = await get(raw, { maxBytes: 10 * 1024 * 1024 });
  } catch (err) {
    return fromError(err, 'Icon');
  }
  const bad = httpResult(r, 'Icon');
  if (bad) return bad;
  if (r.truncated) return { status: 'failed', detail: 'Icon file is over 10 MB' };
  let dims: { width?: number; height?: number; type?: string };
  try {
    dims = imageSize(new Uint8Array(r.body));
  } catch {
    return { status: 'failed', detail: `Icon URL does not return an image (${r.headers.get('content-type') ?? 'unknown type'})` };
  }
  const { width = 0, height = 0, type = '?' } = dims;
  const data = { width, height, type };
  const copy = isIconType(type) && width > 0 && height > 0 ? { body: r.body, type } : undefined;
  if (type === 'svg') {
    return { status: 'passed', detail: 'Icon is an SVG (scalable)', data, manual: 'SVG icon: check it renders square' };
  }
  if (width !== height) return { status: 'failed', detail: `Icon is not square (${width}×${height} ${type})`, data, copy };
  if (width < MIN_ICON_PX) return { status: 'failed', detail: `Icon is ${width}×${height}, under ${MIN_ICON_PX} px`, data, copy };
  return { status: 'passed', detail: `Icon is ${width}×${height} ${type}`, data, copy };
}

// ---------------------------------------------------------------- video

export function youTubeId(u: URL): string | null {
  const host = u.hostname.replace(/^(www\.|m\.)/, '').toLowerCase();
  if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]+)/);
    return m ? m[1] : null;
  }
  return null;
}

export function driveId(u: URL): string | null {
  if (u.hostname.toLowerCase() !== 'drive.google.com') return null;
  return u.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] ?? u.searchParams.get('id');
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function durationResult(seconds: number, where: string): CheckResult {
  const data = { seconds };
  if (seconds > MAX_VIDEO_SECONDS) return { status: 'warning', detail: `${where} video is ${fmt(seconds)}, over 5:00`, data };
  return { status: 'passed', detail: `${where} video plays without sign-in, ${fmt(seconds)}`, data };
}

export async function checkVideo(videoUrl: string, get: Fetcher): Promise<CheckResult> {
  if (!videoUrl) return { status: 'failed', detail: 'No video URL given' };
  let u: URL;
  try {
    u = new URL(videoUrl.trim());
  } catch {
    return { status: 'failed', detail: 'Video link is not a valid URL' };
  }
  try {
    const yt = youTubeId(u);
    if (yt) {
      // oEmbed answers only for public and unlisted videos that allow embedding.
      const o = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${yt}`)}`);
      if (o.status === 401 || o.status === 403) return { status: 'failed', detail: 'YouTube video is private or does not allow embedding' };
      if (o.status === 404 || o.status === 400) return { status: 'failed', detail: 'YouTube video not found' };
      const bad = httpResult(o, 'YouTube');
      if (bad) return bad;
      const page = await get(`https://www.youtube.com/watch?v=${yt}`, { maxBytes: 4 * 1024 * 1024, headers: { 'accept-language': 'en' } });
      const secs = page.body.toString('utf8').match(/"lengthSeconds":"(\d+)"/)?.[1];
      if (secs) return durationResult(Number(secs), 'YouTube');
      return { status: 'passed', detail: 'YouTube video is public', manual: 'Could not read the length: check it is at most 5:00' };
    }

    if (/(^|\.)vimeo\.com$/i.test(u.hostname)) {
      const o = await get(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u.href)}`);
      if (o.status === 403 || o.status === 404) return { status: 'failed', detail: `Vimeo video is private or not found (HTTP ${o.status})` };
      const bad = httpResult(o, 'Vimeo');
      if (bad) return bad;
      const secs = Number(JSON.parse(o.body.toString('utf8')).duration);
      if (Number.isFinite(secs) && secs > 0) return durationResult(secs, 'Vimeo');
      return { status: 'passed', detail: 'Vimeo video is public', manual: 'Could not read the length: check it is at most 5:00' };
    }

    const drive = driveId(u);
    if (drive) {
      const r = await get(`https://drive.google.com/file/d/${drive}/view`, { maxBytes: 2 * 1024 * 1024 });
      const bad = httpResult(r, 'Drive video');
      if (bad) return bad;
      return {
        status: 'passed',
        detail: 'Drive video opens without sign-in',
        manual: 'Drive: play it once to confirm it plays, and check it is at most 5:00',
      };
    }

    const r = await get(u.href, { maxBytes: 1024 * 1024 });
    const bad = httpResult(r, 'Video link');
    if (bad) return bad;
    return { status: 'passed', detail: `Video link loads (${u.hostname})`, manual: 'Unrecognised host: check it plays without sign-in and is at most 5:00' };
  } catch (err) {
    return fromError(err, 'Video');
  }
}

/** Icon problems never block judging (decided 3 Dec): a failed icon is a warning. */
export async function checkIcon(...args: Parameters<typeof iconResult>): Promise<CheckResult> {
  const r = await iconResult(...args);
  return r.status === 'failed' ? { ...r, status: 'warning' } : r;
}

/** A passed check that still needs a look by hand is a warning. */
export function withWarning(r: CheckResult): CheckResult {
  return r.status === 'passed' && r.manual ? { ...r, status: 'warning' } : r;
}
