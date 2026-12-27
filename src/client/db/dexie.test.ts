/**
 * Dexie v4 migration: local `characters` rows written by the
 * pre-redesign app still carry nonzero `tempSt`/`tempDx`/... scalar
 * fields and no `tempEffects`. Without this migration the adapters'
 * "default missing tempEffects to []" fallback would silently drop an
 * active boost in the offline UI until a cursor pull happened to
 * replace the row (PR #46 review finding).
 *
 * `migrateLegacyTempScalarsRow` is unit-tested directly (fast,
 * deterministic). The full Dexie upgrade chain is also exercised end
 * to end by seeding a raw pre-v4 database and then opening the real
 * `LocalDb` through `getLocalDb()`, which forces Dexie's versionchange
 * upgrade (including our v4 `.upgrade()` step) to run for real.
 */

import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { readDrainableOps, resolveLegacyCampaignDependency } from '../sync/outbox.ts';
import { getLocalDb, migrateLegacyTempScalarsRow, resetLocalDb } from './dexie.ts';

const DB_NAME = 'gurps-pc-local';

it('v17 migrates cached and queued source references while holding unknown intent', async () => {
  await resetLocalDb();
  const campaignId = '0193b3c0-f1f0-7000-8000-00000000b301';
  const destinationCampaignId = '0193b3c0-f1f0-7000-8000-00000000b306';
  const sourceId = '0193b3c0-f1f0-7000-8000-00000000b302';
  const destinationSourceId = '0193b3c0-f1f0-7000-8000-00000000b307';
  const characterId = '0193b3c0-f1f0-7000-8000-00000000b303';
  const traitId = '0193b3c0-f1f0-7000-8000-00000000b304';
  const transferredDefinitionId = '0193b3c0-f1f0-7000-8000-00000000b308';
  const transferredCharacterId = '0193b3c0-f1f0-7000-8000-00000000b309';
  const raceDefinitionId = '0193b3c0-f1f0-7000-8000-00000000b311';
  const lensDefinitionId = '0193b3c0-f1f0-7000-8000-00000000b312';
  const ownedRace = {
    selection: {
      raceId: raceDefinitionId,
      variantKey: null,
      lensIds: [lensDefinitionId],
      formKey: 'water',
    },
    snapshot: {
      name: 'Stonekin · Tidal',
      description: 'Owned form',
      points: 27,
      sources: [
        {
          id: raceDefinitionId,
          campaignId,
          revision: 2,
          key: 'stonekin',
          sourceKey: 'core',
          name: 'Stonekin',
          source: 'Synthetic',
          sourceLocator: '42',
        },
        {
          id: lensDefinitionId,
          campaignId: destinationCampaignId,
          revision: 3,
          key: 'tidal',
          sourceKey: 'core',
          name: 'Tidal',
          source: 'Synthetic',
          sourceLocator: '43',
        },
      ],
      naturalForm: { key: 'natural', name: 'Stonekin', description: null, points: 27 },
      forms: [{ key: 'water', name: 'Stonekin · Tidal', description: null, points: 27 }],
    },
  };
  const legacy = new Dexie(DB_NAME);
  legacy.version(16).stores({
    mediaUploads: 'id, userId, targetId, state',
    mediaManifests: 'id',
    characters: 'id, ownerId, campaignId, updatedAt, revision',
    characterTraits: 'id, characterId, [characterId+kind], updatedAt, revision',
    characterSkills: 'id, characterId, updatedAt, revision',
    characterSpells: 'id, characterId, updatedAt, revision',
    characterLanguages: 'id, characterId, updatedAt, revision',
    characterTechniques: 'id, characterId, updatedAt, revision',
    characterInventory: 'id, characterId, parentId, updatedAt, revision',
    characterCombat: 'characterId, revision',
    campaigns: 'id, ownerId, revision',
    campaignLibrarySources: 'id, campaignId, revision',
    campaignLibraryModifiers: 'id, campaignId, revision',
    campaignLibraryRaces: 'id, campaignId, revision',
    campaignLibraryTraits: 'id, campaignId, revision',
    campaignLibrarySkills: 'id, campaignId, revision',
    campaignLibrarySpells: 'id, campaignId, revision',
    campaignLibraryItems: 'id, campaignId, revision',
    campaignLibraryLanguages: 'id, campaignId, revision',
    campaignLibraryTechniques: 'id, campaignId, revision',
    campaignLibraryStyles: 'id, campaignId, revision',
    campaignLibraryEnchantments: 'id, campaignId, revision',
    campaignLibraryActiveEffects: 'id, campaignId, revision',
    soloEncounters: 'characterId, updatedAt',
    outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
    syncCursors: 'entityClass',
    syncMeta: 'key',
    tombstones: '[entityClass+entityId], revision',
    rejectionToasts: 'id, entityId, dismissedAt',
    syncLog: 'id, occurredAt, direction, result, [direction+occurredAt]',
    syncLogBodies: 'id',
  });
  await legacy.table('characters').put({ id: characterId, campaignId });
  await legacy
    .table('characters')
    .put({ id: transferredCharacterId, campaignId: destinationCampaignId, race: ownedRace });
  await legacy.table('campaignLibrarySources').put({
    id: sourceId,
    campaignId,
    key: 'core',
    name: 'Core Rules',
    abbreviation: 'CR',
    priority: 1,
    revision: 2,
  });
  await legacy.table('campaignLibrarySources').put({
    id: destinationSourceId,
    campaignId: destinationCampaignId,
    key: 'core',
    name: 'Core Rules',
    abbreviation: 'CR',
    priority: 1,
    revision: 2,
  });
  await legacy.table('campaignLibraryTraits').put({
    id: transferredDefinitionId,
    campaignId,
    name: 'Unlinked Definition',
    key: 'unlinked',
    sourceKey: null,
    revision: 3,
  });
  await legacy.table('campaignLibraryRaces').bulkPut([
    {
      id: raceDefinitionId,
      campaignId,
      name: 'Stonekin',
      kind: 'race',
      key: 'stonekin',
      sourceKey: 'core',
      revision: 2,
    },
    {
      id: lensDefinitionId,
      campaignId: destinationCampaignId,
      name: 'Tidal',
      kind: 'lens',
      key: 'tidal',
      sourceKey: 'core',
      revision: 3,
    },
  ]);
  await legacy.table('campaignLibraryTraits').put({
    id: traitId,
    campaignId,
    name: 'Acute Vision',
    key: 'acute-vision',
    sourceKey: 'core',
    calculation: {
      nodes: [
        { op: 'call', reference: { section: 'traits', key: 'Night Vision', sourceKey: 'core' } },
      ],
    },
    revision: 3,
  });
  await legacy.table('characterTraits').put({
    id: '0193b3c0-f1f0-7000-8000-00000000b305',
    characterId,
    sourceKey: 'core',
    revision: 1,
  });
  await legacy.table('characterTraits').put({
    id: '0193b3c0-f1f0-7000-8000-00000000b310',
    characterId: transferredCharacterId,
    libraryMechanics: {
      sourceId: transferredDefinitionId,
      campaignId,
      sourceRevision: 1,
      effects: [],
    },
    pricingResolution: {
      definitionId: transferredDefinitionId,
      sourceKey: null,
      reference: { section: 'traits', key: 'Vision', sourceKey: 'core' },
    },
    revision: 1,
  });
  const queued = (overrides: Record<string, unknown>) => ({
    entityId: traitId,
    entityClass: 'campaign_library_trait',
    command: 'patch',
    status: 'pending',
    parentId: campaignId,
    enqueuedAt: '2026-10-01T00:00:00.000Z',
    attemptCount: 0,
    validationVersion: 1,
    ...overrides,
  });
  await legacy.table('outbox').bulkPut([
    queued({
      clientOpId: 'source-rename',
      entityId: sourceId,
      entityClass: 'campaign_library_source',
      coalesceKey: `${sourceId}|entry`,
      attemptedValue: {
        name: 'Core Rules Revised',
        key: 'core-next',
        abbreviation: 'CR',
        priority: 1,
      },
      prevValue: { name: 'Core Rules', key: 'core', abbreviation: 'CR', priority: 1 },
    }),
    queued({
      clientOpId: 'source-field',
      fieldPath: 'sourceKey',
      coalesceKey: `${traitId}|sourceKey`,
      attemptedValue: 'core-next',
      prevValue: 'core',
    }),
    queued({
      clientOpId: 'whole-entry',
      coalesceKey: `${traitId}|entry`,
      attemptedValue: {
        name: 'Acute Vision revised',
        description: 'Keep this text',
        sourceKey: 'core-next',
        calculation: { reference: { section: 'traits', key: 'Night Vision', sourceKey: 'core' } },
      },
      prevValue: { name: 'Acute Vision', sourceKey: 'core' },
    }),
    queued({
      clientOpId: 'unknown-source',
      fieldPath: 'sourceKey',
      coalesceKey: `${traitId}|sourceKey`,
      attemptedValue: 'unrecognized-book',
      prevValue: 'core',
    }),
    queued({
      clientOpId: 'unknown-whole-entry',
      coalesceKey: `${traitId}|`,
      attemptedValue: {
        name: 'Acute Vision edited',
        sourceKey: 'unrecognized-book',
        calculation: { reference: { section: 'traits', key: 'Night Vision', sourceKey: 'core' } },
      },
      prevValue: { name: 'Acute Vision', sourceKey: 'core' },
    }),
    queued({
      clientOpId: 'race-patch-known',
      entityId: transferredCharacterId,
      entityClass: 'character',
      parentId: transferredCharacterId,
      fieldPath: 'race',
      coalesceKey: `${transferredCharacterId}|race`,
      enqueuedAt: '2026-10-01T00:00:00.000Z',
      attemptedValue: ownedRace,
      prevValue: {
        ...ownedRace,
        snapshot: { ...ownedRace.snapshot, points: 20 },
      },
    }),
    queued({
      clientOpId: 'race-patch-unknown',
      entityId: transferredCharacterId,
      entityClass: 'character',
      parentId: transferredCharacterId,
      fieldPath: 'race',
      coalesceKey: `${transferredCharacterId}|race`,
      enqueuedAt: '2026-10-01T00:00:01.000Z',
      attemptedValue: {
        selection: { raceId: raceDefinitionId, variantKey: null, lensIds: [], formKey: null },
        snapshot: {
          points: 30,
          sources: [
            {
              id: raceDefinitionId,
              campaignId: destinationCampaignId,
              sourceKey: 'unknown-book',
              key: 'stonekin',
            },
          ],
          forms: [{ key: 'giant', points: 30 }],
        },
      },
      prevValue: ownedRace,
    }),
  ]);
  legacy.close();

  const db = getLocalDb();
  await db.open();
  expect(
    (await db.campaignLibrarySources.get(sourceId)) as unknown as Record<string, unknown>,
  ).not.toHaveProperty('key');
  expect(await db.campaignLibraryTraits.get(traitId)).toMatchObject({
    sourceId,
    calculation: { nodes: [{ reference: { sourceId } }] },
  });
  expect(await db.campaignLibraryRaces.get(raceDefinitionId)).toMatchObject({
    id: raceDefinitionId,
    campaignId,
    kind: 'race',
    sourceId,
  });
  expect(await db.campaignLibraryRaces.get(raceDefinitionId)).not.toHaveProperty('sourceKey');
  expect(
    (await db.characterTraits.get('0193b3c0-f1f0-7000-8000-00000000b305')) as unknown as Record<
      string,
      unknown
    >,
  ).toMatchObject({ sourceId });
  expect(await db.characterTraits.get('0193b3c0-f1f0-7000-8000-00000000b310')).toMatchObject({
    libraryMechanics: {
      sourceId: transferredDefinitionId,
      campaignId,
    },
    pricingResolution: {
      definitionId: transferredDefinitionId,
      sourceId: null,
      reference: { section: 'traits', key: 'Vision', sourceId },
    },
  });
  expect(await db.characters.get(transferredCharacterId)).toMatchObject({
    campaignId: destinationCampaignId,
    race: {
      selection: ownedRace.selection,
      snapshot: {
        points: 27,
        sources: [
          { id: raceDefinitionId, campaignId, sourceId },
          {
            id: lensDefinitionId,
            campaignId: destinationCampaignId,
            sourceId: destinationSourceId,
          },
        ],
        naturalForm: { points: 27 },
        forms: [{ key: 'water', points: 27 }],
      },
    },
  });
  expect(await db.outbox.get('source-field')).toMatchObject({
    fieldPath: 'sourceId',
    coalesceKey: `${traitId}|sourceId`,
    attemptedValue: sourceId,
    prevValue: sourceId,
  });
  expect(await db.outbox.get('whole-entry')).toMatchObject({
    attemptedValue: {
      name: 'Acute Vision revised',
      description: 'Keep this text',
      sourceId,
      calculation: { reference: { sourceId } },
    },
    prevValue: { name: 'Acute Vision', sourceId },
  });
  expect(await db.outbox.get('unknown-source')).toMatchObject({
    status: 'pending',
    attemptedValue: null,
    localSourceMigrationUnknown: true,
    localSourceMigrationIntent: { attemptedValue: 'unrecognized-book', prevValue: 'core' },
  });
  expect(await db.outbox.get('unknown-whole-entry')).toMatchObject({
    status: 'pending',
    attemptedValue: {
      name: 'Acute Vision edited',
      sourceId: null,
      calculation: { reference: { section: 'traits', key: 'Night Vision', sourceId } },
    },
    localSourceMigrationUnknown: true,
    localSourceMigrationIntent: {
      attemptedValue: {
        name: 'Acute Vision edited',
        sourceKey: 'unrecognized-book',
        calculation: { reference: { section: 'traits', key: 'Night Vision', sourceKey: 'core' } },
      },
    },
  });
  expect(await db.outbox.get('race-patch-known')).toMatchObject({
    status: 'pending',
    entityId: transferredCharacterId,
    fieldPath: 'race',
    attemptedValue: {
      selection: ownedRace.selection,
      snapshot: {
        points: 27,
        sources: [
          { id: raceDefinitionId, campaignId, sourceId },
          {
            id: lensDefinitionId,
            campaignId: destinationCampaignId,
            sourceId: destinationSourceId,
          },
        ],
        forms: [{ key: 'water', points: 27 }],
      },
    },
    prevValue: { snapshot: { points: 20 } },
  });
  expect(await db.outbox.get('race-patch-unknown')).toMatchObject({
    status: 'pending',
    localSourceMigrationUnknown: true,
    attemptedValue: {
      snapshot: {
        sources: [{ id: raceDefinitionId, campaignId: destinationCampaignId, sourceId: null }],
      },
    },
    localSourceMigrationIntent: {
      attemptedValue: {
        snapshot: {
          sources: [
            { id: raceDefinitionId, campaignId: destinationCampaignId, sourceKey: 'unknown-book' },
          ],
        },
      },
    },
  });
  const queuedIds = (await db.outbox.orderBy('enqueuedAt').toArray()).map((op) => op.clientOpId);
  expect(queuedIds.indexOf('race-patch-known')).toBeLessThan(
    queuedIds.indexOf('race-patch-unknown'),
  );
  expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toContain('race-patch-known');
  expect((await readDrainableOps(50)).map((op) => op.clientOpId)).not.toContain(
    'race-patch-unknown',
  );
  expect((await readDrainableOps(50)).map((op) => op.clientOpId)).not.toContain(
    'unknown-whole-entry',
  );
  expect((await readDrainableOps(50)).map((op) => op.clientOpId)).not.toContain('unknown-source');
});

