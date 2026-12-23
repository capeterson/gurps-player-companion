/**
 * Group gear through both doors (REST and /sync): membership and feature
 * gates, gives and takes that move items atomically between a character and
 * the campaign pool, concurrency, replay, cursor delivery and history.
 * Requires the integration Postgres.
 */
import { describe, expect, it } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import type { SyncCursorResponse } from '../../shared/schemas/sync.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { getDb } from '../db/client.ts';
import { entityHistory } from '../db/schema.ts';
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
  quantity: number;
  parentId: string | null;
  worn: boolean;
  equipped: boolean;
  externalLocation: string | null;
  libraryItemId: string | null;
  powerstoneData: unknown;
}

interface Entry {
  id: string;
  campaignId: string;
  name: string;
  quantity: number;
  weightLbs: number;
  cost: number;
  notes: string | null;
  revision: number;
  details: {
    isContainer: boolean;
    libraryItemId: string | null;
    contents: Array<{ key: string; parentKey: string | null; name: string; quantity: number }>;
  };
}

interface Outcome {
  status: string;
  reason?: string;
  newRevision?: number;
}

function op(fields: Record<string, unknown>) {
  return {
    clientOpId: crypto.randomUUID(),
    validationVersion: 1,
    createdAt: new Date().toISOString(),
    ...fields,
  };
}

async function sync(token: string, fields: Record<string, unknown>): Promise<Outcome> {
  const result = await ok<{ outcomes: Outcome[] }>(token, '/sync/operations', 'POST', {
    operations: [op(fields)],
  });
  return result.outcomes[0] as Outcome;
}

async function pull(token: string, sinceRevision = 0) {
  return ok<SyncCursorResponse>(token, '/sync/cursor', 'POST', {
    cursors: [{ entityClass: 'campaign_shared_item', sinceRevision }],
  });
}

/** An owner, a member and an outsider; `houseRules` defaults to J Talisar (on). */
async function setup(
  label: string,
  houseRules: Record<string, unknown> = { ruleSet: 'j_talisar' },
) {
  const owner = await createTestActor(`gg-owner-${label}`);
  const member = await createTestActor(`gg-member-${label}`);
  const outsider = await createTestActor(`gg-outsider-${label}`);
  const campaign = await ok<{ id: string }>(owner.token, '/campaigns', 'POST', {
    name: `Group gear ${label}`,
    houseRules,
  });
  await ok(owner.token, `/campaigns/${campaign.id}/members`, 'POST', { email: member.email });
  const character = await ok<{ id: string }>(member.token, '/characters', 'POST', {
    name: `Elara ${label}`,
    campaignId: campaign.id,
  });
  const gear = `/campaigns/${campaign.id}/group-gear`;
  return { owner, member, outsider, campaignId: campaign.id, characterId: character.id, gear };
}

async function addItem(token: string, characterId: string, body: Record<string, unknown>) {
  return (await ok<{ item: Item }>(token, `/characters/${characterId}/inventory`, 'POST', body))
    .item;
}

async function inventory(token: string, characterId: string): Promise<Item[]> {
  return (await ok<{ inventory: Item[] }>(token, `/characters/${characterId}`)).inventory;
}

