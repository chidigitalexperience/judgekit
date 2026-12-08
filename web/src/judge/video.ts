// What the judge page shows for the walkthrough video (decided 7 Dec):
//   - our copy of a Google Drive video, played from our own domain;
//   - the YouTube or Vimeo player, embedded;
//   - otherwise the team's link, as before.

export type VideoCopy = { sha?: string; forUrl?: string; seconds?: number | null; width?: number | null; height?: number | null };

export type Player =
  | { kind: 'file'; src: string; poster: string; portrait: boolean }
  | { kind: 'youtube' | 'vimeo'; src: string }
  | { kind: 'link' };

const ID = /^[\w-]{1,64}$/;

export function youTubeId(u: URL): string | null {
  const host = u.hostname.replace(/^(www\.|m\.)/, '').toLowerCase();
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] || null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') id = u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]+)/)?.[1] ?? null;
  return id && ID.test(id) ? id : null;
}

/** Vimeo video ID, and the privacy hash of an unlisted link (vimeo.com/123/abc or ?h=abc). */
export function vimeoId(u: URL): { id: string; hash: string | null } | null {
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  if (host !== 'vimeo.com' && host !== 'player.vimeo.com') return null;
  const m = u.pathname.match(/^\/(?:video\/|.*\/)?(\d{3,})(?:\/([\da-f]{6,}))?\/?$/i);
  if (!m) return null;
  const hash = m[2] ?? u.searchParams.get('h');
  return { id: m[1], hash: hash && /^[\da-f]+$/i.test(hash) ? hash : null };
}

export function playerFor(submissionId: string, videoUrl: unknown, copy: VideoCopy | null | undefined): Player {
  let u: URL;
  try {
    u = new URL(String(videoUrl ?? '').trim());
  } catch {
    return { kind: 'link' };
  }
  if (copy?.sha && /^[0-9a-f]{64}$/.test(copy.sha) && copy.forUrl === videoUrl && /^DX-\d{3,}$/.test(submissionId)) {
    const base = `/videos/${submissionId}/${copy.sha}`;
    return { kind: 'file', src: `${base}.mp4`, poster: `${base}.jpg`, portrait: !!(copy.width && copy.height && copy.height > copy.width) };
  }
  const yt = youTubeId(u);
  if (yt) return { kind: 'youtube', src: `https://www.youtube-nocookie.com/embed/${yt}?rel=0` };
  const vm = vimeoId(u);
  if (vm) return { kind: 'vimeo', src: `https://player.vimeo.com/video/${vm.id}${vm.hash ? `?h=${vm.hash}` : ''}` };
  return { kind: 'link' };
}