it('v23 preserves cached maneuvers and their cursor when adding build storage', async () => {
  await resetLocalDb();
  const legacy = new Dexie(DB_NAME);
  legacy.version(22).stores({
    campaignLibraryManeuvers: 'id, campaignId, revision',
    syncCursors: 'entityClass',
  });
  const maneuver = { id: 'brace', campaignId: 'campaign', name: 'Brace', revision: 42 };
  await legacy.table('campaignLibraryManeuvers').put(maneuver);
  const cursor = { entityClass: 'campaign_library_maneuver', revision: 42 };
  await legacy.table('syncCursors').put(cursor);
  legacy.close();

  const db = getLocalDb();
  expect(await db.campaignLibraryManeuvers.where({ campaignId: 'campaign' }).toArray()).toEqual([
    maneuver,
  ]);
  expect(await db.syncCursors.get('campaign_library_maneuver')).toEqual(cursor);
});

it('v21 gives cached and queued loadouts their mode and include defaults', async () => {
  await resetLocalDb();
  const legacy = new Dexie(DB_NAME);
  legacy.version(20).stores({
    characterLoadouts: 'id, characterId, updatedAt, revision',
    outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
  });
  await legacy.table('characterLoadouts').bulkPut([
    { id: 'legacy', characterId: 'char', name: 'Melee', itemIds: [], revision: 1 },
    {
      id: 'current',
      characterId: 'char',
      name: 'Potions',
      mode: 'partial',
      itemIds: [],
      includedLoadoutIds: ['other'],
      revision: 1,
    },
  ]);
  const queued = (clientOpId: string, overrides: Record<string, unknown>) => ({
    clientOpId,
    entityClass: 'character_loadout',
    entityId: 'legacy',
    parentId: 'char',
    status: 'pending',
    enqueuedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  });
  await legacy.table('outbox').bulkPut([
    queued('mode', { command: 'patch', fieldPath: 'mode', attemptedValue: 'partial' }),
    queued('rename', {
      command: 'patch',
      fieldPath: 'name',
      attemptedValue: 'Duel',
      prevValue: 'Melee',
    }),
    queued('create', {
      entityId: 'new',
      command: 'create',
      attemptedValue: { name: 'Travel', itemIds: [] },
    }),
    queued('delete', {
      entityId: 'gone',
      command: 'delete',
      prevValue: { id: 'gone', name: 'Old', itemIds: [] },
    }),
    queued('inventory', {
      entityClass: 'character_inventory',
      entityId: 'item',
      command: 'patch',
      fieldPath: 'mode',
    }),
  ]);
  legacy.close();
  const db = getLocalDb();
  await db.open();
  expect(await db.characterLoadouts.get('legacy')).toMatchObject({
    mode: 'complete',
    includedLoadoutIds: [],
  });
  expect(await db.characterLoadouts.get('current')).toMatchObject({
    mode: 'partial',
    includedLoadoutIds: ['other'],
  });
  expect((await db.outbox.get('mode'))?.prevValue).toBe('complete');
  expect((await db.outbox.get('rename'))?.prevValue).toBe('Melee');
  expect((await db.outbox.get('create'))?.attemptedValue).toEqual({
    name: 'Travel',
    itemIds: [],
    mode: 'complete',
    includedLoadoutIds: [],
  });
  expect((await db.outbox.get('delete'))?.prevValue).toMatchObject({
    mode: 'complete',
    includedLoadoutIds: [],
  });
  expect((await db.outbox.get('inventory'))?.prevValue).toBeUndefined();
});

