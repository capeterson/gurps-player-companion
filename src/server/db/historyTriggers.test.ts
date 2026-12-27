/**
 * Guard 1 — trigger coverage enforcement.
 *
 * Every table in SYNCABLE_TABLES must have a `record_history_trg` AFTER
 * INSERT OR UPDATE OR DELETE trigger so new entity classes can never slip
 * through without history capture.
 *
 * Requires a live Postgres. Skipped when DATABASE_URL is not set (local
 * unit test runs without a DB). CI always provides DATABASE_URL.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Pool } from 'pg';
import { SYNCABLE_TABLES } from '../../shared/schemas/history.ts';

const DB_URL = process.env.DATABASE_URL;

let pool: Pool | null = null;

beforeAll(() => {
  if (!DB_URL) return;
  pool = new Pool({ connectionString: DB_URL });
});

afterAll(async () => {
  if (pool) await pool.end();
});

describe('entity_history trigger coverage', () => {
  it('every SYNCABLE_TABLES entry has record_history_trg', async () => {
    if (!pool) {
      console.log('Skipping historyTriggers test: DATABASE_URL not set');
      return;
    }

    const client = await pool.connect();
    try {
      const res = await client.query<{ table_name: string; trigger_name: string }>(`
        SELECT event_object_table AS table_name, trigger_name
        FROM information_schema.triggers
        WHERE trigger_name = 'record_history_trg'
          AND trigger_schema = 'public'
      `);
      const triggeredTables = new Set(res.rows.map((r) => r.table_name));

      for (const [entityClass, { table }] of Object.entries(SYNCABLE_TABLES)) {
        expect(
          triggeredTables.has(table),
          `Table "${table}" (entity class "${entityClass}") is missing the record_history_trg trigger. Add an AFTER INSERT OR UPDATE OR DELETE trigger "record_history_trg" on "${table}" (see migration 0013_entity_history.sql for the pattern).`,
        ).toBe(true);
      }
    } finally {
      client.release();
    }
  });

  it('clears and audits typed maneuvers when a deleted campaign detaches its characters', async () => {
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const actor = crypto.randomUUID();
      const campaign = crypto.randomUUID();
      const typed = crypto.randomUUID();
      const legacy = crypto.randomUUID();
      const snapshot = { kind: 'custom', declarationId: crypto.randomUUID(), label: 'Lamp Watch' };
      await client.query(
        `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'Fixture')`,
        [actor, `${actor}@example.com`],
      );
      await client.query(`INSERT INTO campaigns (id, owner_id, name) VALUES ($1, $2, 'Fixture')`, [
        campaign,
        actor,
      ]);
      await client.query(
        `INSERT INTO characters (id, owner_id, campaign_id, name)
         VALUES ($1, $3, $4, 'Typed'), ($2, $3, $4, 'Legacy')`,
        [typed, legacy, actor, campaign],
      );
      await client.query(
        `INSERT INTO combat_states (character_id, maneuver, maneuver_selection, current_hp)
         VALUES ($1, 'Lamp Watch', $3, 5), ($2, 'Lamp Watch', NULL, 5)`,
        [typed, legacy, snapshot],
      );
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await client.query('DELETE FROM campaigns WHERE id = $1', [campaign]);
      const { rows } = await client.query(
        `SELECT c.id, c.campaign_id, c.maneuver_assignment, s.maneuver, s.maneuver_selection, s.current_hp
         FROM characters c JOIN combat_states s ON s.character_id = c.id
         WHERE c.id IN ($1, $2)`,
        [typed, legacy],
      );
      expect(rows.find(({ id }) => id === typed)).toMatchObject({
        campaign_id: null,
        maneuver_assignment: 1,
        maneuver: null,
        maneuver_selection: null,
        current_hp: 5,
      });
      expect(rows.find(({ id }) => id === legacy)).toMatchObject({
        campaign_id: null,
        maneuver_assignment: 1,
        maneuver: 'Lamp Watch',
        maneuver_selection: null,
        current_hp: 5,
      });

      const audit = await client.query(
        `SELECT actor_user_id, campaign_id, old_row, new_row FROM entity_history
         WHERE character_id = $1 AND entity_class = 'character_combat' AND op = 'update'`,
        [typed],
      );
      expect(audit.rows).toEqual([
        expect.objectContaining({
          actor_user_id: actor,
          campaign_id: campaign,
          old_row: expect.objectContaining({ maneuver_selection: snapshot }),
          new_row: expect.objectContaining({ maneuver: null, maneuver_selection: null }),
        }),
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('SYNCABLE_TABLES covers every EntityClass in the enum', async () => {
    // This is a pure schema test — no DB needed.
    const { entityClass } = await import('../../shared/schemas/sync.ts');
    const enumValues = entityClass.options as string[];
    for (const cls of enumValues) {
      expect(
        cls in SYNCABLE_TABLES,
        `EntityClass "${cls}" is not in SYNCABLE_TABLES. Add it to src/shared/schemas/history.ts when adding a new entity class.`,
      ).toBe(true);
    }
  });
});
