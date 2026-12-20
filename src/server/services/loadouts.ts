/**
 * Equipment loadouts. REST routes and the /sync dispatcher share these
 * services, so both doors apply the same authorization, referential checks
 * and switch validation (AGENTS.md S12). Callers have already established
 * write access; each service takes the character's inventory tree lock.
 */
import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { inventoryStackKey } from '../../shared/domain/inventoryStacks.ts';
import {
  type LoadoutInventoryItem,
  type LoadoutRef,
  type PlannedSwitch,
  equipmentSwitchProblem,
  isRedundantSwitch,
  nextLoadoutSortOrder,
  planLastEquippedRestore,
  planLoadoutSwitch,
  resolveLoadout,
} from '../../shared/domain/loadouts.ts';
import {
  type EquipmentSwitch,
  LOADOUTS_PER_CHARACTER,
  type LoadoutCreate,
  type LoadoutEntry,
  type LoadoutMode,
  type LoadoutOut,
  type LoadoutUpdate,
  equipmentSwitch,
  loadoutEntry,
  loadoutOut,
} from '../../shared/schemas/loadout.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  type DbCharacterLoadout,
  type DbInventoryItem,
  characterLoadouts,
  characters,
  inventoryItems,
} from '../db/schema.ts';
import { enforceEquippedOnPlayer } from './inventoryContainment.ts';
import { lockLibraryReferenceScope } from './libraryReferences.ts';

const lastSwitch = equipmentSwitch.nullable().catch(null);