it('v13 upgrades cached and queued weapon Range values before offline reads', async () => {
  await resetLocalDb();
  const legacy = new Dexie(DB_NAME);
  legacy.version(12).stores({
    characterInventory: 'id, characterId, parentId, updatedAt, revision',
    campaignLibraryItems: 'id, campaignId, revision',
    outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
  });
  const weaponData = {
    skill: 'Bow',
    ranged: { range: 'x10/x15' },
    modes: [{ key: 'primary', name: 'Primary', skill: 'Bow', ranged: { range: 'x10/x15' } }],
  };
  await legacy
    .table('characterInventory')
    .put({ id: 'old-item', characterId: 'char', revision: 1, weaponData });
  await legacy
    .table('campaignLibraryItems')
    .put({ id: 'old-library-item', campaignId: 'campaign', revision: 1, weaponData });
  await legacy.table('outbox').put({
    clientOpId: 'old-op',
    entityClass: 'character_inventory',
    entityId: 'old-item',
    command: 'patch',
    fieldPath: 'weaponData',
    attemptedValue: weaponData,
    prevValue: weaponData,
    status: 'pending',
    enqueuedAt: '2026-01-01T00:00:00Z',
  });
  legacy.close();
  const db = getLocalDb();
  await db.open();
  const expected = {
    kind: 'st_multiplier',
    halfDamageFactor: 10,
    maxFactor: 15,
    strengthSource: 'weapon',
  };
  const cached = (await db.characterInventory.get('old-item'))?.weaponData as
    | { ranged?: { range?: unknown } }
    | undefined;
  expect(cached?.ranged?.range).toEqual(expected);
  const libraryCached = (await db.campaignLibraryItems.get('old-library-item'))?.weaponData as
    | { modes?: Array<{ ranged?: { range?: unknown } }> }
    | undefined;
  expect(libraryCached?.modes?.[0]?.ranged?.range).toEqual(expected);
  const queued = await db.outbox.get('old-op');
  expect((queued?.attemptedValue as { ranged: { range: unknown } }).ranged.range).toEqual(expected);
  expect((queued?.prevValue as { ranged: { range: unknown } }).ranged.range).toEqual(expected);
});

