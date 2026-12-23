ALTER TABLE "campaigns"
  ADD COLUMN IF NOT EXISTS "enforce_legality_class" boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE "inventory_items"
  ADD COLUMN IF NOT EXISTS "tech_level" jsonb,
  ADD COLUMN IF NOT EXISTS "superscience" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "legality_class" smallint
    CONSTRAINT "inventory_items_legality_class_check" CHECK ("legality_class" BETWEEN 0 AND 4);
--> statement-breakpoint
ALTER TABLE "campaign_library_items"
  ADD COLUMN IF NOT EXISTS "tech_level" jsonb,
  ADD COLUMN IF NOT EXISTS "superscience" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "legality_class" smallint
    CONSTRAINT "campaign_library_items_legality_class_check" CHECK ("legality_class" BETWEEN 0 AND 4);
--> statement-breakpoint
ALTER TABLE "campaign_shared_items"
  ADD COLUMN IF NOT EXISTS "tech_level" jsonb,
  ADD COLUMN IF NOT EXISTS "superscience" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "legality_class" smallint
    CONSTRAINT "campaign_shared_items_legality_class_check" CHECK ("legality_class" BETWEEN 0 AND 4);
