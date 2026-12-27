ALTER TABLE characters ADD COLUMN maneuver_assignment integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE combat_states ADD COLUMN maneuver_selection jsonb;
--> statement-breakpoint
CREATE TABLE campaign_library_maneuvers (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  description text,
  source varchar(160),
  eligibility text,
  mechanics jsonb,
  procedures jsonb,
  variants jsonb,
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
  revision bigint NOT NULL DEFAULT next_sync_revision(),
  CONSTRAINT campaign_library_maneuvers_source_book_fk FOREIGN KEY (campaign_id, source_id)
    REFERENCES campaign_library_sources(campaign_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX campaign_library_maneuvers_key ON campaign_library_maneuvers
  (campaign_id, lower(coalesce(nullif(key, ''), name)), coalesce(source_id::text, ''));
--> statement-breakpoint
CREATE INDEX campaign_library_maneuvers_campaign_revision_idx
  ON campaign_library_maneuvers(campaign_id, revision);
--> statement-breakpoint
CREATE TRIGGER bump_revision_trg BEFORE UPDATE ON campaign_library_maneuvers
  FOR EACH ROW EXECUTE FUNCTION bump_revision();
--> statement-breakpoint
CREATE TRIGGER record_history_trg AFTER INSERT OR UPDATE OR DELETE ON campaign_library_maneuvers
  FOR EACH ROW EXECUTE FUNCTION record_campaign_history('campaign_library_maneuver');
--> statement-breakpoint
CREATE TRIGGER record_tombstone_trg AFTER DELETE ON campaign_library_maneuvers
  FOR EACH ROW EXECUTE FUNCTION record_campaign_library_tombstone('campaign_library_maneuver');
--> statement-breakpoint
CREATE INDEX entity_history_deleted_maneuver_idx ON entity_history (campaign_id, entity_id, revision)
  WHERE entity_class = 'campaign_library_maneuver' AND op = 'delete';
--> statement-breakpoint
CREATE INDEX entity_history_maneuver_declaration_idx ON entity_history
  (character_id, (new_row->'maneuver_selection'->>'declarationId'))
  WHERE entity_class = 'character_combat';
--> statement-breakpoint
CREATE INDEX entity_history_maneuver_trigger_idx ON entity_history
  (character_id, (new_row->'maneuver_selection'->'wait'->>'triggerId'))
  WHERE entity_class = 'character_combat';
--> statement-breakpoint
CREATE TRIGGER guard_preview_campaign_trg BEFORE INSERT OR UPDATE OR DELETE ON campaign_library_maneuvers
  FOR EACH ROW EXECUTE FUNCTION guard_preview_campaign('campaign_id');
--> statement-breakpoint
-- A campaign id can repeat after leaving and rejoining. Only the current
-- assignment generation may declare a campaign-scoped maneuver. Clearing in
-- BEFORE UPDATE keeps combat history under the departing campaign, including
-- an FK SET NULL on campaign purge. Untyped legacy text has no stored scope.
CREATE FUNCTION change_maneuver_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.maneuver_assignment := OLD.maneuver_assignment + 1;
  UPDATE combat_states
    SET maneuver = NULL, maneuver_selection = NULL, updated_at = clock_timestamp()
    WHERE character_id = OLD.id AND maneuver_selection IS NOT NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER maneuver_assignment_trg BEFORE UPDATE OF campaign_id ON characters
  FOR EACH ROW WHEN (OLD.campaign_id IS DISTINCT FROM NEW.campaign_id)
  EXECUTE FUNCTION change_maneuver_assignment();
--> statement-breakpoint
-- Visibility changes must revisit accepted copies even for incremental combat
-- cursors. Keep the saved declaration intact so reads can reproject it for the
-- viewer's new permission. This partial index also supports owner transfers.
CREATE INDEX combat_states_maneuver_definition_idx ON combat_states
  ((maneuver_selection->>'campaignId'), (maneuver_selection->>'definitionId'))
  WHERE maneuver_selection->>'kind' = 'campaign';
--> statement-breakpoint
CREATE FUNCTION invalidate_combat_maneuver_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'campaigns' THEN
    UPDATE combat_states AS combat SET revision = combat.revision
      WHERE combat.maneuver_selection->>'kind' = 'campaign'
        AND combat.maneuver_selection->>'campaignId' = OLD.id::text;
  ELSE
    UPDATE combat_states AS combat SET revision = combat.revision
      WHERE combat.maneuver_selection->>'kind' = 'campaign'
        AND combat.maneuver_selection->>'campaignId' = OLD.campaign_id::text
        AND combat.maneuver_selection->>'definitionId' = OLD.id::text;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER invalidate_maneuver_visibility_trg AFTER UPDATE ON campaign_library_maneuvers
  FOR EACH ROW WHEN (OLD.restricted IS DISTINCT FROM NEW.restricted
    OR OLD.status IS DISTINCT FROM NEW.status OR OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION invalidate_combat_maneuver_visibility();
--> statement-breakpoint
CREATE TRIGGER invalidate_maneuver_delete_trg AFTER DELETE ON campaign_library_maneuvers
  FOR EACH ROW EXECUTE FUNCTION invalidate_combat_maneuver_visibility();
--> statement-breakpoint
CREATE TRIGGER invalidate_maneuver_owner_trg AFTER UPDATE ON campaigns
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION invalidate_combat_maneuver_visibility();
