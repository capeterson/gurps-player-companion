/**
 * Group gear: a campaign's optional shared inventory.
 *
 * Every campaign member may read it. Writes need any campaign role and the
 * campaign's group gear house rule; giving and taking also need write access
 * to the character. Every write shares its service with the /sync dispatcher
 * (services/sharedGear.ts) and runs in withAudit.
 */
import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import { uuid } from '../../shared/schemas/common.ts';
import {
  sharedGearCreate,
  sharedGearOut,
  sharedGearTake,
  sharedGearTakeOut,
  sharedGearUpdate,
} from '../../shared/schemas/sharedGear.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { requireCampaignMember } from '../auth/permissions.ts';
import { withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import {
  createSharedGear,
  deleteSharedGear,
  listSharedGear,
  sharedGearRowOut,
  takeSharedGear,
  updateSharedGear,
} from '../services/sharedGear.ts';

const router = createOpenApiApp();
router.use('/campaigns/*', requireActiveUser);

const campaignParams = z.object({ id: uuid });
const entryParams = z.object({ id: uuid, itemId: uuid });
const turnedOff = errorResponse('Group gear is turned off for this campaign');

router.openapi(
  createRoute({
    method: 'get',
    path: '/campaigns/{id}/group-gear',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'List group gear',
    description:
      'The campaign’s shared inventory, by name. Entries stay readable while the campaign has group gear turned off.',
    request: { params: campaignParams },
    responses: {
      200: {
        description: 'Group gear entries',
        content: { 'application/json': { schema: z.array(sharedGearOut) } },
      },
      403: errorResponse('Not a campaign member'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    await requireCampaignMember(id, c.get('user').id);
    return c.json(await listSharedGear(getDb(), id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/campaigns/{id}/group-gear',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Add or give an item to group gear',
    description:
      'Without `from`, adds a new entry. With `from`, gives part or all of a character’s inventory item: the entry is built from the stored item (other body fields are ignored) and the moved quantity leaves the character. A container moves whole with its contents.',
    request: {
      params: campaignParams,
      body: { required: true, content: { 'application/json': { schema: sharedGearCreate } } },
    },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: sharedGearOut } } },
      400: errorResponse('Invalid give: item gone, quantity out of range or not splittable'),
      403: errorResponse('Not a campaign member, or cannot edit the character'),
      404: errorResponse('Not found'),
      409: turnedOff,
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    // A give changes the entry and the character together: one gesture.
    const created = await withAudit(user.id, body.from ? randomUUID() : undefined, (tx) =>
      createSharedGear(tx, user.id, id, body),
    );
    return c.json(sharedGearRowOut(created), 201);
  },
);

router.openapi(
  createRoute({
    method: 'patch',
    path: '/campaigns/{id}/group-gear/{itemId}',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Edit a group gear entry',
    request: {
      params: entryParams,
      body: { required: true, content: { 'application/json': { schema: sharedGearUpdate } } },
    },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: sharedGearOut } } },
      403: errorResponse('Not a campaign member'),
      404: errorResponse('Not found'),
      409: turnedOff,
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, itemId } = c.req.valid('param');
    const body = c.req.valid('json');
    const updated = await withAudit(user.id, undefined, (tx) =>
      updateSharedGear(tx, user.id, id, itemId, body),
    );
    if (!updated) throw new HTTPException(404, { message: 'group gear entry not found' });
    return c.json(sharedGearRowOut(updated), 200);
  },
);

router.openapi(
  createRoute({
    method: 'delete',
    path: '/campaigns/{id}/group-gear/{itemId}',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Remove a group gear entry and its contents',
    request: { params: entryParams },
    responses: {
      204: { description: 'Removed' },
      403: errorResponse('Not a campaign member'),
      404: errorResponse('Not found'),
      409: turnedOff,
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, itemId } = c.req.valid('param');
    const removed = await withAudit(user.id, undefined, (tx) =>
      deleteSharedGear(tx, user.id, id, itemId),
    );
    if (!removed) throw new HTTPException(404, { message: 'group gear entry not found' });
    return c.body(null, 204);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/campaigns/{id}/group-gear/{itemId}/take',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Take a group gear entry into a character’s inventory',
    description:
      'Moves part or all of an entry into a character in this campaign that the caller can edit. The item arrives as a root item On the player (`carried`, default) or Stashed, with its contents nested inside, unequipped. Omitted `itemIds` are generated. Taking more than remains is refused, never reduced.',
    request: {
      params: entryParams,
      body: { required: true, content: { 'application/json': { schema: sharedGearTake } } },
    },
    responses: {
      200: {
        description: 'The remaining entry (null when all was taken) and the new item ids',
        content: { 'application/json': { schema: sharedGearTakeOut } },
      },
      400: errorResponse('Invalid take: more than remains, not splittable, or wrong ids'),
      403: errorResponse('Not a campaign member, or cannot edit the character'),
      404: errorResponse('Not found'),
      409: errorResponse('Group gear is turned off for this campaign, or the item ids are in use'),
      503: errorResponse('Character campaign changed; retry this edit'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id, itemId } = c.req.valid('param');
    const body = c.req.valid('json');
    // The entry and the character change together: one gesture.
    const result = await withAudit(user.id, randomUUID(), (tx) =>
      takeSharedGear(tx, user.id, id, itemId, body),
    );
    return c.json(
      {
        entry: result.entry ? sharedGearRowOut(result.entry) : null,
        inventoryItemIds: result.inventoryItemIds,
      },
      200,
    );
  },
);

export const groupGearRouter = router;
