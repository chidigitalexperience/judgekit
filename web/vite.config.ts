import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // The import preview reuses the snapshot runner's URL normaliser.
  server: { fs: { allow: ['..'] } },
  build: { sourcemap: true },
});
