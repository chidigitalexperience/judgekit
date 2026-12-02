import { describe, expect, it } from 'vitest';
import { classifyGitError, normaliseRepoUrl, parseLsRemote, pool, scrubUrls } from './lib.mjs';

describe('normaliseRepoUrl', () => {
  it('keeps a plain GitHub URL', () => {
    expect(normaliseRepoUrl('https://github.com/team/app')).toEqual({ ok: true, url: 'https://github.com/team/app' });
  });

  it('strips .git, trailing slash and whitespace', () => {
    expect(normaliseRepoUrl('  https://github.com/team/app.git/ ')).toEqual({
      ok: true,
      url: 'https://github.com/team/app',
    });
  });

  it('lower-cases the host only', () => {
    expect(normaliseRepoUrl('https://GitHub.com/Team/App')).toMatchObject({ url: 'https://github.com/Team/App' });
  });

  it('trims browser paths and notes it', () => {
    const r = normaliseRepoUrl('https://github.com/team/app/tree/dev/src');
    expect(r).toMatchObject({ ok: true, url: 'https://github.com/team/app' });
    expect(r.note).toMatch(/default branch/);
  });

  it('trims GitLab /-/ paths and keeps subgroups', () => {
    expect(normaliseRepoUrl('https://gitlab.com/grp/sub/app/-/tree/main')).toMatchObject({
      url: 'https://gitlab.com/grp/sub/app',
    });
  });

  it('accepts other https hosts as they are', () => {
    expect(normaliseRepoUrl('https://git.example.ac.uk/lab/app.git')).toEqual({
      ok: true,
      url: 'https://git.example.ac.uk/lab/app',
    });
  });

  it.each([
    ['', 'empty'],
    ['github.com/team/app', 'not a URL'],
    ['http://github.com/team/app', 'not https'],
    ['git@github.com:team/app.git', 'not a URL'],
    ['file:///etc/passwd', 'not https'],
    ['https://user:tok@github.com/team/app', 'contains credentials'],
    ['https://github.com/team', 'not a repository URL'],
    ['https://localhost/app', 'bad host'],
  ])('rejects %j (%s)', (raw, reason) => {
    expect(normaliseRepoUrl(raw)).toEqual({ ok: false, reason });
  });
});

describe('parseLsRemote', () => {
  it('reads SHA and default branch', () => {
    const out = 'ref: refs/heads/main\tHEAD\n' + 'a'.repeat(40) + '\tHEAD\n';
    expect(parseLsRemote(out)).toEqual({ sha: 'a'.repeat(40), branch: 'main' });
  });
  it('returns null for an empty repo', () => {
    expect(parseLsRemote('')).toBeNull();
  });
});

describe('classifyGitError', () => {
  it('treats a private or missing repo as failed', () => {
    expect(classifyGitError("remote: Repository not found.\nfatal: repository 'x' not found", false)).toBe('failed');
    expect(classifyGitError('fatal: could not read Username for https://github.com: terminal prompts disabled', false)).toBe(
      'failed',
    );
  });
  it('treats network trouble and timeouts as errored', () => {
    expect(classifyGitError('fatal: unable to access: Could not resolve host: github.com', false)).toBe('errored');
    expect(classifyGitError('', true)).toBe('errored');
  });
});

describe('scrubUrls', () => {
  it('removes URLs from text', () => {
    expect(scrubUrls("fatal: repository 'https://github.com/team/app/' not found")).toBe(
      "fatal: repository '<url> not found",
    );
  });
});

describe('pool', () => {
  it('keeps order and limits concurrency', async () => {
    let inFlight = 0;
    let max = 0;
    const out = await pool([1, 2, 3, 4, 5], 2, async (n) => {
      inFlight++;
      max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10]);
    expect(max).toBe(2);
  });
});
