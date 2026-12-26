ALTER TABLE character_traits
  ADD COLUMN IF NOT EXISTS disadvantage_limit_exempt boolean NOT NULL DEFAULT false;
