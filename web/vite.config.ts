import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In production Hosting rewrites /api/<fn> to the judge and team functions,
// so those pages only talk to their own domain. In dev, proxy to the emulator.
const PAGE_FUNCTIONS = ['openTask', 'startTask', 'returnTask', 'submitReview', 'openResult', 'saveDetails', 'uploadImage', 'markItem', 'requestWindow'];
const FILES = { '/team-files': 'teamFile', '/icons': 'icon' };

export default defineConfig({
  plugins: [react()],
  // The import preview reuses the snapshot runner's URL normaliser.
  server: {
    fs: { allow: ['..'] },
    proxy: {
      ...Object.fromEntries(PAGE_FUNCTIONS.map((f) => [`/api/${f}`, { target: 'http://127.0.0.1:5001', rewrite: () => `/demo-judgekit/europe-west2/${f}` }])),
      ...Object.fromEntries(Object.entries(FILES).map(([path, f]) => [path, { target: 'http://127.0.0.1:5001', rewrite: (p: string) => `/demo-judgekit/europe-west2/${f}${p}` }])),
    },
  },
  build: { sourcemap: true },
});