it.each(['applied', 'rejected'] as const)(
  'v10 sequences an intermediate-campaign create when its prerequisite is %s',
  async (outcome) => {
    await resetLocalDb();
    const a = '0193b3c0-f1f0-7000-8000-000000000001';
    const b = '0193b3c0-f1f0-7000-8000-000000000002';
    const c = '0193b3c0-f1f0-7000-8000-000000000003';
    const source = '0193b3c0-f1f0-7000-8000-000000000004';
    const legacy = new Dexie(DB_NAME);
    legacy.version(9).stores({ outbox: 'clientOpId', characters: 'id', characterTraits: 'id' });
    await legacy.table('characters').put({ id: 'character', campaignId: c });
    await legacy.table('characterTraits').put({
      id: 'middle',
      name: 'Saved addition',
      revision: -1,
      libraryMechanics: { sourceId: source, campaignId: b, sourceRevision: 1, effects: [] },
    });
    const first = {
      clientOpId: 'first',
      entityId: 'character',
      entityClass: 'character',
      command: 'patch',
      fieldPath: 'campaignId',
      prevValue: a,
      attemptedValue: b,
      status: 'in_flight',
      enqueuedAt: '2026-09-10T00:00:00Z',
    };
    await legacy.table('outbox').bulkPut([
      first,
      {
        ...first,
        clientOpId: 'second',
        prevValue: b,
        attemptedValue: c,
        status: 'pending',
        enqueuedAt: '2026-09-10T00:00:02Z',
      },
      {
        clientOpId: 'middle',
        entityId: 'middle',
        parentId: 'character',
        entityClass: 'character_trait',
        command: 'create',
        attemptedValue: { libraryTraitId: source },
        status: 'pending',
        enqueuedAt: '2026-09-10T00:00:01Z',
      },
    ]);
    legacy.close();
    const db = getLocalDb();
    await db.open();
    expect((await db.outbox.get('middle'))?.localRequiredCampaignId).toBe(b);
    expect(await readDrainableOps(50)).toEqual([]);
    await db.outbox.update('first', { status: 'pending' });
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['first']);
    if (outcome === 'rejected') {
      await db.outbox.bulkDelete(['first', 'second']);
      await db.characters.update('character', { campaignId: a });
      expect(await readDrainableOps(50)).toEqual([]);
      expect((await db.outbox.get('middle'))?.localCampaignDependencyUnknown).toBe(true);
      expect((await db.characterTraits.get('middle'))?.name).toBe('Saved addition');
      await expect(resolveLegacyCampaignDependency('middle', true)).rejects.toThrow(
        /Move the character/,
      );
      await db.outbox.put({
        ...first,
        status: 'pending',
        coalesceKey: 'character|campaignId',
        validationVersion: 1,
        attemptCount: 0,
      } as never);
      await db.characters.update('character', { campaignId: b });
      await resolveLegacyCampaignDependency('middle', true);
      expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['first']);
    }
    await db.outbox.delete('first');
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['middle']);
    db.close();
    await db.open();
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['middle']);
    await db.outbox.delete('middle');
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(
      outcome === 'applied' ? ['second'] : [],
    );
  },
);

