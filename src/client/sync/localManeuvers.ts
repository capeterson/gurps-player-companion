import type { CombatOptionSource } from '../../shared/domain/combatOptions.ts';
import { maneuverDisplay } from '../../shared/domain/maneuvers.ts';
import {
  type LibraryManeuverOut,
  type ManeuverIntent,
  type ManeuverSelection,
  libraryManeuverOut,
  maneuverSelection,
} from '../../shared/schemas/maneuver.ts';
import {
  type LocalCampaign,
  type LocalCharacter,
  type LocalCharacterCombat,
  type OutboxEntry,
  coalesceKey,
  getLocalDb,
} from '../db/dexie.ts';
import { unsettledPatch } from './patchKeys.ts';

export const MANEUVER_FIELD = 'maneuverSelection';
export const MANEUVER_SCOPE_CHANGED =
  'This character’s campaign assignment changed. Choose a maneuver again.';
export const MANEUVER_DEFINITION_CHANGED =
  'That campaign maneuver is no longer available as selected. Choose a maneuver again.';
export const MANEUVER_ACCESS_LOST = 'You no longer have permission to change this maneuver.';
export const MANEUVER_PREDECESSOR_CHANGED =
  'The Wait you intended to trigger is no longer current.';

export type ManeuverProjection = {
  maneuver: string | null;
  maneuverSelection: ManeuverSelection | null;
  maneuverWithheld: boolean;
};

export type ManeuverScope = { campaignId: string | null; assignment: number };

// A rendered definition is an equality witness only. Mechanics always come from Dexie.
export type ManeuverProposal =
  | { kind: 'clear' }
  | { kind: 'trigger_wait'; defended: boolean; expectedId: string }
  | { kind: 'custom'; label: string }
  | (Pick<Extract<ManeuverIntent, { kind: 'catalog' }>, 'kind' | 'key' | 'variant' | 'wait'> & {
      source?: CombatOptionSource | undefined;
    })
  | { kind: 'campaign'; definition: LibraryManeuverOut; variant?: string | undefined };

type DefinitionDependency = {
  remaining: string[];
  expected: Record<string, unknown>;
};

export interface LocalManeuverOperation {
  scope: ManeuverScope;
  projection: ManeuverProjection;
  definition?: DefinitionDependency | undefined;
  observed?: { projection: ManeuverProjection; revision: number } | undefined;
  awaitingBaseline?: true | undefined;
  failure?: string | undefined;
}

export class LocalManeuverError extends Error {}

export const emptyManeuver: ManeuverProjection = {
  maneuver: null,
  maneuverSelection: null,
  maneuverWithheld: false,
};
export const withheldManeuver: ManeuverProjection = { ...emptyManeuver, maneuverWithheld: true };

export function maneuverProjection(
  row: { maneuver?: unknown; maneuverSelection?: unknown; maneuverWithheld?: unknown } | undefined,
): ManeuverProjection {
  if (row?.maneuverWithheld === true) return withheldManeuver;
  if (row?.maneuverSelection == null)
    return {
      ...emptyManeuver,
      maneuver: typeof row?.maneuver === 'string' ? row.maneuver : null,
    };
  const selection = maneuverSelection.safeParse(row.maneuverSelection);
  return selection.success
    ? {
        ...emptyManeuver,
        maneuver: maneuverDisplay(selection.data),
        maneuverSelection: selection.data,
      }
    : withheldManeuver;
}

export function maneuverScope(
  character: Pick<LocalCharacter, 'campaignId' | 'maneuverAssignment'>,
): ManeuverScope {
  return {
    campaignId: character.campaignId?.toLowerCase() ?? null,
    assignment: character.maneuverAssignment ?? 0,
  };
}

export function sameManeuverScope(a: ManeuverScope, b: ManeuverScope): boolean {
  return a.campaignId === b.campaignId && a.assignment === b.assignment;
}

export function selectionScope(
  selection: ManeuverSelection | null | undefined,
): ManeuverScope | undefined {
  return selection?.kind === 'campaign'
    ? selection
    : selection?.kind === 'catalog'
      ? selection.scope
      : undefined;
}

