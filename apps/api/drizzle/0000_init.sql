-- pgvector for recap and memory-fact embeddings (spec §6). Neon and PGlite (with its vector extension) both have it.
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "flags" (
	"key" text PRIMARY KEY NOT NULL,
	"value" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
-- Every kill switch starts off; Kim turns each on in /admin once its feature is ready.
INSERT INTO "flags" ("key", "value") VALUES ('demo_enabled', false), ('family_enabled', false), ('generation_enabled', false) ON CONFLICT DO NOTHING;
