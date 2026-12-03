// Links into the pinned repository and to stored audit outputs.
import { useState } from 'react';
import { auditArtifact } from './callables';

export type Loc = { file: string; line?: number; note?: string };

/** Link to a file at the pinned commit (GitHub, GitLab, Codeberg). */
export function fileUrl(repoUrl: string | undefined, sha: string | undefined, loc: Loc): string | null {
  if (!repoUrl || !sha || !loc.file) return null;
  try {
    const u = new URL(repoUrl);
    const parts = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const path = loc.file.split('/').map(encodeURIComponent).join('/');
    const line = loc.line ? `#L${loc.line}` : '';
    if (u.hostname === 'github.com') return `https://github.com/${parts[0]}/${parts[1]}/blob/${sha}/${path}${line}`;
    if (u.hostname === 'codeberg.org') return `https://codeberg.org/${parts[0]}/${parts[1]}/src/commit/${sha}/${path}${line}`;
    if (u.hostname === 'gitlab.com') return `https://gitlab.com/${parts.join('/')}/-/blob/${sha}/${path}${line}`;
  } catch {
    /* not a URL */
  }
  return null;
}

export function Where({ loc, repo, sha }: { loc: Loc; repo?: string; sha?: string }) {
  const label = `${loc.file}${loc.line ? `:${loc.line}` : ''}`;
  const url = fileUrl(repo, sha, loc);
  return (
    <>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer noopener">
          <code>{label}</code>
        </a>
      ) : (
        <code>{label}</code>
      )}
      {loc.note && <span className="small"> {loc.note}</span>}
    </>
  );
}

export function Artifact({ path, label }: { path?: string; label: string }) {
  const [state, setState] = useState<'idle' | 'loading' | string>('idle');
  if (!path) return null;
  async function open() {
    setState('loading');
    try {
      const { data } = await auditArtifact({ path: path! });
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: data.contentType }));
      window.open(url, '_blank', 'noopener');
      setState('idle');
    } catch (err) {
      setState((err as Error).message);
    }
  }
  return (
    <>
      <button className="link" onClick={open} disabled={state === 'loading'}>
        {state === 'loading' ? 'Opening…' : label}
      </button>
      {state !== 'idle' && state !== 'loading' && <span className="small error">{state}</span>}
    </>
  );
}

