/**
 * Equipment loadouts through both doors (REST and /sync), the atomic switch,
 * the share gate and history batching. Requires the integration Postgres.
 */
import { describe, expect, it } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import {
  LOADOUT_ITEM_MAX,
  type LoadoutOut,
  equipmentSwitch,
} from '../../shared/schemas/loadout.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { getDb } from '../db/client.ts';
import { characterLoadouts, entityHistory, inventoryItems } from '../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);

async function call<T = Record<string, unknown>>(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

async function ok<T = Record<string, unknown>>(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const result = await call<T>(token, path, method, body);
  if (result.status >= 300)
    throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

interface Item {
  id: string;
  name: string;
  equipped: boolean;
  worn: boolean;
  parentId: string | null;
  externalLocation: string | null;
}

async function setup(label: string, campaignId?: string, token?: string) {
  const actor = token ? { accessToken: token } : await createTestActor(label);
  const character = await ok<{ id: string }>(actor.accessToken, '/characters', 'POST', {
    name: `Loadouts ${label}`,
    ...(campaignId ? { campaignId } : {}),
  });
  const add = async (body: Record<string, unknown>) =>
    (
      await ok<{ item: Item }>(
        actor.accessToken,
        `/characters/${character.id}/inventory`,
        'POST',
        body,
      )
    ).item;
  const sword = await add({ name: 'Sword', equipped: true });
  const shield = await add({ name: 'Shield', equipped: true });
  const chest = await add({ name: 'Chest', worn: false, isContainer: true });
  const bow = await add({ name: 'Bow', parentId: chest.id });
  return { token: actor.accessToken, characterId: character.id, sword, shield, chest, bow };
}

async function inventory(token: string, characterId: string) {
  const detail = await ok<{ inventory: Item[] }>(token, `/characters/${characterId}`);
  return new Map(detail.inventory.map((item) => [item.name, item]));
}

function op(fields: Record<string, unknown>) {
  return {
    clientOpId: crypto.randomUUID(),
    validationVersion: 1,
    createdAt: new Date().toISOString(),
    ...fields,
  };
}

async function sync(token: string, operations: unknown[]) {
  const result = await ok<{ outcomes: { status: string; reason?: string }[] }>(
    token,
    '/sync/operations',
    'POST',
    { operations },
  );
  return result.outcomes;
}

describe('equipment loadouts over REST', () => {
  it('creates, equips, restores and toggles Last Equipped atomically', async () => {
    const s = await setup('rest');
    const path = `/characters/${s.characterId}/loadouts`;
    const archery = await ok<{ id: string; sortOrder: number }>(s.token, path, 'POST', {
      name: 'Archery',
      itemIds: [s.bow.id],
    });
    const melee = await ok<{ id: string; sortOrder: number }>(s.token, path, 'POST', {
      name: 'Melee',
      itemIds: [s.sword.id, s.shield.id],
    });
    expect(melee.sortOrder).toBeGreaterThan(archery.sortOrder);

    const equipped = await ok<{
      lastEquipmentSwitch: unknown;
      character: { inventory: Item[] };
    }>(s.token, `${path}/${archery.id}/equip`, 'POST');
    const record = equipmentSwitch.parse(equipped.lastEquipmentSwitch);
    expect(record).toMatchObject({ kind: 'loadout', activeLoadoutName: 'Archery' });
    let items = await inventory(s.token, s.characterId);
    expect(items.get('Bow')).toMatchObject({ equipped: true, worn: true, parentId: null });
    expect(items.get('Sword')).toMatchObject({ equipped: false, worn: true });
    expect(items.get('Chest')).toMatchObject({ worn: false });

    // One switch is one audit batch spanning the character and every item.
    const history = await getDb()
      .select()
      .from(entityHistory)
      .where(eq(entityHistory.characterId, s.characterId));
    const switchRow = history.find(
      (row) =>
        row.entityClass === 'character' &&
        (row.newRow as Record<string, unknown> | null)?.last_equipment_switch,
    );
    expect(switchRow?.batchId).toBeTruthy();
    expect(
      history.filter(
        (row) => row.batchId === switchRow?.batchId && row.entityClass === 'character_inventory',
      ),
    ).toHaveLength(3);

    // A second Equip with no changes must not replace the useful undo record.
    const repeated = await ok(s.token, `${path}/${archery.id}/equip`, 'POST');
    expect(repeated.lastEquipmentSwitch).toEqual(record);
    expect((await ok(s.token, path)).lastEquipmentSwitch).toEqual(record);

    await ok(s.token, `${path}/restore-last-equipped`, 'POST');
    items = await inventory(s.token, s.characterId);
    expect(items.get('Bow')).toMatchObject({ equipped: false, parentId: s.chest.id });
    expect(items.get('Sword')?.equipped).toBe(true);
    await ok(s.token, `${path}/restore-last-equipped`, 'POST');
    items = await inventory(s.token, s.characterId);
    expect(items.get('Bow')).toMatchObject({ equipped: true, parentId: null });

    const listed = await ok<{ loadouts: { name: string }[]; lastEquipmentSwitch: unknown }>(
      s.token,
      path,
    );
    expect(listed.loadouts.map((loadout) => loadout.name)).toEqual(['Archery', 'Melee']);
    expect(equipmentSwitch.parse(listed.lastEquipmentSwitch).activeLoadoutId).toBe(archery.id);

    await ok(s.token, `${path}/${melee.id}`, 'PATCH', { name: 'Duel', sortOrder: -1 });
    const reordered = await ok<{ loadouts: { name: string }[] }>(s.token, path);
    expect(reordered.loadouts.map((loadout) => loadout.name)).toEqual(['Duel', 'Archery']);
    await ok(s.token, `${path}/${melee.id}`, 'DELETE');
    expect((await call(s.token, `${path}/${melee.id}/equip`, 'POST')).status).toBe(404);
  });

  it('applies partial instructions and restores around a manual location change', async () => {
    const s = await setup('mixed');
    const path = `/characters/${s.characterId}/loadouts`;
    const missingId = crypto.randomUUID();
    const kit = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Scout',
      mode: 'partial',
      itemIds: [
        { itemId: s.sword.id.toUpperCase(), action: 'stash', location: '  Inn  ' },
        { itemId: s.bow.id, action: 'carry' },
        { itemId: missingId, action: 'equip', name: 'Quiver' },
      ],
    });
    expect(kit.itemIds[0]).toEqual({ itemId: s.sword.id, action: 'stash', location: 'Inn' });
    const applied = await ok(s.token, `${path}/${kit.id}/equip`, 'POST');
    expect(applied.missingIds).toEqual([missingId]);
    const items = await inventory(s.token, s.characterId);
    expect(items.get('Shield')?.equipped).toBe(true);
    expect(items.get('Sword')).toMatchObject({ equipped: false, externalLocation: 'Inn' });
    expect(items.get('Bow')).toMatchObject({ equipped: false, parentId: null, worn: true });

    await ok(s.token, `/characters/${s.characterId}/inventory/${s.sword.id}`, 'PATCH', {
      externalLocation: 'Camp',
    });
    const restored = await ok(
      s.token,
      `${path}/restore-last-equipped?preserveChanges=true`,
      'POST',
    );
    expect(restored.conflicts).toEqual([s.sword.id]);
    const after = await inventory(s.token, s.characterId);
    expect(after.get('Sword')).toMatchObject({ equipped: false, externalLocation: 'Camp' });
    expect(after.get('Bow')?.parentId).toBe(s.chest.id);
    const renamed = await ok<LoadoutOut>(s.token, `${path}/${kit.id}`, 'PATCH', { name: 'Patrol' });
    expect(renamed).toMatchObject({ mode: 'partial', itemIds: kit.itemIds });
  });

  it('preserves an explicit exception in complete mode and reports a named retrieval', async () => {
    const s = await setup('complete');
    await ok(s.token, `/characters/${s.characterId}/inventory/${s.chest.id}`, 'PATCH', {
      externalLocation: 'Lodge',
    });
    const path = `/characters/${s.characterId}/loadouts`;
    const kit = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Archery',
      itemIds: [s.bow.id, { itemId: s.shield.id, action: 'unchanged' }],
    });
    const applied = await ok(s.token, `${path}/${kit.id}/equip`, 'POST');
    expect(applied.retrievals).toEqual([{ itemId: s.bow.id, location: 'Lodge' }]);
    const items = await inventory(s.token, s.characterId);
    expect(items.get('Bow')?.equipped).toBe(true);
    expect(items.get('Shield')?.equipped).toBe(true);
    expect(items.get('Sword')?.equipped).toBe(false);
  });

  it('refuses items from another character and writes by non-owners', async () => {
    const mine = await setup('own');
    const theirs = await setup('foreign');
    const path = `/characters/${mine.characterId}/loadouts`;
    const foreign = await call(mine.token, path, 'POST', { name: 'X', itemIds: [theirs.bow.id] });
    expect(foreign.status).toBe(400);
    const own = await ok<LoadoutOut>(mine.token, path, 'POST', { name: 'Guard' });
    const patch = await call(mine.token, `${path}/${own.id}`, 'PATCH', {
      itemIds: [{ itemId: theirs.bow.id, action: 'unchanged' }],
    });
    expect(patch.status).toBe(400);
    expect((await call(theirs.token, path, 'POST', { name: 'X' })).status).toBe(403);
    expect((await call(theirs.token, path)).status).toBe(403);
  });
});

