/**
 * Build a character from a campaign template: preview a review, then apply that
 * exact review. Both share services/buildTemplateApply with /sync and MCP.
 */
import { createRoute, z } from '@hono/zod-openapi';
import {
  buildAnswers,
  buildApplyCommand,
  buildReview,
} from '../../shared/schemas/buildTemplate.ts';
import { characterDetail } from '../../shared/schemas/character.ts';
import { isoTimestamp, revision, uuid } from '../../shared/schemas/common.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import { applyBuild, previewBuild } from '../services/buildTemplateApply/index.ts';
import { loadCharacterDetail } from '../services/characterSummary.ts';

const router = createOpenApiApp();
router.use('/characters/*', requireActiveUser);

const params = z.object({ id: uuid });

const previewRequest = z.strictObject({
  /** New per attempt; it names the proposed purchases and later the history batch. */
  applicationId: uuid,
  templateId: uuid,
  answers: buildAnswers,
});

const applyResult = z.object({
  applicationId: uuid,
  appliedAt: isoTimestamp,
  replayed: z.boolean(),
  revision: revision,
  character: characterDetail,
});

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/build-templates/preview',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Preview a build template on a character',
    description:
      'Saves nothing. Returns every line, issue, change and budget for these choices. Apply a `ready` review by sending it back unchanged with the same applicationId and answers.',
    request: {
      params,
      body: { required: true, content: { 'application/json': { schema: previewRequest } } },
    },
    responses: {
      200: {
        description: 'The review: blocked, unchanged or ready',
        content: { 'application/json': { schema: buildReview } },
      },
      403: errorResponse('Edit access required'),
      404: errorResponse('Not found'),
      409: errorResponse('The character has no campaign'),
      503: errorResponse('Character campaign changed; retry'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    const review = await previewBuild(c.get('user').id, id, c.req.valid('json'));
    return c.json(review, 200);
  },
);

router.openapi(
  createRoute({
    method: 'post',
    path: '/characters/{id}/build-templates/apply',
    tags: ['characters'],
    security: [{ bearerAuth: [] }],
    summary: 'Apply a reviewed build template',
    description:
      'Atomically applies exactly the reviewed purchases. The review is recomputed and refused if anything changed. Set stillBeingCreated only when the review requires confirmation. Retrying the identical command is safe.',
    request: {
      params,
      body: { required: true, content: { 'application/json': { schema: buildApplyCommand } } },
    },
    responses: {
      200: {
        description: 'Applied, or already applied by an earlier identical request',
        content: { 'application/json': { schema: applyResult } },
      },
      400: errorResponse('Review for another character, or an invalid purchase'),
      403: errorResponse('Edit access required'),
      404: errorResponse('Not found'),
      409: errorResponse('Stale review or reused applicationId'),
      422: errorResponse('Invalid command or campaign attribute cap'),
      503: errorResponse('Character campaign changed; retry'),
    },
  }),
  async (c) => {
    const { id } = c.req.valid('param');
    const applied = await applyBuild(c.get('user').id, id, c.req.valid('json'));
    return c.json({ ...applied, character: await loadCharacterDetail(id) }, 200);
  },
);

export const buildTemplateApplyRouter = router;
