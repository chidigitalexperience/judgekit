import { describe, expect, it } from 'vitest';
import { assetKind, buildFingerprint, unstableKeys } from './monitor.mjs';

const H = (c) => c.repeat(64);

describe('monitor fingerprint', () => {
  it('fingerprints HTML, scripts, styles and wasm only', () => {
    expect(assetKind('document')).toBe('document');
    expect(assetKind('script')).toBe('script');
    expect(assetKind('stylesheet')).toBe('stylesheet');
    expect(assetKind('fetch', 'application/wasm')).toBe('wasm');
    expect(assetKind('fetch', 'application/json')).toBeNull();
    expect(assetKind('image')).toBeNull();
  });

  it('keeps same-site files, first per key, and lists third parties and trackers', () => {
    const fp = buildFingerprint(
      'team.github.io',
      [
        { kind: 'document', host: 'team.github.io', path: '/', sha256: H('1') },
        { kind: 'script', host: 'team.github.io', path: '/app.js', sha256: H('2') },
        { kind: 'script', host: 'team.github.io', path: '/app.js', sha256: H('3') },
        { kind: 'script', host: 'other.github.io', path: '/x.js', sha256: H('4') },
        { kind: 'script', host: 'cdn.example.net', path: '/lib.js', sha256: H('5') },
        null,
      ],
      ['team.github.io', 'cdn.example.net', 'www.google-analytics.com', 'other.github.io'],
    );
    expect(fp).toEqual({
      finalHost: 'team.github.io',
      assets: [
        { key: 'document /', sha256: H('1') },
        { key: 'script /app.js', sha256: H('2') },
      ],
      thirdParty: ['cdn.example.net', 'other.github.io', 'www.google-analytics.com'],
      trackers: ['www.google-analytics.com'],
    });
  });

  it('files that differ between two loads are unstable', () => {
    const a = { assets: [{ key: 'document /', sha256: H('1') }, { key: 'script /a.js', sha256: H('2') }] };
    const b = { assets: [{ key: 'document /', sha256: H('9') }, { key: 'script /a.js', sha256: H('2') }, { key: 'script /b.js', sha256: H('3') }] };
    expect(unstableKeys(a, b)).toEqual(['document /']);
  });
});
