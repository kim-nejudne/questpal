ALTER TABLE "playthroughs" ADD COLUMN "rolling_summary" text;--> statement-breakpoint
ALTER TABLE "playthroughs" ADD COLUMN "summarized_turns" integer DEFAULT 0 NOT NULL;