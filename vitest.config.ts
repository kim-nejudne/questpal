import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Nest needs decorator metadata, which esbuild doesn't emit.
const nestSwc = () =>
  swc.vite({
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
    },
  });

export default defineConfig({
  test: {
    // Each API worker holds PGlite + Nest (~1.2 GB); the default (cores - 1) ran a 16 GB machine out of memory.
    maxWorkers: 4,
    projects: [
      {
        plugins: [nestSwc()],
        test: { name: 'api', root: 'apps/api', include: ['src/**/*.test.ts'] },
      },
      {
        // The eval runner drives the API's services in process.
        plugins: [nestSwc()],
        // Its runs boot Nest + PGlite in process: past the 5 s default on a loaded CI runner.
        test: { name: 'evals', root: 'evals', include: ['src/**/*.test.ts'], testTimeout: 60_000 },
      },
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/src/**/*.test.ts',
            'apps/web/src/**/*.test.{ts,tsx}',
            'scripts/**/*.test.ts',
          ],
        },
      },
    ],
  },
});
