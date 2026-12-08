import { describe, expect, it } from 'vitest';
import { copyLength } from './videoCopy';

const URL = 'https://drive.google.com/drive/folders/x';

describe('copyLength', () => {
  it('flags a current copy over 5:00', () => {
    expect(copyLength({ video_url: URL, video_copy: { sha: 'a', forUrl: URL, seconds: 479 } })).toEqual({ seconds: 479, over: true, warning: 'Video is 7:59, over 5:00 (measured from our copy)' });
  });
  it('passes 5:00 exactly', () => {
    expect(copyLength({ video_url: URL, video_copy: { sha: 'a', forUrl: URL, seconds: 300 } })?.over).toBe(false);
  });
  it('ignores a copy of an older link, or no length', () => {
    expect(copyLength({ video_url: URL, video_copy: { sha: 'a', forUrl: 'https://drive.google.com/old', seconds: 479 } })).toBeNull();
    expect(copyLength({ video_url: URL, video_copy: { sha: 'a', forUrl: URL, seconds: null } })).toBeNull();
    expect(copyLength({ video_url: URL })).toBeNull();
  });
});
