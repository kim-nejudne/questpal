import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @questpal/api db:generate` writes a migration for a schema change (additive only).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
