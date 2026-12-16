// Pure rules for the chairs' showcase preview (preview.ts).

export const PREVIEW_PREFIX = 'showcase-preview/';
/** Hosting forwards only this cookie to functions. */
export const SESSION_COOKIE = '__session';
export const SESSION_HOURS = 8;

export type Target = { object: string } | { redirect: string } | { notFound: true };

/**
 * Where a request under /preview/ is kept in Storage. Directories serve their
 * index.html; a path with no extension and no trailing slash gets one, as the
 * showcase is built with trailing slashes.
 */
export function previewTarget(path: string, query = ''): Target {
  const m = /^\/preview(\/.*)?$/.exec(path);
  if (!m) return { notFound: true };
  if (!m[1]) return { redirect: `/preview/${query}` };
  let rest: string;
  try {
    rest = decodeURIComponent(m[1].slice(1));
  } catch {
    return { notFound: true };
  }
  if (rest.length > 300 || !/^[\w./-]*$/.test(rest)) return { notFound: true };
  const parts = rest.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.')) || parts.slice(0, -1).some((p) => p === '')) return { notFound: true };
  const last = parts[parts.length - 1];
  if (last === '') return { object: `${PREVIEW_PREFIX}${rest}index.html` };
  if (!last.includes('.')) return { redirect: `/preview/${rest}/${query}` };
  return { object: `${PREVIEW_PREFIX}${rest}` };
}

/** A same-site path inside the preview to return to after sign-in; anything else becomes /preview/. */
export function safeNext(next: unknown): string {
  const s = typeof next === 'string' ? next : '';
  return /^\/preview\/[\w./?=&%-]*$/.test(s) && !s.includes('//') && !s.includes('..') ? s : '/preview/';
}

export function readCookie(header: string | undefined, name = SESSION_COOKIE): string | null {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/** Same rule as assertChair: Google sign-in, verified email, on the chairs' list. */
export function isChairToken(t: { email?: string; email_verified?: boolean; firebase?: { sign_in_provider?: string } } | undefined, admins: string[]): string | null {
  if (!t || t.firebase?.sign_in_provider !== 'google.com' || t.email_verified !== true || !t.email) return null;
  const email = String(t.email).toLowerCase();
  return admins.includes(email) ? email : null;
}
