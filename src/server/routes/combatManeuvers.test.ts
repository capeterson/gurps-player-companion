import { describe, expect, it } from 'bun:test';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import type { CombatStateOut } from '../../shared/schemas/combat.ts';
import {
  type LibraryManeuverOut,
  type ManeuverIntent,
  libraryManeuverOut,
} from '../../shared/schemas/maneuver.ts';
import type {
  SyncCursorRequest,
  SyncCursorResponse,
  SyncOperationsResponse,
} from '../../shared/schemas/sync.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { createApp } from '../app.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);

function api(token: string, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  expect(response.status, await response.clone().text()).toBe(status);
  return response.json() as Promise<T>;
}

async function campaign(token: string, name: string) {
  return json<{ id: string }>(
    await api(token, 'POST', '/campaigns', { name, shareCharacterSheets: true }),
    201,
  );
}

async function character(token: string, campaignId: string) {
  return json<CharacterDetail>(
    await api(token, 'POST', '/characters', {
      name: 'Sable the Courier',
      campaignId,
      st: 14,
    }),
    201,
  );
}

function definitionIntent(
  definition: LibraryManeuverOut,
  previousId: string | null = null,
  assignment = 0,
): ManeuverIntent {
  return {
    kind: 'campaign',
    declarationId: crypto.randomUUID(),
    previousId,
    assignment,
    campaignId: definition.campaignId,
    definitionId: definition.id,
    definitionRevision: definition.revision,
  };
}

function writeCombat(token: string, id: string, body: unknown, key?: string) {
  return api(token, 'PATCH', `/characters/${id}/combat`, body, key);
}

async function combat(token: string, id: string) {
  return (await json<CharacterDetail>(await api(token, 'GET', `/characters/${id}`))).combat;
}

async function cursor(token: string, cursors: SyncCursorRequest['cursors']) {
  return json<SyncCursorResponse>(await api(token, 'POST', '/sync/cursor', { cursors }));
}

function operation(parentId: string, fieldPath: string | undefined, attemptedValue: unknown) {
  return {
    clientOpId: crypto.randomUUID(),
    entityClass: 'character_combat',
    entityId: parentId,
    parentId,
    command: 'patch',
    fieldPath,
    attemptedValue,
    validationVersion: 1,
    createdAt: new Date().toISOString(),
  };
}

async function sync(token: string, ...operations: unknown[]) {
  return (
    await json<SyncOperationsResponse>(await api(token, 'POST', '/sync/operations', { operations }))
  ).outcomes;
}

const declarationStart = { previousId: null, assignment: 0 } as const;
const guardRules = { attack: { mode: 'none' }, defense: { unavailable: ['parry'] } } as const;

