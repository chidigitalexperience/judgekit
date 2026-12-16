// Pure mapping from a judgekit submission (plus its audit) to one showcase
// entry (app-showcase/schema/apps.schema.json). Used by the chairs' private
// preview (scripts/showcase-preview.mjs); written as an explicit allowlist so
// the real export can start from it.
//
// Nothing here reads the lead contact, conflict-of-interest answers,
// timestamps, IP or data-protection confirmations, scores, reviews, audit
// text or scanner output. Checks are pass/fail only.
//
// Media is not fetched here: the entry names the files it wants
// (icons/dx-001.png, posters/dx-001.jpg, shots/dx-001-1.png) and `media`
// says where each comes from, for the caller to fetch.

export const LIMITS = { name: 60, tagline: 80, summary: 150, description: 4000, long: 2000, audience: 30, member: 100, affiliation: 150, team: 80, country: 60, library: 100, licence: 60, item: 80, handling: 150, alt: 300 };
const MAX_LIBRARIES = 30;

const str = (v) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '');

/** Cut to at most `max` characters at a word, ending with "…". */
export function cut(text, max) {
  const s = str(text);
  if (s.length <= max) return { text: s, cut: false };
  const room = s.slice(0, max - 1);
  const atWord = room.replace(/\s+\S*$/, '');
  return { text: `${(atWord.length > max / 2 ? atWord : room).replace(/[\s,.;:–—-]+$/, '')}…`, cut: true };
}

/** An https URL, upgrading http. Null for anything else. */
export function https(v) {
  const s = str(v);
  if (!s) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || !u.hostname.includes('.')) return null;
  return u.href;
}

