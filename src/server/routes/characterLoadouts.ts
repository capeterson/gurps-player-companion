/**
 * Equipment loadouts: named item sets, Equip and Restore Last Equipped.
 *
 * Reads need full character access (loadouts are private sheet data under
 * the share gate); writes need write access. Every write shares its service
 * with the /sync dispatcher (services/loadouts.ts) and runs in withAudit.
 */
import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import type { PlannedSwitch } from '../../shared/domain/loadouts.ts';
import { characterDetail } from '../../shared/schemas/character.ts';
import { uuid } from '../../shared/schemas/common.ts';
import {
  characterLoadoutsOut,
  equipmentSwitch,
  loadoutCreate,
  loadoutOut,
  loadoutUpdate,
} from '../../shared/schemas/loadout.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { assertWrite, loadCharacterOr403 } from '../auth/permissions.ts';
import { withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import { resolveCharacterView } from '../services/characterAccess.ts';
import { loadCharacterDetail } from '../services/characterSummary.ts';
import {
  appendedSortOrder,
  createLoadout,
  deleteLoadout,
  equipLoadout,
  listLoadouts,
  loadoutRowOut,
  readLastEquipmentSwitch,
  restoreLastEquipped,
  updateLoadout,
} from '../services/loadouts.ts';

const router = createOpenApiApp();
router.use('/characters/*', requireActiveUser);

const loadoutParams = z.object({ id: uuid, loadoutId: uuid });

const switchResult = z.object({
  lastEquipmentSwitch: equipmentSwitch,
  /** Loadout items left unequipped because nothing of them is carried. */
  skipped: z.array(z.object({ itemId: uuid, reason: z.enum(['quantity', 'unavailable']) })),
  /** Items Last Equipped could not return to a container that is gone. */
  unrestored: z.array(uuid),
  missingIds: z.array(uuid),
  conflicts: z.array(uuid),
  retrievals: z.array(z.object({ itemId: uuid, location: z.string().max(160) })),
  /** Quantity instructions asking for more units than the stack holds. */
  shortfalls: z.array(
    z.object({ itemId: uuid, wanted: z.number().int(), available: z.number().int() }),
  ),
  /** Quantity instructions on stacks that cannot split: handled as the whole stack. */
  unsplittable: z.array(uuid),
  character: characterDetail,
});

async function switchResponse(id: string, plan: PlannedSwitch, userId: string) {
  return {
    lastEquipmentSwitch: plan.record,
    skipped: [...plan.skipped],
    unrestored: [...plan.unrestored],
    missingIds: [...plan.missingIds],
    conflicts: [...plan.conflicts],
    retrievals: [...plan.retrievals],
    shortfalls: [...plan.shortfalls],
    unsplittable: [...plan.unsplittable],
    character: await loadCharacterDetail(id, undefined, userId),
  };
}

async function loadWritable(id: string, userId: string) {
  const access = await loadCharacterOr403(id, userId);
  assertWrite(access);
}

async function readLoadouts(id: string) {
  const db = getDb();
  return characterLoadoutsOut.parse({
    loadouts: await listLoadouts(db, id),
    lastEquipmentSwitch: await readLastEquipmentSwitch(db, id),
  });
}

router.openapi(
  createRoute({
    method: 'get',
    path: '/characters/{id}/loadouts',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'List equipment loadouts and the Last Equipped record',
    request: { params: z.object({ id: uuid }) },
    responses: {
      200: {
        description: 'Loadouts in menu order and the latest switch (null before the first)',
        content: { 'application/json': { schema: characterLoadoutsOut } },
      },
      403: errorResponse('Full character access required'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    const user = c.get('user');
    const access = await loadCharacterOr403(id, user.id);
    if ((await resolveCharacterView(user.id, access.character)) !== 'full')
      throw new HTTPException(403, { message: 'full character access required' });
    return c.json(await readLoadouts(id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/loadouts',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Create an equipment loadout',
    description:
      'List inventory IDs to equip or specify equip, carry, stash or unchanged per item. A complete loadout unequips unlisted items; a partial one leaves them alone. Omitting `sortOrder` places it last.',
    request: {
      params: z.object({ id: uuid }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: loadoutCreate.extend({ sortOrder: z.number().finite().optional() }),
          },
        },
      },
    },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: loadoutOut } } },
      400: errorResponse('Item from another character, or too many loadouts'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    await loadWritable(id, user.id);
    const created = await withAudit(user.id, undefined, async (tx) =>
      createLoadout(tx, user.id, id, {
        ...body,
        sortOrder: body.sortOrder ?? (await appendedSortOrder(tx, id)),
      }),
    );
    return c.json(loadoutRowOut(created), 201);
  },
);

router.openapi(
  createRoute({
    method: 'patch',
    path: '/characters/{id}/loadouts/{loadoutId}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Rename, reorder or change the mode or instructions of an equipment loadout',
    request: {
      params: loadoutParams,
      body: { required: true, content: { 'application/json': { schema: loadoutUpdate } } },
    },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: loadoutOut } } },
      400: errorResponse('Item from another character'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, loadoutId } = c.req.valid('param');
    const body = c.req.valid('json');
    await loadWritable(id, user.id);
    const updated = await withAudit(user.id, undefined, (tx) =>
      updateLoadout(tx, user.id, id, loadoutId, body),
    );
    if (!updated) throw new HTTPException(404, { message: 'loadout not found' });
    return c.json(loadoutRowOut(updated), 200);
  },
);

