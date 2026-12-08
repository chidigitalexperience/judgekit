// Host helpers for the live-app job: public-address check, first-party
// "site" of a host, and known analytics / tracking hosts.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4ToInt = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;

/** Same rules as functions/src/safeFetch.ts. */
export function isPublicAddress(ip) {
  const fam = isIP(ip);
  if (fam === 4) {
    const n = v4ToInt(ip);
    return !V4_BLOCKS.some(([b, bits]) => n >>> (32 - bits) === v4ToInt(b) >>> (32 - bits));
  }
  if (fam === 6) {
    const a = ip.toLowerCase();
    if (a === '::' || a === '::1') return false;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    if (/^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('ff') || a.startsWith('64:ff9b:')) return false;
    return true;
  }
  return false;
}

// Suffixes under which each subdomain belongs to a different owner (a short
// list of what student and prototype apps are hosted on), plus common
// two-part country suffixes.
const SHARED_SUFFIXES = [
  'github.io', 'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com', 'pages.dev', 'workers.dev', 'onrender.com',
  'herokuapp.com', 'glitch.me', 'azurewebsites.net', 'azurestaticapps.net', 'streamlit.app', 'replit.app', 'repl.co',
  'fly.dev', 'railway.app', 'surge.sh', 'gitlab.io', 'codeberg.page', 'appspot.com', 'run.app', 'amplifyapp.com',
  'cloudfront.net', 'ngrok.io', 'ngrok-free.app', 'hf.space', 'expo.dev', 'bubbleapps.io', 'webflow.io', 'framer.app',
  'co.uk', 'ac.uk', 'org.uk', 'gov.uk', 'com.au', 'edu.au', 'co.jp', 'ac.jp', 'com.cn', 'edu.cn', 'co.kr', 'ac.kr',
  'com.br', 'co.in', 'ac.in', 'co.nz', 'com.sg', 'edu.sg', 'com.hk', 'edu.hk', 'com.tw', 'edu.tw',
];

/** The registrable "site" of a host: example.com for a.b.example.com, team.github.io for team.github.io. */
export function siteOf(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (isIP(h)) return h;
  const suffix = SHARED_SUFFIXES.find((s) => h === s || h.endsWith(`.${s}`));
  const labels = h.split('.');
  const keep = suffix ? suffix.split('.').length + 1 : 2;
  return labels.slice(-keep).join('.');
}

const TRACKERS = [
  'google-analytics.com', 'googletagmanager.com', 'doubleclick.net', 'googleadservices.com', 'googlesyndication.com',
  'facebook.net', 'connect.facebook.com', 'hotjar.com', 'hotjar.io', 'segment.io', 'segment.com', 'mixpanel.com',
  'amplitude.com', 'clarity.ms', 'posthog.com', 'plausible.io', 'fullstory.com', 'heapanalytics.com', 'heap.io',
  'mouseflow.com', 'crazyegg.com', 'newrelic.com', 'nr-data.net', 'browser-intake-datadoghq.com', 'datadoghq-browser-agent.com',
  'snap.licdn.com', 'ads.linkedin.com', 'static.ads-twitter.com', 'analytics.tiktok.com', 'bat.bing.com',
  'sentry.io', 'logrocket.io', 'logrocket.com', 'smartlook.com', 'umami.is', 'matomo.cloud', 'cloudflareinsights.com',
];

export function isTracker(host) {
  const h = String(host).toLowerCase();
  return TRACKERS.some((t) => h === t || h.endsWith(`.${t}`));
}

/** Refuse anything but http(s) to public addresses (allowPrivate: local testing only). */
export async function assertPublicUrl(url, allowPrivate = false) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('not an http(s) URL');
  if (allowPrivate) return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!addrs.length || !addrs.every(isPublicAddress)) throw new Error('app address is not public');
}
