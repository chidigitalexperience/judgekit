import { describe, expect, it } from 'vitest';
import { driveVideo, needsVideoCopy, onDrive, partFor, VIDEO_PART } from './video.js';

const DRIVE = 'https://drive.google.com/file/d/abcDEF123_-x/view?usp=sharing';

describe('partFor', () => {
  const size = 20 * 1024 * 1024;
  it('caps an open range at one part', () => {
    expect(partFor('bytes=0-', size)).toEqual({ start: 0, end: VIDEO_PART - 1 });
    expect(partFor('bytes=10000000-', size)).toEqual({ start: 10000000, end: 10000000 + VIDEO_PART - 1 });
  });
  it('serves a short range as asked, and the tail without running past the end', () => {
    expect(partFor('bytes=0-1', size)).toEqual({ start: 0, end: 1 });
    expect(partFor(`bytes=${size - 10}-`, size)).toEqual({ start: size - 10, end: size - 1 });
    expect(partFor('bytes=-100', size)).toEqual({ start: size - 100, end: size - 1 });
  });
  it('gives the first part when no range is sent', () => {
    expect(partFor(undefined, 100)).toEqual({ start: 0, end: 99 });
  });
  it('refuses ranges it cannot satisfy', () => {
    expect(partFor(`bytes=${size}-`, size)).toBeNull();
    expect(partFor('bytes=5-2', size)).toBeNull();
    expect(partFor('bytes=-', size)).toBeNull();
    expect(partFor('bytes=0-1,5-9', size)).toBeNull();
    expect(partFor('items=0-1', size)).toBeNull();
  });
});

describe('needsVideoCopy', () => {
  it('only Drive videos', () => {
    expect(driveVideo(DRIVE)).toBe('abcDEF123_-x');
    expect(driveVideo('https://drive.google.com/open?id=xyz')).toBe('xyz');
    expect(needsVideoCopy({ video_url: 'https://youtu.be/x' }, 'all')).toBe(false);
    // Folders are not copied by the workflow, but a chair can copy one by ID.
    expect(needsVideoCopy({ video_url: 'https://drive.google.com/drive/folders/abc' }, 'all')).toBe(false);
    expect(onDrive('https://drive.google.com/drive/folders/abc')).toBe(true);
    expect(onDrive('https://youtu.be/x')).toBe(false);
  });
  it('copies when missing, made for another URL, or errored', () => {
    expect(needsVideoCopy({ video_url: DRIVE }, 'pending')).toBe(true);
    expect(needsVideoCopy({ video_url: DRIVE, video_copy: { sha: 'a', forUrl: DRIVE } }, 'pending')).toBe(false);
    expect(needsVideoCopy({ video_url: DRIVE, video_copy: { sha: 'a', forUrl: 'https://drive.google.com/file/d/old/view' } }, 'pending')).toBe(true);
    expect(needsVideoCopy({ video_url: DRIVE, video_copy: { sha: 'a', forUrl: DRIVE }, video_job: { status: 'errored' } }, 'pending')).toBe(true);
    expect(needsVideoCopy({ video_url: DRIVE, video_copy: { sha: 'a', forUrl: DRIVE } }, 'all')).toBe(true);
  });
});
