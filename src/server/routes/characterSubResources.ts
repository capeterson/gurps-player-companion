import { promotedInventoryLocation } from '../../shared/domain/inventoryAvailability.ts';
import { storedAfter } from '../../shared/domain/rollSituations.ts';
import {
  assertEmptyInventoryContainer,
  assertInventoryContainer,
  enforceEquippedOnPlayer,
} from '../services/inventoryContainment.ts';
/**
 * Sub-resource CRUD for a character: traits, skills, inventory, combat.
 *
 * All routes require an authenticated user; reads need character access
 * (owner or campaign member), writes need the owner.  Each mutating
 * endpoint also returns the freshly-recomputed `characterDetail` so the
 * client can refresh derived stats and warnings in a single round-trip.
 */

import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { type CharacterDetail, characterDetail } from '../../shared/schemas/character.ts';
import { combatStateOut, combatStateUpdate } from '../../shared/schemas/combat.ts';
import { uuid } from '../../shared/schemas/common.ts';
import {
  inventoryItemCreate,
  inventoryItemOut,
  inventoryItemUpdate,
} from '../../shared/schemas/inventory.ts';
import { languageOut, languageUpdate } from '../../shared/schemas/language.ts';
import { skillOut, skillUpdate } from '../../shared/schemas/skill.ts';
import { spellOut, spellUpdate } from '../../shared/schemas/spell.ts';
import { techniqueOut, techniqueUpdate } from '../../shared/schemas/technique.ts';
import { traitOut, traitUpdate } from '../../shared/schemas/trait.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { assertWrite, loadCharacterOr403 } from '../auth/permissions.ts';
import { withAudit } from '../db/auditContext.ts';
import type { getDb } from '../db/client.ts';
import { characters, inventoryItems } from '../db/schema.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import {
  type AnyLibraryLinkedChild,
  LIBRARY_LINKED_CHILDREN,
  type LibraryLinkedChildConfig,
  deleteCharacterChild,
  insertCharacterChild,
  updateCharacterChild,
} from '../services/characterChildren.ts';
import {
  buildLanguageOut,
  buildTraitOut,
  loadCharacterDetail,
} from '../services/characterSummary.ts';
import { writeCombatState } from '../services/combatState.ts';
import { inventoryInsertValues } from '../services/entityWrites.ts';
import {
  lockLibraryReferenceScope,
  prepareLibraryReference,
} from '../services/libraryReferences.ts';
import { buildPatchSet } from '../services/patchSet.ts';

const router = createOpenApiApp();
router.use('/characters/*', requireActiveUser);

/** Shared write gate for REST character subresources. */
async function loadWritableCharacter(id: string, userId: string) {
  const access = await loadCharacterOr403(id, userId);
  assertWrite(access);
  return access;
}

async function withWritableCharacterAudit<T>(
  id: string,
  userId: string,
  write: Parameters<typeof withAudit<T>>[2],
): Promise<T> {
  await loadWritableCharacter(id, userId);
  return withAudit(userId, undefined, write);
}

// ===================== LIBRARY-LINKED CHILDREN =====================

type ChildWrite = 'created' | 'updated';

// Hono widens the computed UUID key to a string index. Both validated keys are required.
function childIds<K extends string>(
  params: Record<'id' | K, string>,
  paramName: K,
): { id: string; childId: string } {
  return { id: params.id, childId: params[paramName] };
}

function registerLinkedChild<
  TTable extends AnyLibraryLinkedChild['table'],
  TCreate,
  TResponse extends { character: CharacterDetail },