export function writesManeuver(entityClass: string, fieldPath: string | undefined): boolean {
  return (
    entityClass === 'character_combat' && (fieldPath === MANEUVER_FIELD || fieldPath === 'maneuver')
  );
}

export function isManeuverPatch(op: OutboxEntry): boolean {
  return op.command === 'patch' && writesManeuver(op.entityClass, op.fieldPath);
}

export function maneuverDefinitionId(op: OutboxEntry): string | undefined {
  if (!op.localManeuver) return undefined;
  const intent = op.attemptedValue as ManeuverIntent;
  return intent.kind === 'campaign' ? intent.definitionId : undefined;
}

export async function activeManeuverPatches(characterId: string): Promise<OutboxEntry[]> {
  return getLocalDb()
    .outbox.where('entityId')
    .equals(characterId)
    .filter((op) => isManeuverPatch(op) && unsettledPatch(op))
    .sortBy('enqueuedAt');
}

/** A stable content witness; server defaults for omitted optional fields are equivalent. */
export function maneuverDefinitionContent(row: LibraryManeuverOut): Record<string, unknown> {
  return {
    name: row.name,
    description: row.description ?? null,
    source: row.source ?? null,
    sourceId: row.sourceId ?? null,
    sourceLocator: row.sourceLocator ?? null,
    status: row.status ?? 'complete',
    role: row.role ?? 'definition',
    restricted: row.restricted ?? false,
    eligibility: row.eligibility ?? null,
    mechanics: row.mechanics ?? null,
    procedures: row.procedures ?? null,
    variants: row.variants ?? null,
  };
}

export function sameManeuverValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => sameManeuverValue(value, b[i]))
    );
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(
      (key) => Object.hasOwn(right, key) && sameManeuverValue(left[key], right[key]),
    )
  );
}

export async function readManeuverDefinition(
  proposal: Extract<ManeuverProposal, { kind: 'campaign' }>,
  campaign: LocalCampaign | undefined,
  viewerId: string | null,
): Promise<{ definition: LibraryManeuverOut; dependency?: DefinitionDependency }> {
  const db = getLocalDb();
  const chosen = proposal.definition;
  const current = libraryManeuverOut.safeParse(await db.campaignLibraryManeuvers.get(chosen.id));
  if (
    !current.success ||
    !campaign ||
    current.data.campaignId !== campaign.id ||
    chosen.campaignId !== campaign.id ||
    current.data.revision !== chosen.revision ||
    (current.data.restricted && campaign.ownerId !== viewerId) ||
    !sameManeuverValue(maneuverDefinitionContent(current.data), maneuverDefinitionContent(chosen))
  ) {
    throw new LocalManeuverError(MANEUVER_DEFINITION_CHANGED);
  }
  const definition = current.data;
  const pending = await db.outbox
    .where('entityId')
    .equals(definition.id)
    .filter(
      (op) =>
        op.entityClass === 'campaign_library_maneuver' &&
        ['pending', 'in_flight', 'transient_retry'].includes(op.status),
    )
    .sortBy('enqueuedAt');
  if (
    pending.some((op) => op.command === 'delete') ||
    (definition.revision < 0 && !pending.some((op) => op.command === 'create'))
  ) {
    throw new LocalManeuverError(MANEUVER_DEFINITION_CHANGED);
  }
  return pending.length === 0
    ? { definition }
    : {
        definition,
        dependency: {
          remaining: pending.map((op) => op.clientOpId),
          expected: maneuverDefinitionContent(definition),
        },
      };
}