describe('group gear over REST', () => {
  it('lets any member add, edit, list and remove entries', async () => {
    const s = await setup('crud');
    const rope = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'Rope',
      quantity: 8,
      weightLbs: 1.5,
      cost: 10,
      notes: 'Silk',
    });
    expect(rope).toMatchObject({
      campaignId: s.campaignId,
      name: 'Rope',
      quantity: 8,
      weightLbs: 1.5,
      cost: 10,
      notes: 'Silk',
      details: { isContainer: false, contents: [] },
    });
    const edited = await ok<Entry>(s.owner.token, `${s.gear}/${rope.id}`, 'PATCH', {
      quantity: 5,
      cost: 12.5,
    });
    expect(edited).toMatchObject({ quantity: 5, cost: 12.5, name: 'Rope' });
    expect(edited.revision).toBeGreaterThan(rope.revision);
    expect((await ok<Entry[]>(s.member.token, s.gear)).map((e) => e.quantity)).toEqual([5]);

    // Zero is not an implicit deletion.
    expect(
      (await call(s.member.token, `${s.gear}/${rope.id}`, 'PATCH', { quantity: 0 })).status,
    ).toBe(422);
    expect((await call(s.member.token, `${s.gear}/${rope.id}`, 'DELETE')).status).toBe(204);
    expect((await call(s.member.token, `${s.gear}/${rope.id}`, 'DELETE')).status).toBe(404);
    expect(await ok<Entry[]>(s.member.token, s.gear)).toEqual([]);

    const [added, removed] = await Promise.all(
      ['insert', 'delete'].map((op) =>
        getDb()
          .select()
          .from(entityHistory)
          .where(and(eq(entityHistory.entityId, rope.id), eq(entityHistory.op, op))),
      ),
    );
    expect(added?.[0]).toMatchObject({ scope: 'campaign', campaignId: s.campaignId });
    expect(removed?.[0]?.actorUserId).toBe(s.member.userId);
  });

  it('refuses outsiders and every write while the campaign has group gear off', async () => {
    const s = await setup('gates', { ruleSet: 'none' });
    expect((await call(s.outsider.token, s.gear)).status).toBe(403);
    expect((await call(s.outsider.token, s.gear, 'POST', { name: 'Coin' })).status).toBe(403);
    const off = await call<{ error?: string; message?: string }>(s.member.token, s.gear, 'POST', {
      name: 'Coin',
    });
    expect(off.status).toBe(409);
    expect(JSON.stringify(off.body)).toContain('Group gear is turned off for this campaign.');
    // Entries stay readable while hidden.
    expect(await ok<Entry[]>(s.member.token, s.gear)).toEqual([]);
    expect(
      await sync(s.member.token, {
        entityClass: 'campaign_shared_item',
        entityId: crypto.randomUUID(),
        command: 'create',
        parentId: s.campaignId,
        attemptedValue: { name: 'Coin' },
      }),
    ).toMatchObject({ status: 'rejected', reason: 'Group gear is turned off for this campaign.' });
    expect(
      await sync(s.outsider.token, {
        entityClass: 'campaign_shared_item',
        entityId: crypto.randomUUID(),
        command: 'create',
        parentId: s.campaignId,
        attemptedValue: { name: 'Coin' },
      }),
    ).toMatchObject({ status: 'unauthorized' });
  });

  it('gives a container with its whole subtree and builds the entry from stored rows', async () => {
    const s = await setup('give-whole');
    const chest = await addItem(s.member.token, s.characterId, {
      name: 'Travel chest',
      isContainer: true,
      weightLbs: 20,
      cost: 50,
      worn: true,
      equipped: true,
      techLevel: { min: 5, max: 8 },
      superscience: true,
      legalityClass: 0,
    });
    const pouch = await addItem(s.member.token, s.characterId, {
      name: 'Pouch',
      isContainer: true,
      parentId: chest.id,
      legalityClass: 3,
    });
    await addItem(s.member.token, s.characterId, { name: 'Gem', quantity: 3, parentId: pouch.id });
    const keep = await addItem(s.member.token, s.characterId, { name: 'Dagger' });
    await ok(s.owner.token, `/campaigns/${s.campaignId}`, 'PATCH', {
      enforceLegalityClass: false,
    });

    const entry = await ok<Entry>(s.member.token, s.gear, 'POST', {
      // The body's own fields are only the optimistic copy.
      name: 'Ignored',
      quantity: 99,
      from: { characterId: s.characterId, inventoryItemId: chest.id },
    });
    expect(entry).toMatchObject({
      name: 'Travel chest',
      quantity: 1,
      weightLbs: 20,
      cost: 50,
      techLevel: { min: 5, max: 8 },
      superscience: true,
      legalityClass: 0,
    });
    expect(entry.details.isContainer).toBe(true);
    expect(entry.details.contents).toEqual([
      expect.objectContaining({ key: pouch.id, parentKey: null, name: 'Pouch', legalityClass: 3 }),
      expect.objectContaining({ parentKey: pouch.id, name: 'Gem', quantity: 3 }),
    ]);
    expect((await inventory(s.member.token, s.characterId)).map((i) => i.id)).toEqual([keep.id]);

    // One gesture: the entry and the removed rows share a history batch.
    const [deleted] = await getDb()
      .select({ batchId: entityHistory.batchId })
      .from(entityHistory)
      .where(and(eq(entityHistory.entityId, chest.id), eq(entityHistory.op, 'delete')));
    const [inserted] = await getDb()
      .select({ batchId: entityHistory.batchId })
      .from(entityHistory)
      .where(eq(entityHistory.entityId, entry.id));
    expect(deleted?.batchId).toBeString();
    expect(deleted?.batchId).toBe(inserted?.batchId ?? 'missing');

    await ok(s.member.token, `${s.gear}/${entry.id}/take`, 'POST', { characterId: s.characterId });
    const taken = await inventory(s.member.token, s.characterId);
    expect(taken.find((item) => item.name === 'Travel chest')).toMatchObject({
      techLevel: { min: 5, max: 8 },
      superscience: true,
      legalityClass: 0,
    });
    expect(taken.find((item) => item.name === 'Pouch')).toMatchObject({ legalityClass: 3 });
  });

  it('gives part of a stack and refuses splitting containers with contents or powerstones', async () => {
    const s = await setup('give-partial');
    const potions = await addItem(s.member.token, s.characterId, {
      name: 'Healing potion',
      quantity: 12,
      equipped: true,
    });
    const entry = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'Healing potion',
      from: { characterId: s.characterId, inventoryItemId: potions.id, quantity: 4 },
    });
    expect(entry.quantity).toBe(4);
    const [remainder] = await inventory(s.member.token, s.characterId);
    expect(remainder).toMatchObject({ id: potions.id, quantity: 8, equipped: true });

    const stones = await addItem(s.member.token, s.characterId, {
      name: 'Powerstone',
      quantity: 2,
      powerstoneData: { maxEnergy: 5, currentEnergy: 5 },
    });
    const sacks = await addItem(s.member.token, s.characterId, {
      name: 'Sack',
      quantity: 2,
      isContainer: true,
    });
    await addItem(s.member.token, s.characterId, { name: 'Apple', parentId: sacks.id });
    for (const [item, name] of [
      [stones, 'Powerstone'],
      [sacks, 'Sack'],
    ] as const) {
      const refused = await call(s.member.token, s.gear, 'POST', {
        name,
        from: { characterId: s.characterId, inventoryItemId: item.id, quantity: 1 },
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain(`${name} can only be moved whole.`);
    }
    const tooMany = await call(s.member.token, s.gear, 'POST', {
      name: 'Healing potion',
      from: { characterId: s.characterId, inventoryItemId: potions.id, quantity: 9 },
    });
    expect(tooMany.status).toBe(400);
  });

  it('takes whole and partial entries with client ids, nesting, location and library links', async () => {
    const s = await setup('take');
    const libraryItem = await ok<{ id: string }>(
      s.owner.token,
      `/campaigns/${s.campaignId}/library/items`,
      'POST',
      { name: 'Lantern' },
    );
    const chest = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'Chest',
      details: {
        isContainer: true,
        contents: [
          {
            key: 'box',
            parentKey: null,
            name: 'Box',
            quantity: 1,
            weightLbs: 1,
            cost: 0,
            isContainer: true,
          },
          {
            key: 'lamp',
            parentKey: 'box',
            name: 'Lantern',
            quantity: 1,
            weightLbs: 2,
            cost: 20,
            libraryItemId: libraryItem.id,
          },
          {
            key: 'gone',
            parentKey: null,
            name: 'Relic',
            quantity: 1,
            weightLbs: 0,
            cost: 0,
            libraryItemId: crypto.randomUUID(),
          },
        ],
      },
    });
    const ids = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    const taken = await ok<{ entry: Entry | null; inventoryItemIds: string[] }>(
      s.member.token,
      `${s.gear}/${chest.id}/take`,
      'POST',
      { characterId: s.characterId, location: 'stashed', itemIds: ids },
    );
    expect(taken).toEqual({ entry: null, inventoryItemIds: ids });
    const byName = new Map(
      (await inventory(s.member.token, s.characterId)).map((item) => [item.name, item]),
    );
    expect(byName.get('Chest')).toMatchObject({
      id: ids[0],
      parentId: null,
      worn: false,
      equipped: false,
      externalLocation: null,
    });
    expect(byName.get('Box')).toMatchObject({ id: ids[1], parentId: ids[0] });
    expect(byName.get('Lantern')).toMatchObject({
      id: ids[2],
      parentId: ids[1],
      libraryItemId: libraryItem.id,
    });
    expect(byName.get('Relic')).toMatchObject({
      id: ids[3],
      parentId: ids[0],
      libraryItemId: null,
    });
    expect(await ok<Entry[]>(s.member.token, s.gear)).toEqual([]);

    const potions = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'Healing potion',
      quantity: 6,
    });
    const partial = await ok<{ entry: Entry | null; inventoryItemIds: string[] }>(
      s.member.token,
      `${s.gear}/${potions.id}/take`,
      'POST',
      { characterId: s.characterId, quantity: 2 },
    );
    expect(partial.entry).toMatchObject({ id: potions.id, quantity: 4 });
    const [potionId] = partial.inventoryItemIds;
    const carried = (await inventory(s.member.token, s.characterId)).find((i) => i.id === potionId);
    expect(carried).toMatchObject({ name: 'Healing potion', quantity: 2, worn: true });
  });

  it('rejects the losing concurrent take with the remaining count, never a smaller take', async () => {
    const s = await setup('race');
    const recipient = await ok<{ id: string }>(s.owner.token, '/characters', 'POST', {
      name: 'Rowan',
      campaignId: s.campaignId,
    });
    const source = await addItem(s.member.token, s.characterId, {
      name: 'Healing potion',
      quantity: 6,
    });
    const potions = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: source.name,
      from: { characterId: s.characterId, inventoryItemId: source.id },
    });
    const take = (token: string, characterId: string) =>
      call<{ message?: string; error?: string }>(token, `${s.gear}/${potions.id}/take`, 'POST', {
        characterId,
        quantity: 4,
      });
    const results = await Promise.all([
      take(s.member.token, s.characterId),
      take(s.owner.token, recipient.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const loser = results.find((r) => r.status === 400);
    expect(JSON.stringify(loser?.body)).toContain(
      "Couldn't take 4 × Healing potion — only 2 remain.",
    );
    const [left] = await ok<Entry[]>(s.member.token, s.gear);
    expect(left?.quantity).toBe(2);
    const inventories = await Promise.all([
      inventory(s.member.token, s.characterId),
      inventory(s.owner.token, recipient.id),
    ]);
    for (const [i, items] of inventories.entries()) {
      if (results[i]?.status === 200)
        expect(items).toMatchObject([{ name: 'Healing potion', quantity: 4 }]);
      else expect(items).toEqual([]);
    }
  });

  it('needs write access to the character for gives and takes', async () => {
    const s = await setup('access');
    const potions = await ok<Entry>(s.owner.token, s.gear, 'POST', { name: 'Potion', quantity: 2 });
    // The GM may not edit players' sheets unless the campaign allows it.
    const refused = await call(s.owner.token, `${s.gear}/${potions.id}/take`, 'POST', {
      characterId: s.characterId,
    });
    expect(refused.status).toBe(403);
    const item = await addItem(s.member.token, s.characterId, { name: 'Torch' });
    expect(
      (
        await call(s.owner.token, s.gear, 'POST', {
          name: 'Torch',
          from: { characterId: s.characterId, inventoryItemId: item.id },
        })
      ).status,
    ).toBe(403);
    expect(
      await sync(s.owner.token, {
        entityClass: 'campaign_shared_item',
        entityId: potions.id,
        command: 'patch',
        fieldPath: 'take',
        parentId: s.campaignId,
        attemptedValue: { characterId: s.characterId, itemIds: [crypto.randomUUID()] },
      }),
    ).toMatchObject({ status: 'unauthorized' });
    expect((await ok<Entry[]>(s.member.token, s.gear))[0]?.quantity).toBe(2);

    // A character outside the campaign cannot be the destination.
    const elsewhere = await ok<{ id: string }>(s.member.token, '/characters', 'POST', {
      name: 'Solo',
    });
    const outside = await call(s.member.token, `${s.gear}/${potions.id}/take`, 'POST', {
      characterId: elsewhere.id,
    });
    expect(outside.status).toBe(400);
  });
});

