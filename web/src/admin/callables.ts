// Admin-only callables. Kept out of firebase.ts so judge routes never load
// the Functions SDK.
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { app } from '../firebase';

const functions = getFunctions(app, 'europe-west2');
if (import.meta.env.VITE_USE_EMULATORS === 'true') connectFunctionsEmulator(functions, '127.0.0.1', 5001);

export type CheckName = 'app' | 'icon' | 'video';
export const CHECKS: { name: CheckName; label: string }[] = [
  { name: 'app', label: 'App loads' },
  { name: 'icon', label: 'Icon' },
  { name: 'video', label: 'Video' },
];

export const rerunChecks = httpsCallable<
  { ids?: string[]; checks?: CheckName[]; onlyErrored?: boolean },
  { ran: number; passed: number; warning: number; failed: number; errored: number }
>(functions, 'rerunChecks', { timeout: 540_000 });

export type AuditKind = 'scan' | 'live' | 'ai';
export const AUDIT_JOBS: { kind: AuditKind; label: string; queuedHint: string }[] = [
  { kind: 'scan', label: 'Scanners', queuedHint: 'Queued: run the scan workflow (scanners) in GitHub Actions.' },
  { kind: 'live', label: 'Live app', queuedHint: 'Queued: run the scan workflow (live-app) in GitHub Actions.' },
  { kind: 'ai', label: 'AI pass', queuedHint: 'Queued: picked up by the next npm run audit.' },
];
export const SCAN_WORKFLOW_URL = 'https://github.com/chidigitalexperience/judgekit/actions/workflows/scan.yml';

export const requestAudit = httpsCallable<{ ids?: string[]; kinds?: AuditKind[]; onlyErrored?: boolean }, { queued: number }>(functions, 'requestAudit');
export const auditArtifact = httpsCallable<{ path: string }, { contentType: string; base64: string }>(functions, 'auditArtifact');

export type Pair = { submissionId: string; judgeId: string };
export type PlanResult = {
  proposals: (Pair & { pinned?: boolean; warnings?: string[] })[];
  unfilled: { submissionId: string; missing: number; why: string; ruledOut?: { judgeId: string; why: string }[] }[];
  pinErrors: (Pair & { why: string })[];
  noMix: string[];
  load: Record<string, number>;
  eligible: number;
  ineligible: number;
};
export const planAssignment = httpsCallable<{ pins?: Pair[]; blocks?: Pair[] }, PlanResult>(functions, 'planAssignment');
export const confirmAssignment = httpsCallable<{ pairs: Pair[]; pinned?: Pair[] }, { created: number; refused: (Pair & { why: string })[] }>(functions, 'confirmAssignment');
export const cancelTask = httpsCallable<{ taskId: string; note?: string }, { ok: boolean }>(functions, 'cancelTask');
export const reopenReview = httpsCallable<{ taskId: string; note?: string }, { ok: boolean }>(functions, 'reopenReview');
