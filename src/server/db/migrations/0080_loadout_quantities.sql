-- Loadout instructions may set a quantity of a stack; a switch splits the rest
-- into a remainder row that remembers its stack source. Partial loadouts can
-- be included in other loadouts (one level).
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS split_from_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_split_from_id_fkey'
  ) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_split_from_id_fkey
      FOREIGN KEY (split_from_id) REFERENCES inventory_items(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS inventory_items_split_from_idx
  ON inventory_items (split_from_id) WHERE split_from_id IS NOT NULL;

ALTER TABLE character_loadouts
  ADD COLUMN IF NOT EXISTS included_loadout_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
