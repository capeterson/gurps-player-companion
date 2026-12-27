/**
 * Build-template storage: migration replay, library CRUD and sync, YAML
 * portability, and the locked reads and receipts Apply relies on.
 * Requires the Postgres configured by ../../testConfig.ts.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { parse, stringify } from 'yaml';
import {
  type BuildReceiptV1,
  type LibraryBuildTemplateOut,
  buildApplyCommand,
} from '../../../shared/schemas/buildTemplate.ts';
import type { ImportResult } from '../../../shared/schemas/campaignLibrary.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../../shared/syncProtocol.ts';
import { createApp } from '../../app.ts';
import { withAudit } from '../../db/auditContext.ts';
import { getDb } from '../../db/client.ts';
import { characterBuildReceipts } from '../../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../../testConfig.ts';
import { createTestActor } from '../../testFixtures.ts';
import { lockBuildLibrary } from './locked.ts';
import { findBuildReceipt, insertBuildReceipt, isBuildRetry } from './receipts.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);

async function call(token: string, method: string, path: string, body?: unknown) {
  const response = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const json = response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
  return { status: response.status, text, json };
}

async function ok<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await call(token, method, path, body);
  expect(response.status, response.text).toBeLessThan(300);
  return (response.json ?? response.text) as T;
}

async function campaign(token: string) {
  return ok<{ id: string }>(token, 'POST', '/campaigns', {
    name: `Build templates ${crypto.randomUUID()}`,
  });
}

async function book(token: string, campaignId: string) {
  return ok<{ id: string }>(token, 'POST', `/campaigns/${campaignId}/library/sources`, {
    name: 'Harbor Companion',
    abbreviation: 'HC',
  });
}

function template(sourceId: string | null, extra: Record<string, unknown> = {}) {
  return {
    name: 'Harbor Runner',
    sourceId,
    printedPoints: 20,
    plan: {
      version: 1,
      root: 'all',
      nodes: [
        { id: 'all', kind: 'all', children: ['swim'] },
        {
          id: 'swim',
          kind: 'buy',
          target: {
            kind: 'skill',
            entry: { key: 'swimming', sourceId },
            unit: 'points',
            value: 2,
          },
        },
      ],
    },
    ...extra,
  };
}

const path = (campaignId: string, id?: string) =>
  `/campaigns/${campaignId}/library/build-templates${id ? `/${id}` : ''}`;

async function listed(token: string, campaignId: string) {
  const library = await ok<{ buildTemplates: LibraryBuildTemplateOut[] }>(
    token,
    'GET',
    `/campaigns/${campaignId}/library?section=buildTemplates`,
  );
  return library.buildTemplates;
}

async function rows(query: ReturnType<typeof sql>) {
  return (await getDb().execute(query)).rows as Record<string, unknown>[];
}

async function withMember() {
  const owner = await createTestActor('bt-owner');
  const member = await createTestActor('bt-member');
  const { id } = await campaign(owner.token);
  await ok(owner.token, 'POST', `/campaigns/${id}/members`, { email: member.email });
  return { owner, member, campaignId: id };
}

describe('migration 0085', () => {
  it('replays over its own result', async () => {
    const statements = readFileSync(
      `${import.meta.dir}/../../db/migrations/0085_build_templates.sql`,
      'utf8',
    ).split('--> statement-breakpoint');
    const rollback = new Error('rollback');
    await expect(
      getDb().transaction(async (tx) => {
        for (let pass = 0; pass < 2; pass++)
          for (const statement of statements) await tx.execute(sql.raw(statement));
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});

describe('build template library', () => {
  it('creates, edits and deletes with audited history and a tombstone', async () => {
    const { owner, member, campaignId } = await withMember();
    const source = await book(owner.token, campaignId);
    expect((await call(member.token, 'POST', path(campaignId), template(source.id))).status).toBe(
      403,
    );
    const created = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'POST',
      path(campaignId),
      template(source.id),
    );
    expect((await call(owner.token, 'POST', path(campaignId), template(source.id))).status).toBe(
      409,
    );
    const edited = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'PATCH',
      path(campaignId, created.id),
      { description: 'Customize freely.' },
    );
    expect(edited.plan).toEqual(created.plan);
    expect(edited.revision).toBeGreaterThan(created.revision);
    expect((await call(member.token, 'DELETE', path(campaignId, created.id))).status).toBe(403);
    await ok(owner.token, 'DELETE', path(campaignId, created.id));

    const history = await rows(
      sql`select op, actor_user_id from entity_history where entity_id = ${created.id}
          and entity_class = 'campaign_library_build_template' order by id`,
    );
    expect(history.map((row) => row.op)).toEqual(['insert', 'update', 'delete']);
    expect(history.every((row) => row.actor_user_id === owner.userId)).toBe(true);
    expect(
      await rows(
        sql`select campaign_id from entity_tombstones where entity_id = ${created.id}
            and entity_class = 'campaign_library_build_template'`,
      ),
    ).toEqual([{ campaign_id: campaignId }]);
  });

  it('keeps restricted templates from members, including in the change history', async () => {
    const { owner, member, campaignId } = await withMember();
    await ok(owner.token, 'POST', path(campaignId), template(null, { restricted: true }));
    expect(await listed(member.token, campaignId)).toEqual([]);
    expect(await listed(owner.token, campaignId)).toHaveLength(1);
    const exported = await ok<string>(
      member.token,
      'GET',
      `/campaigns/${campaignId}/library/export`,
    );
    expect(parse(exported).library.buildTemplates).toEqual([]);
    const history = await ok<unknown>(member.token, 'GET', `/campaigns/${campaignId}/history`);
    expect(JSON.stringify(history)).not.toContain('Harbor Runner');
  });

  it('does not republish earlier template versions by deleting a restricted template', async () => {
    const { owner, member, campaignId } = await withMember();
    const created = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'POST',
      path(campaignId),
      template(null),
    );
    const history = async (token: string) =>
      ok<{ entityId: string }[]>(token, 'GET', `/campaigns/${campaignId}/history?detail=1`);
    expect((await history(member.token)).some((event) => event.entityId === created.id)).toBe(true);
    await ok(owner.token, 'PATCH', path(campaignId, created.id), { restricted: true });
    await ok(owner.token, 'DELETE', path(campaignId, created.id));
    expect((await history(member.token)).some((event) => event.entityId === created.id)).toBe(
      false,
    );
    const ownerHistory = await history(owner.token);
    expect(ownerHistory.filter((event) => event.entityId === created.id)).toHaveLength(3);
  });

  it('refuses a plan citing an unknown book and keeps a cited book', async () => {
    const owner = await createTestActor('bt-book');
    const { id } = await campaign(owner.token);
    const foreign = await book(owner.token, (await campaign(owner.token)).id);
    const unknown = template(null);
    unknown.plan = template(foreign.id).plan;
    expect((await call(owner.token, 'POST', path(id), unknown)).status).toBe(400);

    const cited = await book(owner.token, id);
    const onlyInPlan = template(null);
    onlyInPlan.plan = template(cited.id).plan;
    await ok(owner.token, 'POST', path(id), onlyInPlan);
    const refused = await call(
      owner.token,
      'DELETE',
      `/campaigns/${id}/library/sources/${cited.id}`,
    );
    expect(refused.status).toBe(400);
  });

  it('rewrites citing plans when the cited entry changes key or book', async () => {
    const owner = await createTestActor('bt-follow');
    const { id } = await campaign(owner.token);
    const first = await book(owner.token, id);
    const second = await ok<{ id: string }>(
      owner.token,
      'POST',
      `/campaigns/${id}/library/sources`,
      { name: 'Harbor Companion, Revised', abbreviation: 'HCR' },
    );
    const skills = `/campaigns/${id}/library/skills`;
    const skill = await ok<{ id: string }>(owner.token, 'POST', skills, {
      name: 'Swimming',
      attribute: 'HT',
      difficulty: 'E',
      sourceId: first.id,
    });
    const created = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'POST',
      path(id),
      template(first.id),
    );
    await ok(owner.token, 'PATCH', `${skills}/${skill.id}`, {
      key: 'diving',
      sourceId: second.id,
    });
    const [followed] = await listed(owner.token, id);
    expect(followed?.plan.nodes[1]).toMatchObject({
      target: { entry: { key: 'diving', sourceId: second.id } },
    });
    expect(followed?.revision).toBeGreaterThan(created.revision);
  });

  it('syncs through the outbox and cursor', async () => {
    const { owner, member, campaignId } = await withMember();
    const entityId = crypto.randomUUID();
    const send = async (operation: Record<string, unknown>) => {
      const result = await ok<{ outcomes: { status: string; reason?: string }[] }>(
        owner.token,
        'POST',
        '/sync/operations',
        {
          operations: [
            {
              clientOpId: crypto.randomUUID(),
              validationVersion: 1,
              createdAt: new Date().toISOString(),
              entityClass: 'campaign_library_build_template',
              entityId,
              parentId: campaignId,
              ...operation,
            },
          ],
        },
      );
      expect(result.outcomes[0]?.status, result.outcomes[0]?.reason).toBe('applied');
    };
    const pull = async () => {
      const result = await ok<{ changes: { entityId: string; command: string }[] }>(
        member.token,
        'POST',
        '/sync/cursor',
        { cursors: [{ entityClass: 'campaign_library_build_template', sinceRevision: 0 }] },
      );
      return result.changes.filter((change) => change.entityId === entityId);
    };
    await send({ command: 'create', attemptedValue: template(null) });
    expect((await pull()).map((change) => change.command)).toEqual(['patch']);
    await send({ command: 'patch', attemptedValue: { restricted: true } });
    expect((await pull()).map((change) => change.command)).toEqual(['delete']);
    await send({ command: 'delete' });
    expect((await pull()).map((change) => change.command)).toEqual(['delete']);
  });
});

describe('build template YAML', () => {
  const importInto = (token: string, campaignId: string, yaml: string, mode = 'merge') =>
    call(token, 'POST', `/campaigns/${campaignId}/library/import`, { yaml, mode });

  it('moves editions between campaigns, then replaces and prunes', async () => {
    const { owner, member, campaignId } = await withMember();
    const source = await book(owner.token, campaignId);
    await ok(owner.token, 'POST', path(campaignId), template(source.id, { restricted: true }));
    const yaml = await ok<string>(owner.token, 'GET', `/campaigns/${campaignId}/library/export`);
    expect(yaml).not.toContain(source.id);
    expect(yaml).toContain('version: 16');

    const target = (await campaign(owner.token)).id;
    await ok(owner.token, 'POST', path(target), template(null, { name: 'Local Only' }));
    const first = await importInto(owner.token, target, yaml);
    expect(first.status, first.text).toBe(200);
    expect((first.json as ImportResult).buildTemplates).toEqual({
      created: 1,
      updated: 0,
      deleted: 0,
    });
    const targetBook = (
      await ok<{ sources: { id: string; name: string }[] }>(
        owner.token,
        'GET',
        `/campaigns/${target}/library`,
      )
    ).sources.find((row) => row.name === 'Harbor Companion');
    const moved = (await listed(owner.token, target)).find((row) => row.name === 'Harbor Runner');
    expect(targetBook?.id).not.toBe(source.id);
    expect(moved?.sourceId).toBe(targetBook?.id as string);
    expect(moved?.restricted).toBe(true);
    expect(JSON.stringify(moved?.plan)).toContain(targetBook?.id as string);

    const replaced = await importInto(owner.token, target, yaml, 'replace');
    expect((replaced.json as ImportResult).buildTemplates).toEqual({
      created: 0,
      updated: 1,
      deleted: 1,
    });
    expect((await listed(owner.token, target)).map((row) => row.name)).toEqual(['Harbor Runner']);

    // A document without the section (an older export) prunes nothing.
    const older = parse(yaml);
    older.version = 15;
    older.library.buildTemplates = undefined;
    await importInto(owner.token, target, stringify(older), 'replace');
    expect(await listed(owner.token, target)).toHaveLength(1);

    expect((await importInto(member.token, campaignId, yaml)).status).toBe(403);
  });

  it('refuses a file that omits the cited edition', async () => {
    const owner = await createTestActor('bt-missing');
    const { id } = await campaign(owner.token);
    const source = await book(owner.token, id);
    await ok(owner.token, 'POST', path(id), template(source.id));
    const doc = parse(await ok<string>(owner.token, 'GET', `/campaigns/${id}/library/export`));
    doc.library.sources = [];
    const target = (await campaign(owner.token)).id;
    const response = await importInto(owner.token, target, stringify(doc));
    expect(response.status, response.text).toBe(400);
    expect(await listed(owner.token, target)).toEqual([]);
  });
});

describe('build application storage', () => {
  async function setup() {
    const { owner, member, campaignId } = await withMember();
    const open = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'POST',
      path(campaignId),
      template(null),
    );
    const hidden = await ok<LibraryBuildTemplateOut>(
      owner.token,
      'POST',
      path(campaignId),
      template(null, { name: 'Secret', restricted: true }),
    );
    const character = await ok<{ id: string }>(member.token, 'POST', '/characters', {
      name: 'Mara',
      campaignId,
    });
    return { owner, member, campaignId, open, hidden, character };
  }

  it('locks only what the viewer may use', async () => {
    const { owner, member, campaignId, open, hidden } = await setup();
    const read = (userId: string, templateId: string) =>
      withAudit(userId, null, (tx) => lockBuildLibrary(tx, userId, campaignId, templateId));
    expect((await read(member.userId, open.id)).template).toEqual(open);
    expect((await read(member.userId, hidden.id)).template).toBeNull();
    expect((await read(owner.userId, hidden.id)).template?.name).toBe('Secret');
    const outsider = await createTestActor('bt-outsider');
    await expect(read(outsider.userId, open.id)).rejects.toThrow();
  });

  it('stores one immutable receipt that outlives its template', async () => {
    const { owner, member, campaignId, open, character } = await setup();
    const applicationId = crypto.randomUUID();
    const budget = { total: 0, available: null, disadvantages: 0, quirks: 0 };
    const command = buildApplyCommand.parse({
      version: 1,
      applicationId,
      answers: { version: 1, mode: 'build', decisions: [] },
      stillBeingCreated: false,
      review: {
        version: 1,
        state: 'ready',
        campaignId,
        characterId: character.id,
        templateId: open.id,
        templateRevision: open.revision,
        basis: 'basis',
        earnedPoints: 0,
        printedPoints: 20,
        disadvantageCap: null,
        quirkCap: null,
        before: budget,
        after: { ...budget, total: 10 },
        lines: [],
        issues: [],
        customizedPoints: 10,
        matchedPoints: 0,
        changes: [
          {
            nodeId: 'swim',
            subject: { axis: 'st' },
            before: '10',
            after: '11',
            delta: 10,
            reduction: false,
          },
        ],
        creationConfirmationRequired: false,
      },
    });
    const receipt: BuildReceiptV1 = {
      version: 1,
      actorId: member.userId,
      appliedAt: new Date().toISOString(),
      templateName: open.name,
      source: null,
      command,
    };
    const find = () =>
      withAudit(member.userId, applicationId, (tx) => findBuildReceipt(tx, applicationId));
    expect(await find()).toBeNull();
    const insert = () =>
      withAudit(member.userId, applicationId, (tx) => insertBuildReceipt(tx, receipt));
    await insert();
    await expect(insert()).rejects.toThrow();
    await ok(owner.token, 'DELETE', path(campaignId, open.id));

    const stored = await find();
    expect(stored).not.toBeNull();
    if (!stored) return;
    expect(isBuildRetry(stored, member.userId, character.id, command)).toBe(true);
    expect(isBuildRetry(stored, owner.userId, character.id, command)).toBe(false);
    expect(isBuildRetry(stored, member.userId, crypto.randomUUID(), command)).toBe(false);
    expect(
      isBuildRetry(stored, member.userId, character.id, {
        ...command,
        review: { ...command.review, basis: 'other' },
      }),
    ).toBe(false);
    await expect(
      getDb()
        .update(characterBuildReceipts)
        .set({ createdAt: new Date() })
        .where(eq(characterBuildReceipts.id, applicationId))
        .execute(),
    ).rejects.toThrow();
    expect(
      await rows(sql`select batch_id, actor_user_id from entity_history
          where entity_id = ${applicationId} and entity_class = 'character_build_application'`),
    ).toEqual([{ batch_id: applicationId, actor_user_id: member.userId }]);
  });
});
