import js from '@eslint/js';
import nextVitals from 'eslint-config-next/core-web-vitals';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const web = 'apps/web/**/*.{ts,tsx}';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/next-env.d.ts',
      'coverage/**',
      '.playtest/**',
      'test-results/**',
      'playwright-report/**',
      '.claude/**',
      'docs/**',
      'deploy/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  ...nextVitals.map((config) => ({ ...config, files: [web] })),
  {
    files: [web],
    languageOptions: { globals: globals.browser },
    settings: { next: { rootDir: 'apps/web' } },
    rules: {
      // Model text renders as text nodes only (CLAUDE.md "Only checked text reaches kids").
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'Render text as children; never inject HTML.',
        },
      ],
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
    },
  },
  {
    // The rules engine is pure: no I/O, no clock, RNG passed in (CLAUDE.md "Never break").
    files: ['packages/rules/src/**/*.ts'],
    ignores: ['packages/rules/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'node:*',
            'fs',
            'fs/*',
            'crypto',
            'http',
            'https',
            'net',
            'child_process',
            '@questpal/api',
            '**/apps/**',
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['Date', 'fetch', 'process', 'performance', 'setTimeout', 'setInterval', 'crypto'].map(
          (name) => ({
            name,
            message: 'packages/rules is pure: take time, randomness and I/O as arguments.',
          }),
        ),
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'packages/rules takes its RNG as an argument.',
        },
      ],
    },
  },
  prettier,
);
