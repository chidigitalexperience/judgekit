// Fetch a URL that came from a submission. Entrants control these URLs, so:
// - only http(s) on default ports,
// - every hop (including redirects, followed by hand) must resolve to public
//   addresses only: no loopback, private, link-local (metadata server), CGNAT
//   or IPv6 equivalents,
// - time and size limits.
// The metadata server also needs a Metadata-Flavor header we never send.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type Hop = { url: string; status: number };
export type FetchResult = {
  ok: boolean;
  status: number;
  finalUrl: string;
  hops: Hop[];
  headers: Headers;
  body: Buffer;
  truncated: boolean;
};

export class FetchError extends Error {
  constructor(
    message: string,
    /** blocked: we refused (a failure of the submission); network: it did not finish (an error). */
    public kind: 'blocked' | 'network' | 'timeout' | 'too-many-redirects',
  ) {
    super(message);
  }
}

const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const v4ToInt = (ip: string) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;

export function isPublicAddress(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) {
    const n = v4ToInt(ip);
    return !V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)));
  }
  if (fam === 6) {
    const a = ip.toLowerCase();
    if (a === '::' || a === '::1') return false;
    const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast, 64:ff9b::/96 NAT64
    if (/^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('ff') || a.startsWith('64:ff9b:')) return false;
    return true;
  }
  return false;
}

export type Options = {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Emulator/tests only: allow private addresses (local test servers). */
  allowPrivate?: boolean;
};

async function assertPublic(url: URL, allowPrivate: boolean) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new FetchError(`unsupported scheme ${url.protocol}`, 'blocked');
  if (url.username || url.password) throw new FetchError('URL contains credentials', 'blocked');
  if (url.port && !['80', '443'].includes(url.port) && !allowPrivate) throw new FetchError(`non-standard port ${url.port}`, 'blocked');
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs: { address: string }[];
  try {
    addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new FetchError(`host does not resolve: ${host}`, 'blocked');
  }
  if (addrs.length === 0 || !addrs.every((a) => isPublicAddress(a.address))) {
    throw new FetchError(`host resolves to a non-public address: ${host}`, 'blocked');
  }
}

export async function safeFetch(rawUrl: string, opts: Options = {}): Promise<FetchResult> {
  const { timeoutMs = 20_000, maxBytes = 5 * 1024 * 1024, maxRedirects = 6, headers = {}, allowPrivate = false } = opts;
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new FetchError('not a valid URL', 'blocked');
  }
  const hops: Hop[] = [];
  const deadline = AbortSignal.timeout(timeoutMs);

  for (let i = 0; i <= maxRedirects; i++) {
    await assertPublic(url, allowPrivate);
    let res: Response;
    try {
      res = await fetch(url, {
        redirect: 'manual',
        signal: deadline,
        headers: { 'user-agent': 'judgekit-intake/1.0 (CHI 2027 Digital Experience Competition)', accept: '*/*', ...headers },
      });
    } catch (err) {
      if (deadline.aborted) throw new FetchError(`timed out after ${timeoutMs} ms`, 'timeout');
      throw new FetchError(`request failed: ${(err as Error).cause ?? (err as Error).message}`, 'network');
    }
    hops.push({ url: url.href, status: res.status });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel();
      url = new URL(loc, url);
      continue;
    }
    // Read at most maxBytes.
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    if (res.body) {
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            break;
          }
          chunks.push(Buffer.from(chunk));
        }
      } catch (err) {
        if (deadline.aborted) throw new FetchError(`timed out after ${timeoutMs} ms`, 'timeout');
        throw new FetchError(`reading body failed: ${(err as Error).message}`, 'network');
      }
    }
    return { ok: res.ok, status: res.status, finalUrl: url.href, hops, headers: res.headers, body: Buffer.concat(chunks), truncated };
  }
  throw new FetchError(`more than ${maxRedirects} redirects`, 'too-many-redirects');
}