/** Pin only the acknowledged revision of the exact set of writes seen by the player. */
export async function acknowledgeManeuverDefinition(
  write: OutboxEntry,
  received: unknown,
  revision: number | undefined,
): Promise<void> {
  const db = getLocalDb();
  const dependents = await db.outbox
    .filter((op) => op.localManeuver?.definition?.remaining.includes(write.clientOpId) === true)
    .toArray();
  for (const op of dependents) {
    const local = op.localManeuver;
    const dependency = local?.definition;
    if (!local || !dependency) continue;
    const remaining = dependency.remaining.filter((id) => id !== write.clientOpId);
    if (remaining.length > 0) {
      await db.outbox.update(op.clientOpId, {
        localManeuver: { ...local, definition: { ...dependency, remaining } },
      });
      continue;
    }
    const intent = op.attemptedValue as Extract<ManeuverIntent, { kind: 'campaign' }>;
    const acknowledged = libraryManeuverOut.safeParse(received);
    if (
      revision === undefined ||
      revision < 0 ||
      !acknowledged.success ||
      acknowledged.data.revision !== revision ||
      acknowledged.data.id !== intent.definitionId ||
      acknowledged.data.campaignId !== intent.campaignId ||
      !sameManeuverValue(maneuverDefinitionContent(acknowledged.data), dependency.expected)
    ) {
      await db.outbox.update(op.clientOpId, {
        localManeuver: { ...local, definition: undefined, failure: MANEUVER_DEFINITION_CHANGED },
      });
      continue;
    }
    const selection = local.projection.maneuverSelection;
    if (selection?.kind !== 'campaign') continue;
    const projection = {
      ...local.projection,
      maneuverSelection: { ...selection, definitionRevision: revision },
    };
    await db.outbox.update(op.clientOpId, {
      attemptedValue: { ...intent, definitionRevision: revision },
      localManeuver: { ...local, definition: undefined, projection },
    });
    const current = await db.characterCombat.get(op.entityId);
    if (current?.maneuverSelection?.declarationId === selection.declarationId) {
      await db.characterCombat.update(op.entityId, projection);
    }
    // Update the immediate successor's rollback snapshot as well: its value
    // was recorded before this speculative revision had an authoritative ID.
    await db.outbox
      .where('coalesceKey')
      .equals(coalesceKey(op.entityId, MANEUVER_FIELD))
      .filter(
        (candidate) =>
          (candidate.prevValue as ManeuverProjection | undefined)?.maneuverSelection
            ?.declarationId === selection.declarationId,
      )
      .modify({ prevValue: projection });
  }
}

/** Assignment moves cannot carry a maneuver or an outbox snapshot across the boundary. */
export async function clearManeuversForCharacter(
  characterId: string,
  scope?: ManeuverScope,
  projection = emptyManeuver,
): Promise<OutboxEntry[]> {
  const db = getLocalDb();
  const row = await db.characterCombat.get(characterId);
  const bound = selectionScope(row?.maneuverSelection);
  const patches = await activeManeuverPatches(characterId);
  const valid = scope
    ? patches.filter((op) => op.localManeuver && sameManeuverScope(op.localManeuver.scope, scope))
    : [];
  const rejected = patches.filter((op) => !valid.includes(op));
  if (rejected.length > 0) await db.outbox.bulkDelete(rejected.map((op) => op.clientOpId));
  if (row && (!scope || (bound ? !sameManeuverScope(bound, scope) : valid.length === 0))) {
    await db.characterCombat.update(characterId, projection);
  }
  return rejected;
}