it.each(['pending', 'in_flight', 'transient_retry'] as const)(
  'v10 restores pre-upgrade create ordering around a %s campaign assignment',
  async (status) => {
    await resetLocalDb();
    const legacy = new Dexie(DB_NAME);
    legacy.version(9).stores({ outbox: 'clientOpId', characterTraits: 'id', characters: 'id' });
    await legacy.table('characters').put({ id: 'character', campaignId: 'B' });
    const create = (id: string, time: string, parentId = 'character') => ({
      clientOpId: id,
      entityId: id,
      parentId,
      entityClass: 'character_trait',
      command: 'create',
      status: 'pending',
      enqueuedAt: time,
      attemptedValue: { name: id, libraryTraitId: id },
    });
    await legacy.table('outbox').bulkPut([
      create('earlier', '2026-09-10T00:00:00.000Z'),
      {
        clientOpId: 'assignment',
        entityId: 'character',
        entityClass: 'character',
        command: 'patch',
        fieldPath: 'campaignId',
        prevValue: 'A',
        attemptedValue: 'B',
        status,
        enqueuedAt: '2026-09-10T00:00:01.000Z',
        localCampaignTransferUndo: [
          {
            store: 'characterTraits',
            entityId: 'earlier',
            campaignId: 'A',
            before: { libraryTraitId: 'earlier' },
            after: { libraryTraitId: null },
          },
        ],
      },
      create('later', '2026-09-10T00:00:02.000Z'),
      create('ambiguous', '2026-09-10T00:00:01.000Z'),
      create('unrelated', '2026-09-10T00:00:02.000Z', 'other'),
      {
        ...create('explicit', '2026-09-10T00:00:02.000Z'),
        localWaitForCampaignAssignment: false,
      },
    ]);
    await legacy
      .table('characterTraits')
      .put({ id: 'later', name: 'My unsaved trait', revision: -1 });
    legacy.close();
    const db = getLocalDb();
    await db.open();
    expect((await db.outbox.get('earlier'))?.localWaitForCampaignAssignment).toBe(false);
    expect((await db.outbox.get('later'))?.localWaitForCampaignAssignment).toBe(true);
    expect((await db.outbox.get('unrelated'))?.localWaitForCampaignAssignment).toBe(false);
    expect((await db.outbox.get('explicit'))?.localWaitForCampaignAssignment).toBe(false);
    expect((await db.characterTraits.get('later'))?.name).toBe('My unsaved trait');
    expect((await db.outbox.get('ambiguous'))?.localCampaignDependencyUnknown).toBe(true);
    expect((await readDrainableOps(50)).map((op) => op.clientOpId).sort()).toEqual([
      ...(status === 'in_flight' ? [] : ['earlier']),
      'explicit',
      'unrelated',
    ]);
    await db.outbox.update('assignment', { status: 'pending' });
    expect((await readDrainableOps(50)).map((op) => op.clientOpId).sort()).toEqual([
      'earlier',
      'explicit',
      'unrelated',
    ]);
    await db.outbox.bulkDelete(['earlier', 'explicit', 'unrelated']);
    // A request interrupted by upgrade is reset for replay at bootstrap.
    await db.outbox.update('assignment', { status: 'pending' });
    expect(await readDrainableOps(50)).toEqual([]);
    db.close();
    await db.open();
    expect((await db.outbox.get('ambiguous'))?.localCampaignDependencyUnknown).toBe(true);
    await resolveLegacyCampaignDependency('ambiguous', true);
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['assignment']);
    db.close();
    await db.open();
    expect((await db.outbox.get('later'))?.localWaitForCampaignAssignment).toBe(true);
    await db.outbox.delete('assignment');
    expect((await readDrainableOps(50)).map((op) => op.clientOpId)).toEqual(['ambiguous', 'later']);
    expect((await db.outbox.get('later'))?.attemptedValue).toEqual({
      name: 'later',
      libraryTraitId: 'later',
    });
  },
);