describe('equipment loadouts over /sync', () => {
  it('applies loadout ops and one atomic switch; refuses a stale switch without partial writes', async () => {
    const s = await setup('sync');
    const loadoutId = crypto.randomUUID();
    const [created, patched] = await sync(s.token, [
      op({
        entityClass: 'character_loadout',
        entityId: loadoutId,
        command: 'create',
        parentId: s.characterId,
        attemptedValue: { name: 'Archery', itemIds: [], sortOrder: 0, characterId: s.characterId },
      }),
      op({
        entityClass: 'character_loadout',
        entityId: loadoutId,
        command: 'patch',
        parentId: s.characterId,
        fieldPath: 'itemIds',
        attemptedValue: [s.bow.id.toUpperCase()],
      }),
    ]);
    expect([created?.status, patched?.status]).toEqual(['applied', 'applied']);
    const [row] = await getDb()
      .select()
      .from(characterLoadouts)
      .where(eq(characterLoadouts.id, loadoutId));
    expect(row?.itemIds).toEqual([s.bow.id]);

    const before = { equipped: false, worn: false, parentId: s.chest.id, externalLocation: null };
    const record = {
      kind: 'loadout',
      activeLoadoutId: loadoutId,
      activeLoadoutName: 'Archery',
      previousActiveLoadoutId: null,
      previousActiveLoadoutName: null,
      switchedAt: new Date().toISOString(),
      previousEquippedIds: [s.sword.id, s.shield.id],
      changes: [
        {
          itemId: s.bow.id,
          before,
          after: { equipped: true, worn: true, parentId: null, externalLocation: null },
        },
        {
          itemId: s.sword.id,
          before: { equipped: true, worn: true, parentId: null, externalLocation: null },
          after: { equipped: false, worn: true, parentId: null, externalLocation: null },
        },
      ],
    };
    const switchOp = () =>
      op({
        entityClass: 'character',
        entityId: s.characterId,
        command: 'patch',
        fieldPath: 'lastEquipmentSwitch',
        attemptedValue: record,
      });
    expect((await sync(s.token, [switchOp()]))[0]?.status).toBe('applied');
    // A replay of the same committed switch is acknowledged, not refused.
    expect((await sync(s.token, [switchOp()]))[0]?.status).toBe('applied');

    // Planned against the pre-switch inventory (as by another device): its
    // `before` values no longer hold, so nothing of it may apply.
    const conflicting = {
      ...record,
      switchedAt: new Date(Date.now() + 1000).toISOString(),
    };
    const refused = await sync(s.token, [
      op({
        entityClass: 'character',
        entityId: s.characterId,
        command: 'patch',
        fieldPath: 'lastEquipmentSwitch',
        attemptedValue: conflicting,
      }),
    ]);
    expect(refused[0]).toMatchObject({ status: 'rejected' });
    expect(refused[0]?.reason).toContain('changed on another device');
    const [bow] = await getDb()
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, s.bow.id)));
    expect(bow).toMatchObject({ equipped: true, parentId: null });
  });

  it('round-trips mixed entries and mode through sync, REST and cursor reads', async () => {
    const s = await setup('sync-mixed');
    const entityId = crypto.randomUUID();
    const target = { entityClass: 'character_loadout', entityId, parentId: s.characterId };
    const itemIds = [
      s.sword.id,
      { itemId: s.bow.id, action: 'stash', location: 'Inn', name: 'Bow' },
    ];
    const results = await sync(s.token, [
      op({ ...target, command: 'create', attemptedValue: { name: 'Kit', itemIds } }),
      op({ ...target, command: 'patch', fieldPath: 'mode', attemptedValue: 'partial' }),
      op({
        ...target,
        command: 'patch',
        fieldPath: 'itemIds',
        attemptedValue: [
          s.sword.id.toUpperCase(),
          { itemId: s.bow.id.toUpperCase(), action: 'carry', name: 'Bow' },
        ],
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual(['applied', 'applied', 'applied']);
    const expected = {
      mode: 'partial',
      itemIds: [s.sword.id, { itemId: s.bow.id, action: 'carry', name: 'Bow' }],
    };
    const listed = await ok<{ loadouts: LoadoutOut[] }>(
      s.token,
      `/characters/${s.characterId}/loadouts`,
    );
    expect(listed.loadouts[0]).toMatchObject(expected);
    const cursor = await ok<{ changes: { entityId: string; data: unknown }[] }>(
      s.token,
      '/sync/cursor',
      'POST',
      { cursors: [{ entityClass: 'character_loadout', sinceRevision: 0 }] },
    );
    expect(cursor.changes.find((row) => row.entityId === entityId)?.data).toMatchObject(expected);
  });

  it('rejects malformed or duplicate instructions on both write paths without replacing the kit', async () => {
    const s = await setup('limits');
    const path = `/characters/${s.characterId}/loadouts`;
    const stash = {
      itemId: s.bow.id,
      action: 'stash',
      name: 'B'.repeat(160),
      location: 'L'.repeat(160),
    };
    const itemIds = [
      stash,
      ...Array.from({ length: LOADOUT_ITEM_MAX - 1 }, () => crypto.randomUUID()),
    ];
    const kit = await ok<LoadoutOut>(s.token, path, 'POST', { name: 'Kit', itemIds });
    const invalid = [
      { mode: 'other' },
      { itemIds: [s.bow.id.toUpperCase(), stash] },
      { itemIds: [{ ...stash, action: 'carry' }] },
      { itemIds: [{ ...stash, action: 'pack' }] },
      { itemIds: [{ ...stash, location: '   ' }] },
      { itemIds: [{ ...stash, location: 'L'.repeat(161) }] },
      { itemIds: [{ ...stash, name: 'B'.repeat(161) }] },
      { itemIds: [...itemIds, s.sword.id] },
    ];
    const patches = [];
    for (const body of invalid) {
      expect((await call(s.token, `${path}/${kit.id}`, 'PATCH', body)).status).toBe(422);
      patches.push(
        op({
          command: 'patch',
          entityClass: 'character_loadout',
          entityId: kit.id,
          parentId: s.characterId,
          fieldPath: 'mode' in body ? 'mode' : 'itemIds',
          attemptedValue: 'mode' in body ? body.mode : body.itemIds,
        }),
      );
    }
    const outcomes = await sync(s.token, patches);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(invalid.map(() => 'rejected'));
    const listed = await ok<{ loadouts: LoadoutOut[] }>(s.token, path);
    expect(listed.loadouts[0]).toEqual(kit);
  });

  it('applies the same write guards as REST', async () => {
    const mine = await setup('sync-own');
    const theirs = await setup('sync-foreign');
    const [foreign] = await sync(mine.token, [
      op({
        entityClass: 'character_loadout',
        entityId: crypto.randomUUID(),
        command: 'create',
        parentId: mine.characterId,
        attemptedValue: {
          name: 'X',
          itemIds: [{ itemId: theirs.bow.id, action: 'stash', location: 'Home' }],
          sortOrder: 0,
        },
      }),
    ]);
    expect(foreign?.status).toBe('rejected');
    const [intruder] = await sync(theirs.token, [
      op({
        entityClass: 'character_loadout',
        entityId: crypto.randomUUID(),
        command: 'create',
        parentId: mine.characterId,
        attemptedValue: { name: 'X', itemIds: [], sortOrder: 0 },
      }),
    ]);
    expect(intruder?.status).toBe('unauthorized');
    const [offPlayer] = await sync(mine.token, [
      op({
        entityClass: 'character',
        entityId: mine.characterId,
        command: 'patch',
        fieldPath: 'lastEquipmentSwitch',
        attemptedValue: {
          kind: 'loadout',
          activeLoadoutId: null,
          activeLoadoutName: null,
          previousActiveLoadoutId: null,
          previousActiveLoadoutName: null,
          switchedAt: new Date().toISOString(),
          previousEquippedIds: [mine.sword.id, mine.shield.id],
          changes: [
            {
              itemId: mine.bow.id,
              before: {
                equipped: false,
                worn: false,
                parentId: mine.chest.id,
                externalLocation: null,
              },
              after: {
                equipped: true,
                worn: false,
                parentId: mine.chest.id,
                externalLocation: null,
              },
            },
          ],
        },
      }),
    ]);
    expect(offPlayer).toMatchObject({ status: 'rejected' });
  });
});

describe('equipment loadouts and the share gate', () => {
  it('hides loadouts and Last Equipped from a minimal-view member', async () => {
    const gm = await createTestActor('loadout-gm');
    const player = await createTestActor('loadout-player');
    const viewer = await createTestActor('loadout-viewer');
    const campaign = await ok<{ id: string }>(gm.accessToken, '/campaigns', 'POST', {
      name: `Loadout gate ${crypto.randomUUID()}`,
      shareCharacterSheets: false,
    });
    for (const member of [player, viewer])
      await ok(gm.accessToken, `/campaigns/${campaign.id}/members`, 'POST', {
        email: member.email,
      });
    const s = await setup('gate', campaign.id, player.accessToken);
    const path = `/characters/${s.characterId}/loadouts`;
    const loadout = await ok<{ id: string }>(s.token, path, 'POST', {
      name: 'Secret',
      itemIds: [s.bow.id],
    });
    await ok(s.token, `${path}/${loadout.id}/equip`, 'POST');

    expect((await call(viewer.accessToken, path)).status).toBe(403);
    expect((await call(gm.accessToken, path)).status).toBe(200);
    const cursor = await ok<{
      changes: { entityClass: string; entityId: string; data?: Record<string, unknown> }[];
    }>(viewer.accessToken, '/sync/cursor', 'POST', {
      cursors: [
        { entityClass: 'character', sinceRevision: 0 },
        { entityClass: 'character_loadout', sinceRevision: 0 },
      ],
    });
    expect(cursor.changes.some((change) => change.entityClass === 'character_loadout')).toBe(false);
    const characterRow = cursor.changes.find((change) => change.entityId === s.characterId);
    expect(characterRow?.data?.lastEquipmentSwitch).toBeNull();
    expect((await call(viewer.accessToken, `/characters/${s.characterId}/history`)).status).toBe(
      403,
    );
  });
});

describe('included loadouts', () => {
  it('validates includes identically over REST and sync', async () => {
    const s = await setup('includes');
    const other = await setup('includes-other');
    const path = `/characters/${s.characterId}/loadouts`;
    const potions = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Potions',
      mode: 'partial',
    });
    const melee = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Melee',
      mode: 'partial',
      includedLoadoutIds: [potions.id],
    });
    expect(melee.includedLoadoutIds).toEqual([potions.id]);
    const foreign = await ok<LoadoutOut>(
      other.token,
      `/characters/${other.characterId}/loadouts`,
      'POST',
      {
        name: 'Theirs',
        mode: 'partial',
      },
    );
    const syncPatch = async (
      entityId: string,
      attemptedValue: unknown,
      fieldPath = 'includedLoadoutIds',
    ) =>
      (
        await sync(s.token, [
          op({
            entityClass: 'character_loadout',
            entityId,
            parentId: s.characterId,
            command: 'patch',
            fieldPath,
            attemptedValue,
          }),
        ])
      )[0];
    const cases: [string, string[], string][] = [
      [potions.id, [potions.id], "can't include itself"],
      [potions.id, [melee.id], 'includes other loadouts'],
      [potions.id, [foreign.id], 'must belong to this character'],
    ];
    const ranged = await ok<LoadoutOut>(s.token, path, 'POST', { name: 'Ranged' });
    cases.push([ranged.id, [melee.id], 'includes other loadouts']);
    cases.push([melee.id, [potions.id, ranged.id], '"Ranged" is a complete loadout']);
    for (const [target, ids, message] of cases) {
      const rest = await call<{ message?: string; error?: string }>(
        s.token,
        `${path}/${target}`,
        'PATCH',
        { includedLoadoutIds: ids },
      );
      expect(rest.status).toBe(400);
      expect((rest.body as { error?: string }).error).toContain(message);
      const synced = await syncPatch(target, ids);
      expect(synced).toMatchObject({ status: 'rejected' });
      expect(synced?.reason).toContain(message);
    }
    // Potions is included in Melee, so it cannot gain includes of its own.
    const nested = await call<{ error?: string }>(s.token, `${path}/${potions.id}`, 'PATCH', {
      includedLoadoutIds: [ranged.id],
    });
    expect(nested.status).toBe(400);
    expect(nested.body.error).toContain('included in "Melee"');
    expect((await syncPatch(potions.id, [ranged.id]))?.reason).toContain('included in "Melee"');
    // Only partial loadouts are included, from either side.
    const completeCreate = await call(s.token, path, 'POST', {
      name: 'Duel',
      includedLoadoutIds: [ranged.id],
    });
    expect(completeCreate.status).toBe(400);
    expect((completeCreate.body as { error?: string }).error).toContain(
      '"Ranged" is a complete loadout',
    );
    const [syncedCreate] = await sync(s.token, [
      op({
        entityClass: 'character_loadout',
        entityId: crypto.randomUUID(),
        parentId: s.characterId,
        command: 'create',
        attemptedValue: { name: 'Duel', includedLoadoutIds: [ranged.id] },
      }),
    ]);
    expect(syncedCreate).toMatchObject({ status: 'rejected' });
    expect(syncedCreate?.reason).toContain('"Ranged" is a complete loadout');
    const included = '"Potions" is included in "Melee"; remove it there first';
    const toComplete = await call(s.token, `${path}/${potions.id}`, 'PATCH', { mode: 'complete' });
    expect(toComplete.status).toBe(400);
    expect((toComplete.body as { error?: string }).error).toContain(included);
    const syncedMode = await syncPatch(potions.id, 'complete', 'mode');
    expect(syncedMode).toMatchObject({ status: 'rejected' });
    expect(syncedMode?.reason).toContain(included);
    const [potionsRow] = await getDb()
      .select()
      .from(characterLoadouts)
      .where(eq(characterLoadouts.id, potions.id));
    expect(potionsRow?.mode).toBe('partial');
    // Unknown ids are kept like deleted loadouts.
    const unknown = crypto.randomUUID();
    expect((await syncPatch(ranged.id, [potions.id, unknown]))?.status).toBe('applied');
    const [row] = await getDb()
      .select()
      .from(characterLoadouts)
      .where(eq(characterLoadouts.id, ranged.id));
    expect(row?.includedLoadoutIds).toEqual([potions.id, unknown]);
  });
});

