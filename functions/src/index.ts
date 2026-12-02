import './options.js';
import { initializeApp } from 'firebase-admin/app';

initializeApp();

export { snapshotList, ingestSnapshot } from './snapshot.js';
export { onSubmissionWritten, rerunChecks } from './intake.js';