>(
  child: LibraryLinkedChildConfig<TTable, TCreate>,
  route: {
    name: Exclude<keyof TResponse, 'character'> & string;
    title: string;
    update: z.ZodType<{ [K in keyof TCreate]?: TCreate[K] | undefined }>;
    response: z.ZodType<TResponse>;
    project: (
      row: TTable['$inferSelect'],
      character: CharacterDetail,
      write: ChildWrite,
    ) => NoInfer<TResponse>;
  },
) {
  const { name, title, update, response, project } = route;
  const path = `/characters/{id}/${child.referenceKind}`;
  const paramName = `${name}Id`;
  const itemPath = `${path}/{${paramName}}`;
  const itemParams = z.object({ id: uuid, [paramName]: uuid });
  const errors = {
    403: errorResponse('Forbidden'),
    404: errorResponse('Not found'),
  };
  const writeErrors = {
    ...errors,
    503: errorResponse('Character campaign changed; retry this edit'),
  };
  const content = { 'application/json': { schema: response } };

  router.openapi(
    createRoute({
      method: 'post',
      path,
      tags: ['characters'],
      security: [{ bearerAuth: [] }],
      summary: `Add a ${name} to a character (owner only)`,
      request: {
        params: z.object({ id: uuid }),
        body: { required: true, content: { 'application/json': { schema: child.createSchema } } },
      },
      responses: {
        201: {
          description: `${title} created — response includes the refreshed character`,
          content,
        },
        ...writeErrors,
      },
    }),
    async (c) => {
      const userId = c.get('user').id;
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const created = await withWritableCharacterAudit(id, userId, (tx) =>
        insertCharacterChild(tx, userId, child, id, body),
      );
      const character = await loadCharacterDetail(id, undefined, userId);
      return c.json(project(created, character, 'created'), 201);
    },
  );

  router.openapi(
    createRoute({
      method: 'patch',
      path: itemPath,
      tags: ['characters'],
      security: [{ bearerAuth: [] }],
      summary: `Update a ${name} (owner only)`,
      request: {
        params: itemParams,
        body: { required: true, content: { 'application/json': { schema: update } } },
      },
      responses: {
        200: { description: `Updated ${name} + refreshed character`, content },
        ...writeErrors,
      },
    }),
    async (c) => {
      const userId = c.get('user').id;
      const { id, childId } = childIds(c.req.valid('param'), paramName);
      const body = c.req.valid('json');
      const updated = await withWritableCharacterAudit(id, userId, (tx) =>
        updateCharacterChild(tx, userId, child, id, childId, buildPatchSet(body)),
      );
      if (!updated) throw new HTTPException(404, { message: `${name} not found` });
      const character = await loadCharacterDetail(id, undefined, userId);
      return c.json(project(updated, character, 'updated'), 200);
    },
  );

  router.openapi(
    createRoute({
      method: 'delete',
      path: itemPath,
      tags: ['characters'],
      security: [{ bearerAuth: [] }],
      summary: `Delete a ${name} (owner only)`,
      request: { params: itemParams },
      responses: {
        200: {
          description: 'Refreshed character (after deletion)',
          content: { 'application/json': { schema: characterDetail } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const userId = c.get('user').id;
      const { id, childId } = childIds(c.req.valid('param'), paramName);
      const removed = await withWritableCharacterAudit(id, userId, (tx) =>
        deleteCharacterChild(tx, child, id, childId),
      );
      if (!removed) throw new HTTPException(404, { message: `${name} not found` });
      return c.json(await loadCharacterDetail(id, undefined, userId), 200);
    },
  );
}

// Skills, spells and techniques need the levels resolved against the refreshed sheet.
function fromDetail<T extends { id: string }>(
  rows: readonly T[],
  id: string,
  name: 'skill' | 'spell' | 'technique',
  write: ChildWrite,
): T {
  const found = rows.find((row) => row.id === id);
  if (found) return found;
  if (name === 'technique') throw new HTTPException(404, { message: 'technique not found' });
  throw new HTTPException(500, { message: `${write} ${name} missing from detail` });
}

registerLinkedChild(LIBRARY_LINKED_CHILDREN.character_trait, {
  name: 'trait',
  title: 'Trait',
  update: traitUpdate,
  response: z.object({ trait: traitOut, character: characterDetail }),
  project: (row, character) => ({ trait: buildTraitOut(row), character }),
});

registerLinkedChild(LIBRARY_LINKED_CHILDREN.character_skill, {
  name: 'skill',
  title: 'Skill',
  update: skillUpdate,
  response: z.object({ skill: skillOut, character: characterDetail }),
  project: (row, character, write) => ({
    skill: fromDetail(character.skills, row.id, 'skill', write),
    character,
  }),
});

registerLinkedChild(LIBRARY_LINKED_CHILDREN.character_spell, {
  name: 'spell',
  title: 'Spell',
  update: spellUpdate,
  response: z.object({ spell: spellOut, character: characterDetail }),
  project: (row, character, write) => ({
    spell: fromDetail(character.spells, row.id, 'spell', write),
    character,
  }),
});

registerLinkedChild(LIBRARY_LINKED_CHILDREN.character_language, {
  name: 'language',
  title: 'Language',
  update: languageUpdate,
  response: z.object({ language: languageOut, character: characterDetail }),
  project: (row, character) => ({ language: buildLanguageOut(row), character }),
});

registerLinkedChild(LIBRARY_LINKED_CHILDREN.character_technique, {
  name: 'technique',
  title: 'Technique',
  update: techniqueUpdate,
  response: z.object({ technique: techniqueOut, character: characterDetail }),
  project: (row, character, write) => ({
    technique: fromDetail(character.techniques, row.id, 'technique', write),
    character,
  }),
});

// ===================== INVENTORY =====================

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/**
 * Reject a `parentId` that doesn't belong to this character.  Without
 * this check a write could create cross-character parent links and
 * later mutations on the parent would touch the other character's tree.
 *
 * Runs against the supplied tx so it can share locks with the
 * surrounding transaction.
 */
async function assertParentBelongsToCharacter(
  tx: Tx,
  parentId: string,
  characterId: string,
): Promise<void> {
  await assertInventoryContainer(tx, parentId, characterId);
}

/**
 * Reject a parent change that would form a cycle.  Walking ancestors
 * up from the proposed parent: if we ever reach `itemId`, the new
 * parent is a descendant of the item being patched, so applying the
 * change would create a cycle.  `computeWeights` only seeds roots
 * from rows whose `parentId` is null, so a cycle silently drops the
 * whole subtree out of encumbrance — must be caught at write time.
 *
 * MUST run inside a transaction that has already locked the character
 * row FOR UPDATE.  Without that lock, two concurrent parent changes
 * (e.g. set A.parent=B and B.parent=A) can each pass their check
 * against pre-write state and then both commit a cycle.
 */
async function assertNoParentCycle(
  tx: Tx,
  proposedParentId: string,
  itemId: string,
  characterId: string,
): Promise<void> {
  const seen = new Set<string>();
  let current: string | null = proposedParentId;
  while (current !== null) {
    if (current === itemId) {
      throw new HTTPException(400, {
        message: 'parent change would create an inventory cycle',
      });
    }
    if (seen.has(current)) {
      // Pre-existing cycle in the data; don't loop forever.
      throw new HTTPException(400, { message: 'detected existing inventory cycle' });
    }
    seen.add(current);
    const [row] = await tx
      .select({ parentId: inventoryItems.parentId })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, current), eq(inventoryItems.characterId, characterId)));
    if (!row) break;
    current = row.parentId;
  }
}

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/inventory',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Add an inventory item (owner only)',
    description:
      'Add an inventory item (owner only). Equipped means worn or wielded, so an equipped item must be on the player: at the root with `worn` true and no external location, or inside a container on the player. Omitted `worn` defaults to true for an equipped root item.',
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: inventoryItemCreate } } },
    },
    responses: {
      201: {
        description: 'Item created — response includes the refreshed character',
        content: {
          'application/json': {
            schema: z.object({ item: inventoryItemOut, character: characterDetail }),
          },
        },
      },
      400: errorResponse('Invalid inventory containment or equipped item off the player'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const created = await withWritableCharacterAudit(id, user.id, async (tx) => {
      // Hold a row lock on the character so concurrent inventory tree
      // changes for this character serialize.  Without it two parent
      // changes can each pass their own pre-checks against pre-write
      // state and then both commit a cycle.
      await lockLibraryReferenceScope(tx, id, user.id);
      if (body.parentId) await assertParentBelongsToCharacter(tx, body.parentId, id);
      // POST has no descendants yet, so no cycle check is needed here —
      // a fresh row's id can't appear in any existing parent chain.
      const [row] = await tx
        .insert(inventoryItems)
        .values(
          await prepareLibraryReference(
            tx,
            user.id,
            id,
            'items',
            inventoryInsertValues(body, { characterId: id }),
          ),
        )
        .returning();
      if (row) await enforceEquippedOnPlayer(tx, id, row.equipped ? [row.id] : []);
      return row;
    });
    if (!created) throw new HTTPException(500, { message: 'insert failed' });
    const character = await loadCharacterDetail(id, undefined, user.id);
    const item = character.inventory.find((candidate) => candidate.id === created.id);
    if (!item) throw new HTTPException(500, { message: 'created item missing from detail' });
    return c.json(
      {
        item,
        character,
      },
      201,
    );
  },
);

