-- Existing UUID lists remain complete equipment sets. Partial sets affect only
-- explicitly assigned gear; both modes keep instructions in item_ids.
ALTER TABLE character_loadouts
  ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'complete'
  CHECK (mode IN ('complete', 'partial'));
