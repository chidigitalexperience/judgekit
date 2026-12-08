// Pure logic for the team page (/r/<token>): what a team sees, what it may
// change, and when each section is complete. Endpoints are in results.ts.
//
// Public fields (shown on the showcase) become changes a chair approves;
// the approved value lives on submissions/{id}. Internal fields (contacts,
// privacy answers, consent) save straight to results/{id}.details.

import { CRITERIA, weightedTotal, type Review } from './scoring.js';

// ---------------------------------------------------------------- fields

export type Delivery = 'web' | 'store' | 'both';
export const DELIVERY: Delivery[] = ['web', 'store', 'both'];

/** Public fields: approved values are stored on submissions/{id} under these names. */
export const PUBLIC_FIELDS = [
  'app_name',
  'tagline',
  'one_liner',
  'description',
  'delivery',
  'production_url',
  'app_store_url',
  'play_url',
  'repo_url',
  'video_url',
  'icon_file',
  'screenshots',
  'poster_file',
  'team_members',
] as const;
export type PublicField = (typeof PUBLIC_FIELDS)[number];

export const SECTIONS = ['app', 'links', 'images', 'team', 'running', 'privacy', 'consent'] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_FIELDS: Record<'app' | 'links' | 'images' | 'team', PublicField[]> = {
  app: ['app_name', 'tagline', 'one_liner', 'description'],
  links: ['delivery', 'production_url', 'app_store_url', 'play_url', 'repo_url', 'video_url'],
  images: ['icon_file', 'screenshots', 'poster_file'],
  team: ['team_members'],
};
export const isPublicSection = (s: Section): s is keyof typeof SECTION_FIELDS => s in SECTION_FIELDS;

export const SECTION_TITLE: Record<Section, string> = {
  app: 'Your app',
  links: 'Where attendees get it',
  images: 'Icon and screenshots',
  team: 'Your team on the showcase',
  running: 'Running at CHI',
  privacy: 'Data and privacy',
  consent: 'Consent and commitments',
};

/** Limits match the showcase schema (app-showcase/schema/apps.schema.json). */
export const LIMITS = { app_name: 60, tagline: 80, one_liner: 150, description: 4000, descriptionWords: 500, alt: 300, memberName: 100, affiliation: 150, url: 500, long: 3000, short: 200 };

export type Member = { name: string; affiliation: string | null; profileUrl: string | null; show: boolean };
export type Shot = { file: string; alt: string };
export type Contact = { name: string; email: string };

/** Files a team uploaded: "<kind>/<sha16>.<ext>" under team/{id}/ in Storage. */
export const FILE_RE = /^(icon|screenshot|poster)\/[0-9a-f]{16}\.(png|jpg)$/;

export class Invalid extends Error {}
const fail = (msg: string): never => {
  throw new Invalid(msg);
};

const text = (v: unknown, max: number, label: string, required = true): string => {
  const s = typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '';
  if (required && !s) fail(`${label}: required.`);
  if (s.length > max) fail(`${label}: at most ${max} characters (now ${s.length}).`);
  return s;
};
const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** An https link, or null when empty. */
export function httpsUrl(v: unknown, label: string, required = false): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return required ? fail(`${label}: required.`) : null;
  if (s.length > LIMITS.url) fail(`${label}: too long.`);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return fail(`${label}: not a valid link.`);
  }
  if (u.protocol !== 'https:') fail(`${label}: must start with https://`);
  return u.href;
}

/** A public App Store listing (not TestFlight). */
export function appStoreUrl(v: unknown): string | null {
  const u = httpsUrl(v, 'App Store link');
  if (u && !/^https:\/\/apps\.apple\.com\//.test(u)) fail('App Store link: use the public listing at apps.apple.com (TestFlight links are not accepted).');
  return u;
}

/** A public Google Play listing (not a test track). */
export function playUrl(v: unknown): string | null {
  const u = httpsUrl(v, 'Google Play link');
  if (u && !/^https:\/\/play\.google\.com\/store\/apps\//.test(u)) fail('Google Play link: use the public listing at play.google.com/store/apps (test tracks are not accepted).');
  return u;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function contact(v: unknown, label: string): Contact {
  const o = (v ?? {}) as Record<string, unknown>;
  const name = text(o.name, LIMITS.short, `${label} name`);
  const email = text(o.email, LIMITS.short, `${label} email`);
  if (!EMAIL_RE.test(email)) fail(`${label} email: not a valid email address.`);
  return { name, email };
}

const yes = (v: unknown) => v === true;

export function cleanMembers(v: unknown): Member[] {
  const rows = Array.isArray(v) ? v : [];
  if (!rows.length) fail('Team: add at least one person.');
  if (rows.length > 12) fail('Team: at most 12 people.');
  return rows.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const n = `Person ${i + 1}`;
    return {
      name: text(o.name, LIMITS.memberName, `${n} name`),
      affiliation: text(o.affiliation, LIMITS.affiliation, `${n} affiliation`, false) || null,
      profileUrl: httpsUrl(o.profileUrl, `${n} profile link`),
      show: o.show === true,
    };
  });
}

export function cleanShots(v: unknown): Shot[] {
  const rows = Array.isArray(v) ? v : [];
  if (rows.length > 5) fail('Screenshots: at most 5.');
  return rows.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const file = String(o.file ?? '');
    if (!FILE_RE.test(file) || !file.startsWith('screenshot/')) fail(`Screenshot ${i + 1}: upload the image again.`);
    return { file, alt: text(o.alt, LIMITS.alt, `Screenshot ${i + 1} description (alt text)`) };
  });
}