router.openapi(
  createRoute({
    method: 'patch',
    path: '/characters/{id}/inventory/{itemId}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Update an inventory item (owner only)',
    description:
      'Update an inventory item (owner only). Equipping an item that is not on the player is rejected; moving an item off the player unequips it and its contents.',
    request: {
      params: z.object({ id: uuid, itemId: uuid }),
      body: { required: true, content: { 'application/json': { schema: inventoryItemUpdate } } },
    },
    responses: {
      200: {
        description: 'Updated item + refreshed character',
        content: {
          'application/json': {
            schema: z.object({ item: inventoryItemOut, character: characterDetail }),
          },
        },
      },
      400: errorResponse('Invalid inventory containment or equipped item off the player'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, itemId } = c.req.valid('param');
    const body = c.req.valid('json');
    await loadWritableCharacter(id, user.id);
    if (body.parentId !== undefined && body.parentId !== null && body.parentId === itemId) {
      throw new HTTPException(400, { message: 'an item cannot be its own parent' });
    }
    // numeric columns expect strings (drizzle decimal).
    const updates = buildPatchSet(body, {
      stringifyKeys: ['weightLbs', 'cost', 'hideawayCapacityLbs'],
    });
    // Wrap parent-validation + cycle-check + update in one transaction
    // with a pessimistic lock on the character row.  This serializes
    // all parent changes for this character so two concurrent calls
    // can't each pass their own pre-checks against pre-write state and
    // then both commit a cycle.
    const updated = await withAudit(user.id, undefined, async (tx) => {
      await lockLibraryReferenceScope(tx, id, user.id);
      if (body.parentId !== undefined && body.parentId !== null) {
        await assertParentBelongsToCharacter(tx, body.parentId, id);
        await assertNoParentCycle(tx, body.parentId, itemId, id);
      }
      if (body.isContainer === false) await assertEmptyInventoryContainer(tx, itemId, id);
      const [row] = await tx
        .update(inventoryItems)
        .set(await prepareLibraryReference(tx, user.id, id, 'items', updates, itemId))
        .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.characterId, id)))
        .returning();
      if (row) await enforceEquippedOnPlayer(tx, id, body.equipped === true ? [row.id] : []);
      return row;
    });
    if (!updated) throw new HTTPException(404, { message: 'item not found' });
    const character = await loadCharacterDetail(id, undefined, user.id);
    const item = character.inventory.find((candidate) => candidate.id === updated.id);
    if (!item) throw new HTTPException(500, { message: 'updated item missing from detail' });
    return c.json(
      {
        item,
        character,
      },
      200,
    );
  },
);

