import { sql } from 'drizzle-orm';
import { canAdoptLibraryEntry } from '../../shared/domain/libraryIdentity.ts';
import { maneuverDisplay } from '../../shared/domain/maneuvers.ts';
import { libraryMetadata } from '../../shared/schemas/libraryMetadata.ts';
import { type ManeuverSelection, maneuverSelection } from '../../shared/schemas/maneuver.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  campaignLibraryManeuvers,
  campaignMemberships,
  campaigns,
  characters,
  entityHistory,
} from '../db/schema.ts';

type ProjectionDb = Pick<AuditTx, 'execute'>;

interface ProjectionRow {
  characterId: string;
  maneuver: string | null;
  maneuverSelection?: unknown;
  maneuverWithheld?: boolean | undefined;
}

function maneuverScope(selection: ManeuverSelection) {
  if (selection.kind === 'campaign') return selection;
  if (selection.kind === 'catalog') return selection.scope;
  return undefined;
}

/** Scope checks apply to live details, cursor rows, and either side of an audit diff. */
export async function projectManeuverRows<T extends ProjectionRow>(
  db: ProjectionDb,
  rows: readonly T[],
  userId?: string,
): Promise<readonly (T & { maneuverWithheld?: boolean | undefined })[]> {
  if (!rows.some((row) => row.maneuverSelection != null)) return rows;
  const selections = rows.map((row) =>
    row.maneuverSelection == null ? null : maneuverSelection.safeParse(row.maneuverSelection),
  );
  const visible = new Set<number>();
  if (userId) {
    const candidates = rows.flatMap((row, ordinal) => {
      const parsed = selections[ordinal];
      if (!parsed?.success) return [];
      const selection = parsed.data;
      const scope = maneuverScope(selection);
      return scope
        ? [
            {
              ordinal,
              character_id: row.characterId,
              campaign_id: scope.campaignId,
              assignment: scope.assignment,
              definition_id: selection.kind === 'campaign' ? selection.definitionId : null,
            },
          ]
        : [];
    });
    if (candidates.length) {
      // Membership, assignment and current definition visibility must be read
      // from one snapshot even when the caller uses a pooled read connection.
      // A deleted definition keeps its last visibility, not its guide text.
      const { rows: grants } = await db.execute<{
        ordinal: number;
        owner: boolean;
        needs_definition: boolean;
        definition: unknown;
      }>(sql`
        SELECT candidate.ordinal, campaign.owner_id = ${userId} AS owner,
          candidate.definition_id IS NOT NULL AS needs_definition,
          CASE WHEN live.id IS NOT NULL THEN
            jsonb_build_object('status', live.status, 'role', live.role, 'restricted', live.restricted)
          ELSE deleted.metadata END AS definition
        FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) AS candidate(
          ordinal integer, character_id uuid, campaign_id uuid, assignment integer, definition_id uuid
        )
        JOIN ${characters} parent ON parent.id = candidate.character_id
          AND parent.campaign_id = candidate.campaign_id
          AND parent.maneuver_assignment = candidate.assignment AND parent.deleted_at IS NULL
        JOIN ${campaigns} campaign ON campaign.id = candidate.campaign_id AND campaign.deleted_at IS NULL
        LEFT JOIN ${campaignLibraryManeuvers} live ON live.id = candidate.definition_id
          AND live.campaign_id = candidate.campaign_id
        LEFT JOIN LATERAL (
          SELECT jsonb_build_object(
            'status', event.old_row->'status',
            'role', event.old_row->'role',
            'restricted', event.old_row->'restricted'
          ) AS metadata
          FROM ${entityHistory} event
          WHERE live.id IS NULL AND event.entity_class = 'campaign_library_maneuver'
            AND event.op = 'delete' AND event.campaign_id = candidate.campaign_id
            AND event.entity_id = candidate.definition_id
          ORDER BY event.revision DESC
          LIMIT 1
        ) deleted ON TRUE
        WHERE campaign.owner_id = ${userId} OR EXISTS (
          SELECT 1 FROM ${campaignMemberships} membership
          WHERE membership.user_id = ${userId} AND membership.campaign_id = campaign.id
        )
      `);
      for (const grant of grants) {
        if (!grant.needs_definition) {
          visible.add(grant.ordinal);
        } else {
          const metadata = libraryMetadata.safeParse(grant.definition);
          if (
            metadata.success &&
            canAdoptLibraryEntry(metadata.data) &&
            (!metadata.data.restricted || grant.owner)
          )
            visible.add(grant.ordinal);
        }
      }
    }
  }
  return rows.map((row, index) => {
    const parsed = selections[index];
    if (!parsed) return row;
    if (!parsed.success || (maneuverScope(parsed.data) && !visible.has(index))) {
      return { ...row, maneuver: null, maneuverSelection: null, maneuverWithheld: true };
    }
    return {
      ...row,
      maneuver: maneuverDisplay(parsed.data),
      maneuverSelection: parsed.data,
      maneuverWithheld: false,
    };
  });
}
