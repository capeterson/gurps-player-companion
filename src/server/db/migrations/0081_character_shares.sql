-- Public share IDs are random bearer credentials, not synced entities.
CREATE TABLE IF NOT EXISTS character_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS character_shares_character_idx ON character_shares(character_id);