router.openapi(
  createRoute({
    method: 'delete',
    path: '/characters/{id}/inventory/{itemId}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Delete an inventory item (owner only). Children are reparented to the item parent.',
    request: { params: z.object({ id: uuid, itemId: uuid }) },
    responses: {
      200: {
        description: 'Refreshed character (after deletion)',
        content: { 'application/json': { schema: characterDetail } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, itemId } = c.req.valid('param');
    await loadWritableCharacter(id, user.id);
    // Reparent children up one level so we don't strand them.  Always
    // scope to this character's items: even though create/patch validate
    // `parentId`, defence in depth means a stray cross-character link
    // (e.g. from an older record) can't pull a sibling character's row
    // along on delete.
    await withAudit(user.id, undefined, async (tx) => {
      await lockLibraryReferenceScope(tx, id, user.id);
      const [doomed] = await tx
        .select()
        .from(inventoryItems)
        .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.characterId, id)))
        .for('update');
      if (!doomed) throw new HTTPException(404, { message: 'item not found' });
      await tx
        .update(inventoryItems)
        .set({ ...promotedInventoryLocation(doomed), updatedAt: new Date() })
        .where(and(eq(inventoryItems.parentId, itemId), eq(inventoryItems.characterId, id)));
      await tx
        .delete(inventoryItems)
        .where(and(eq(inventoryItems.id, itemId), eq(inventoryItems.characterId, id)));
    });
    return c.json(await loadCharacterDetail(id, undefined, user.id), 200);
  },
);

