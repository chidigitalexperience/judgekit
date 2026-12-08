import type { DocumentData } from 'firebase/firestore';

/** Rules: the walkthrough video is at most 5 minutes. */
export const MAX_VIDEO_SECONDS = 5 * 60;

export const fmtLength = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Length of our copy of a Drive video, measured when it was converted, while
 * it is still a copy of the team's current link. The intake check cannot read
 * a Drive video's length (or anything from a folder link), so this is where
 * over-length Drive videos show up.
 */
export function copyLength(sub: DocumentData): { seconds: number; over: boolean; warning: string | null } | null {
  const c = sub.video_copy;
  if (!c?.sha || c.forUrl !== sub.video_url || !(Number(c.seconds) > 0)) return null;
  const seconds = Number(c.seconds);
  const over = seconds > MAX_VIDEO_SECONDS;
  return { seconds, over, warning: over ? `Video is ${fmtLength(seconds)}, over 5:00 (measured from our copy)` : null };
}
