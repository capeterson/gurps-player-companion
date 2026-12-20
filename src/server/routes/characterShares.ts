import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  type CharacterShareOut,
  characterShareId,
  characterShareOut,
} from '../../shared/schemas/characterShare.ts';
import { uuid } from '../../shared/schemas/common.ts';
import { requireActiveJwt } from '../auth/middleware.ts';
import { requestSource } from '../auth/rateLimit.ts';
import { loadConfig } from '../config.ts';
import type { AuditTx } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { characterShares, characters, mediaAssets, users } from '../db/schema.ts';
import { type AppEnv, createOpenApiApp, errorResponse } from '../openapi/app.ts';
import { loadCharacterDetail } from '../services/characterSummary.ts';
import { publicMedia } from '../services/media/service.ts';
import {
  renderPublicCharacter,
  renderUnavailableCharacterShare,
} from '../services/publicCharacterPage.tsx';
import { logTelemetryEvent } from '../telemetry.ts';

export const characterSharesRouter = createOpenApiApp();

const managementAuthentication: MiddlewareHandler<AppEnv> = (c, next) => {
  c.header('Cache-Control', 'no-store');
  return requireActiveJwt(c, next);
};

const management = {
  tags: ['characters'],
  security: [{ bearerAuth: [] }],
  middleware: managementAuthentication,
};
const characterParams = z.object({ id: uuid });
const shareColumns = {
  id: characterShares.id,
  createdAt: characterShares.createdAt,
  revokedAt: characterShares.revokedAt,
};

function toShareOut(
  share: Pick<typeof characterShares.$inferSelect, keyof typeof shareColumns>,
): CharacterShareOut {
  return {
    id: share.id,
    createdAt: share.createdAt.toISOString(),
    revokedAt: share.revokedAt?.toISOString() ?? null,
  };
}

async function lockOwnedLiveCharacter(tx: AuditTx, id: string, ownerId: string) {
  const [character] = await tx
    .select({ id: characters.id })
    .from(characters)
    .where(
      and(eq(characters.id, id), eq(characters.ownerId, ownerId), isNull(characters.deletedAt)),
    )
    .for('update');
  if (!character) throw new HTTPException(404, { message: 'character not found' });
}

