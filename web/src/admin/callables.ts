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
  { ran: number; passed: number; failed: number; errored: number }
>(functions, 'rerunChecks', { timeout: 540_000 });
