-- F70 (§7.8): embeddings and full-text for the memory block; all additive.
ALTER TABLE "memory_facts" ADD COLUMN "embedding" vector(512);--> statement-breakpoint
ALTER TABLE "memory_facts" ADD COLUMN "tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', "text")) STORED;--> statement-breakpoint
ALTER TABLE "session_recaps" ADD COLUMN "embedding" vector(512);--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "memory" jsonb;--> statement-breakpoint
CREATE INDEX "memory_facts_embedding_idx" ON "memory_facts" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "memory_facts_tsv_idx" ON "memory_facts" USING gin ("tsv");