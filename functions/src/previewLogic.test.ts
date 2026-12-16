import { describe, expect, it } from 'vitest';
import { isChairToken, previewTarget, readCookie, safeNext } from './previewLogic.js';

describe('previewTarget', () => {
  it('serves index.html for directories', () => {
    expect(previewTarget('/preview/')).toEqual({ object: 'showcase-preview/index.html' });
    expect(previewTarget('/preview/apps/dx-001/')).toEqual({ object: 'showcase-preview/apps/dx-001/index.html' });
  });
  it('serves files as they are', () => {
    expect(previewTarget('/preview/media/icons/dx-001.png')).toEqual({ object: 'showcase-preview/media/icons/dx-001.png' });
    expect(previewTarget('/preview/_astro/index.Ab_1-x.css')).toEqual({ object: 'showcase-preview/_astro/index.Ab_1-x.css' });
  });
  it('adds the trailing slash, keeping the query', () => {
    expect(previewTarget('/preview', '?for=students')).toEqual({ redirect: '/preview/?for=students' });
    expect(previewTarget('/preview/about')).toEqual({ redirect: '/preview/about/' });
  });
  it('refuses anything outside the preview', () => {
    for (const p of ['/preview/../config', '/preview/%2e%2e/x.html', '/preview/a/../../b.png', '/preview/.env', '/preview//x.png', '/preview/a%00.png', '/preview/a\\b.png', '/other/x.png', '/previewx/a.png', '/preview/%E0%A4%A']) {
      expect(previewTarget(p), p).toEqual({ notFound: true });
    }
  });
});

describe('safeNext', () => {
  it('keeps preview paths', () => expect(safeNext('/preview/apps/dx-001/?for=students')).toBe('/preview/apps/dx-001/?for=students'));
  it('replaces anything else', () => {
    for (const n of ['https://evil.example/', '//evil.example/preview/', '/admin/', '/preview/../admin', '/preview//evil.example', undefined, 42]) {
      expect(safeNext(n)).toBe('/preview/');
    }
  });
});

it('readCookie', () => {
  expect(readCookie('a=1; __session=abc.def=; b=2')).toBe('abc.def=');
  expect(readCookie('a=1')).toBeNull();
  expect(readCookie(undefined)).toBeNull();
});

describe('isChairToken', () => {
  const t = { email: 'Chair@Example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } };
  it('accepts a chair on the list', () => expect(isChairToken(t, ['chair@example.com'])).toBe('chair@example.com'));
  it('refuses others', () => {
    expect(isChairToken(t, ['other@example.com'])).toBeNull();
    expect(isChairToken({ ...t, email_verified: false }, ['chair@example.com'])).toBeNull();
    expect(isChairToken({ ...t, firebase: { sign_in_provider: 'custom' } }, ['chair@example.com'])).toBeNull();
    expect(isChairToken(undefined, ['chair@example.com'])).toBeNull();
  });
});