const fileOf = (v: unknown, kind: 'icon' | 'poster', label: string): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const f = String(v);
  if (!FILE_RE.test(f) || !f.startsWith(`${kind}/`)) fail(`${label}: upload the image again.`);
  return f;
};

export type PublicValues = Partial<Record<PublicField, unknown>>;

/**
 * Validate one public section. Values the team left empty stay empty (null):
 * a section can be saved half done; completeness is shown separately.
 */
export function cleanPublic(section: keyof typeof SECTION_FIELDS, raw: Record<string, unknown>): PublicValues {
  switch (section) {
    case 'app': {
      const description = text(raw.description, LIMITS.description, 'Full description', false);
      if (wordCount(description) > LIMITS.descriptionWords) fail(`Full description: at most ${LIMITS.descriptionWords} words (now ${wordCount(description)}).`);
      return {
        app_name: text(raw.app_name, LIMITS.app_name, 'App name'),
        tagline: text(raw.tagline, LIMITS.tagline, 'Tagline', false) || null,
        one_liner: text(raw.one_liner, LIMITS.one_liner, 'One-line description', false) || null,
        description: description || null,
      };
    }
    case 'links': {
      const delivery = DELIVERY.includes(raw.delivery as Delivery) ? (raw.delivery as Delivery) : fail('Choose how attendees get your app.');
      const web = delivery !== 'store';
      const store = delivery !== 'web';
      return {
        delivery,
        production_url: web ? httpsUrl(raw.production_url, 'Production web address') : null,
        app_store_url: store ? appStoreUrl(raw.app_store_url) : null,
        play_url: store ? playUrl(raw.play_url) : null,
        repo_url: httpsUrl(raw.repo_url, 'Repository'),
        video_url: httpsUrl(raw.video_url, 'Walkthrough video'),
      };
    }
    case 'images':
      return { icon_file: fileOf(raw.icon_file, 'icon', 'Icon'), screenshots: cleanShots(raw.screenshots), poster_file: fileOf(raw.poster_file, 'poster', 'Video poster') };
    case 'team':
      if (!yes(raw.askedEach)) fail('Tick "I have asked each person" before saving.');
      return { team_members: cleanMembers(raw.team_members) };
  }
}

export type PrivacyQuestion = { id: string; text: string };

export type Internal = {
  /** When the team last saved its member list (with "asked each person" ticked). */
  teamSaved?: string;
  running?: { updates: string; scaling: string; incident: Contact; backup: Contact };
  privacy?: { answers: Record<string, string>; collectsAttendeeData: boolean; consentFlow: string | null; retention: true; security: true };
  consent?: { leadName: string; version: number; agreedAt: string; demo: 'yes' | 'no' | 'unsure'; walkthrough: true; retrospective: true; disclose: true };
};

