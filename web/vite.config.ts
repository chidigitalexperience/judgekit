import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In production Hosting rewrites /api/<fn> to the judge functions, so the
// judge page only talks to its own domain. In dev, proxy to the emulator.
const JUDGE_FUNCTIONS = ['openTask', 'startTask', 'returnTask', 'submitReview'];

export default defineConfig({
  plugins: [react()],
  // The import preview reuses the snapshot runner's URL normaliser.
  server: {
    fs: { allow: ['..'] },
    proxy: Object.fromEntries(
      JUDGE_FUNCTIONS.map((f) => [`/api/${f}`, { target: 'http://127.0.0.1:5001', rewrite: () => `/demo-judgekit/europe-west2/${f}` }]),
    ),
  },
  build: { sourcemap: true },
});
