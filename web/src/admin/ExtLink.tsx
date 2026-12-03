import type { ReactNode } from 'react';

/** Only http(s) URLs become links: teams type these, so never javascript:, data: and the like. */
export function safeHref(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** A link to something outside the app, opened in a new tab without a referrer. */
export function ExtLink({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) {
  const safe = safeHref(href);
  if (!safe) return typeof href === 'string' && href ? <code className="small" title="Not an http(s) link">{href}</code> : <>—</>;
  return (
    <a href={safe} target="_blank" rel="noreferrer noopener" className={className}>
      {children ?? safe}
    </a>
  );
}

/** Field holding the URL each intake check looks at. */
export const CHECK_URL_FIELD = { app: 'app_url', icon: 'icon_url', video: 'video_url' } as const;
export const CHECK_URL_LABEL = { app: 'Open app', icon: 'Open icon', video: 'Open video' } as const;
