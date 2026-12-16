-- Group gear: an optional campaign-level shared inventory.
--
-- `campaign_shared_items` is a campaign-family table (sync class
-- `campaign_shared_item`). `details` holds the preserved item data and nested
-- contents, validated by `sharedGearDetails` (src/shared/schemas/sharedGear.ts).
-- Idempotent throughout.

CREATE TABLE IF NOT EXISTS campaign_shared_items (
  id uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name varchar(160) NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  weight_lbs numeric NOT NULL DEFAULT 0,
  cost numeric NOT NULL DEFAULT 0,
  notes text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT next_sync_revision()
);

CREATE INDEX IF NOT EXISTS campaign_shared_items_campaign_idx ON campaign_shared_items(campaign_id);
CREATE INDEX IF NOT EXISTS campaign_shared_items_campaign_revision_idx
  ON campaign_shared_items(campaign_id, revision);

DROP TRIGGER IF EXISTS bump_revision_trg ON campaign_shared_items;
CREATE TRIGGER bump_revision_trg BEFORE UPDATE ON campaign_shared_items
  FOR EACH ROW EXECUTE FUNCTION bump_revision();

-- S6: campaign-scoped tombstone so deletes reach every member's devices.
DROP TRIGGER IF EXISTS record_tombstone_trg ON campaign_shared_items;
CREATE TRIGGER record_tombstone_trg AFTER DELETE ON campaign_shared_items
  FOR EACH ROW EXECUTE FUNCTION record_campaign_library_tombstone('campaign_shared_item');

-- H1: campaign-family history trigger.
DROP TRIGGER IF EXISTS record_history_trg ON campaign_shared_items;
CREATE TRIGGER record_history_trg AFTER INSERT OR UPDATE OR DELETE ON campaign_shared_items
  FOR EACH ROW EXECUTE FUNCTION record_campaign_history('campaign_shared_item');

-- The read-only guest preview campaign guards every campaign-family table.
DROP TRIGGER IF EXISTS guard_preview_campaign_trg ON campaign_shared_items;
CREATE TRIGGER guard_preview_campaign_trg BEFORE INSERT OR UPDATE OR DELETE ON campaign_shared_items
  FOR EACH ROW EXECUTE FUNCTION guard_preview_campaign('campaign_id');
