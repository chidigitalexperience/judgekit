import { describe, expect, it } from 'vitest';
import { playerFor } from './video';

const SHA = 'a'.repeat(64);
const DRIVE = 'https://drive.google.com/file/d/abc/view';

describe('playerFor', () => {
  it('plays our copy of a Drive video while it matches the current link', () => {
    expect(playerFor('DX-003', DRIVE, { sha: SHA, forUrl: DRIVE, width: 406, height: 720 })).toEqual({
      kind: 'file',
      src: `/videos/DX-003/${SHA}.mp4`,
      poster: `/videos/DX-003/${SHA}.jpg`,
      portrait: true,
    });
    expect(playerFor('DX-003', DRIVE, { sha: SHA, forUrl: 'https://drive.google.com/file/d/old/view' })).toEqual({ kind: 'link' });
    expect(playerFor('DX-003', DRIVE, null)).toEqual({ kind: 'link' });
  });
  it('embeds YouTube in its usual link shapes', () => {
    for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://youtu.be/dQw4w9WgXcQ?si=x', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ']) {
      expect(playerFor('DX-001', url, null)).toEqual({ kind: 'youtube', src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0' });
    }
  });
  it('embeds Vimeo, keeping the hash of an unlisted video', () => {
    expect(playerFor('DX-001', 'https://vimeo.com/123456789', null)).toEqual({ kind: 'vimeo', src: 'https://player.vimeo.com/video/123456789' });
    expect(playerFor('DX-001', 'https://vimeo.com/123456789/abcdef1234', null)).toEqual({ kind: 'vimeo', src: 'https://player.vimeo.com/video/123456789?h=abcdef1234' });
    expect(playerFor('DX-001', 'https://player.vimeo.com/video/123456789?h=abcdef1234', null)).toEqual({ kind: 'vimeo', src: 'https://player.vimeo.com/video/123456789?h=abcdef1234' });
  });
  it('keeps a link for anything else', () => {
    expect(playerFor('DX-001', 'https://www.loom.com/share/abc', null)).toEqual({ kind: 'link' });
    expect(playerFor('DX-001', 'javascript:alert(1)', null)).toEqual({ kind: 'link' });
    expect(playerFor('DX-001', '', null)).toEqual({ kind: 'link' });
  });
});
