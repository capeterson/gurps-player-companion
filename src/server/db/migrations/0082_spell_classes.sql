ALTER TABLE "character_spells" ADD COLUMN IF NOT EXISTS "spell_classes" text[];
--> statement-breakpoint
ALTER TABLE "campaign_library_spells" ADD COLUMN IF NOT EXISTS "spell_classes" text[];
