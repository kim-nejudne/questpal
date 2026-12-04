CREATE TABLE "daily_rollups" (
	"day" date NOT NULL,
	"category" text NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"tokens" bigint DEFAULT 0 NOT NULL,
	"cost_usd" numeric(14, 8) DEFAULT 0 NOT NULL,
	"demo_sessions" integer DEFAULT 0 NOT NULL,
	"completions" integer DEFAULT 0 NOT NULL,
	"flags" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "daily_rollups_day_category_pk" PRIMARY KEY("day","category")
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_id" uuid,
	"generation_run_id" uuid,
	"eval_run_id" uuid,
	"category" text NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"prompt_hash" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(14, 8) DEFAULT 0 NOT NULL,
	"ttft_ms" integer,
	"total_ms" integer,
	"stop_reason" text,
	"tool_calls" jsonb,
	"rejections" jsonb,
	"guardrail_verdicts" jsonb,
	"retrieved_fact_ids" uuid[],
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_categories" (
	"category" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_ledger" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"reservation_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"category" text NOT NULL,
	"amount_usd" numeric(14, 8) NOT NULL,
	"status" text NOT NULL,
	"llm_call_id" uuid,
	"model" text NOT NULL,
	"purpose" text NOT NULL,
	"session_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "spend_ledger_reservation_id_unique" UNIQUE("reservation_id")
);
--> statement-breakpoint
CREATE INDEX "llm_calls_turn_idx" ON "llm_calls" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "llm_calls_category_created_idx" ON "llm_calls" USING btree ("category","created_at");--> statement-breakpoint
CREATE INDEX "spend_ledger_category_created_idx" ON "spend_ledger" USING btree ("category","created_at");--> statement-breakpoint
CREATE INDEX "spend_ledger_status_created_idx" ON "spend_ledger" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "spend_ledger_session_idx" ON "spend_ledger" USING btree ("session_id");--> statement-breakpoint
-- The rows SpendService locks while it checks a category's caps.
INSERT INTO "spend_categories" ("category") VALUES ('demo'), ('family'), ('testing'), ('reserve') ON CONFLICT DO NOTHING;