describe('equipment ratings over REST and /sync', () => {
  it('keeps TL and superscience independent of LC and preserves owned LC when enforcement is off', async () => {
    const s = await setup('equipment-ratings');
    const rating = { techLevel: { min: 0, max: 2 }, superscience: true, legalityClass: 0 };
    const libraryPath = `/campaigns/${s.campaignId}/library/items`;
    const definition = await ok<{ id: string }>(s.owner.token, libraryPath, 'POST', {
      name: 'Prototype',
      ...rating,
    });
    expect(definition).toMatchObject(rating);
    const existing = await addItem(s.member.token, s.characterId, {
      name: 'Old prototype',
      libraryItemId: definition.id,
      ...rating,
    });
    expect(existing).toMatchObject(rating);
    await ok(s.owner.token, `/campaigns/${s.campaignId}`, 'PATCH', {
      enforceLegalityClass: false,
    });
    const inv = `/characters/${s.characterId}/inventory`;
    const bought = await addItem(s.member.token, s.characterId, {
      name: 'New prototype',
      libraryItemId: definition.id,
      ...rating,
    });
    expect(bought).toMatchObject({ ...rating, legalityClass: null });
    const edited = await ok<{ item: Item }>(s.member.token, `${inv}/${existing.id}`, 'PATCH', {
      legalityClass: null,
      superscience: false,
    });
    expect(edited.item).toMatchObject({ ...rating, superscience: false });
    expect(
      (await call(s.member.token, `${inv}/${existing.id}`, 'PATCH', { legalityClass: '0' })).status,
    ).toBe(422);

    const syncTarget = { entityClass: 'character_inventory', parentId: s.characterId };
    const queuedId = crypto.randomUUID();
    expect(
      (
        await sync(s.member.token, {
          ...syncTarget,
          entityId: queuedId,
          command: 'create',
          attemptedValue: { name: 'Queued prototype', libraryItemId: definition.id, ...rating },
        })
      ).status,
    ).toBe('applied');
    expect(
      (
        await sync(s.member.token, {
          ...syncTarget,
          entityId: existing.id,
          command: 'patch',
          fieldPath: 'legalityClass',
          attemptedValue: 4,
        })
      ).status,
    ).toBe('applied');
    expect(
      (
        await sync(s.member.token, {
          ...syncTarget,
          entityId: existing.id,
          command: 'patch',
          fieldPath: 'techLevel',
          attemptedValue: { min: 8, max: 1 },
        })
      ).status,
    ).toBe('rejected');

    const cursor = await ok<SyncCursorResponse>(s.member.token, '/sync/cursor', 'POST', {
      cursors: [
        { entityClass: 'character_inventory', sinceRevision: 0 },
        { entityClass: 'campaign_library_item', sinceRevision: 0 },
      ],
    });
    const byId = new Map(cursor.changes.map((row) => [row.entityId, row.data]));
    expect(byId.get(queuedId)).toMatchObject({ ...rating, legalityClass: null });
    expect(byId.get(existing.id)).toMatchObject({ ...rating, superscience: false });
    expect(byId.get(definition.id)).toMatchObject(rating);
  });

  it('drops LC from new group stock but preserves it on edits while enforcement is off', async () => {
    const s = await setup('stock-ratings');
    const existing = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'Old stock',
      legalityClass: 0,
    });
    await ok(s.owner.token, `/campaigns/${s.campaignId}`, 'PATCH', {
      enforceLegalityClass: false,
    });
    const added = await ok<Entry>(s.member.token, s.gear, 'POST', {
      name: 'New stock',
      techLevel: { min: 3, max: 3 },
      superscience: true,
      legalityClass: 2,
      details: {
        isContainer: true,
        contents: [
          {
            key: 'a',
            parentKey: null,
            name: 'Lens',
            quantity: 1,
            weightLbs: 1,
            cost: 10,
            legalityClass: 1,
          },
        ],
      },
    });
    expect(added).toMatchObject({
      techLevel: { min: 3, max: 3 },
      superscience: true,
      legalityClass: null,
      details: { contents: [{ name: 'Lens', legalityClass: null }] },
    });
    expect(
      await ok<Entry>(s.member.token, `${s.gear}/${existing.id}`, 'PATCH', { legalityClass: null }),
    ).toMatchObject({ legalityClass: 0 });
    const target = {
      entityClass: 'campaign_shared_item',
      parentId: s.campaignId,
      entityId: existing.id,
      command: 'patch',
    };
    expect(
      (
        await sync(s.member.token, {
          ...target,
          fieldPath: 'legalityClass',
          attemptedValue: 4,
        })
      ).status,
    ).toBe('applied');
    expect(
      (
        await sync(s.member.token, {
          ...target,
          fieldPath: 'techLevel',
          attemptedValue: { min: 9, max: 11 },
        })
      ).status,
    ).toBe('applied');
    const cursor = await pull(s.member.token);
    expect(cursor.changes.find((row) => row.entityId === existing.id)?.data).toMatchObject({
      techLevel: { min: 9, max: 11 },
      legalityClass: 0,
    });
  });
});

