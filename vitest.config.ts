import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each API worker holds PGlite + Nest (~1.2 GB); the default (cores - 1) ran a 16 GB machine out of memory.
    maxWorkers: 4,
    projects: [
      {
        // Nest needs decorator metadata, which esbuild doesn't emit.
        plugins: [
          swc.vite({
            jsc: {
              parser: { syntax: 'typescript', decorators: true },
              transform: { legacyDecorator: true, decoratorMetadata: true },
            },
          }),
        ],
        test: { name: 'api', root: 'apps/api', include: ['src/**/*.test.ts'] },
      },
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/src/**/*.test.ts',
            'evals/**/*.test.ts',
            'apps/web/src/**/*.test.{ts,tsx}',
            'scripts/**/*.test.ts',
          ],
        },
      },
    ],
  },
});
