CREATE TABLE "safety_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guest_session_id" uuid,
	"turn_id" uuid,
	"kind" text NOT NULL,
	"verdict" text NOT NULL,
	"details" jsonb,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "safety_flags" ADD CONSTRAINT "safety_flags_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safety_flags_guest_idx" ON "safety_flags" USING btree ("guest_session_id");--> statement-breakpoint
CREATE INDEX "safety_flags_created_idx" ON "safety_flags" USING btree ("created_at");