/** Validate one internal section. These save directly and must be complete. */
export function cleanInternal(section: 'running' | 'privacy' | 'consent', raw: Record<string, unknown>, ctx: { questions: PrivacyQuestion[]; consentVersion: number; now: string }) {
  switch (section) {
    case 'running':
      return {
        updates: text(raw.updates, LIMITS.long, 'How the app gets programme updates'),
        scaling: text(raw.scaling, LIMITS.long, 'Scaling plan'),
        incident: contact(raw.incident, 'Incident contact'),
        backup: contact(raw.backup, 'Backup contact'),
      };
    case 'privacy': {
      const given = (raw.answers ?? {}) as Record<string, unknown>;
      const answers = Object.fromEntries(ctx.questions.map((q, i) => [q.id, text(given[q.id], LIMITS.long, `Privacy question ${i + 1}`)]));
      const collects = raw.collectsAttendeeData === true ? true : raw.collectsAttendeeData === false ? false : fail('Say whether the app collects attendee data.');
      if (!yes(raw.retention)) fail('Confirm the 30-day retention rule.');
      if (!yes(raw.security)) fail('Confirm the security review.');
      return {
        answers,
        collectsAttendeeData: collects,
        consentFlow: collects ? text(raw.consentFlow, LIMITS.long, 'How attendees consent') : null,
        retention: true as const,
        security: true as const,
      };
    }
    case 'consent': {
      if (!yes(raw.agree)) fail('Agree to the consent text on behalf of your team.');
      if (Number(raw.version) !== ctx.consentVersion) fail('The consent text has changed since you opened the page. Reload and read it again.');
      const demo = ['yes', 'no', 'unsure'].includes(String(raw.demo)) ? (String(raw.demo) as 'yes' | 'no' | 'unsure') : fail('Say whether you will demo at the CHI showcase.');
      for (const k of ['walkthrough', 'retrospective', 'disclose']) if (!yes(raw[k])) fail('Tick all three commitments.');
      return { leadName: text(raw.leadName, LIMITS.short, 'Your name'), version: ctx.consentVersion, agreedAt: ctx.now, demo, walkthrough: true as const, retrospective: true as const, disclose: true as const };
    }
  }
}

// ---------------------------------------------------------------- current values

