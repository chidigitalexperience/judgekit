import { describe, expect, it } from 'vitest';
import { safeHref } from './ExtLink';

describe('safeHref', () => {
  it('keeps http(s) links', () => {
    expect(safeHref('https://example.com/app')).toBe('https://example.com/app');
    expect(safeHref(' http://example.com ')).toBe('http://example.com/');
  });
  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'example.com', '', null, 42])('refuses %s', (u) =>
    expect(safeHref(u)).toBeNull(),
  );
});