characterSharesRouter.openapi(
  createRoute({
    ...management,
    method: 'get',
    path: '/characters/{id}/shares',
    summary: 'List the owner’s public character links, including revoked links',
    request: { params: characterParams },
    responses: {
      200: {
        description: 'Public links',
        content: { 'application/json': { schema: z.array(characterShareOut) } },
      },
      401: errorResponse('Interactive session required'),
      403: errorResponse('Account cannot manage links'),
      404: errorResponse('Character not found'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    const ownerId = c.get('user').id;
    const rows = await getDb()
      .select({ share: shareColumns })
      .from(characters)
      .leftJoin(characterShares, eq(characterShares.characterId, characters.id))
      .where(
        and(eq(characters.id, id), eq(characters.ownerId, ownerId), isNull(characters.deletedAt)),
      )
      .orderBy(desc(characterShares.createdAt), desc(characterShares.id));
    if (rows.length === 0) throw new HTTPException(404, { message: 'character not found' });
    const shares: CharacterShareOut[] = [];
    for (const { share } of rows) if (share) shares.push(toShareOut(share));
    return c.json(shares, 200);
  },
);

characterSharesRouter.openapi(
  createRoute({
    ...management,
    method: 'post',
    path: '/characters/{id}/shares',
    summary: 'Create an independent public character link',
    request: { params: characterParams },
    responses: {
      201: {
        description: 'Created',
        content: { 'application/json': { schema: characterShareOut } },
      },
      401: errorResponse('Interactive session required'),
      403: errorResponse('Account cannot manage links'),
      404: errorResponse('Character not found'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    const ownerId = c.get('user').id;
    const share = await getDb().transaction(async (tx) => {
      await lockOwnedLiveCharacter(tx, id, ownerId);
      const [created] = await tx
        .insert(characterShares)
        .values({ characterId: id })
        .returning(shareColumns);
      if (!created) throw new Error('character share insert failed');
      return created;
    });
    logTelemetryEvent('character_share.created', { actor_id: ownerId, character_id: id });
    return c.json(toShareOut(share), 201);
  },
);

characterSharesRouter.openapi(
  createRoute({
    ...management,
    method: 'delete',
    path: '/characters/{id}/shares/{shareId}',
    summary: 'Revoke a public character link',
    request: { params: characterParams.extend({ shareId: characterShareId }) },
    responses: {
      200: {
        description: 'Revoked',
        content: { 'application/json': { schema: characterShareOut } },
      },
      401: errorResponse('Interactive session required'),
      403: errorResponse('Account cannot manage links'),
      404: errorResponse('Character or link not found'),
    },
  }),
  async (c) => {
    const { id, shareId } = c.req.valid('param');
    const ownerId = c.get('user').id;
    const { share, changed } = await getDb().transaction(async (tx) => {
      await lockOwnedLiveCharacter(tx, id, ownerId);
      const target = and(eq(characterShares.id, shareId), eq(characterShares.characterId, id));
      const [revoked] = await tx
        .update(characterShares)
        .set({ revokedAt: sql`now()` })
        .where(and(target, isNull(characterShares.revokedAt)))
        .returning(shareColumns);
      if (revoked) return { share: revoked, changed: true };
      const [existing] = await tx.select(shareColumns).from(characterShares).where(target);
      if (!existing) throw new HTTPException(404, { message: 'character share not found' });
      return { share: existing, changed: false };
    });
    if (changed)
      logTelemetryEvent('character_share.revoked', { actor_id: ownerId, character_id: id });
    return c.json(toShareOut(share), 200);
  },
);

export const publicCharacterSharesRouter = createOpenApiApp();

export async function unavailableCharacterShare(c: Context) {
  return c.html(await renderUnavailableCharacterShare(), 404);
}

const htmlContent = { 'text/html': { schema: z.string() } };
publicCharacterSharesRouter.openapi(
  createRoute({
    method: 'get',
    path: '/share/{token}',
    summary: 'Read the current saved sheet via a public character link',
    request: {
      params: z.object({ token: characterShareId }),
      query: z.object({ view: z.literal('html').optional() }),
    },
    responses: {
      200: { description: 'Public character sheet', content: htmlContent },
      404: { description: 'Public character sheet unavailable', content: htmlContent },
    },
  }),
  async (c) => {
    const { token } = c.req.valid('param');
    const plainHtml = c.req.valid('query').view === 'html';
    const snapshot = await getDb().transaction(
      async (tx) => {
        const [publication] = await tx
          .select({ characterId: characters.id, portraitToken: mediaAssets.token })
          .from(characterShares)
          .innerJoin(characters, eq(characters.id, characterShares.characterId))
          .innerJoin(users, eq(users.id, characters.ownerId))
          .leftJoin(
            mediaAssets,
            and(
              eq(mediaAssets.id, characters.portraitAssetId),
              eq(mediaAssets.targetType, 'character'),
              eq(mediaAssets.targetId, characters.id),
              eq(mediaAssets.state, 'ready'),
              isNotNull(mediaAssets.publishedAt),
              isNotNull(mediaAssets.objectPrefix),
            ),
          )
          .where(
            and(
              eq(characterShares.id, token),
              isNull(characterShares.revokedAt),
              isNull(characters.deletedAt),
              isNull(users.suspendedAt),
            ),
          );
        if (!publication) return null;
        return {
          detail: await loadCharacterDetail(publication.characterId, tx),
          portraitToken: publication.portraitToken,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!snapshot) return unavailableCharacterShare(c);
    let portraitUrl: string | null = null;
    if (snapshot.portraitToken) {
      if (plainHtml) {
        // The portable document includes the thumbnail without depending on
        // a server request after saving. Use the normal image read budget.
        try {
          const bytes = await publicMedia(
            snapshot.portraitToken,
            'thumb',
            requestSource(c, loadConfig()),
          );
          portraitUrl = `data:image/webp;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`;
        } catch (error) {
          if (!(error instanceof HTTPException)) throw error;
          // Keep the sheet readable if its optional image cannot be delivered.
        }
      } else {
        portraitUrl = `/media/${snapshot.portraitToken}/thumb.webp`;
      }
    }
    return c.html(await renderPublicCharacter(snapshot.detail, portraitUrl, plainHtml), 200);
  },
  (result, c) => {
    if (!result.success) return unavailableCharacterShare(c);
  },
);