router.openapi(
  createRoute({
    method: 'delete',
    path: '/characters/{id}/loadouts/{loadoutId}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Delete an equipment loadout (its items are unchanged)',
    request: { params: loadoutParams },
    responses: {
      200: {
        description: 'Remaining loadouts',
        content: { 'application/json': { schema: characterLoadoutsOut } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, loadoutId } = c.req.valid('param');
    await loadWritable(id, user.id);
    const removed = await withAudit(user.id, undefined, (tx) => deleteLoadout(tx, id, loadoutId));
    if (!removed) throw new HTTPException(404, { message: 'loadout not found' });
    return c.json(await readLoadouts(id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/loadouts/{loadoutId}/equip',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Equip an equipment loadout',
    description:
      'Apply the saved equipment and location instructions. Unlisted items are unequipped in place for a complete loadout only. Reapplying an active loadout without changes keeps Last Equipped.',
    request: { params: loadoutParams },
    responses: {
      200: {
        description: 'The switch record (now Last Equipped) and the refreshed character',
        content: { 'application/json': { schema: switchResult } },
      },
      400: errorResponse('Invalid inventory state'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, loadoutId } = c.req.valid('param');
    await loadWritable(id, user.id);
    // One switch is one gesture: the character and every item share a batch.
    const plan = await withAudit(user.id, randomUUID(), (tx) =>
      equipLoadout(tx, user.id, id, loadoutId),
    );
    return c.json(await switchResponse(id, plan, user.id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/loadouts/restore-last-equipped',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Restore Last Equipped',
    description:
      'Restore the previous equipment and locations. Set preserveChanges=true to keep manual changes made since the switch. The state replaced becomes Last Equipped.',
    request: {
      params: z.object({ id: uuid }),
      query: z.object({ preserveChanges: z.enum(['true', 'false']).optional() }),
    },
    responses: {
      200: {
        description: 'The restore record (now Last Equipped) and the refreshed character',
        content: { 'application/json': { schema: switchResult } },
      },
      400: errorResponse('Invalid inventory state'),
      403: errorResponse('Forbidden'),
      404: errorResponse('No Last Equipped loadout'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { preserveChanges } = c.req.valid('query');
    await loadWritable(id, user.id);
    const plan = await withAudit(user.id, randomUUID(), (tx) =>
      restoreLastEquipped(tx, user.id, id, preserveChanges === 'true'),
    );
    return c.json(await switchResponse(id, plan, user.id), 200);
  },
);

export const characterLoadoutsRouter = router;
