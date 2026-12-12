import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'happy-dom',
    globals: false,
    // Verified helper/source tests that do not render React or open IndexedDB
    // opt into Node with a `// @vitest-environment node` first line; every
    // other test keeps DOM setup by default.
    // `src/sw` is browser code too (the SW registration/update
    // lifecycle the page drives); it needs the same DOM environment.
    include: ['src/{client,sw}/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/shared/**/*.ts', 'src/client/**/*.{ts,tsx}', 'src/sw/**/*.ts'],
    },
  },
});
