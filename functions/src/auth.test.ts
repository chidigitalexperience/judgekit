import { describe, expect, it } from 'vitest';
import { hasBearer } from './auth.js';

const req = (h?: string) => ({ get: (k: string) => (k === 'authorization' ? h : undefined) }) as never;

describe('hasBearer', () => {
  it('accepts the secret and ignores a trailing newline in the stored value', () => {
    expect(hasBearer(req('Bearer abc'), 'abc')).toBe(true);
    expect(hasBearer(req('Bearer abc'), 'abc\n')).toBe(true);
  });
  it('rejects wrong, missing or empty secrets', () => {
    expect(hasBearer(req('Bearer abd'), 'abc')).toBe(false);
    expect(hasBearer(req(undefined), 'abc')).toBe(false);
    expect(hasBearer(req('Bearer abc'), '')).toBe(false);
    expect(hasBearer(req('Bearer  '), '\n')).toBe(false);
  });
});