describe('group gear over /sync', () => {
  it('never repeats a transfer after its destination has left the pool or inventory', async () => {
    const s = await setup('replay');
    const source = await addItem(s.member.token, s.characterId, { name: 'Rope', quantity: 10 });
    const entityId = crypto.randomUUID();
    const base = { entityClass: 'campaign_shared_item', parentId: s.campaignId, entityId };
    const give = op({
      ...base,
      command: 'create',
      attemptedValue: {
        name: 'Rope',
        from: { characterId: s.characterId, inventoryItemId: source.id, quantity: 4 },
      },
    });
    const takenId = crypto.randomUUID();
    const take = op({
      ...base,
      command: 'patch',
      fieldPath: 'take',
      attemptedValue: { characterId: s.characterId, quantity: 1, itemIds: [takenId] },
    });
    expect((await sync(s.member.token, give)).status).toBe('applied');
    expect((await sync(s.member.token, take)).status).toBe('applied');
    await ok(s.member.token, `/characters/${s.characterId}/inventory/${takenId}`, 'DELETE');
    expect((await sync(s.member.token, take)).status).toBe('applied');
    expect((await ok<Entry[]>(s.member.token, s.gear))[0]?.quantity).toBe(3);
    await ok(s.owner.token, `${s.gear}/${entityId}`, 'DELETE');
    expect((await sync(s.member.token, give)).status).toBe('applied');
    expect(await ok<Entry[]>(s.member.token, s.gear)).toEqual([]);
    expect(await inventory(s.member.token, s.characterId)).toMatchObject([
      { id: source.id, quantity: 6 },
    ]);
  });

  it('refuses to share newly private notes not present in the confirmed give', async () => {
    const s = await setup('changed');
    const source = await addItem(s.member.token, s.characterId, { name: 'Map', notes: 'Secret' });
    const result = await sync(s.member.token, {
      entityClass: 'campaign_shared_item',
      parentId: s.campaignId,
      entityId: crypto.randomUUID(),
      command: 'create',
      attemptedValue: {
        name: 'Map',
        details: {},
        from: { characterId: s.characterId, inventoryItemId: source.id },
      },
    });
    expect(result.status).toBe('rejected');
    expect(await ok<Entry[]>(s.owner.token, s.gear)).toEqual([]);
    expect(await inventory(s.member.token, s.characterId)).toMatchObject([{ id: source.id }]);
  });

  it('does not take a substitute item when another player has repurposed the entry', async () => {
    const s = await setup('take-changed');
    const seen = await ok<Entry>(s.member.token, s.gear, 'POST', { name: 'Healing potion' });
    await ok(s.owner.token, `${s.gear}/${seen.id}`, 'PATCH', { name: 'Poison' });
    const result = await sync(s.member.token, {
      entityClass: 'campaign_shared_item',
      parentId: s.campaignId,
      entityId: seen.id,
      command: 'patch',
      fieldPath: 'take',
      prevValue: seen,
      attemptedValue: { characterId: s.characterId, quantity: 1, itemIds: [crypto.randomUUID()] },
    });
    expect(result).toMatchObject({
      status: 'rejected',
      reason: 'This item changed. Review it before taking it.',
    });
    expect(await inventory(s.member.token, s.characterId)).toEqual([]);
    expect(await ok<Entry[]>(s.member.token, s.gear)).toMatchObject([
      { name: 'Poison', quantity: 1 },
    ]);
  });

  it('restores current stock instead of deleting more than the player confirmed', async () => {
    const s = await setup('remove-changed');
    const seen = await ok<Entry>(s.member.token, s.gear, 'POST', { name: 'Rope' });
    const current = await ok<Entry>(s.owner.token, `${s.gear}/${seen.id}`, 'PATCH', {
      quantity: 12,
    });
    const remove = {
      entityClass: 'campaign_shared_item',
      parentId: s.campaignId,
      entityId: seen.id,
      command: 'delete',
    };
    expect(await sync(s.member.token, { ...remove, prevValue: seen })).toMatchObject({
      status: 'conflict',
      latestEntity: { quantity: 12 },
    });
    expect((await ok<Entry[]>(s.member.token, s.gear))[0]?.quantity).toBe(12);
    expect((await sync(s.member.token, { ...remove, prevValue: current })).status).toBe('applied');
    expect(await ok<Entry[]>(s.owner.token, s.gear)).toEqual([]);
  });

  it('applies adds, field patches, gives, takes and deletes with REST validation', async () => {
    const s = await setup('sync');
    const base = { entityClass: 'campaign_shared_item', parentId: s.campaignId };
    const ropeId = crypto.randomUUID();
    const created = await sync(s.member.token, {
      ...base,
      entityId: ropeId,
      command: 'create',
      attemptedValue: { name: 'Rope', quantity: 8 },
    });
    expect(created.status).toBe('applied');
    // A replayed create is recognized, not a conflict.
    expect(
      await sync(s.member.token, {
        ...base,
        entityId: ropeId,
        command: 'create',
        attemptedValue: { name: 'Rope', quantity: 8 },
      }),
    ).toMatchObject({ status: 'applied', newRevision: created.newRevision });

    const patched = await sync(s.member.token, {
      ...base,
      entityId: ropeId,
      command: 'patch',
      fieldPath: 'weightLbs',
      attemptedValue: 1.5,
      baseRevision: created.newRevision,
    });
    expect(patched.status).toBe('applied');
    const stale = await sync(s.member.token, {
      ...base,
      entityId: ropeId,
      command: 'patch',
      fieldPath: 'quantity',
      attemptedValue: 5,
      baseRevision: created.newRevision,
    });
    expect(stale).toMatchObject({
      status: 'stale_base',
      latestEntity: { id: ropeId, weightLbs: 1.5, quantity: 8 },
    });

    // S12: the same validation as REST.
    for (const [fieldPath, attemptedValue] of [
      ['quantity', 0],
      ['details', { contents: [] }],
    ] as const) {
      expect(
        (
          await sync(s.member.token, {
            ...base,
            entityId: ropeId,
            command: 'patch',
            fieldPath,
            attemptedValue,
          })
        ).status,
      ).toBe('rejected');
    }
    const badDetails = {
      name: 'Bag',
      details: {
        contents: [
          { key: 'a', parentKey: null, name: 'Apple', quantity: 1, weightLbs: 0, cost: 0 },
        ],
      },
    };
    expect((await call(s.member.token, s.gear, 'POST', badDetails)).status).toBe(422);
    expect(
      await sync(s.member.token, {
        ...base,
        entityId: crypto.randomUUID(),
        command: 'create',
        attemptedValue: badDetails,
      }),
    ).toMatchObject({ status: 'rejected' });
    expect(
      await sync(s.member.token, {
        ...base,
        entityId: ropeId,
        command: 'patch',
        fieldPath: 'take',
        attemptedValue: { characterId: s.characterId },
      }),
    ).toMatchObject({ status: 'rejected', reason: 'itemIds are required' });
    expect(
      await sync(s.member.token, {
        entityClass: 'campaign_shared_item',
        entityId: ropeId,
        command: 'delete',
      }),
    ).toMatchObject({ status: 'rejected' });

    // Give part of a stack, then take it back with client ids; a retried
    // take is recognized and changes nothing.
    const potions = await addItem(s.member.token, s.characterId, { name: 'Potion', quantity: 5 });
    const entryId = crypto.randomUUID();
    expect(
      await sync(s.member.token, {
        ...base,
        entityId: entryId,
        command: 'create',
        attemptedValue: {
          name: 'Potion',
          quantity: 3,
          from: { characterId: s.characterId, inventoryItemId: potions.id, quantity: 3 },
        },
      }),
    ).toMatchObject({ status: 'applied' });
    expect((await inventory(s.member.token, s.characterId))[0]?.quantity).toBe(2);
    const takeOp = op({
      ...base,
      entityId: entryId,
      command: 'patch',
      fieldPath: 'take',
      attemptedValue: { characterId: s.characterId, quantity: 1, itemIds: [crypto.randomUUID()] },
    });
    const first = (
      await ok<{ outcomes: Outcome[] }>(s.member.token, '/sync/operations', 'POST', {
        operations: [takeOp],
      })
    ).outcomes[0];
    const retry = (
      await ok<{ outcomes: Outcome[] }>(s.member.token, '/sync/operations', 'POST', {
        operations: [takeOp],
      })
    ).outcomes[0];
    expect(first?.status).toBe('applied');
    expect(retry).toMatchObject({ status: 'applied', newRevision: first?.newRevision });
    const entries = await ok<Entry[]>(s.member.token, s.gear);
    expect(entries.find((e) => e.id === entryId)?.quantity).toBe(2);
    expect((await inventory(s.member.token, s.characterId)).map((i) => i.quantity).sort()).toEqual([
      1, 2,
    ]);

    const takeAll = await sync(s.member.token, {
      ...base,
      entityId: entryId,
      command: 'patch',
      fieldPath: 'take',
      attemptedValue: { characterId: s.characterId, quantity: 3, itemIds: [crypto.randomUUID()] },
    });
    expect(takeAll).toMatchObject({
      status: 'rejected',
      reason: "Couldn't take 3 × Potion — only 2 remain.",
    });
    expect(
      await sync(s.member.token, { ...base, entityId: ropeId, command: 'delete' }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await sync(s.member.token, { ...base, entityId: ropeId, command: 'delete' }),
    ).toMatchObject({ status: 'applied' });
  });

  it('delivers rows with numbers to members and tombstones on delete, never to outsiders', async () => {
    const s = await setup('cursor');
    const since = (await pull(s.member.token)).nextCursor.campaign_shared_item ?? 0;
    const entry = await ok<Entry>(s.owner.token, s.gear, 'POST', {
      name: 'Lantern',
      weightLbs: 2.5,
      cost: 20,
    });
    const delivered = await pull(s.member.token, since);
    expect(delivered.changes).toContainEqual(
      expect.objectContaining({
        entityClass: 'campaign_shared_item',
        entityId: entry.id,
        command: 'patch',
        data: expect.objectContaining({
          campaignId: s.campaignId,
          weightLbs: 2.5,
          cost: 20,
          revision: entry.revision,
        }),
      }),
    );
    expect((await pull(s.outsider.token, since)).changes.some((c) => c.entityId === entry.id)).toBe(
      false,
    );

    await ok(s.member.token, `${s.gear}/${entry.id}`, 'DELETE');
    const after = await pull(s.member.token, delivered.nextCursor.campaign_shared_item ?? since);
    expect(after.changes).toContainEqual(
      expect.objectContaining({ entityId: entry.id, command: 'delete' }),
    );
    expect((await pull(s.outsider.token, since)).changes.some((c) => c.entityId === entry.id)).toBe(
      false,
    );
  });
});
