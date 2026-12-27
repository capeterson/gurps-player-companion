import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { selectInventoryItemDetail } from '../../shared/domain/inventoryDetails.ts';
import { raceName } from '../../shared/domain/race.ts';
import {
  type CharacterMinimalOut,
  characterCreate,
  characterDetail,
  characterDetailEnvelope,
  characterListItem,
  characterUpdate,
  dismissWarningRequest,
} from '../../shared/schemas/character.ts';
import { listQuery, uuid } from '../../shared/schemas/common.ts';
import { inventoryItemDetail } from '../../shared/schemas/details.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { assertWrite, loadCampaignOr403, loadCharacterOr403 } from '../auth/permissions.ts';
import { withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { campaignMemberships, campaigns, characters } from '../db/schema.ts';
import { escapeLikePattern } from '../db/search.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import { prepareActiveEffects } from '../services/activeEffects.ts';
import { assertAttributeCaps, touchesAttributeCaps } from '../services/attributeCapValidation.ts';
import { resolveCharacterView } from '../services/characterAccess.ts';
import { loadCharacterDetail } from '../services/characterSummary.ts';
import { characterInsertValues } from '../services/entityWrites.ts';
import { prepareMediaAttachment } from '../services/media/service.ts';
import { detachLibraryReferencesForTransfer } from '../services/ownedLibraryMechanics.ts';
import { buildPatchSet } from '../services/patchSet.ts';
import { prepareRace } from '../services/races.ts';
import {
  binCharacter,
  loadBinnedCharacterOr403,
  restoreCharacter,
} from '../services/recycleBin.ts';
import { decideCharacterAccess } from './sync.ts';

const router = createOpenApiApp();
router.use('/characters', requireActiveUser);
router.use('/characters/*', requireActiveUser);

/**
 * Project the row + parent campaign down to the minimal "readily
 * apparent" view. Used when a campaign has shareCharacterSheets=false
 * and the requester is neither the owner nor the character's author.
 */
async function loadMinimalCharacter(id: string): Promise<CharacterMinimalOut> {
  const db = getDb();
  const [c] = await db
    .select()
    .from(characters)
    .where(and(eq(characters.id, id), isNull(characters.deletedAt)));
  if (!c) throw new HTTPException(404, { message: 'character not found' });
  let techLevel: number | null = null;
  if (c.campaignId) {
    const [campaign] = await db
      .select({ techLevel: campaigns.techLevel })
      .from(campaigns) // recycle-bin: authorized by loadCampaignOr403/loadCharacterOr403, which hide binned rows
      .where(eq(campaigns.id, c.campaignId));
    techLevel = campaign?.techLevel ?? null;
  }
  return {
    view: 'minimal',
    raceName: raceName(c.race),
    id: c.id,
    ownerId: c.ownerId,
    campaignId: c.campaignId,
    name: c.name,
    height: c.height,
    weight: c.weight,
    age: c.age,
    birthdate: c.birthdate,
    appearance: c.appearance,
    portraitAssetId: c.portraitAssetId,
    techLevel,
    updatedAt: c.updatedAt.toISOString(),
  };
}

router.openapi(
  createRoute({
    method: 'get',
    path: '/characters',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'List/search the user’s characters and characters in their campaigns',
    request: { query: listQuery },
    responses: {
      200: {
        description: 'List',
        content: { 'application/json': { schema: z.array(characterListItem) } },
      },
      401: errorResponse('Unauthorized'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { search, limit, offset } = c.req.valid('query');
    const db = getDb();
    const accessibleCampaigns = await db
      .select({ id: campaignMemberships.campaignId })
      .from(campaignMemberships)
      .where(eq(campaignMemberships.userId, user.id));
    const campaignIds = accessibleCampaigns.map((m) => m.id);
    const accessWhere = and(
      isNull(characters.deletedAt),
      campaignIds.length === 0
        ? eq(characters.ownerId, user.id)
        : or(eq(characters.ownerId, user.id), inArray(characters.campaignId, campaignIds)),
    );
    // Only the listed columns: the full row carries every JSONB blob.
    const rows = await db
      .select({
        id: characters.id,
        ownerId: characters.ownerId,
        campaignId: characters.campaignId,
        name: characters.name,
        portraitAssetId: characters.portraitAssetId,
        st: characters.st,
        dx: characters.dx,
        iq: characters.iq,
        ht: characters.ht,
        updatedAt: characters.updatedAt,
        revision: characters.revision,
      })
      .from(characters) // recycle-bin: filtered by the deletedAt predicate in `accessWhere` above
      .where(
        search
          ? and(accessWhere, ilike(characters.name, `%${escapeLikePattern(search)}%`))
          : accessWhere,
      )
      .orderBy(desc(characters.updatedAt), desc(characters.id));
    // Same share gate as GET /characters/{id} and /sync/cursor. Per
    // docs/specs/campaign-content-sharing.md the list endpoint EXCLUDES
    // rows the viewer may only see in minimal form — campaign-shared
    // minimal characters are browsable from the campaign detail page
    // instead, never from the player's "your characters" surface.
    const relevantCampaignIds = [
      ...new Set(rows.map((r) => r.campaignId).filter((id): id is string => id !== null)),
    ];
    const campaignRows =
      relevantCampaignIds.length === 0
        ? []
        : await db
            .select({
              id: campaigns.id,
              ownerId: campaigns.ownerId,
              shareCharacterSheets: campaigns.shareCharacterSheets,
              allowGmCharacterEditing: campaigns.allowGmCharacterEditing,
              viewerRole: campaignMemberships.role,
            })
            .from(campaigns) // recycle-bin: authorized by loadCampaignOr403/loadCharacterOr403, which hide binned rows
            .leftJoin(
              campaignMemberships,
              and(
                eq(campaignMemberships.campaignId, campaigns.id),
                eq(campaignMemberships.userId, user.id),
              ),
            )
            .where(inArray(campaigns.id, relevantCampaignIds));
    const accessModes = decideCharacterAccess({
      viewerId: user.id,
      characters: rows,
      campaigns: campaignRows,
    });
    const visibleRows = rows
      .filter((r) => accessModes.get(r.id) !== 'minimal')
      .map((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        campaignId: r.campaignId,
        name: r.name,
        st: r.st,
        dx: r.dx,
        iq: r.iq,
        ht: r.ht,
        updatedAt: r.updatedAt.toISOString(),
        revision: Number(r.revision),
      }));
    return c.json(visibleRows.slice(offset, offset + limit), 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Create a character',
    request: {
      body: { required: true, content: { 'application/json': { schema: characterCreate } } },
    },
    responses: {
      201: {
        description: 'Character created',
        content: { 'application/json': { schema: characterDetail } },
      },
      401: errorResponse('Unauthorized'),
      400: errorResponse('Selected race or form unavailable or changed'),
      403: errorResponse('Campaign access forbidden or active effects disabled'),
      422: errorResponse('Validation error'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const body = c.req.valid('json');
    let enforceAttributeCaps = false;
    if (body.campaignId) {
      // Confirm visibility (member or owner).
      const { campaign } = await loadCampaignOr403(body.campaignId, user.id);
      enforceAttributeCaps = campaign.enforceAttributeCaps;
    }
    assertAttributeCaps(enforceAttributeCaps, body);
    const [created] = await withAudit(user.id, undefined, async (tx) => {
      await prepareRace(tx, user.id, null, body.campaignId ?? null, body);
      await prepareActiveEffects(tx, user.id, null, body.campaignId ?? null, body);
      return tx
        .insert(characters)
        .values(characterInsertValues(body, { ownerId: user.id }))
        .returning();
    });
    if (!created) throw new HTTPException(500, { message: 'insert failed' });
    return c.json(await loadCharacterDetail(created.id, undefined, user.id), 201);
  },
);

router.openapi(
  createRoute({
    method: 'get',
    path: '/characters/{id}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ id: uuid }) },
    responses: {
      200: {
        description:
          'Character detail. Returns the full sheet to the owner and to GM/campaign owners; ' +
          'returns the minimal "readily apparent" payload to fellow members when the parent ' +
          'campaign has shareCharacterSheets=false. Discriminated by the `view` field.',
        content: { 'application/json': { schema: characterDetailEnvelope } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const access = await loadCharacterOr403(id, user.id);
    const view = await resolveCharacterView(user.id, access.character);
    if (view === 'minimal') {
      return c.json(await loadMinimalCharacter(id), 200);
    }
    return c.json(await loadCharacterDetail(id, undefined, user.id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'get',
    path: '/characters/{id}/inventory/{itemId}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Get one inventory item and its nested contents, without the character sheet',
    request: { params: z.object({ id: uuid, itemId: uuid }) },
    responses: {
      200: {
        description: 'Item and container subtree',
        content: { 'application/json': { schema: inventoryItemDetail } },
      },
      403: errorResponse('Full character access required'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const { id, itemId } = c.req.valid('param');
    const user = c.get('user');
    const access = await loadCharacterOr403(id, user.id);
    if ((await resolveCharacterView(user.id, access.character)) !== 'full')
      throw new HTTPException(403, { message: 'full character access required' });
    const detail = selectInventoryItemDetail(
      await loadCharacterDetail(id, undefined, user.id),
      itemId,
    );
    if (!detail) throw new HTTPException(404, { message: 'inventory item not found' });
    return c.json(detail, 200);
  },
);

router.openapi(
  createRoute({
    method: 'patch',
    path: '/characters/{id}',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Update character (owner only)',
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: characterUpdate } } },
    },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: characterDetail } } },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
      400: errorResponse('Selected race or form unavailable or changed'),
      422: errorResponse('Attribute cap violation'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const access = await loadCharacterOr403(id, user.id);
    assertWrite(access);
    let targetCampaign = null;
    if (body.campaignId !== undefined && body.campaignId !== null) {
      targetCampaign = (await loadCampaignOr403(body.campaignId, user.id)).campaign;
    }
    if (touchesAttributeCaps(body)) {
      const campaignId =
        body.campaignId === undefined ? access.character.campaignId : body.campaignId;
      if (campaignId && !targetCampaign) {
        targetCampaign = (await loadCampaignOr403(campaignId, user.id)).campaign;
      }
      assertAttributeCaps(targetCampaign?.enforceAttributeCaps ?? false, access.character, body);
    }
    const updates = buildPatchSet(body);
    await withAudit(user.id, undefined, async (tx) => {
      await tx
        .select({ id: characters.id })
        .from(characters) // recycle-bin: authorized by loadCampaignOr403/loadCharacterOr403, which hide binned rows
        .where(eq(characters.id, id))
        .for('update');
      await prepareRace(
        tx,
        user.id,
        id,
        body.campaignId === undefined ? access.character.campaignId : body.campaignId,
        updates,
      );
      await prepareActiveEffects(
        tx,
        user.id,
        id,
        body.campaignId === undefined ? access.character.campaignId : body.campaignId,
        updates,
      );
      await prepareMediaAttachment(tx, 'character', id, updates);
      await detachLibraryReferencesForTransfer(tx, id, updates);
      await tx.update(characters).set(updates).where(eq(characters.id, id));
    });
    return c.json(await loadCharacterDetail(id, undefined, user.id), 200);
  },
);

router.openapi(
  createRoute({
    method: 'delete',
    path: '/characters/{id}',
    tags: ['characters'],
    summary: 'Move a character to the recycle bin (permanently deleted after 30 days)',
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ id: uuid }) },
    responses: {
      204: { description: 'Moved to the recycle bin' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const access = await loadCharacterOr403(id, user.id);
    assertWrite(access);
    await withAudit(user.id, undefined, (tx) => binCharacter(tx, id, user.id));
    return c.body(null, 204);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/restore',
    tags: ['characters'],
    summary: 'Restore a character from the recycle bin',
    security: [{ bearerAuth: [] }],
    request: { params: z.object({ id: uuid }) },
    responses: {
      204: { description: 'Restored' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not in the recycle bin'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    await loadBinnedCharacterOr403(id, user.id);
    const restored = await withAudit(user.id, undefined, (tx) => restoreCharacter(tx, id));
    if (!restored) throw new HTTPException(404, { message: 'character not found' });
    return c.body(null, 204);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/warnings/dismiss',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Dismiss or restore a warning code',
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: dismissWarningRequest } } },
    },
    responses: {
      200: { description: 'Updated', content: { 'application/json': { schema: characterDetail } } },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { code, dismissed } = c.req.valid('json');
    const access = await loadCharacterOr403(id, user.id);
    assertWrite(access);
    const current = new Set(access.character.dismissedWarnings);
    if (dismissed) current.add(code);
    else current.delete(code);
    await withAudit(user.id, undefined, (tx) =>
      tx
        .update(characters)
        .set({ dismissedWarnings: [...current], updatedAt: new Date() })
        .where(eq(characters.id, id)),
    );
    return c.json(await loadCharacterDetail(id, undefined, user.id), 200);
  },
);

export const charactersRouter = router;
