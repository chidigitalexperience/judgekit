// Judges' copy of each entry's icon, served from judge.chidigitalexperience.org
// through the Hosting rewrite /icons/{id} (no Google or GitHub domain in the
// judge page). The icon check saves the copy (intake.ts). Raster images only;
// icons are public in the teams' repositories, so no sign-in is needed.

import { REGION } from './options.js';
import { getStorage } from 'firebase-admin/storage';
import { onRequest } from 'firebase-functions/https';
import { iconPath } from './intake.js';
import { ICON_TYPES } from './urlChecks.js';

const SERVED = new Set<string>(Object.values(ICON_TYPES));

export const icon = onRequest({ region: REGION, maxInstances: 10, memory: '256MiB' }, async (req, res) => {
  const id = req.path.split('/').filter(Boolean).pop() ?? '';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).end();
    return;
  }
  if (!/^[\w-]{1,32}$/.test(id)) {
    res.status(404).end();
    return;
  }
  const file = getStorage().bucket().file(iconPath(id));
  const [exists] = await file.exists();
  const type = exists ? String((await file.getMetadata())[0].contentType ?? '') : '';
  if (!exists || !SERVED.has(type)) {
    res.set('Cache-Control', 'no-store').status(404).end();
    return;
  }
  const [body] = await file.download();
  res.set({
    'Content-Type': type,
    // The page asks for /icons/{id}?v={sha}, so a new icon gets a new URL.
    'Cache-Control': 'public, max-age=86400, s-maxage=86400',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  });
  res.status(200).send(req.method === 'HEAD' ? undefined : body);
});