it('v9 backfills only trait/skill declarations while retaining rows, pending edits and other cursors', async () => {
  await resetLocalDb();
  const legacy = new Dexie(DB_NAME);
  legacy.version(8).stores({
    characterTraits: 'id, characterId, [characterId+kind], updatedAt, revision',
    outbox: 'clientOpId',
    syncCursors: 'entityClass',
  });
  await legacy
    .table('characterTraits')
    .put({ id: 'trait', characterId: 'character', kind: 'advantage', name: 'Owned' });
  await legacy.table('outbox').put({
    clientOpId: 'pending',
    entityClass: 'character',
    entityId: 'character',
    command: 'patch',
    fieldPath: 'name',
    attemptedValue: 'My edit',
  });
  await legacy.table('syncCursors').bulkPut(
    ['character', 'character_trait', 'character_skill'].map((entityClass) => ({
      entityClass,
      revision: 20,
    })),
  );
  legacy.close();
  const db = getLocalDb();
  await db.open();
  expect(await db.syncCursors.toArray()).toEqual([{ entityClass: 'character', revision: 20 }]);
  expect((await db.characterTraits.get('trait'))?.name).toBe('Owned');
  expect((await db.outbox.get('pending'))?.attemptedValue).toBe('My edit');
  expect(
    await db.characterTraits.where('[characterId+kind]').equals(['character', 'advantage']).count(),
  ).toBe(1);
});

