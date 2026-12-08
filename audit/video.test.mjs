import { describe, expect, it } from 'vitest';
import { driveDownloadUrl, driveFile, ffmpegArgs, parseProbe } from './video.mjs';

describe('Drive links', () => {
  it('reads the file ID and resource key from the usual sharing links', () => {
    expect(driveFile('https://drive.google.com/file/d/1AbC-d_E/view?usp=sharing')).toEqual({ id: '1AbC-d_E', resourceKey: null });
    expect(driveFile('https://drive.google.com/file/d/1AbC/view?resourcekey=0-xyz')).toEqual({ id: '1AbC', resourceKey: '0-xyz' });
    expect(driveFile('https://drive.google.com/open?id=1AbC')).toEqual({ id: '1AbC', resourceKey: null });
    expect(driveFile('https://drive.google.com/drive/folders/1AbC')).toBeNull();
    expect(driveFile('https://youtu.be/x')).toBeNull();
    expect(driveFile('not a url')).toBeNull();
  });
  it('builds the direct download URL', () => {
    const u = new URL(driveDownloadUrl({ id: '1AbC', resourceKey: '0-xyz' }));
    expect(u.hostname).toBe('drive.usercontent.google.com');
    expect(Object.fromEntries(u.searchParams)).toEqual({ id: '1AbC', export: 'download', confirm: 't', resourcekey: '0-xyz' });
  });
});

describe('ffmpeg', () => {
  it('converts to faststart H.264 at most 720 high with even sides', () => {
    const a = ffmpegArgs('/work/in/source', '/work/out').video;
    expect(a).toEqual(expect.arrayContaining(['libx264', '+faststart', '/work/out/video.mp4', '0:a:0?']));
    expect(a[a.indexOf('-vf') + 1]).toBe("scale=-2:'trunc(min(720,ih)/2)*2',format=yuv420p");
  });
  it('reads length and size from ffmpeg output', () => {
    const err = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/work/out/video.mp4':\n  Duration: 00:04:59.53, start: 0.000000, bitrate: 1200 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 406x720 [SAR 1:1 DAR 203:360], 1000 kb/s, 30 fps\n  Stream #0:1[0x2](und): Audio: aac (LC)`;
    expect(parseProbe(err)).toEqual({ seconds: 300, width: 406, height: 720 });
    expect(parseProbe('garbage')).toEqual({ seconds: null, width: null, height: null });
  });
});