/** The approved value of a public field, from the submission (with the original form fields as defaults). */
export function approvedValue(sub: Record<string, unknown>, f: PublicField): unknown {
  switch (f) {
    case 'delivery':
      return sub.delivery ?? 'web';
    case 'production_url':
      return sub.production_url ?? (sub.delivery === 'store' ? null : (sub.app_url ?? null));
    case 'team_members':
      return sub.team_members ?? ((sub.members as { name: string; affiliation: string | null }[] | undefined) ?? []).map((m) => ({ name: m.name, affiliation: m.affiliation ?? null, profileUrl: null, show: false }));
    case 'screenshots':
      return sub.screenshots ?? [];
    default:
      return sub[f] ?? null;
  }
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type Change = { field: PublicField; value: unknown; status: 'pending' | 'approved' | 'returned'; at: string; chairNote?: string | null };

/**
 * What a save does to each field: propose a change, withdraw a pending one
 * (the team went back to the approved value), or nothing.
 */
export function planChanges(sub: Record<string, unknown>, values: PublicValues, changes: Record<string, Change | undefined>) {
  const propose: { field: PublicField; value: unknown }[] = [];
  const withdraw: PublicField[] = [];
  for (const [k, v] of Object.entries(values) as [PublicField, unknown][]) {
    const c = changes[k];
    if (same(v, approvedValue(sub, k))) {
      if (c && c.status !== 'approved') withdraw.push(k);
    } else if (!(c && c.status === 'pending' && same(c.value, v))) {
      propose.push({ field: k, value: v });
    }
  }
  return { propose, withdraw };
}

/** What the team sees in a field: a pending or returned proposal, else the approved value. */
export function currentValue(sub: Record<string, unknown>, f: PublicField, c: Change | undefined) {
  return c && c.status !== 'approved' ? c.value : approvedValue(sub, f);
}

// ---------------------------------------------------------------- completeness

const filled = (v: unknown) => (typeof v === 'string' ? v.trim().length > 0 : v !== null && v !== undefined);

/** What is still missing from a section, in the team's words. Public sections read the team's current values. */
export function missing(section: Section, cur: (f: PublicField) => unknown, details: Internal, ctx: { hasIcon: boolean; consentVersion: number }): string[] {
  const out: string[] = [];
  switch (section) {
    case 'app':
      for (const [f, label] of [['app_name', 'app name'], ['tagline', 'tagline'], ['one_liner', 'one-line description'], ['description', 'full description']] as const) if (!filled(cur(f))) out.push(`Add a ${label}.`);
      break;
    case 'links': {
      const d = cur('delivery') as Delivery;
      if (d !== 'store' && !filled(cur('production_url'))) out.push('Add the production web address.');
      if (d !== 'web' && !filled(cur('app_store_url')) && !filled(cur('play_url'))) out.push('Add an App Store or Google Play link.');
      if (!filled(cur('video_url'))) out.push('Add the updated walkthrough video.');
      break;
    }
    case 'images': {
      if (!filled(cur('icon_file')) && !ctx.hasIcon) out.push('Upload an icon.');
      const n = ((cur('screenshots') as Shot[]) ?? []).length;
      if (n < 3) out.push(`Add ${3 - n} more screenshot${3 - n === 1 ? '' : 's'} (3 to 5).`);
      break;
    }
    case 'team':
      if (!details.teamSaved) out.push('Check your team list and save it.');
      break;
    case 'running':
      if (!details.running) out.push('Fill in this section.');
      break;
    case 'privacy':
      if (!details.privacy) out.push('Fill in this section.');
      break;
    case 'consent':
      if (!details.consent) out.push('Agree to the consent text and the commitments.');
      else if (details.consent.version !== ctx.consentVersion) out.push('The consent text has changed: read it and agree again.');
      break;
  }
  return out;
}

// ---------------------------------------------------------------- scores

export type ReviewDoc = Review & { taskId: string; submittedAt?: unknown };

/** Per-criterion means and the mean weighted total of the submitted reviews, plus their comments for the team. */
export function scoreSummary(reviews: ReviewDoc[]) {
  const done = reviews.filter((r) => r.status === 'submitted').sort((a, b) => a.taskId.localeCompare(b.taskId));
  const round = (n: number) => Math.round(n * 10) / 10;
  const mean = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return {
    reviews: done.length,
    criteria: CRITERIA.map((c) => ({ key: c.key, weight: c.weight, mean: mean(done.map((r) => r.scores?.[c.key]).filter((n): n is number => Number.isInteger(n))) })),
    total: mean(done.map((r) => weightedTotal(r.scores ?? {}))),
    comments: done.map((r) => String(r.toTeam ?? '').trim()).filter(Boolean),
  };
}

// ---------------------------------------------------------------- view

/** Form fields a team may see back as "what you submitted". No contacts, checks, audit or hurdles. */
export const ORIGINAL_FIELDS = [
  'team', 'members', 'country', 'app_name', 'tagline', 'one_liner', 'description', 'audience', 'app_url', 'video_url', 'repo_url',
  'licence_declared', 'personal_data', 'accessibility', 'ai_components', 'notes',
] as const;
export const originalOf = (sub: Record<string, unknown>) => Object.fromEntries(ORIGINAL_FIELDS.map((k) => [k, sub[k] ?? null]));

export type Item = { id: string; text: string; why?: string | null; order?: number; status: 'open' | 'done' | 'confirmed' | 'returned'; teamNote?: string | null; teamLink?: string | null; chairNote?: string | null };
export type WindowRequest = { id: string; reason: string; hours: number; at: string; status: 'pending' | 'granted' | 'declined'; chairNote?: string | null; until?: string | null };
export type ResultsConfig = {
  released?: boolean;
  due?: string;
  previewFrom?: string;
  publicBy?: string;
  freezeStartsAt?: string;
  freezeEndsAt?: string;
  contact?: string;
  consentText?: string;
  consentVersion?: number;
  privacyQuestions?: PrivacyQuestion[];
};

export type ViewInput = {
  sub: Record<string, unknown>;
  result: { published?: boolean; original?: Record<string, unknown>; details?: Internal };
  reviews: ReviewDoc[];
  items: Item[];
  changes: Record<string, Change | undefined>;
  requests: WindowRequest[];
  config: ResultsConfig;
  freezeActive: boolean;
};

export const isAccepted = (sub: Record<string, unknown>) => sub.outcome === 'accept' && !sub.withdrawn;

/** Whether a team may see its page at all. */
export function visible(config: ResultsConfig, result: { published?: boolean }, sub: Record<string, unknown>) {
  return config.released === true && result.published === true && (sub.outcome === 'accept' || sub.outcome === 'decline') && !sub.withdrawn;
}

/**
 * Everything the team page shows. Never includes confidential comments,
 * judge identity, recommendations, privacy answers, concerns, award
 * shortlist, check or audit results, or the lead's contact details.
 */
export function resultView(i: ViewInput) {
  const accepted = isAccepted(i.sub);
  const base = {
    appName: String(i.sub.app_name ?? ''),
    team: String(i.sub.team ?? ''),
    decision: accepted ? ('accept' as const) : ('decline' as const),
    scores: scoreSummary(i.reviews),
    original: i.result.original ?? originalOf(i.sub),
    contact: i.config.contact ?? 'app@chi2027.acm.org',
  };
  if (!accepted) return base;

  const details = i.result.details ?? {};
  const consentVersion = i.config.consentVersion ?? 1;
  const cur = (f: PublicField) => currentValue(i.sub, f, i.changes[f]);
  const ctx = { hasIcon: !!i.sub.icon_copy, consentVersion };
  const fields = Object.fromEntries(
    PUBLIC_FIELDS.map((f) => {
      const c = i.changes[f];
      return [f, { value: cur(f), approved: approvedValue(i.sub, f), status: c && c.status !== 'approved' ? c.status : 'approved', chairNote: c?.status === 'returned' ? (c.chairNote ?? null) : null }];
    }),
  );
  const sections = SECTIONS.map((s) => {
    const todo = missing(s, cur, details, ctx);
    const pending = isPublicSection(s) ? SECTION_FIELDS[s].some((f) => i.changes[f]?.status === 'pending') : false;
    const returned = isPublicSection(s) ? SECTION_FIELDS[s].some((f) => i.changes[f]?.status === 'returned') : false;
    return { key: s, title: SECTION_TITLE[s], missing: todo, pending, returned, complete: !todo.length && !returned };
  });
  const delivery = cur('delivery') as Delivery;
  return {
    ...base,
    accepted: {
      fields,
      icon: i.sub.icon_copy ? { sha: String((i.sub.icon_copy as { sha?: string }).sha ?? '') } : null,
      details: {
        teamSaved: details.teamSaved ?? null,
        running: details.running ?? null,
        privacy: details.privacy ?? null,
        consent: details.consent ?? null,
      },
      sections,
      items: [...i.items]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
        .map((x) => ({ id: x.id, text: x.text, why: x.why ?? null, status: x.status, teamNote: x.teamNote ?? null, teamLink: x.teamLink ?? null, chairNote: x.status === 'returned' ? (x.chairNote ?? null) : null })),
      requests: [...i.requests].sort((a, b) => b.at.localeCompare(a.at)).map((r) => ({ id: r.id, reason: r.reason, hours: r.hours, at: r.at, status: r.status, chairNote: r.chairNote ?? null, until: r.until ?? null })),
      // Store-only apps are not monitored, so update windows do not apply.
      windows: delivery !== 'store',
      freezeActive: i.freezeActive,
      dates: {
        due: i.config.due ?? '26 March 2027',
        previewFrom: i.config.previewFrom ?? 'April 2027',
        publicBy: i.config.publicBy ?? '10 May 2027',
        freezeStartsAt: i.config.freezeStartsAt ?? null,
        freezeEndsAt: i.config.freezeEndsAt ?? null,
      },
      consentText: i.config.consentText ?? '',
      consentVersion,
      privacyQuestions: i.config.privacyQuestions ?? [],
    },
  };
}

// ---------------------------------------------------------------- items and requests

/** A team marks an item done (again, after it was sent back). */
export function canMarkDone(status: Item['status']) {
  return status === 'open' || status === 'returned';
}

export const MAX_PENDING_REQUESTS = 3;
/** Update-window length a team may ask for, in hours (same range as a chair's fix window). */
export function requestHours(v: unknown) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0.25 && n <= 24 ? n : fail('Ask for between 15 minutes and 24 hours.');
}