/** Revocation removes values from pending rollback snapshots, not only the active row. */
export async function redactManeuverDefinitions(
  definitionIds: ReadonlySet<string>,
  campaignIds: ReadonlySet<string> = new Set(),
  settling?: Pick<OutboxEntry, 'clientOpId' | 'entityId'>,
): Promise<OutboxEntry[]> {
  if (!definitionIds.size && !campaignIds.size) return [];
  const db = getLocalDb();
  const unavailable = (selection: ManeuverSelection | null | undefined) => {
    const bound = selectionScope(selection);
    return (
      (bound?.campaignId != null && campaignIds.has(bound.campaignId)) ||
      (selection?.kind === 'campaign' && definitionIds.has(selection.definitionId))
    );
  };
  // An upload refusal establishes the definition cannot be declared, but
  // does not distinguish an ordinary deletion from lost read access. Only
  // the affected sheet has an authorized replacement projection yet.
  const combat = settling
    ? db.characterCombat.where('characterId').equals(settling.entityId)
    : db.characterCombat.toCollection();
  await combat
    .filter((row) => unavailable(row.maneuverSelection) === true)
    .modify(withheldManeuver);
  const outbox = settling
    ? db.outbox.where('entityId').equals(settling.entityId)
    : db.outbox.toCollection();
  const patches = await outbox
    .filter((op) => isManeuverPatch(op) && op.localManeuver !== undefined)
    .toArray();
  if (!settling) {
    await db.outbox
      .filter(
        (op) =>
          op.entityClass === 'campaign_library_maneuver' &&
          (definitionIds.has(op.entityId) ||
            (op.parentId !== undefined && campaignIds.has(op.parentId))),
      )
      .delete();
  }
  const refused = patches.filter(
    (op) =>
      op.clientOpId !== settling?.clientOpId &&
      unavailable(op.localManeuver?.projection.maneuverSelection),
  );
  const removed = new Map(refused.map((op) => [op.clientOpId, op]));
  if (refused.length) await db.outbox.bulkDelete([...removed.keys()]);
  for (const op of patches) {
    const local = op.localManeuver;
    if (!local || removed.has(op.clientOpId)) continue;
    const observed =
      local.observed && unavailable(local.observed.projection.maneuverSelection)
        ? undefined
        : local.observed;
    const previous = op.prevValue as ManeuverProjection | undefined;
    let predecessor = op.predecessorClientOpId;
    if (!(unavailable(previous?.maneuverSelection) || (predecessor && removed.has(predecessor)))) {
      if (observed !== local.observed)
        await db.outbox.update(op.clientOpId, { localManeuver: { ...local, observed } });
      continue;
    }
    if (op.status === 'in_flight' || op.deliveryUncertain) {
      // The exact envelope may already have reached the server. Keep that
      // request, but remove every inaccessible rollback snapshot.
      await db.outbox.update(op.clientOpId, {
        prevValue: withheldManeuver,
        localManeuver: { ...local, observed },
      });
      continue;
    }
    let ancestor = op;
    let proven = true;
    while (predecessor) {
      const dropped = removed.get(predecessor);
      if (!dropped) break;
      ancestor = dropped;
      predecessor = dropped.predecessorClientOpId;
      if (
        dropped.status === 'in_flight' ||
        dropped.deliveryUncertain ||
        !dropped.localManeuver ||
        !sameManeuverScope(local.scope, dropped.localManeuver.scope)
      )
        proven = false;
    }
    const saved = ancestor.prevValue as ManeuverProjection | undefined;
    const safeBaseline =
      proven &&
      saved &&
      Object.hasOwn(saved, 'maneuverSelection') &&
      !saved.maneuverWithheld &&
      !unavailable(saved.maneuverSelection)
        ? maneuverProjection(saved)
        : undefined;
    const baseline = safeBaseline?.maneuverWithheld ? undefined : safeBaseline;
    const intent = op.attemptedValue as ManeuverIntent;
    const previousId = baseline?.maneuverSelection?.declarationId ?? null;
    const failedWait =
      baseline && intent.kind === 'trigger_wait' && intent.previousId !== previousId;
    await db.outbox.update(op.clientOpId, {
      predecessorClientOpId: predecessor,
      prevValue: baseline ?? withheldManeuver,
      localManeuver: {
        ...local,
        observed,
        awaitingBaseline: baseline ? undefined : true,
        ...(failedWait ? { failure: MANEUVER_PREDECESSOR_CHANGED } : {}),
      },
      ...(baseline && !failedWait ? { attemptedValue: { ...intent, previousId } } : {}),
    });
  }
  for (const characterId of new Set(refused.map((op) => op.entityId))) {
    // Removing a later queued repeat must not hide an unrelated, still-pending
    // declaration which is now the newest surviving local choice.
    const local = (await activeManeuverPatches(characterId)).at(-1)?.localManeuver;
    if (local && !local.failure && !unavailable(local.projection.maneuverSelection)) {
      await db.characterCombat.update(characterId, local.projection);
    }
  }
  return refused;
}

/** Filter at read time too, before an asynchronous sweep can update retained rows. */
export function visibleLocalCombat(
  row: LocalCharacterCombat | undefined,
  character: LocalCharacter,
  campaign: LocalCampaign | undefined,
): LocalCharacterCombat | null {
  if (!row || character.accessRevoked || character.minimalViewMasked) return null;
  const bound = selectionScope(row.maneuverSelection);
  return bound && (!campaign || !sameManeuverScope(bound, maneuverScope(character)))
    ? { ...row, ...withheldManeuver }
    : row;
}
