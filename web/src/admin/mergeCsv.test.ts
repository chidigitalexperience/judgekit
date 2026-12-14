import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, mergeCsv, taskEmail } from './emails';

describe('mergeCsv', () => {
  it('one row per judge, body kept whole with CRLF line breaks, quotes escaped', () => {
    const draft = taskEmail('Ada "A" Lovelace', [{ submissionId: 'DX-001', appName: 'App', url: 'https://x/t/abc' }], DEFAULT_SETTINGS);
    const csv = mergeCsv([{ name: 'Ada "A" Lovelace', email: 'ada@example.org', draft }]);
    expect(csv.startsWith('﻿name,first_name,email,subject,body\r\n')).toBe(true);
    expect(csv).toContain('"Ada ""A"" Lovelace","Ada","ada@example.org"');
    expect(csv).toContain('Dear Ada,\r\n\r\nThank you');
    expect(csv).toContain('https://x/t/abc');
    expect(csv).not.toMatch(/[^\r]\n/);
  });
  it('neutralises a name that would read as a formula', () => {
    const draft = taskEmail('=HYPERLINK()', [], DEFAULT_SETTINGS);
    expect(mergeCsv([{ name: '=HYPERLINK()', email: 'a@b.c', draft }])).toContain(`"'=HYPERLINK()"`);
  });
});