describe('authoritative combat maneuver declarations', () => {
  it('pins campaign mechanics rather than an equal catalog label; rejects forged inputs and superseded replay', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-authority');
    const { accessToken: outsider } = await createTestActor('combat-maneuver-outsider');
    const a = await campaign(owner, 'Test Camp Alpha');
    const b = await campaign(owner, 'Test Camp Beta');
    const player = await character(owner, a.id);
    const createDefinition = {
      clientOpId: crypto.randomUUID(),
      entityClass: 'campaign_library_maneuver',
      entityId: crypto.randomUUID(),
      parentId: a.id,
      command: 'create',
      attemptedValue: { name: 'Attack', mechanics: guardRules },
      validationVersion: 1,
      createdAt: new Date().toISOString(),
    };
    const [created] = await sync(owner, createDefinition);
    expect(created).toMatchObject({
      status: 'applied',
      latestEntity: {
        id: createDefinition.entityId,
        revision: created?.newRevision,
        mechanics: guardRules,
      },
    });
    expect((await sync(owner, createDefinition))[0]).toEqual(created);
    const original = libraryManeuverOut.parse(created?.latestEntity);
    const editDefinition = {
      ...createDefinition,
      clientOpId: crypto.randomUUID(),
      command: 'patch',
      baseRevision: original.revision,
      attemptedValue: { description: 'Synthetic guide.' },
    };
    const [edited] = await sync(owner, editDefinition);
    expect(edited).toMatchObject({
      status: 'applied',
      latestEntity: { revision: edited?.newRevision, description: 'Synthetic guide.' },
    });
    expect((await sync(owner, editDefinition))[0]).toEqual(edited);
    const updated = libraryManeuverOut.parse(edited?.latestEntity);
    const intent = definitionIntent(updated);
    expect((await writeCombat(outsider, player.id, { maneuverSelection: intent })).status).toBe(
      403,
    );
    const [notEditor] = await sync(outsider, operation(player.id, 'maneuverSelection', intent));
    expect(notEditor?.status).toBe('unauthorized');
    expect(notEditor?.maneuverFailure).toBeUndefined();
    expect(notEditor?.latestEntity).toBeUndefined();
    expect(
      (await writeCombat(owner, player.id, { maneuverSelection: definitionIntent(original) }))
        .status,
    ).toBe(409);
    const foreignScope = { ...intent, campaignId: b.id };
    const foreignResponse = await writeCombat(owner, player.id, {
      maneuverSelection: foreignScope,
    });
    expect(foreignResponse.status).toBe(403);
    const [wrongScope] = await sync(owner, operation(player.id, 'maneuverSelection', foreignScope));
    expect(wrongScope).toMatchObject({
      status: 'rejected',
      maneuverFailure: 'intent_scope_mismatch',
    });
    expect(wrongScope?.latestEntity).toBeUndefined();
    expect(
      (
        await writeCombat(owner, player.id, {
          maneuverSelection: { ...intent, mechanics: guardRules },
        })
      ).status,
    ).toBe(422);
    expect(
      (await writeCombat(owner, player.id, { maneuver: 'Custom text', maneuverSelection: intent }))
        .status,
    ).toBe(422);
    expect(await combat(owner, player.id)).toBeNull();

    const declare = operation(player.id, 'maneuverSelection', intent);
    expect((await sync(owner, declare))[0]?.status).toBe('applied');
    expect(await combat(owner, player.id)).toMatchObject({
      currentHp: 14,
      maneuver: 'Attack',
      maneuverSelection: {
        kind: 'campaign',
        declarationId: intent.declarationId,
        definitionId: original.id,
        definitionRevision: updated.revision,
        mechanics: guardRules,
      },
    });
    const pool = (await sync(owner, operation(player.id, 'currentFp', 3)))[0];
    expect(pool?.status).toBe('applied');
    expect((await sync(owner, declare))[0]).toMatchObject({
      status: 'applied',
      newRevision: pool?.newRevision,
    });
    const stale = operation(player.id, 'maneuverSelection', {
      kind: 'catalog',
      key: 'attack',
      declarationId: crypto.randomUUID(),
      ...declarationStart,
    });
    expect((await sync(owner, stale))[0]).toMatchObject({ status: 'rejected' });
    expect(
      (await writeCombat(owner, player.id, { maneuver: '  Attack  ', posture: 'kneeling' })).status,
    ).toBe(200);
    expect((await sync(owner, declare))[0]).toMatchObject({ status: 'rejected' });
    expect(await combat(owner, player.id)).toMatchObject({
      currentHp: 14,
      currentFp: 3,
      posture: 'kneeling',
      maneuver: 'Attack',
      maneuverSelection: null,
    });
    const custom: ManeuverIntent = {
      ...declarationStart,
      declarationId: crypto.randomUUID(),
      kind: 'custom',
      label: 'Attack',
    };
    const accepted = await json<{ combat: CombatStateOut; character: CharacterDetail }>(
      await writeCombat(owner, player.id, { maneuverSelection: custom }),
    );
    expect(accepted.character.combat).toEqual(accepted.combat);
    expect(accepted.combat.maneuverSelection).toEqual({
      kind: 'custom',
      label: 'Attack',
      declarationId: custom.declarationId,
    });
  });

  it('rejects new combat fields mixed with an already accepted declaration', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-mixed-replay');
    const a = await campaign(owner, 'Test Camp Alpha');
    const { id } = await character(owner, a.id);
    const custom = {
      ...declarationStart,
      kind: 'custom',
      label: 'Inspect the latch',
      declarationId: crypto.randomUUID(),
    } satisfies ManeuverIntent;
    const first = { maneuverSelection: custom, currentHp: 6, posture: 'kneeling' };
    expect((await writeCombat(owner, id, first)).status).toBe(200);
    expect((await writeCombat(owner, id, first)).status).toBe(200);

    const changeHp = { currentHp: 8, conditions: ['Cold'] };
    const refusal = await json<{ error: string }>(
      await writeCombat(owner, id, { ...changeHp, maneuverSelection: custom }),
      409,
    );
    expect(refusal.error).toContain('separately');
    expect(await combat(owner, id)).toMatchObject({
      currentHp: 6,
      conditions: [],
      maneuverSelection: { declarationId: custom.declarationId },
    });
    expect((await writeCombat(owner, id, changeHp)).status).toBe(200);
    expect(await combat(owner, id)).toMatchObject({
      ...changeHp,
      maneuverSelection: { declarationId: custom.declarationId },
    });

    const next = {
      kind: 'clear',
      declarationId: crypto.randomUUID(),
      previousId: custom.declarationId,
      assignment: 0,
    } satisfies ManeuverIntent;
    const batch = { maneuverSelection: next, currentFp: 4, conditions: ['Cold', 'Wet'] };
    const original = operation(id, undefined, batch);
    const [accepted] = await sync(owner, original);
    expect(accepted?.status).toBe('applied');
    expect((await sync(owner, original))[0]).toEqual(accepted);

    const changeFp = { currentFp: 2, posture: 'standing' };
    const mixed = operation(id, undefined, { ...batch, ...changeFp });
    expect((await sync(owner, mixed))[0]).toEqual({
      clientOpId: mixed.clientOpId,
      status: 'rejected',
      reason: refusal.error,
    });
    expect(await combat(owner, id)).toMatchObject({
      currentHp: 8,
      currentFp: 4,
      posture: 'kneeling',
      conditions: batch.conditions,
      maneuverSelection: { declarationId: next.declarationId },
    });
    expect((await sync(owner, operation(id, undefined, changeFp)))[0]?.status).toBe('applied');
    expect(await combat(owner, id)).toMatchObject({
      ...changeFp,
      conditions: batch.conditions,
      maneuverSelection: { declarationId: next.declarationId },
    });
  });

  it('replays a Wait conversion only for its original declaration and rejects pre-transfer work after A → B → A', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-transfer');
    const a = await campaign(owner, 'Test Camp Alpha');
    const b = await campaign(owner, 'Test Camp Beta');
    const { id } = await character(owner, a.id);
    const wait = {
      ...declarationStart,
      kind: 'catalog',
      key: 'wait',
      declarationId: crypto.randomUUID(),
      wait: {
        trigger: 'The stage light turns on.',
        response: 'all_out_attack',
        variant: 'melee_determined',
      },
    } satisfies ManeuverIntent;
    const when = {
      kind: 'trigger_wait',
      declarationId: crypto.randomUUID(),
      previousId: wait.declarationId,
      assignment: 0,
      defended: false,
    } satisfies ManeuverIntent;
    expect((await writeCombat(owner, id, { maneuverSelection: wait, currentHp: 6 })).status).toBe(
      200,
    );
    const blocked = await writeCombat(owner, id, {
      maneuverSelection: {
        ...when,
        declarationId: crypto.randomUUID(),
        defended: true,
      },
    });
    expect(blocked.status).toBe(422);
    expect(await combat(owner, id)).toMatchObject({
      maneuverSelection: {
        declarationId: wait.declarationId,
        wait: wait.wait,
      },
    });
    const convert = operation(id, 'maneuverSelection', when);
    const [converted] = await sync(owner, convert);
    expect(converted?.status).toBe('applied');
    expect((await sync(owner, convert))[0]).toEqual(converted);
    expect(await combat(owner, id)).toMatchObject({
      maneuverSelection: {
        declarationId: wait.declarationId,
        wait: { triggerId: when.declarationId },
      },
    });
    for (const scope of [b, a]) {
      const response = await api(owner, 'PATCH', `/characters/${id}`, { campaignId: scope.id });
      expect(response.status).toBe(200);
    }
    const transferred = await json<CharacterDetail>(await api(owner, 'GET', `/characters/${id}`));
    expect(transferred).toMatchObject({
      campaignId: a.id,
      maneuverAssignment: 2,
      combat: { currentHp: 6, maneuver: null, maneuverSelection: null },
    });
    expect((await sync(owner, convert))[0]?.status).toBe('rejected');
    const staleUnaccepted = { ...wait, declarationId: crypto.randomUUID() };
    expect((await writeCombat(owner, id, { maneuverSelection: staleUnaccepted })).status).toBe(409);
    const accepted = { ...staleUnaccepted, assignment: 2 };
    expect((await writeCombat(owner, id, { maneuverSelection: accepted })).status).toBe(200);
    expect(
      (await sync(owner, operation(id, 'maneuverSelection', { ...when, assignment: 2 })))[0]
        ?.status,
    ).toBe('rejected');
  });

  it('redacts current, cached and historical projections on review and visibility loss; accessible deletion retains only the snapshot', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-visibility');
    const member = await createTestActor('combat-maneuver-member');
    const a = await campaign(owner, 'Test Camp Alpha');
    const added = await api(owner, 'POST', `/campaigns/${a.id}/members`, { email: member.email });
    expect(added.status).toBe(200);
    const player = await character(member.accessToken, a.id);
    const entries = `/campaigns/${a.id}/library/maneuvers`;
    const privateGuide = 'Synthetic private guide text.';
    const original = await json<LibraryManeuverOut>(
      await api(owner, 'POST', entries, {
        name: 'Copper Lantern Drill',
        description: privateGuide,
        mechanics: guardRules,
      }),
      201,
    );
    const entry = `${entries}/${original.id}`;
    const typed = definitionIntent(original);
    const editKey = crypto.randomUUID();
    expect(
      (await writeCombat(member.accessToken, player.id, { maneuverSelection: typed }, editKey))
        .status,
    ).toBe(200);
    const scopes = [
      { entityClass: 'character_combat', sinceRevision: 0 },
      { entityClass: 'campaign_library_maneuver', sinceRevision: 0 },
    ] satisfies SyncCursorRequest['cursors'];
    const before = await cursor(member.accessToken, scopes);
    const afterBefore = scopes.map(({ entityClass }) => ({
      entityClass,
      sinceRevision: before.nextCursor[entityClass] ?? 0,
    }));
    const publication = await json<{ id: string }>(
      await api(member.accessToken, 'POST', `/characters/${player.id}/shares`),
      201,
    );
    const publicPage = await app.request(`/share/${publication.id}?view=html`);
    expect(publicPage.status).toBe(200);
    const publicText = await publicPage.text();
    for (const value of [original.name, original.id, privateGuide])
      expect(publicText).not.toContain(value);
    expect((await api(owner, 'PATCH', entry, { status: 'needs_review' })).status).toBe(200);
    expect(await combat(member.accessToken, player.id)).toMatchObject({
      maneuver: null,
      maneuverSelection: null,
      maneuverWithheld: true,
    });
    const afterReview = await cursor(member.accessToken, afterBefore);
    expect(afterReview.changes).toContainEqual(
      expect.objectContaining({
        entityId: player.id,
        entityClass: 'character_combat',
        data: expect.objectContaining({ maneuver: null, maneuverSelection: null }),
      }),
    );
    const replay = await json<{ combat: CombatStateOut }>(
      await writeCombat(member.accessToken, player.id, { maneuverSelection: typed }, editKey),
    );
    expect(replay.combat).toMatchObject({ maneuver: null, maneuverSelection: null });
    expect(
      (await api(owner, 'PATCH', entry, { restricted: true, status: 'complete' })).status,
    ).toBe(200);
    expect((await cursor(member.accessToken, afterBefore)).changes).toContainEqual(
      expect.objectContaining({
        entityId: original.id,
        command: 'delete',
        redacted: true,
      }),
    );
    expect(await combat(owner, player.id)).toMatchObject({ maneuver: original.name });
    const [noLongerVisible] = await sync(
      member.accessToken,
      operation(player.id, 'maneuverSelection', definitionIntent(original)),
    );
    expect(noLongerVisible).toMatchObject({
      status: 'rejected',
      maneuverFailure: 'definition_unavailable',
      latestEntity: { maneuver: null, maneuverSelection: null, maneuverWithheld: true },
    });
    expect(JSON.stringify(noLongerVisible)).not.toContain(original.id);
    expect(JSON.stringify(noLongerVisible)).not.toContain(original.name);
    expect((await api(owner, 'DELETE', entry)).status).toBe(204);
    const history = await api(
      member.accessToken,
      'GET',
      `/characters/${player.id}/history?detail=1`,
    );
    expect(history.status).toBe(200);
    const text = await history.text();
    expect(text).not.toContain(original.id);
    expect(text).not.toContain(original.name);
    expect(await combat(member.accessToken, player.id)).toMatchObject({
      maneuver: null,
      maneuverSelection: null,
    });

    const visibleGuide = 'Look before crossing.';
    const visible = await json<LibraryManeuverOut>(
      await api(owner, 'POST', entries, {
        name: 'Quiet Door Drill',
        description: visibleGuide,
        mechanics: guardRules,
      }),
      201,
    );
    const stillVisible = definitionIntent(visible);
    expect(
      (await writeCombat(member.accessToken, player.id, { maneuverSelection: stillVisible }))
        .status,
    ).toBe(200);
    await json<LibraryManeuverOut>(
      await api(owner, 'PATCH', `${entries}/${visible.id}`, {
        name: 'Revised Door Drill',
        mechanics: { attack: { mode: 'any' } },
      }),
    );
    expect((await api(owner, 'DELETE', `${entries}/${visible.id}`)).status).toBe(204);
    expect(await combat(member.accessToken, player.id)).toMatchObject({
      maneuver: 'Quiet Door Drill',
      maneuverSelection: { mechanics: guardRules, definitionRevision: visible.revision },
    });
    const [deleted] = await sync(
      member.accessToken,
      operation(
        player.id,
        'maneuverSelection',
        definitionIntent(visible, stillVisible.declarationId),
      ),
    );
    expect(deleted).toMatchObject({
      status: 'rejected',
      maneuverFailure: 'definition_unavailable',
      latestEntity: {
        maneuver: 'Quiet Door Drill',
        maneuverSelection: {
          declarationId: stillVisible.declarationId,
          definitionRevision: visible.revision,
        },
      },
    });
    expect(JSON.stringify(deleted)).not.toContain(visibleGuide);
  });

  it('rejects a hidden or deleted definition before first touch without denying sheet writes', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-unavailable-owner');
    const member = await createTestActor('combat-maneuver-unavailable-player');
    const a = await campaign(owner, 'Test Camp Alpha');
    const added = await api(owner, 'POST', `/campaigns/${a.id}/members`, { email: member.email });
    expect(added.status).toBe(200);
    const { id } = await character(member.accessToken, a.id);
    const entries = `/campaigns/${a.id}/library/maneuvers`;
    const hidden = await json<LibraryManeuverOut>(
      await api(owner, 'POST', entries, {
        name: 'Private Gate Drill',
        restricted: true,
        mechanics: guardRules,
      }),
      201,
    );
    const rejected = definitionIntent(hidden);
    const body = { maneuverSelection: rejected, currentHp: 1 };
    const refusal = await json<{ error: string }>(
      await writeCombat(member.accessToken, id, body),
      422,
    );
    expect(refusal).toEqual({ error: expect.any(String) });
    expect(JSON.stringify(refusal)).not.toContain(hidden.name);
    expect(JSON.stringify(refusal)).not.toContain(hidden.id);
    expect(refusal.error).not.toContain(String(hidden.revision));

    const upload = operation(id, undefined, { ...body, currentFp: 2 });
    const [outcome] = await sync(member.accessToken, upload);
    expect(outcome).toEqual({
      clientOpId: upload.clientOpId,
      status: 'rejected',
      maneuverFailure: 'definition_unavailable',
      reason: refusal.error,
      latestEntity: null,
    });
    expect((await api(owner, 'DELETE', `${entries}/${hidden.id}`)).status).toBe(204);
    expect(
      await json<{ error: string }>(await writeCombat(member.accessToken, id, body), 422),
    ).toEqual(refusal);
    expect((await sync(member.accessToken, upload))[0]).toEqual(outcome);
    expect(await combat(member.accessToken, id)).toBeNull();

    const custom = {
      ...declarationStart,
      kind: 'custom',
      label: 'Inspect the latch',
      declarationId: crypto.randomUUID(),
    } satisfies ManeuverIntent;
    const accepted = await json<{ combat: CombatStateOut }>(
      await writeCombat(member.accessToken, id, { maneuverSelection: custom }),
    );
    expect(accepted.combat).toMatchObject({
      currentHp: 14,
      currentFp: 10,
      maneuver: 'Inspect the latch',
      maneuverSelection: { declarationId: custom.declarationId, kind: 'custom' },
    });
    const clear = operation(id, 'maneuverSelection', {
      kind: 'clear',
      assignment: 0,
      declarationId: crypto.randomUUID(),
      previousId: custom.declarationId,
    } satisfies ManeuverIntent);
    expect((await sync(member.accessToken, clear))[0]?.status).toBe('applied');
    expect(await combat(member.accessToken, id)).toMatchObject({
      currentHp: 14,
      currentFp: 10,
      maneuver: null,
      maneuverSelection: { kind: 'clear' },
    });
  });

  it('refuses changed or disabled sources without discarding already accepted choices', async () => {
    const { accessToken: owner } = await createTestActor('combat-maneuver-policy');
    const a = await campaign(owner, 'Test Camp Alpha');
    const { id } = await character(owner, a.id);
    const option = {
      ...declarationStart,
      kind: 'catalog',
      key: 'committed_attack',
      variant: 'determined',
      declarationId: crypto.randomUUID(),
      scope: { campaignId: a.id, source: 'revised' },
    } satisfies ManeuverIntent;
    expect((await writeCombat(owner, id, { maneuverSelection: option })).status).toBe(422);
    const enabled = await api(owner, 'PATCH', `/campaigns/${a.id}`, {
      houseRules: { combatOptions: { committed_attack: 'revised' } },
    });
    expect(enabled.status).toBe(200);
    const declare = operation(id, 'maneuverSelection', option);
    const [accepted] = await sync(owner, declare);
    expect(accepted?.status).toBe('applied');
    const changedSource = await api(owner, 'PATCH', `/campaigns/${a.id}`, {
      houseRules: { combatOptions: { committed_attack: 'martial_arts' } },
    });
    expect(changedSource.status).toBe(200);
    const differentReplay = { ...option, scope: { ...option.scope, source: 'martial_arts' } };
    expect((await writeCombat(owner, id, { maneuverSelection: differentReplay })).status).toBe(409);
    const stale = {
      ...option,
      previousId: option.declarationId,
      declarationId: crypto.randomUUID(),
    };
    expect((await writeCombat(owner, id, { maneuverSelection: stale })).status).toBe(422);
    const next = operation(id, 'maneuverSelection', stale);
    expect((await sync(owner, next))[0]?.status).toBe('rejected');
    expect(await combat(owner, id)).toMatchObject({
      maneuverSelection: { declarationId: option.declarationId, source: 'revised' },
    });

    const disabled = await api(owner, 'PATCH', `/campaigns/${a.id}`, {
      houseRules: { combatOptions: {} },
    });
    expect(disabled.status).toBe(200);
    expect((await sync(owner, declare, next)).map(({ status }) => status)).toEqual([
      'applied',
      'rejected',
    ]);
    expect(await combat(owner, id)).toMatchObject({
      maneuverSelection: { declarationId: option.declarationId, source: 'revised' },
    });
  });
});