export function loadoutRowOut(row: DbCharacterLoadout): LoadoutOut {
  return loadoutOut.parse({
    ...row,
    revision: Number(row.revision),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export async function listLoadouts(tx: Pick<AuditTx, 'select'>, characterId: string) {
  const rows = await tx
    .select()
    .from(characterLoadouts)
    .where(eq(characterLoadouts.characterId, characterId))
    .orderBy(asc(characterLoadouts.sortOrder), asc(characterLoadouts.name));
  return rows.map(loadoutRowOut);
}

/** Every existing id must be an inventory item of this character. Unknown ids
 * may be items deleted concurrently; keep their instructions for repair. */
async function assertLoadoutItemsBelong(
  tx: AuditTx,
  characterId: string,
  itemIds: readonly LoadoutEntry[],
) {
  if (itemIds.length === 0) return;
  const [foreign] = await tx
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(
      and(
        inArray(
          inventoryItems.id,
          itemIds.map((entry) => loadoutEntry(entry).itemId),
        ),
        ne(inventoryItems.characterId, characterId),
      ),
    )
    .limit(1);
  if (foreign)
    throw new HTTPException(400, { message: 'Loadout items must belong to this character' });
}

/**
 * Included loadouts resolve one level: only partial loadouts that include
 * nothing can be included, and a loadout included elsewhere can neither gain
 * includes nor become complete. Ids of this character's loadouts are checked;
 * unknown ids are kept like deleted ones.
 */
async function assertLoadoutComposition(
  tx: AuditTx,
  characterId: string,
  loadoutId: string | undefined,
  change: { readonly includedIds?: readonly string[]; readonly mode?: LoadoutMode },
) {
  const includedIds = change.includedIds ?? [];
  const self = loadoutId?.toLowerCase();
  if (includedIds.length === 0 && (change.mode !== 'complete' || self === undefined)) return;
  if (self !== undefined && includedIds.some((id) => id.toLowerCase() === self))
    throw new HTTPException(400, { message: "A loadout can't include itself" });
  if (includedIds.length > 0) {
    const [foreign] = await tx
      .select({ id: characterLoadouts.id })
      .from(characterLoadouts)
      .where(
        and(
          inArray(characterLoadouts.id, [...includedIds]),
          ne(characterLoadouts.characterId, characterId),
        ),
      )
      .limit(1);
    if (foreign)
      throw new HTTPException(400, {
        message: 'Included loadouts must belong to this character',
      });
  }
  const own = await tx
    .select({
      id: characterLoadouts.id,
      name: characterLoadouts.name,
      mode: characterLoadouts.mode,
      includedLoadoutIds: characterLoadouts.includedLoadoutIds,
    })
    .from(characterLoadouts)
    .where(eq(characterLoadouts.characterId, characterId));
  const wanted = new Set(includedIds.map((id) => id.toLowerCase()));
  const selfName = own.find((loadout) => loadout.id.toLowerCase() === self)?.name ?? 'This loadout';
  for (const loadout of own) {
    const id = loadout.id.toLowerCase();
    if (wanted.has(id)) {
      if (loadout.mode === 'complete')
        throw new HTTPException(400, {
          message: `"${loadout.name}" is a complete loadout; only partial loadouts can be included`,
        });
      if (loadout.includedLoadoutIds.length > 0)
        throw new HTTPException(400, {
          message: `"${loadout.name}" includes other loadouts, so it can't be included; remove its included loadouts first`,
        });
    }
    if (
      self === undefined ||
      id === self ||
      !loadout.includedLoadoutIds.some((included) => included.toLowerCase() === self)
    )
      continue;
    if (includedIds.length > 0)
      throw new HTTPException(400, {
        message: `This loadout is included in "${loadout.name}", so it can't include other loadouts; remove it from "${loadout.name}" first`,
      });
    if (change.mode === 'complete')
      throw new HTTPException(400, {
        message: `"${selfName}" is included in "${loadout.name}"; remove it there first`,
      });
  }
}

export async function createLoadout(
  tx: AuditTx,
  userId: string,
  characterId: string,
  body: LoadoutCreate,
  id?: string,
): Promise<DbCharacterLoadout> {
  await lockLibraryReferenceScope(tx, characterId, userId);
  const existing = await tx
    .select({ id: characterLoadouts.id })
    .from(characterLoadouts)
    .where(eq(characterLoadouts.characterId, characterId));
  if (existing.length >= LOADOUTS_PER_CHARACTER)
    throw new HTTPException(400, {
      message: `A character can have at most ${LOADOUTS_PER_CHARACTER} loadouts`,
    });
  await assertLoadoutItemsBelong(tx, characterId, body.itemIds);
  await assertLoadoutComposition(tx, characterId, id, {
    includedIds: body.includedLoadoutIds,
    mode: body.mode,
  });
  const [created] = await tx
    .insert(characterLoadouts)
    .values({
      ...(id ? { id } : {}),
      characterId,
      name: body.name,
      mode: body.mode,
      itemIds: body.itemIds,
      includedLoadoutIds: body.includedLoadoutIds,
      sortOrder: body.sortOrder,
    })
    .returning();
  if (!created) throw new HTTPException(500, { message: 'insert failed' });
  return created;
}

/** Default sort order for REST creates that omit one: after every loadout. */
export async function appendedSortOrder(tx: Pick<AuditTx, 'select'>, characterId: string) {
  const rows = await tx
    .select({
      id: characterLoadouts.id,
      name: characterLoadouts.name,
      sortOrder: characterLoadouts.sortOrder,
    })
    .from(characterLoadouts)
    .where(eq(characterLoadouts.characterId, characterId));
  return nextLoadoutSortOrder(rows);
}

/** Validate a loadout patch. Returns the column updates to apply. */
export async function prepareLoadoutUpdate(
  tx: AuditTx,
  userId: string,
  characterId: string,
  loadoutId: string,
  body: LoadoutUpdate,
): Promise<Record<string, unknown>> {
  await lockLibraryReferenceScope(tx, characterId, userId);
  if (body.itemIds) await assertLoadoutItemsBelong(tx, characterId, body.itemIds);
  await assertLoadoutComposition(tx, characterId, loadoutId, {
    ...(body.includedLoadoutIds ? { includedIds: body.includedLoadoutIds } : {}),
    ...(body.mode ? { mode: body.mode } : {}),
  });
  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = body.name;
  if (body.mode !== undefined) updates.mode = body.mode;
  if (body.itemIds !== undefined) updates.itemIds = body.itemIds;
  if (body.includedLoadoutIds !== undefined) updates.includedLoadoutIds = body.includedLoadoutIds;
  if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder;
  return updates;
}

export async function updateLoadout(
  tx: AuditTx,
  userId: string,
  characterId: string,
  loadoutId: string,
  body: LoadoutUpdate,
): Promise<DbCharacterLoadout | undefined> {
  const updates = await prepareLoadoutUpdate(tx, userId, characterId, loadoutId, body);
  const [updated] = await tx
    .update(characterLoadouts)
    .set({ ...updates, updatedAt: new Date() })
    .where(and(eq(characterLoadouts.id, loadoutId), eq(characterLoadouts.characterId, characterId)))
    .returning();
  return updated;
}

export async function deleteLoadout(
  tx: AuditTx,
  characterId: string,
  loadoutId: string,
): Promise<boolean> {
  const removed = await tx
    .delete(characterLoadouts)
    .where(and(eq(characterLoadouts.id, loadoutId), eq(characterLoadouts.characterId, characterId)))
    .returning({ id: characterLoadouts.id });
  return removed.length > 0;
}

interface SwitchInventory {
  readonly items: LoadoutInventoryItem[];
  /** Full rows as read before the switch: created remainders copy them. */
  readonly rows: ReadonlyMap<string, DbInventoryItem>;
}

async function readSwitchInventory(tx: AuditTx, characterId: string): Promise<SwitchInventory> {
  const rows = await tx
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.characterId, characterId));
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      worn: row.worn,
      externalLocation: row.externalLocation,
      equipped: row.equipped,
      quantity: row.quantity,
      isContainer: row.isContainer,
      splitFromId: row.splitFromId,
      stackKey: inventoryStackKey({
        ...row,
        weightLbs: Number(row.weightLbs),
        cost: Number(row.cost),
        hideawayCapacityLbs: Number(row.hideawayCapacityLbs),
      }),
    })),
    rows: new Map(rows.map((row) => [row.id.toLowerCase(), row])),
  };
}