afterEach(async () => {
  await resetLocalDb();
});

describe('migrateLegacyTempScalarsRow', () => {
  it('synthesizes a manual effect from nonzero legacy scalars and drops the legacy keys', () => {
    const row: Record<string, unknown> = {
      id: 'c1',
      tempSt: 2,
      tempDx: 0,
      tempHpMod: -3,
      tempWillMod: 0,
    };
    migrateLegacyTempScalarsRow(row);
    expect(row.tempEffects).toEqual([
      { id: 'manual', name: 'Manual adjustment', mods: { st: 2, hp: -3 } },
    ]);
    expect(row.tempSt).toBeUndefined();
    expect(row.tempDx).toBeUndefined();
    expect(row.tempHpMod).toBeUndefined();
    expect(row.tempWillMod).toBeUndefined();
  });

  it('produces an empty array when every legacy scalar is zero or absent', () => {
    const row: Record<string, unknown> = { id: 'c2', tempSt: 0 };
    migrateLegacyTempScalarsRow(row);
    expect(row.tempEffects).toEqual([]);
    expect(row.tempSt).toBeUndefined();
  });

  it('covers every legacy axis mapping from migration 0017', () => {
    const row: Record<string, unknown> = {
      id: 'c3',
      tempSt: 1,
      tempDx: 2,
      tempIq: 3,
      tempHt: 4,
      tempHpMod: 5,
      tempWillMod: 6,
      tempPerMod: 7,
      tempFpMod: 8,
      tempSpeedQuarterMod: 9,
      tempMoveMod: 10,
    };
    migrateLegacyTempScalarsRow(row);
    expect(row.tempEffects).toEqual([
      {
        id: 'manual',
        name: 'Manual adjustment',
        mods: {
          st: 1,
          dx: 2,
          iq: 3,
          ht: 4,
          hp: 5,
          will: 6,
          per: 7,
          fp: 8,
          speedQuarter: 9,
          move: 10,
        },
      },
    ]);
  });

  it('leaves an already-migrated row (tempEffects present) untouched, but still sweeps legacy keys', () => {
    const existing = [{ id: 'e1', name: 'Might', mods: { st: 2 } }];
    const row: Record<string, unknown> = { id: 'c4', tempEffects: existing, tempSt: 5 };
    migrateLegacyTempScalarsRow(row);
    expect(row.tempEffects).toBe(existing);
    expect(row.tempSt).toBeUndefined();
  });
});

