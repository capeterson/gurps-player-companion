import { isDeepStrictEqual } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  ManeuverDeclarationError,
  maneuverDisplay,
  resolveManeuverIntent,
} from '../../shared/domain/maneuvers.ts';
import type { CombatStateUpdate } from '../../shared/schemas/combat.ts';
import {
  type LibraryManeuverOut,
  type ManeuverIntent,
  type ManeuverSelection,
  maneuverSelection,
} from '../../shared/schemas/maneuver.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  type DbCombatState,
  campaignLibraryManeuvers,
  combatStates,
  entityHistory,
} from '../db/schema.ts';
import { maneuverEntity } from '../routes/campaignLibraryEntities.ts';
import { loadCharacterDetail } from './characterSummary.ts';
import { lockLibraryReferenceScope } from './libraryReferences.ts';
import { projectManeuverRows } from './maneuverProjection.ts';

export class CombatManeuverRejection extends HTTPException {
  constructor(
    error: ManeuverDeclarationError,
    readonly maneuverFailure: NonNullable<ManeuverDeclarationError['reason']>,
    readonly latestEntity?: (DbCombatState & { maneuverWithheld?: boolean | undefined }) | null,
  ) {
    super(error.status, { message: error.message, cause: error });
  }
}

function isReplay(intent: ManeuverIntent, current: ManeuverSelection | null) {
  if (!current) return false;
  if (intent.kind === 'trigger_wait') {
    return (
      current.kind === 'catalog' &&
      current.declarationId === intent.previousId &&
      current.wait?.triggerId === intent.declarationId
    );
  }
  if (current.declarationId !== intent.declarationId) return false;
  const same = (() => {
    switch (intent.kind) {
      case 'clear':
        return current.kind === 'clear';
      case 'custom':
        return current.kind === 'custom' && current.label === intent.label;
      case 'catalog':
        return (
          current.kind === 'catalog' &&
          current.key === intent.key &&
          current.variant === intent.variant &&
          current.scope?.campaignId === intent.scope?.campaignId &&
          current.source === intent.scope?.source &&
          current.wait?.trigger === intent.wait?.trigger &&
          current.wait?.response === intent.wait?.response &&
          current.wait?.variant === intent.wait?.variant
        );
      case 'campaign':
        return (
          current.kind === 'campaign' &&
          current.campaignId === intent.campaignId &&
          current.definitionId === intent.definitionId &&
          current.definitionRevision === intent.definitionRevision &&
          current.variant === intent.variant
        );
    }
  })();
  if (!same) {
    throw new HTTPException(409, {
      message: 'This maneuver declaration identity is already in use.',
    });
  }
  return true;
}

/** A declaration and its text projection are one write. Pool/status edits never touch either. */
export async function writeCombatState(
  tx: AuditTx,
  userId: string,
  characterId: string,
  body: CombatStateUpdate,
) {
  // All combat writers use the same parent lock, including the first edit and
  // legacy clients. It also serializes against transfer and campaign policy changes.
  const { parent, campaign, membership } = await lockLibraryReferenceScope(tx, characterId, userId);
  if (parent.deletedAt) throw new HTTPException(404, { message: 'character not found' });
  const [stored] = await tx
    .select()
    .from(combatStates)
    .where(eq(combatStates.characterId, characterId));
  const { maneuverSelection: intent, maneuver, ...fields } = body;
  const patch: Partial<typeof combatStates.$inferInsert> = { ...fields, updatedAt: new Date() };
  if (intent) {
    if (intent.assignment !== parent.maneuverAssignment) {
      throw new HTTPException(409, {
        message: 'The character’s campaign assignment changed. Choose a maneuver again.',
      });
    }
    const projected = stored?.maneuverSelection
      ? (await projectManeuverRows(tx, [stored], userId))[0]
      : stored;
    const current = projected?.maneuverSelection ?? null;
    if (stored && isReplay(intent, current)) {
      // An acknowledged declaration cannot distinguish new mixed edits from
      // stale fields on a retry. Only acknowledge values already on the row.
      const keys = Object.keys(fields) as (keyof typeof fields)[];
      if (
        keys.some(
          (key) => fields[key] !== undefined && !isDeepStrictEqual(stored[key], fields[key]),
        )
      ) {
        throw new HTTPException(409, {
          message: 'This maneuver is already saved. Send other combat changes separately.',
        });
      }
      return stored;
    }
    let definition: LibraryManeuverOut | undefined;
    const canReadCampaign = Boolean(
      campaign && !campaign.deletedAt && (campaign.ownerId === userId || membership),
    );
    if (intent.kind === 'campaign' && canReadCampaign && parent.campaignId === intent.campaignId) {
      const [row] = await tx
        .select()
        .from(campaignLibraryManeuvers)
        .where(
          and(
            eq(campaignLibraryManeuvers.id, intent.definitionId),
            eq(campaignLibraryManeuvers.campaignId, intent.campaignId),
          ),
        )
        .for('share');
      if (row && (!row.restricted || campaign?.ownerId === userId)) {
        definition = maneuverEntity.toOut(row);
      }
    }
    try {
      const selection = resolveManeuverIntent(intent, {
        current,
        campaignId: canReadCampaign ? parent.campaignId : null,
        assignment: parent.maneuverAssignment,
        ...(canReadCampaign && campaign?.houseRules.combatOptions
          ? { options: campaign.houseRules.combatOptions }
          : {}),
        ...(definition ? { definition } : {}),
      });
      patch.maneuverSelection = maneuverSelection.parse(selection);
      patch.maneuver = maneuverDisplay(selection);
    } catch (error) {
      if (error instanceof ManeuverDeclarationError) {
        if (error.reason) {
          throw new CombatManeuverRejection(
            error,
            error.reason,
            error.reason === 'definition_unavailable' ? (projected ?? null) : undefined,
          );
        }
        throw new HTTPException(error.status, { message: error.message });
      }
      throw error;
    }
    if (stored) {
      // The audit is an acceptance witness after a superseding edit. In
      // particular a legacy write clears typed metadata; that null predecessor
      // can't resurrect the original declaration on a lost acknowledgement.
      const [superseded] = await tx
        .select({ id: entityHistory.id })
        .from(entityHistory)
        .where(
          and(
            eq(entityHistory.characterId, characterId),
            sql`${entityHistory.entityClass} = 'character_combat'`,
            sql`(${entityHistory.newRow}->'maneuver_selection'->>'declarationId' = ${intent.declarationId}
              OR ${entityHistory.newRow}->'maneuver_selection'->'wait'->>'triggerId' = ${intent.declarationId})`,
          ),
        )
        .limit(1);
      if (superseded) {
        throw new HTTPException(409, { message: 'A newer maneuver has already been saved.' });
      }
    }
  } else if (maneuver !== undefined) {
    patch.maneuver = maneuver || null;
    patch.maneuverSelection = null;
  }
  if (stored) {
    const [row] = await tx
      .update(combatStates)
      .set(patch)
      .where(eq(combatStates.characterId, characterId))
      .returning();
    if (!row) throw new HTTPException(500, { message: 'combat update failed' });
    return row;
  }
  const { derived } = await loadCharacterDetail(characterId, tx);
  const [row] = await tx
    .insert(combatStates)
    .values({
      characterId,
      currentHp: derived.hp,
      currentFp: derived.fp,
      ...patch,
    })
    .returning();
  if (!row) throw new HTTPException(500, { message: 'combat insert failed' });
  return row;
}