// ===================== COMBAT STATE =====================

/**
 * Combat state is one-per-character. PATCH upserts: missing rows are
 * created with sensible defaults derived from the character's current
 * derived stats (HP / FP), then patched with the provided fields.
 */
router.openapi(
  createRoute({
    method: 'patch',
    path: '/characters/{id}/combat',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Patch the combat state (owner only). Upserts on first call.',
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: combatStateUpdate } } },
    },
    responses: {
      200: {
        description: 'Updated combat state + refreshed character',
        content: {
          'application/json': {
            schema: z.object({ combat: combatStateOut, character: characterDetail }),
          },
        },
      },
      403: errorResponse('Character or maneuver is unavailable'),
      404: errorResponse('Not found'),
      409: errorResponse('Stale campaign assignment, definition revision, or declaration'),
      422: errorResponse('Invalid or unavailable maneuver choice'),
      503: errorResponse('Concurrent campaign change; retry the edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    await loadWritableCharacter(id, user.id);

    const updated = await withAudit(user.id, undefined, async (tx) => {
      await writeCombatState(tx, user.id, id, body);
      const character = await loadCharacterDetail(id, tx, user.id);
      if (!character.combat) {
        throw new HTTPException(500, { message: 'written combat state missing from detail' });
      }
      return { combat: character.combat, character };
    });
    return c.json(updated, 200);
  },
);

// ===================== CONDITION TOGGLES =====================

const conditionGroupParam = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-z0-9_]*$/, 'must be lower_snake_case');

const conditionGroupsResponse = z.object({
  activeConditionGroups: z.array(z.string()),
  character: characterDetail,
});

function registerConditionToggle(method: 'post' | 'delete', summary: string) {
  const enabled = method === 'post';
  router.openapi(
    createRoute({
      method,
      path: '/characters/{id}/conditions/{group}',
      tags: ['characters'],
      security: [{ bearerAuth: [] }],
      summary,
      request: { params: z.object({ id: uuid, group: conditionGroupParam }) },
      responses: {
        200: {
          description: 'Updated active group set + refreshed character',
          content: { 'application/json': { schema: conditionGroupsResponse } },
        },
        403: errorResponse('Forbidden'),
        404: errorResponse('Not found'),
      },
    }),
    async (c) => {
      const userId = c.get('user').id;
      const { id, group } = c.req.valid('param');
      const next = await withWritableCharacterAudit(id, userId, async (tx) => {
        // Read after locking, not from the permission snapshot: concurrent
        // changes to different groups must not overwrite one another.
        const [row] = await tx
          .select({ id: characters.id })
          .from(characters) // recycle-bin: authorized by loadCampaignOr403/loadCharacterOr403, which hide binned rows
          .where(eq(characters.id, id))
          .for('update');
        if (!row) throw new HTTPException(404, { message: 'character not found' });
        const detail = await loadCharacterDetail(id, tx);
        const updated = storedAfter(detail, detail.activeConditionGroups, group, enabled).sort();
        await tx
          .update(characters)
          .set({ activeConditionGroups: updated, updatedAt: new Date() })
          .where(eq(characters.id, id));
        return updated;
      });
      const character = await loadCharacterDetail(id, undefined, userId);
      return c.json({ activeConditionGroups: next, character }, 200);
    },
  );
}

registerConditionToggle('post', 'Leave a situation on for a character, by the group in its detail');
registerConditionToggle('delete', 'End a situation for a character (idempotent)');

export const characterSubResourcesRouter = router;