describe('LocalDb v4 upgrade (integration)', () => {
  it('migrates a legacy-shaped character row when the real LocalDb opens', async () => {
    // Seed a "pre-redesign" database at v3 -- mirrors dexie.ts's v1-v3
    // `.stores()` calls verbatim so the upgrade chain that `getLocalDb()`
    // triggers below is the real one, not a synthetic shortcut.
    const legacy = new Dexie(DB_NAME);
    legacy.version(1).stores({
      characters: 'id, ownerId, campaignId, updatedAt, revision',
      characterTraits: 'id, characterId, [characterId+kind], updatedAt, revision',
      characterSkills: 'id, characterId, updatedAt, revision',
      characterInventory: 'id, characterId, parentId, updatedAt, revision',
      characterCombat: 'characterId, revision',
      campaigns: 'id, ownerId, revision',
      outbox: 'clientOpId, status, coalesceKey, enqueuedAt, [status+enqueuedAt]',
      syncCursors: 'entityClass',
      syncMeta: 'key',
      tombstones: '[entityClass+entityId], revision',
      rejectionToasts: 'id, entityId, dismissedAt',
    });
    legacy.version(2).stores({
      characterSpells: 'id, characterId, updatedAt, revision',
    });
    legacy.version(3).stores({
      outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
    });
    await legacy.open();
    await legacy.table('characters').put({
      id: 'legacy-char',
      ownerId: 'owner-1',
      campaignId: null,
      name: 'Legacy Hero',
      st: 10,
      dx: 10,
      iq: 10,
      ht: 10,
      hpMod: 0,
      willMod: 0,
      perMod: 0,
      fpMod: 0,
      speedQuarterMod: 0,
      moveMod: 0,
      tempSt: 2,
      tempHpMod: -3,
      dismissedWarnings: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      revision: 3,
    });
    legacy.close();

    // Opening the real LocalDb (version 4) forces Dexie's versionchange
    // upgrade chain to run, including our v4 `.upgrade()` step.
    const db = getLocalDb();
    const row = (await db.characters.get('legacy-char')) as unknown as Record<string, unknown>;
    expect(row.tempEffects).toEqual([
      { id: 'manual', name: 'Manual adjustment', mods: { st: 2, hp: -3 } },
    ]);
    expect(row.tempSt).toBeUndefined();
    expect(row.tempHpMod).toBeUndefined();
    // Untouched fields survive the upgrade.
    expect(row.name).toBe('Legacy Hero');
  });
});
