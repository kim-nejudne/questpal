import { boolean, pgTable, text } from 'drizzle-orm/pg-core';

// Kill switches (spec §6): demo_enabled, family_enabled, generation_enabled. Seeded off by the first migration.
export const flags = pgTable('flags', {
  key: text('key').primaryKey(),
  value: boolean('value').notNull().default(false),
});