/**
 * Apply a switch record atomically: every changed item and the character's
 * Last Equipped record commit together, or the whole switch is refused.
 * Returns the character's new revision.
 */
export async function applyEquipmentSwitch(
  tx: AuditTx,
  userId: string,
  characterId: string,
  input: unknown,
): Promise<number> {
  const record = equipmentSwitch.parse(input);
  const { parent } = await lockLibraryReferenceScope(tx, characterId, userId);
  const current = lastSwitch.parse(parent.lastEquipmentSwitch);
  if (current && isDeepStrictEqual(current, record)) {
    // A retried delivery of a switch that already committed (its timestamp
    // identifies it): acknowledge it rather than refusing it as stale.
    return Number(parent.revision);
  }
  return commitSwitch(tx, characterId, await readSwitchInventory(tx, characterId), current, record);
}

/** Both doors validate and commit against the same locked inventory snapshot. */
async function commitSwitch(
  tx: AuditTx,
  characterId: string,
  inventory: SwitchInventory,
  current: EquipmentSwitch | null,
  record: EquipmentSwitch,
) {
  const problem = equipmentSwitchProblem(inventory.items, record);
  if (problem) throw new HTTPException(400, { message: `Couldn't switch equipment: ${problem}` });
  const createdIds = record.changes.flatMap((change) =>
    change.before === null ? [change.itemId.toLowerCase()] : [],
  );
  if (createdIds.length > 0) {
    // Ids of other characters' items are not in the snapshot the checker saw.
    const [taken] = await tx
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(inArray(inventoryItems.id, createdIds))
      .limit(1);
    if (taken)
      throw new HTTPException(400, {
        message: "Couldn't switch equipment: a new inventory item id is already in use",
      });
  }
  if (record.activeLoadoutId !== null) {
    const [loadout] = await tx
      .select({ id: characterLoadouts.id })
      .from(characterLoadouts)
      .where(
        and(
          eq(characterLoadouts.id, record.activeLoadoutId.toLowerCase()),
          eq(characterLoadouts.characterId, characterId),
        ),
      );
    // A restore may name a loadout deleted since; it must be the recorded one.
    const restoredId =
      record.kind === 'restore' &&
      current?.previousActiveLoadoutId?.toLowerCase() === record.activeLoadoutId.toLowerCase();
    if (!loadout && !restoredId)
      throw new HTTPException(400, { message: 'The loadout must belong to this character' });
  }
  const now = new Date();
  for (const change of record.changes) {
    const itemId = change.itemId.toLowerCase();
    const { after } = change;
    if (after === null) {
      await tx
        .delete(inventoryItems)
        .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.characterId, characterId)));
      continue;
    }
    const state = {
      equipped: after.equipped,
      worn: after.worn,
      parentId: after.parentId?.toLowerCase() ?? null,
      externalLocation: after.externalLocation,
      ...(after.quantity === undefined ? {} : { quantity: after.quantity }),
    };
    if (change.before === null) {
      // The checker verified the source; copy its server-side columns only.
      const sourceId = (change.sourceId as string).toLowerCase();
      const source = inventory.rows.get(sourceId);
      if (!source)
        throw new HTTPException(400, { message: "Couldn't switch equipment: missing stack" });
      const {
        id: _id,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        revision: _revision,
        ...columns
      } = source;
      await tx
        .insert(inventoryItems)
        .values({ ...columns, ...state, id: itemId, splitFromId: sourceId });
      continue;
    }
    // Quantity journals also track unchanged participants for Restore. Do not
    // update their revisions or generate inventory history for a no-op.
    if (isDeepStrictEqual(change.before, after)) continue;
    await tx
      .update(inventoryItems)
      .set({ ...state, updatedAt: now })
      .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.characterId, characterId)));
  }
  await enforceEquippedOnPlayer(
    tx,
    characterId,
    record.changes.filter((change) => change.after?.equipped).map((change) => change.itemId),
  );
  const [updated] = await tx
    .update(characters)
    .set({ lastEquipmentSwitch: record, updatedAt: now })
    .where(eq(characters.id, characterId))
    .returning({ revision: characters.revision });
  if (!updated) throw new HTTPException(404, { message: 'character not found' });
  return Number(updated.revision);
}