describe('loadout quantities', () => {
  const potionRatings = { techLevel: { min: 5, max: 8 }, superscience: true, legalityClass: 0 };

  async function withPotions(label: string) {
    const s = await setup(label);
    const potion = (
      await ok<{ item: Item & { quantity: number } }>(
        s.token,
        `/characters/${s.characterId}/inventory`,
        'POST',
        { name: 'Potion', quantity: 5, worn: true, ...potionRatings },
      )
    ).item;
    return { ...s, potion };
  }

  async function rows(characterId: string) {
    return getDb().select().from(inventoryItems).where(eq(inventoryItems.characterId, characterId));
  }

  const onPlayer = { equipped: false, worn: true, parentId: null, externalLocation: null };

  it('splits a stack on equip and merges it back on restore', async () => {
    const s = await withPotions('qty-rest');
    const path = `/characters/${s.characterId}/loadouts`;
    const potions = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Potions',
      mode: 'partial',
      itemIds: [{ itemId: s.potion.id, action: 'carry', quantity: 2, location: 'Inn' }],
    });
    const kit = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Kit',
      mode: 'partial',
      includedLoadoutIds: [potions.id],
    });
    await ok(s.token, `${path}/${kit.id}/equip`, 'POST');
    let stack = (await rows(s.characterId)).filter((row) => row.name === 'Potion');
    expect(stack).toHaveLength(2);
    const source = stack.find((row) => row.id === s.potion.id);
    const rest = stack.find((row) => row.id !== s.potion.id);
    expect(source).toMatchObject({ quantity: 2, worn: true, splitFromId: null, ...potionRatings });
    expect(rest).toMatchObject({
      quantity: 3,
      externalLocation: 'Inn',
      splitFromId: s.potion.id,
      ...potionRatings,
    });
    await ok(s.token, `${path}/restore-last-equipped`, 'POST');
    stack = (await rows(s.characterId)).filter((row) => row.name === 'Potion');
    expect(stack).toHaveLength(1);
    expect(stack[0]).toMatchObject({ id: s.potion.id, quantity: 5, worn: true, ...potionRatings });
  });

  it('does not merge a split stack whose remainder has a different legality class', async () => {
    const s = await withPotions('qty-ratings');
    const path = `/characters/${s.characterId}/loadouts`;
    const kit = await ok<LoadoutOut>(s.token, path, 'POST', {
      name: 'Potions',
      mode: 'partial',
      itemIds: [{ itemId: s.potion.id, action: 'carry', quantity: 2, location: 'Inn' }],
    });
    await ok(s.token, `${path}/${kit.id}/equip`, 'POST');
    const rest = (await rows(s.characterId)).find((row) => row.splitFromId === s.potion.id);
    if (!rest) throw new Error('expected a split remainder');
    await ok(s.token, `/characters/${s.characterId}/inventory/${rest.id}`, 'PATCH', {
      legalityClass: 1,
    });
    await ok(s.token, `${path}/restore-last-equipped?preserveChanges=true`, 'POST');
    const stack = (await rows(s.characterId)).filter((row) => row.name === 'Potion');
    expect(stack).toHaveLength(2);
    expect(stack.find((row) => row.id === s.potion.id)).toMatchObject({
      quantity: 2,
      legalityClass: 0,
    });
    expect(stack.find((row) => row.id === rest.id)).toMatchObject({
      quantity: 3,
      legalityClass: 1,
    });
  });

  function record(s: { sword: Item; shield: Item }, changes: unknown[]) {
    return {
      kind: 'loadout',
      activeLoadoutId: null,
      activeLoadoutName: null,
      previousActiveLoadoutId: null,
      previousActiveLoadoutName: null,
      switchedAt: new Date().toISOString(),
      previousEquippedIds: [s.sword.id, s.shield.id],
      changes,
    };
  }

  const switchOp = (characterId: string, attemptedValue: unknown) =>
    op({
      entityClass: 'character',
      entityId: characterId,
      command: 'patch',
      fieldPath: 'lastEquipmentSwitch',
      attemptedValue,
    });

  it('rejects a synced switch that does not conserve stack quantity', async () => {
    const s = await withPotions('qty-conserve');
    const [outcome] = await sync(s.token, [
      switchOp(
        s.characterId,
        record(s, [
          {
            itemId: s.potion.id,
            before: { ...onPlayer, quantity: 5 },
            after: { ...onPlayer, quantity: 2 },
          },
        ]),
      ),
    ]);
    expect(outcome).toMatchObject({ status: 'rejected' });
    const potion = (await rows(s.characterId)).find((row) => row.id === s.potion.id);
    expect(potion?.quantity).toBe(5);
  });

  it('rejects a synced switch whose created id is already in use', async () => {
    const s = await withPotions('qty-collide');
    const other = await setup('qty-collide-other');
    const [outcome] = await sync(s.token, [
      switchOp(
        s.characterId,
        record(s, [
          {
            itemId: s.potion.id,
            before: { ...onPlayer, quantity: 5 },
            after: { ...onPlayer, quantity: 2 },
          },
          {
            itemId: other.sword.id,
            before: null,
            after: {
              equipped: false,
              worn: false,
              parentId: null,
              externalLocation: 'Inn',
              quantity: 3,
            },
            sourceId: s.potion.id,
          },
        ]),
      ),
    ]);
    expect(outcome).toMatchObject({ status: 'rejected' });
    expect(outcome?.reason).toContain('already in use');
    const [sword] = await getDb()
      .select()
      .from(inventoryItems)
      .where(eq(inventoryItems.id, other.sword.id));
    expect(sword).toMatchObject({ characterId: other.characterId, name: 'Sword' });
    expect((await rows(s.characterId)).find((row) => row.id === s.potion.id)?.quantity).toBe(5);
  });
});
