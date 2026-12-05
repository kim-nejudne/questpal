CREATE TABLE "kid_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"nickname" text NOT NULL,
	"age_group" text NOT NULL,
	"avatar_id" text NOT NULL,
	"strictness" text DEFAULT 'standard' NOT NULL,
	"mic_enabled" boolean DEFAULT false NOT NULL,
	"real_dice" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "parent_settings" (
	"family_id" uuid PRIMARY KEY NOT NULL,
	"pin_hash" text,
	"pin_fails" integer DEFAULT 0 NOT NULL,
	"pin_locked_until" timestamp with time zone,
	"session_limit_min" integer DEFAULT 45,
	"table_read_aloud" boolean DEFAULT true NOT NULL,
	"voice_notice_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "kid_profiles" ADD CONSTRAINT "kid_profiles_family_id_families_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."families"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parent_settings" ADD CONSTRAINT "parent_settings_family_id_families_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."families"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kid_profiles_family_idx" ON "kid_profiles" USING btree ("family_id");--> statement-breakpoint
ALTER TABLE "heroes" ADD CONSTRAINT "heroes_kid_profile_id_kid_profiles_id_fk" FOREIGN KEY ("kid_profile_id") REFERENCES "public"."kid_profiles"("id") ON DELETE cascade ON UPDATE no action;