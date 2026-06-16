import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  plugins: [sveltekit()],
  define: {
    // App version surfaced in the UI (account dropdown → /releases).
    __APP_VERSION__: JSON.stringify(pkg.version)
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node'
  }
});