/** App Store / Google Play listing, as the showcase schema accepts them. */
export function storeOf(url) {
  if (!url) return null;
  if (/^https:\/\/apps\.apple\.com\//.test(url)) return { store: 'App Store', url };
  if (/^https:\/\/play\.google\.com\/store\/apps\//.test(url)) return { store: 'Google Play', url };
  return null;
}

/** Links that are not a web app and not a store listing: TestFlight, APKs, Expo, ... */
const NOT_WEB = /^https:\/\/(testflight\.apple\.com|expo\.dev|exp\.host)\/|\.(apk|aab|ipa)(\?|#|$)/i;

export function youtubeId(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1);
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') ?? (/^\/(shorts|embed|live|v)\/([^/]+)/.exec(u.pathname)?.[2] || null);
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

const SAYS_NONE = /^\s*(none|no|nil|nothing|n\/?a)\b|no personal (data|information)|\b(does not|doesn't|do not|don't|will not|won't)\s+(collect|process|store|gather)/i;

/** Pass/fail from a chair's hurdle decision, else null. */
const decided = (sub, key) => {
  const d = sub.hurdles?.[key]?.decision;
  return d === 'pass' ? true : d === 'fail' || d === 'concern' ? false : null;
};

export function checksOf(sub, audit, native) {
  const items = [];
  const dates = [];
  const scan = audit?.scan;
  const live = audit?.live;
  const scanDone = scan && ['passed', 'warning', 'failed'].includes(scan.status);
  if (scanDone && scan.ranAt) dates.push(scan.ranAt);

  if (!native) {
    if (live && ['passed', 'failed'].includes(live.status)) {
      items.push({ id: 'online', passed: live.status === 'passed' });
      if (live.ranAt) dates.push(live.ranAt);
    } else if (sub.checks?.app && ['passed', 'warning', 'failed'].includes(sub.checks.app.status)) {
      items.push({ id: 'online', passed: sub.checks.app.status !== 'failed' });
      if (sub.checks.app.ranAt) dates.push(sub.checks.app.ranAt);
    }
  }
  const os = decided(sub, 'open_source') ?? (scanDone && scan.checks?.licence ? scan.checks.licence.status === 'passed' && !scan.checks.licence.manual : null);
  if (os !== null) items.push({ id: 'open-source', passed: os });
  const sec = decided(sub, 'security') ?? (scanDone ? scan.status === 'passed' : null);
  if (sec !== null) items.push({ id: 'security-scan', passed: sec });
  const dp = decided(sub, 'data_protection');
  if (dp !== null) items.push({ id: 'data-matches', passed: dp });

  const last = dates.filter((d) => typeof d === 'string').sort().pop();
  return { lastRun: (last ?? new Date().toISOString()).slice(0, 10), items };
}

function libraries(text) {
  return str(text)
    .split(/\n|;|,(?![^()]*\))/)
    .map((s) => s.replace(/^[\s\-*•·]+/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_LIBRARIES)
    .map((s) => cut(s, LIMITS.library).text);
}

function members(sub) {
  // Chairs-only preview: everyone the team listed, whether or not they opted in.
  const list = Array.isArray(sub.team_members) ? sub.team_members : Array.isArray(sub.members) ? sub.members : [];
  return list
    .map((m) => ({
      name: cut(m?.name, LIMITS.member).text,
      affiliation: str(m?.affiliation) ? cut(m.affiliation, LIMITS.affiliation).text : null,
      profileUrl: https(m?.profileUrl),
    }))
    .filter((m) => m.name);
}

/**
 * One showcase entry, or { skip: reason } when the schema cannot be met.
 * `notes` lists fix-ups made (field names only, never values), for the log.
 */
export function mapEntry(id, sub, audit = {}) {
  const notes = [];
  const lower = id.toLowerCase();
  const text = (field, value, max, fallback) => {
    const c = cut(value, max);
    if (c.cut) notes.push(`${field} cut`);
    if (!c.text) {
      if (fallback !== undefined) notes.push(`${field} empty`);
      return fallback;
    }
    return c.text;
  };

  // Where attendees get it.
  const stores = [];
  const addStore = (s) => s && !stores.some((x) => x.store === s.store) && stores.push(s);
  if (sub.delivery === 'store' || sub.delivery === 'both') {
    addStore(storeOf(https(sub.app_store_url)));
    addStore(storeOf(https(sub.play_url)));
  }
  let url = sub.delivery === 'store' ? null : https(sub.production_url) ?? https(sub.app_url);
  if (url && storeOf(url)) {
    addStore(storeOf(url));
    url = null;
  }
  if (url && NOT_WEB.test(url)) return { skip: 'app link is not a web app or store listing' };
  if (!url && !stores.length) return { skip: 'no https app link' };

  const videoUrl = https(sub.video_url);
  if (!videoUrl) return { skip: 'no https video link' };
  const repoUrl = https(sub.repo_url);
  if (!repoUrl) return { skip: 'no https repository link' };

  const checks = checksOf(sub, audit, url === null);
  if (!checks.items.length) return { skip: 'no check results yet' };

  // Media the caller fetches.
  const media = {};
  const icon = `icons/${lower}.png`;
  media[icon] = sub.icon_file ? { from: 'storage', path: `team/${id}/${sub.icon_file}`, kind: 'icon' } : sub.icon_copy ? { from: 'storage', path: `icons/${id}`, kind: 'icon' } : { from: 'placeholder', kind: 'icon' };

  let poster = null;
  const posterFrom = sub.poster_file
    ? { from: 'storage', path: `team/${id}/${sub.poster_file}`, kind: 'poster' }
    : sub.video_copy?.sha && sub.video_copy.forUrl === sub.video_url
      ? { from: 'storage', path: `videos/${id}/${sub.video_copy.sha}.jpg`, kind: 'poster' }
      : youtubeId(videoUrl)
        ? { from: 'youtube', videoId: youtubeId(videoUrl), kind: 'poster' }
        : null;
  if (posterFrom) {
    poster = `posters/${lower}.jpg`;
    media[poster] = posterFrom;
  }

  const screenshots = (Array.isArray(sub.screenshots) ? sub.screenshots : [])
    .filter((s) => typeof s?.file === 'string')
    .slice(0, 5)
    .map((s, i) => {
      const ext = s.file.endsWith('.jpg') ? 'jpg' : 'png';
      const src = `shots/${lower}-${i + 1}.${ext}`;
      media[src] = { from: 'storage', path: `team/${id}/${s.file}`, kind: 'screenshot' };
      return { src, alt: cut(s.alt, LIMITS.alt).text || 'Screenshot' };
    });
  // No team screenshots yet: use the live check's phone screenshot of a web app.
  const autoShot = audit?.live?.status === 'passed' ? audit.live.artifacts?.['screenshot-mobile_png'] : null;
  if (!screenshots.length && url && typeof autoShot === 'string') {
    const src = `shots/${lower}-auto.png`;
    media[src] = { from: 'storage', path: autoShot, kind: 'screenshot' };
    screenshots.push({ src, alt: `${cut(sub.app_name, LIMITS.name).text || id} when it first opens on a phone` });
    notes.push('screenshot from live check');
  }

  const audience = [...new Set((Array.isArray(sub.audience) ? sub.audience : []).map(str).filter((a) => a && a.length <= LIMITS.audience))];
  if (!audience.length) notes.push('audience defaulted');

  const statement = str(sub.personal_data);
  const data = !statement || SAYS_NONE.test(statement) ? [] : [{ item: 'Personal data', handling: cut(statement, LIMITS.handling).text, where: 'team' }];

  const summary = text('summary', sub.one_liner, LIMITS.summary, 'No description given.');
  const entry = {
    id,
    name: text('name', sub.app_name, LIMITS.name, id),
    tagline: text('tagline', sub.tagline, LIMITS.tagline, 'No tagline given.'),
    summary,
    description: text('description', sub.description, LIMITS.description, summary),
    icon,
    url,
    ...(stores.length ? { stores } : {}),
    video: { url: videoUrl, poster, mp4: null, captions: null },
    screenshots,
    audience: audience.length ? audience : ['Everyone'],
    team: {
      name: text('team', sub.team, LIMITS.team, `Team ${id}`),
      country: str(sub.country) ? cut(sub.country, LIMITS.country).text : null,
      members: members(sub),
    },
    repo: { url: repoUrl, licence: text('licence', sub.licence_declared, LIMITS.licence, 'Not stated'), libraries: libraries(sub.third_party) },
    accessibility: text('accessibility', sub.accessibility, LIMITS.long, 'Not stated.'),
    ai: text('ai', sub.ai_components, LIMITS.long, 'Not stated.'),
    data,
    checks,
    award: null,
  };
  return { entry, media, notes };
}

/** Which submissions the preview shows. */
export const included = (sub, acceptedOnly) => !sub.withdrawn && (!acceptedOnly || sub.outcome === 'accept');
