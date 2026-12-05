ALTER TABLE "safety_flags" ADD COLUMN "playthrough_id" uuid;--> statement-breakpoint
ALTER TABLE "tables" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "safety_flags" ADD CONSTRAINT "safety_flags_playthrough_id_playthroughs_id_fk" FOREIGN KEY ("playthrough_id") REFERENCES "public"."playthroughs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safety_flags_playthrough_idx" ON "safety_flags" USING btree ("playthrough_id");