import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'snapshot/**/*.test.mjs', 'audit/*.test.mjs', 'scripts/**/*.test.mjs'],
  },
});
