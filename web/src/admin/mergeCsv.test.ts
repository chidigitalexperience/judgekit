import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, mergeCsv, taskEmail, templateProblems } from './emails';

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

describe('edited task email', () => {
  const tasks = [
    { submissionId: 'DX-001', appName: 'Alpha', url: 'https://x/t/a' },
    { submissionId: 'DX-002', appName: 'Beta', url: 'https://x/t/b' },
  ];
  it('fills placeholders and leaves unknown ones as written', () => {
    const s = { ...DEFAULT_SETTINGS, taskSubject: 'Your {count} task{s}', taskBody: 'Hi {first_name} ({name}), {entries}:\n{tasks}\nBy {deadline}. {oops}\n{signature}' };
    const { subject, body } = taskEmail('Ada Lovelace', tasks, s);
    expect(subject).toBe('Your 2 tasks');
    expect(body).toBe(`Hi Ada (Ada Lovelace), 2 entries:\n- DX-001 Alpha: https://x/t/a\n- DX-002 Beta: https://x/t/b\nBy 15 January 2027. {oops}\n${DEFAULT_SETTINGS.signature}`);
    expect(taskEmail('Ada', tasks.slice(0, 1), s).subject).toBe('Your 1 task');
  });
  it('empty edits fall back to the default text', () => {
    expect(taskEmail('Ada', tasks, { ...DEFAULT_SETTINGS, taskSubject: ' ', taskBody: '' })).toEqual(taskEmail('Ada', tasks, DEFAULT_SETTINGS));
  });
  it('flags a missing {tasks}, an empty subject and unknown placeholders', () => {
    expect(templateProblems('x', '{tasks}')).toEqual([]);
    const p = templateProblems('', 'Dear {firstname}');
    expect(p).toHaveLength(3);
    expect(p[2]).toContain('{firstname}');
  });
});
