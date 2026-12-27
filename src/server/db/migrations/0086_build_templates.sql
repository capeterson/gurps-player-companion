CREATE TABLE IF NOT EXISTS campaign_library_build_templates (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  plan jsonb NOT NULL,
  printed_points integer,
  description text,
  source varchar(160),
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  key varchar(160) NOT NULL DEFAULT '',
  source_id uuid,
  source_locator varchar(240),
  status varchar(24) NOT NULL DEFAULT 'complete',
  role varchar(24) NOT NULL DEFAULT 'definition',
  preferred_edition boolean NOT NULL DEFAULT false,
  restricted boolean NOT NULL DEFAULT false,
  extraction jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT next_sync_revision()
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('campaign_library_build_templates') AND conname = 'campaign_library_build_templates_source_book_fk') THEN
    ALTER TABLE campaign_library_build_templates ADD CONSTRAINT campaign_library_build_templates_source_book_fk
      FOREIGN KEY (campaign_id, source_id) REFERENCES campaign_library_sources(campaign_id, id) ON DELETE NO ACTION;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS campaign_library_build_templates_key
  ON campaign_library_build_templates(campaign_id, lower(coalesce(nullif(key, ''), name)), coalesce(source_id::text, ''));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS campaign_library_build_templates_campaign_revision_idx
  ON campaign_library_build_templates(campaign_id, revision);
--> statement-breakpoint
DROP TRIGGER IF EXISTS bump_revision_trg ON campaign_library_build_templates;
--> statement-breakpoint
CREATE TRIGGER bump_revision_trg BEFORE UPDATE ON campaign_library_build_templates
  FOR EACH ROW EXECUTE FUNCTION bump_revision();
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_history_trg ON campaign_library_build_templates;
--> statement-breakpoint
CREATE TRIGGER record_history_trg AFTER INSERT OR UPDATE OR DELETE ON campaign_library_build_templates
  FOR EACH ROW EXECUTE FUNCTION record_campaign_history('campaign_library_build_template');
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_tombstone_trg ON campaign_library_build_templates;
--> statement-breakpoint
CREATE TRIGGER record_tombstone_trg AFTER DELETE ON campaign_library_build_templates
  FOR EACH ROW EXECUTE FUNCTION record_campaign_library_tombstone('campaign_library_build_template');
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_preview_campaign_trg ON campaign_library_build_templates;
--> statement-breakpoint
CREATE TRIGGER guard_preview_campaign_trg BEFORE INSERT OR UPDATE OR DELETE ON campaign_library_build_templates
  FOR EACH ROW EXECUTE FUNCTION guard_preview_campaign('campaign_id');
--> statement-breakpoint
-- Immutable evidence of one applied build. `id` is the command's applicationId,
-- the retry key and history batch. No foreign key to the template, campaign or
-- actor: a receipt outlives them and only goes with its character.
CREATE TABLE IF NOT EXISTS character_build_receipts (
  id uuid PRIMARY KEY,
  character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS character_build_receipts_character_idx ON character_build_receipts(character_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION refuse_build_receipt_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'build receipts are immutable' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS immutable_build_receipt_trg ON character_build_receipts;
--> statement-breakpoint
CREATE TRIGGER immutable_build_receipt_trg BEFORE UPDATE ON character_build_receipts
  FOR EACH ROW EXECUTE FUNCTION refuse_build_receipt_update();
--> statement-breakpoint
DROP TRIGGER IF EXISTS record_history_trg ON character_build_receipts;
--> statement-breakpoint
CREATE TRIGGER record_history_trg AFTER INSERT OR UPDATE OR DELETE ON character_build_receipts
  FOR EACH ROW EXECUTE FUNCTION record_character_child_history('character_build_application');
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_preview_campaign_trg ON character_build_receipts;
--> statement-breakpoint
CREATE TRIGGER guard_preview_campaign_trg BEFORE INSERT OR UPDATE OR DELETE ON character_build_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_preview_campaign('character_id');