// ---------------------------------------------------------------- images

export type ImageKind = 'icon' | 'screenshot' | 'poster';
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Check an uploaded image's type and shape. `type` and size come from image-size. */
export function checkImage(kind: ImageKind, dims: { type?: string; width?: number; height?: number }, bytes: number): { ext: 'png' | 'jpg'; contentType: string } {
  if (bytes > MAX_IMAGE_BYTES) fail('Images can be at most 5 MB.');
  const t = dims.type === 'png' ? 'png' : dims.type === 'jpg' ? 'jpg' : fail('Upload a PNG or JPEG image.');
  const w = dims.width ?? 0;
  const h = dims.height ?? 0;
  if (kind === 'icon') {
    if (t !== 'png') fail('The icon must be a PNG.');
    if (w !== h) fail(`The icon must be square (this one is ${w}×${h}).`);
    if (w < 512) fail(`The icon must be at least 512×512 (this one is ${w}×${h}).`);
  }
  if (kind === 'screenshot' && !(h > w && w >= 320)) fail(`Screenshots must be portrait phone screens, at least 320 px wide (this one is ${w}×${h}).`);
  if (kind === 'poster' && !(w > h && w >= 640)) fail(`The poster must be landscape (16:9), at least 640 px wide (this one is ${w}×${h}).`);
  return { ext: t, contentType: t === 'png' ? 'image/png' : 'image/jpeg' };
}
