ALTER TABLE "character_spells" ADD COLUMN IF NOT EXISTS "resisted_by" text;
--> statement-breakpoint
ALTER TABLE "campaign_library_spells" ADD COLUMN IF NOT EXISTS "resisted_by" text;
