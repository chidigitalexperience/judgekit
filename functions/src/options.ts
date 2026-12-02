import { setGlobalOptions } from 'firebase-functions/options';

// Non-negotiable: everything runs in London. Every function module imports
// this file first: ES module imports are evaluated before the importing
// module's body, so calling setGlobalOptions in index.ts alone is too late.
export const REGION = 'europe-west2';
setGlobalOptions({ region: REGION, maxInstances: 10 });