/**
 * Plan with a counting id source to learn how many remainder rows the switch
 * creates, then draw that many ids from Postgres and plan again.
 */
async function planWithDbIds(
  tx: AuditTx,
  plan: (newId: () => string) => PlannedSwitch,
): Promise<PlannedSwitch> {
  let count = 0;
  const counted = plan(() => `00000000-0000-7000-8000-${String(++count).padStart(12, '0')}`);
  if (count === 0) return counted;
  const ids = (
    await tx.execute<{ id: string }>(sql`select uuidv7() as id from generate_series(1, ${count})`)
  ).rows.map((row) => row.id);
  let next = 0;
  return plan(() => {
    const id = ids[next++];
    if (id === undefined) throw new HTTPException(500, { message: 'switch id supply exhausted' });
    return id;
  });
}

async function applyPlannedSwitch(
  tx: AuditTx,
  characterId: string,
  inventory: SwitchInventory,
  current: EquipmentSwitch | null,
  plan: PlannedSwitch,
): Promise<PlannedSwitch> {
  // Do not replace the undo journal with an empty switch when already active.
  if (current && isRedundantSwitch(plan, current)) return { ...plan, record: current };
  const parsed = equipmentSwitch.safeParse(plan.record);
  if (!parsed.success)
    throw new HTTPException(400, { message: `Couldn't switch equipment: ${parsed.error.message}` });
  await commitSwitch(tx, characterId, inventory, current, parsed.data);
  return plan;
}

function loadoutRef(row: DbCharacterLoadout): LoadoutRef {
  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    itemIds: row.itemIds,
    includedLoadoutIds: row.includedLoadoutIds,
  };
}

/** REST/MCP: plan and apply a switch under the tree lock. */
export async function equipLoadout(
  tx: AuditTx,
  userId: string,
  characterId: string,
  loadoutId: string,
): Promise<PlannedSwitch> {
  const { parent } = await lockLibraryReferenceScope(tx, characterId, userId);
  const all = (
    await tx.select().from(characterLoadouts).where(eq(characterLoadouts.characterId, characterId))
  ).map(loadoutRef);
  const loadout = all.find((row) => row.id.toLowerCase() === loadoutId.toLowerCase());
  if (!loadout) throw new HTTPException(404, { message: 'loadout not found' });
  const resolved = resolveLoadout(loadout, all).loadout;
  const current = lastSwitch.parse(parent.lastEquipmentSwitch);
  const inventory = await readSwitchInventory(tx, characterId);
  const now = new Date().toISOString();
  const plan = await planWithDbIds(tx, (newId) =>
    planLoadoutSwitch(inventory.items, resolved, current, now, newId),
  );
  return applyPlannedSwitch(tx, characterId, inventory, current, plan);
}

export async function restoreLastEquipped(
  tx: AuditTx,
  userId: string,
  characterId: string,
  preserveChanges: boolean,
): Promise<PlannedSwitch> {
  const { parent } = await lockLibraryReferenceScope(tx, characterId, userId);
  const current = lastSwitch.parse(parent.lastEquipmentSwitch);
  if (!current) throw new HTTPException(404, { message: 'No Last Equipped loadout to restore' });
  const inventory = await readSwitchInventory(tx, characterId);
  const now = new Date().toISOString();
  const plan = await planWithDbIds(tx, (newId) =>
    planLastEquippedRestore(inventory.items, current, now, preserveChanges, newId),
  );
  return applyPlannedSwitch(tx, characterId, inventory, current, plan);
}

export async function readLastEquipmentSwitch(
  tx: Pick<AuditTx, 'select'>,
  characterId: string,
): Promise<EquipmentSwitch | null> {
  const [row] = await tx
    .select({ lastEquipmentSwitch: characters.lastEquipmentSwitch })
    .from(characters) // recycle-bin: authorized by loadCampaignOr403/loadCharacterOr403, which hide binned rows
    .where(eq(characters.id, characterId));
  return lastSwitch.parse(row?.lastEquipmentSwitch);
}
