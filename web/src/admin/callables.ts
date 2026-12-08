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

// Showcase: freeze, fix windows, approvals and take-downs (functions/src/showcase.ts).
export type DeployResult = { dispatched: boolean; error?: string; actionsUrl: string } | null;
type Listed = { ok: boolean; listed: boolean; deploy: DeployResult };
export const MONITOR_WORKFLOW_URL = 'https://github.com/chidigitalexperience/judgekit/actions/workflows/monitor.yml';
export const startFreeze = httpsCallable<{ endsAt?: string | null }, { ok: boolean; waiting: number }>(functions, 'startFreeze');
export const endFreeze = httpsCallable<Record<string, never>, { ok: boolean }>(functions, 'endFreeze');
export const openFixWindow = httpsCallable<{ id: string; hours: number; note: string }, { ok: boolean; until: string }>(functions, 'openFixWindow');
export const closeFixWindow = httpsCallable<{ id: string; note?: string }, { ok: boolean }>(functions, 'closeFixWindow');
export const approveVersion = httpsCallable<{ id: string; note: string }, Listed & { repinned: string | null }>(functions, 'approveVersion');
export const putBack = httpsCallable<{ id: string; note: string }, Listed>(functions, 'putBack');
export const setMonitorMode = httpsCallable<{ id: string; mode: 'full' | 'repo'; note: string }, { ok: boolean }>(functions, 'setMonitorMode');
export const pullApp = httpsCallable<{ id: string; note: string }, Listed>(functions, 'pullApp');
export const restoreApp = httpsCallable<{ id: string; note: string }, Listed>(functions, 'restoreApp');

// Team result pages (results.ts).
export const createResultLinks = httpsCallable<Record<string, never>, { created: number }>(functions, 'createResultLinks');
export const reviewChange = httpsCallable<{ id: string; field: string; approve: boolean; note?: string }, { ok: true; needsVersionApproval: boolean }>(functions, 'reviewChange');
export const answerWindow = httpsCallable<{ id: string; requestId: string; grant: boolean; hours?: number; note?: string }, { ok: true; until?: string }>(functions, 'answerWindow');
export const previewResult = httpsCallable<{ id: string }, Record<string, unknown>>(functions, 'previewResult');
export const recheckEntry = httpsCallable<{ id: string }, { ok: boolean; fromSha: string; at: string }>(functions, 'recheckEntry');
