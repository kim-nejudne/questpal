CREATE TABLE "eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"suite" text NOT NULL,
	"model" text NOT NULL,
	"prompt_hash" text NOT NULL,
	"scores" jsonb NOT NULL,
	"cost_usd" numeric(14, 8) NOT NULL,
	"git_sha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "eval_runs_suite_model_idx" ON "eval_runs" USING btree ("suite","model","created_at");