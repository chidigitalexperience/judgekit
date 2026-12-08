import { useState } from 'react';

const initials = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

const CLASS = { sm: 'jk-icon-sm', md: 'jk-icon', lg: 'jk-icon jk-icon-lg' } as const;

/**
 * The entry's icon, from our own copy (/icons/{id}); the app's initials if there
 * is none or it fails to load. `sha` is the submission's icon_copy.sha.
 * sm is for list rows (styles.css); md and lg are the judge page's (judge.css).
 */
export function AppIcon({ id, name, sha, size = 'md' }: { id: string; name: string; sha?: string | null; size?: keyof typeof CLASS }) {
  const [failed, setFailed] = useState(false);
  const cls = CLASS[size];
  if (sha && !failed) return <img className={`${cls} jk-icon-img`} src={`/icons/${encodeURIComponent(id)}?v=${encodeURIComponent(sha)}`} alt="" onError={() => setFailed(true)} />;
  return (
    <span aria-hidden="true" className={cls}>
      {initials(name)}
    </span>
  );
}
