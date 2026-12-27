/**
 * Applying a build template offline (docs/proposals/build-templates.md §8):
 * one local transaction and one ordered operation, protected from cursor rows,
 * rolled back as a whole with a toast, flashes and the answers recovered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { traitPurchaseMechanics } from '../../shared/domain/libraryPurchaseMechanics.ts';
import type { BuildReviewV1 } from '../../shared/schemas/buildTemplate.ts';
import { libraryTraitOut } from '../../shared/schemas/campaignLibrary.ts';
import type { OperationEnvelope } from '../../shared/schemas/sync.ts';
import {
  BuildReviewStaleError,
  EMPTY_BUILD_DRAFT,
  applyBuild,
  buildDraftScope,
  previewBuild,
} from '../buildTemplates/drafts/index.ts';
import { getLocalDb, resetLocalDb } from '../db/dexie.ts';
import { readDraftSession } from '../drafts/draftSession.ts';
import { draftScopeKey, writeStoredDraft } from '../drafts/draftStore.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { type FlashEvent, flashBus } from './flashBus.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
  setRejectionNotifier,
} from './orchestrator.ts';
import {
  enqueueCreate,
  enqueueEntityPatch,
  enqueueFieldPatch,
  enqueueManeuver,
  readDrainableOps,
} from './outbox.ts';
import { syncStateStore } from './state.ts';

const requestClientUpdate = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../sw/registerSW.ts', () => ({ requestClientUpdate }));

const USER = '0193b3c0-f1f0-7000-8000-0000000b0001';
const CAMPAIGN = '0193b3c0-f1f0-7000-8000-0000000b0002';
const CHARACTER = '0193b3c0-f1f0-7000-8000-0000000b0003';
const TEMPLATE = '0193b3c0-f1f0-7000-8000-0000000b0004';
const SWIMMING = '0193b3c0-f1f0-7000-8000-0000000b0005';
const APPLICATION = '0193b3c0-f1f0-7000-8000-0000000b0006';
const AT = '2026-01-01T00:00:00.000Z';
const args = {
  characterId: CHARACTER,
  templateId: TEMPLATE,
  answers: EMPTY_BUILD_DRAFT.answers,
  applicationId: APPLICATION,
};

function jwtForUser(userId: string): string {
  const enc = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: userId })}.signature`;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Respond = (ops: OperationEnvelope[]) => Record<string, unknown>[] | Response;

/** `pages` are successive cursor responses; later pulls are empty. */
function stubServer(respond: Respond, pages: unknown[][] = []) {
  const sent: OperationEnvelope[][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/sync/operations')) {
        const { operations } = JSON.parse(String(init?.body)) as {
          operations: OperationEnvelope[];
        };
        sent.push(operations);
        const result = respond(operations);
        return result instanceof Response ? result : json({ outcomes: result });
      }
      const changes = pages.shift() ?? [];
      return json({ changes, nextCursor: {}, hasMore: { character: pages.length > 0 } });
    }),
  );
  return sent;
}

const applied = (ops: OperationEnvelope[]) =>
  ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 20 }));

const drain = () =>
  (
    getSyncOrchestrator() as unknown as { maybeDrainOnce(): Promise<number | undefined> }
  ).maybeDrainOnce();
const pull = () => getSyncOrchestrator().triggerCursorPull();

const character = {
  id: CHARACTER,
  ownerId: USER,
  campaignId: CAMPAIGN,
  name: 'Mara',
  height: null,
  weight: null,
  age: null,
  birthdate: null,
  appearance: null,
  st: 10,
  dx: 10,
  iq: 10,
  ht: 10,
  earnedPoints: 0,
  hpMod: 0,
  willMod: 0,
  perMod: 0,
  fpMod: 0,
  speedQuarterMod: 0,
  moveMod: 0,
  tempEffects: [],
  dismissedWarnings: [],
  activeConditionGroups: [],
  createdAt: AT,
  updatedAt: AT,
  revision: 3,
};

const libraryRow = {
  campaignId: CAMPAIGN,
  sourceId: null,
  sourceLocator: null,
  status: 'complete',
  role: 'definition',
  preferredEdition: false,
  restricted: false,
  extraction: null,
  createdAt: AT,
  updatedAt: AT,
  revision: 5,
};

beforeEach(async () => {
  tokenStore.write({
    accessToken: jwtForUser(USER),
    refreshToken: 'refresh',
    accessTokenExpiresIn: 0,
  });
  getSyncOrchestrator().setCurrentUser(USER);
  const db = getLocalDb();
  await db.syncMeta.put({ key: `bootstrap:${USER}`, value: {} });
  await db.characters.put(character);
  await db.campaigns.put({
    id: CAMPAIGN,
    name: 'Harbor',
    description: null,
    ownerId: USER,
    pointTarget: 100,
    disadvantageCap: null,
    quirkCap: null,
    createdAt: AT,
    updatedAt: AT,
    revision: 2,
  });
  await db.campaignLibrarySkills.put({
    ...libraryRow,
    id: SWIMMING,
    key: 'swimming',
    name: 'Swimming',
    attribute: 'HT',
    difficulty: 'E',
    techLevel: null,
    description: null,
    source: null,
    tags: [],
    groups: [],
    procedures: {},
    specializationPolicy: { kind: 'none' },
    defaultSpecialization: null,
  } as never);
  await db.campaignLibraryBuildTemplates.put({
    ...libraryRow,
    id: TEMPLATE,
    key: 'harbor runner',
    name: 'Harbor Runner',
    printedPoints: null,
    description: null,
    source: null,
    tags: [],
    plan: {
      version: 1,
      root: 'all',
      nodes: [
        { id: 'all', kind: 'all', children: ['dx', 'swim'] },
        {
          id: 'dx',
          kind: 'buy',
          target: { kind: 'stat', axis: 'dx', basis: 'add', value: 1 },
        },
        {
          id: 'swim',
          kind: 'buy',
          target: {
            kind: 'skill',
            entry: { key: 'swimming', sourceId: null },
            unit: 'points',
            value: 2,
          },
        },
      ],
    },
  } as never);
});

afterEach(async () => {
  setRejectionNotifier(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  requestClientUpdate.mockClear();
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  syncStateStore.reset('synced');
  await resetLocalDb();
});

async function reviewed(): Promise<BuildReviewV1> {
  const { review } = await previewBuild(args);
  expect(review.issues).toEqual([]);
  expect(review.state).toBe('ready');
  return review;
}

async function apply() {
  await applyBuild({ ...args, review: await reviewed(), stillBeingCreated: false });
}

function saveDraft(answers = args.answers) {
  const session = readDraftSession();
  return writeStoredDraft({
    accountId: USER,
    sessionId: session.sessionId as string,
    writerId: 'test',
    scope: buildDraftScope(CAMPAIGN, CHARACTER, TEMPLATE),
    label: 'Build: Harbor Runner',
    state: { changes: { answers }, base: { answers: args.answers } },
  });
}

const draft = () =>
  getLocalDb().workingDrafts.get(
    draftScopeKey(USER, buildDraftScope(CAMPAIGN, CHARACTER, TEMPLATE)),
  );
const dx = async () => (await getLocalDb().characters.get(CHARACTER))?.dx;
const skills = () => getLocalDb().characterSkills.toArray();
const patch = (fieldPath: string, attemptedValue: unknown) =>
  enqueueFieldPatch({ entityClass: 'character', entityId: CHARACTER, fieldPath, attemptedValue });

describe('applying a build on this device', () => {
  it('writes the purchases, receipt and one operation together, and keeps them on reload', async () => {
    await saveDraft();
    await apply();
    const db = getLocalDb();
    db.close();
    await db.open();

    expect(await dx()).toBe(11);
    expect(await skills()).toMatchObject([
      { name: 'Swimming', points: 2, librarySkillId: SWIMMING, revision: -1 },
    ]);
    expect(await db.characterBuildReceipts.get(APPLICATION)).toMatchObject({
      characterId: CHARACTER,
      receipt: { actorId: USER, command: { applicationId: APPLICATION } },
    });
    expect(await db.outbox.toArray()).toMatchObject([
      {
        entityClass: 'character_build_application',
        entityId: APPLICATION,
        command: 'create',
        parentId: CHARACTER,
        batchId: APPLICATION,
      },
    ]);
    expect(await draft()).toBeUndefined();
  });

  it('keeps newer answers another tab saved after the review', async () => {
    await saveDraft({ ...args.answers, mode: 'combine' });
    await apply();
    expect((await draft())?.changes).toMatchObject({ answers: { mode: 'combine' } });
  });

  it('replays only the same reviewed command, even after template deletion', async () => {
    const db = getLocalDb();
    const command = { ...args, review: await reviewed(), stillBeingCreated: false };
    await applyBuild(command);
    await db.campaignLibraryBuildTemplates.delete(TEMPLATE);
    await applyBuild(command);
    for (const changed of [
      { templateId: SWIMMING },
      { stillBeingCreated: true },
      { review: { ...command.review, basis: 'different' } },
    ])
      await expect(applyBuild({ ...command, ...changed })).rejects.toThrow('already used');
    expect(await db.outbox.count()).toBe(1);
    expect(await dx()).toBe(11);
    expect(await skills()).toHaveLength(1);
  });

  it('rechecks GM editing permission between preview and local application', async () => {
    const db = getLocalDb();
    await db.characters.update(CHARACTER, { ownerId: 'other-player' });
    await db.campaigns.update(CAMPAIGN, { allowGmCharacterEditing: true });
    const review = await reviewed();
    await db.campaigns.update(CAMPAIGN, { allowGmCharacterEditing: false });
    await expect(previewBuild(args)).rejects.toThrow('no longer edit');
    await expect(applyBuild({ ...args, review, stillBeingCreated: false })).rejects.toThrow(
      'no longer edit',
    );
    expect(await dx()).toBe(10);
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps newer raw input even if the active answers did not change', async () => {
    await saveDraft();
    const row = await draft();
    if (!row) throw new Error('Missing draft');
    const changes = { ...row.changes, raw: { value: '1e' } };
    await getLocalDb().workingDrafts.update(row.id, { changes });
    await applyBuild({
      ...args,
      review: await reviewed(),
      stillBeingCreated: false,
      draftChanges: row.changes,
    });
    expect((await draft())?.changes).toEqual(changes);
  });

  it('keeps inactive input off the wire and recovers it with the refused draft', async () => {
    await saveDraft();
    const row = await draft();
    if (!row) throw new Error('Missing draft');
    const changes = { ...row.changes, raw: { inactive: 'private unfinished text' } };
    const base = { ...row.base, raw: {} };
    await getLocalDb().workingDrafts.update(row.id, { changes, base });
    await applyBuild({
      ...args,
      review: await reviewed(),
      stillBeingCreated: false,
      draftChanges: changes,
    });
    expect(await draft()).toBeUndefined();
    const sent = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'Stale review' })),
    );
    await drain();
    expect(JSON.stringify(sent)).not.toContain('private unfinished text');
    expect(await draft()).toMatchObject({ changes, base });
  });

  it('drains a destination purchase before the build and the next campaign move', async () => {
    const other = '0193b3c0-f1f0-7000-8000-0000000b0007';
    await getLocalDb().characters.update(CHARACTER, { campaignId: other });
    await patch('campaignId', CAMPAIGN);
    await enqueueCreate({
      entityClass: 'character_language',
      characterId: CHARACTER,
      entityId: '0193b3c0-f1f0-7000-8000-0000000b0008',
      attemptedValue: {
        name: 'Coastal',
        spokenFluency: 'accented',
        writtenFluency: 'accented',
        points: 4,
      },
    });
    await apply();
    await patch('campaignId', other);
    const sent = stubServer(applied);

    for (let i = 0; i < 4; i++) await drain();

    expect(sent.map((ops) => ops.map((op) => op.fieldPath ?? op.entityClass))).toEqual([
      ['campaignId'],
      ['character_language'],
      ['character_build_application'],
      ['campaignId'],
    ]);
  });

  it('drains a destination maneuver and build after their queued campaign move', async () => {
    await getLocalDb().characters.update(CHARACTER, { campaignId: null });
    await patch('campaignId', CAMPAIGN);
    await enqueueManeuver(
      CHARACTER,
      { campaignId: CAMPAIGN, assignment: 1 },
      { hp: 10, fp: 10 },
      { kind: 'custom', label: 'Brace' },
    );
    await apply();
    const sent = stubServer(applied);

    for (let i = 0; i < 3; i++) await drain();

    expect(sent.map((ops) => ops.map((op) => op.entityClass))).toEqual([
      ['character'],
      ['character_combat'],
      ['character_build_application'],
    ]);
    expect(await getLocalDb().characterCombat.get(CHARACTER)).toMatchObject({ maneuver: 'Brace' });
    expect(await dx()).toBe(11);
  });

  it('sends a build between two queued campaign moves', async () => {
    const OTHER = '0193b3c0-f1f0-7000-8000-0000000b0007';
    await getLocalDb().characters.update(CHARACTER, { campaignId: OTHER });
    await patch('campaignId', CAMPAIGN);
    await apply();
    await patch('campaignId', OTHER);
    const sent = stubServer(applied);

    await drain();
    await drain();
    await drain();

    expect(sent.map((ops) => ops.map((op) => op.fieldPath ?? op.entityClass))).toEqual([
      ['campaignId'],
      ['character_build_application'],
      ['campaignId'],
    ]);
  });

  it('never overwrites another character’s row at a reserved purchase ID', async () => {
    const db = getLocalDb();
    const review = await reviewed();
    const subject = review.changes.find((change) => 'id' in change.subject)?.subject;
    if (!subject || !('id' in subject)) throw new Error('Missing skill purchase');
    const other = { id: subject.id, characterId: 'other', name: 'Other skill', revision: 10 };
    await db.characterSkills.put(other as never);
    await expect(applyBuild({ ...args, review, stillBeingCreated: false })).rejects.toThrow(
      'already in use',
    );
    expect(await skills()).toEqual([other]);
    expect(await dx()).toBe(10);
    expect(await db.outbox.count()).toBe(0);
  });

  it('writes nothing when the transaction fails', async () => {
    await saveDraft();
    const review = await reviewed();
    vi.spyOn(getLocalDb().outbox, 'add').mockRejectedValue(new Error('disk full'));
    await expect(applyBuild({ ...args, review, stillBeingCreated: false })).rejects.toThrow(
      'disk full',
    );
    expect(await dx()).toBe(10);
    expect(await skills()).toEqual([]);
    expect(await getLocalDb().characterBuildReceipts.count()).toBe(0);
    expect(await draft()).toBeDefined();
  });

  it('reviews a template created offline exactly as its saved row', async () => {
    const db = getLocalDb();
    const saved = await reviewed();
    const row = await db.campaignLibraryBuildTemplates.get(TEMPLATE);
    await db.campaignLibraryBuildTemplates.put({
      id: TEMPLATE,
      campaignId: CAMPAIGN,
      name: row?.name,
      key: row?.key,
      plan: row?.plan,
      revision: -1,
    } as never);
    const speculative = await reviewed();
    expect(speculative.basis).toBe(saved.basis);
  });

  it('refuses a review the sheet has moved past', async () => {
    const review = await reviewed();
    await getLocalDb().characters.update(CHARACTER, { dx: 12 });
    await expect(applyBuild({ ...args, review, stillBeingCreated: false })).rejects.toBeInstanceOf(
      BuildReviewStaleError,
    );
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('sends in order and retries the same operation after a lost acknowledgement', async () => {
    await patch('dx', 9);
    await apply();
    await patch('dx', 13);
    let calls = 0;
    const sent = stubServer((ops) => (++calls === 2 ? json({}, 500) : applied(ops)));

    await drain();
    await drain();
    await getLocalDb().outbox.toCollection().modify({ nextEarliestAttemptAt: undefined });
    await drain();
    await drain();

    expect(sent.map((ops) => ops.map((op) => [op.entityClass, op.attemptedValue]))).toMatchObject([
      [['character', 9]],
      [['character_build_application', { applicationId: APPLICATION }]],
      [['character_build_application', { applicationId: APPLICATION }]],
      [['character', 13]],
    ]);
    expect(sent[2]?.[0]?.clientOpId).toBe(sent[1]?.[0]?.clientOpId);
    expect(await getLocalDb().outbox.count()).toBe(0);
    expect(await dx()).toBe(13);
    expect((await getLocalDb().characters.get(CHARACTER))?.revision).toBe(20);
  });

  it('keeps its writes ahead of stale cursor rows, then converges page by page', async () => {
    await apply();
    const [skill] = await skills();
    const row = (entityClass: string, data: Record<string, unknown>) => ({
      entityClass,
      entityId: data.id,
      command: 'patch',
      revision: data.revision,
      data,
    });
    stubServer(applied, [
      [row('character', { ...character, dx: 10, name: 'Renamed', revision: 9 })],
    ]);
    await pull();
    expect(await getLocalDb().characters.get(CHARACTER)).toMatchObject({ dx: 11, name: 'Renamed' });

    stubServer(applied, [
      [row('character', { ...character, dx: 11, revision: 20 })],
      [row('character_skill', { ...skill, points: 2, revision: 21 })],
    ]);
    await drain();
    expect(await dx()).toBe(11);
    expect(await skills()).toMatchObject([{ points: 2, revision: 21 }]);
  });

  it('recovers a later server edit hidden during a lost-ack retry', async () => {
    await apply();
    let attempts = 0;
    let since = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (String(input).endsWith('/sync/operations'))
        return ++attempts === 1 ? json({}, 500) : json({ outcomes: applied(body.operations) });
      since = body.cursors.find(
        (c: { entityClass: string }) => c.entityClass === 'character',
      ).sinceRevision;
      const newer = {
        entityClass: 'character',
        entityId: CHARACTER,
        command: 'patch',
        revision: 25,
        data: { ...character, dx: 12, revision: 25 },
      };
      return json({
        changes: since < 25 ? [newer] : [],
        nextCursor: { character: 25 },
        hasMore: {},
      });
    });
    await drain();
    await pull();
    expect(await dx()).toBe(11);
    await getLocalDb().outbox.toCollection().modify({ nextEarliestAttemptAt: undefined });
    await drain();
    expect(attempts).toBe(2);
    expect(since).toBeLessThan(25);
    expect(await dx()).toBe(12);
  });

  it('does not restore private stats when a masked build is refused', async () => {
    const db = getLocalDb();
    await db.characters.update(CHARACTER, { dx: 9, ownerId: 'other-player' });
    await db.campaigns.update(CAMPAIGN, { allowGmCharacterEditing: true });
    await apply();
    await db.campaigns.update(CAMPAIGN, {
      ownerId: 'other-gm',
      allowGmCharacterEditing: false,
      shareCharacterSheets: false,
    });
    stubServer(applied);
    await pull();
    expect(await dx()).toBe(10);
    const [op] = await db.outbox.toArray();
    if (!op) throw new Error('Missing queued build');
    await db.outbox.update(op.clientOpId, { attemptCount: 4 });
    await getSyncOrchestrator().revertFailedOperation(op.clientOpId);
    expect(await dx()).toBe(10);
    expect(await skills()).toEqual([]);
    expect(await draft()).toBeUndefined();
  });

  it('preserves a pending build when its input edit fails, then restores the real baseline', async () => {
    await patch('dx', 9);
    await apply();
    expect(await dx()).toBe(11);
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'Changed' })),
    );
    await drain();
    expect(await dx()).toBe(11);
    await drain();
    expect(await dx()).toBe(10);
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('rebases every field of a later trait edit when the build and edit both fail', async () => {
    const db = getLocalDb();
    const id = '0193b3c0-f1f0-7000-8000-0000000b0009';
    const source = libraryTraitOut.parse({
      ...libraryRow,
      id: '0193b3c0-f1f0-7000-8000-0000000b0010',
      key: 'sight',
      kind: 'advantage',
      name: 'Sight',
      basePoints: 0,
      pointsPerLevel: 2,
      maxLevel: 5,
      description: null,
      source: null,
    });
    await db.campaignLibraryTraits.put({ ...source, revision: libraryRow.revision });
    await db.characterTraits.put({
      id,
      characterId: CHARACTER,
      name: 'Sight',
      kind: 'advantage',
      points: 2,
      level: 1,
      notes: 'Retain',
      variantName: null,
      modifiers: [],
      libraryTraitId: source.id,
      libraryMechanics: traitPurchaseMechanics(source),
      createdAt: AT,
      updatedAt: AT,
      revision: 4,
    });
    await db.campaignLibraryBuildTemplates.update(TEMPLATE, {
      plan: {
        version: 1,
        root: 'all',
        nodes: [
          { id: 'all', kind: 'all', children: ['sight'] },
          {
            id: 'sight',
            kind: 'buy',
            target: {
              kind: 'trait',
              traitKind: 'advantage',
              entry: { key: 'sight', sourceId: null },
              levels: 2,
            },
          },
        ],
      },
    });
    await apply();
    expect(await db.characterTraits.get(id)).toMatchObject({ level: 2, points: 4 });
    await enqueueEntityPatch({
      entityClass: 'character_trait',
      characterId: CHARACTER,
      entityId: id,
      attemptedValue: { level: 3, points: 6 },
    });
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'Changed' })),
    );
    await drain();
    expect(await db.characterTraits.get(id)).toMatchObject({ level: 3, points: 6 });
    await drain();
    expect(await db.characterTraits.get(id)).toMatchObject({
      level: 1,
      points: 2,
      notes: 'Retain',
    });
  });

  it('rolls the whole build back, keeps newer intent and recovers the answers', async () => {
    const flashes: FlashEvent[] = [];
    const toasts: string[] = [];
    await apply();
    const [skill] = await skills();
    await patch('dx', 14);
    await enqueueFieldPatch({
      entityClass: 'character_skill',
      entityId: skill?.id as string,
      characterId: CHARACTER,
      fieldPath: 'points',
      attemptedValue: 4,
    });
    expect((await readDrainableOps(10)).map((op) => op.entityClass)).toEqual([
      'character_build_application',
    ]);
    setRejectionNotifier((rec) => toasts.push(`${rec.humanName}: ${rec.reason}`));
    const off = [`character_build_application:${CHARACTER}:entry`, `character:${CHARACTER}:dx`].map(
      (key) => flashBus.subscribe(key, (event) => flashes.push(event)),
    );
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'Stale review' })),
    );

    await drain();

    for (const unsubscribe of off) unsubscribe();
    expect(await dx()).toBe(14);
    expect(await skills()).toEqual([]);
    expect(await getLocalDb().characterBuildReceipts.count()).toBe(0);
    expect(await getLocalDb().outbox.toArray()).toMatchObject([
      { fieldPath: 'dx', attemptedValue: 14, prevValue: 10 },
    ]);
    expect(toasts).toContain('Apply Harbor Runner: Stale review');
    expect(toasts).toHaveLength(2);
    expect(flashes).toHaveLength(2);
    expect((await draft())?.changes).toEqual({ answers: args.answers });
  });

  it('keeps the build applied if the device cannot remove its queued command on discard', async () => {
    const db = getLocalDb();
    await apply();
    const [op] = await db.outbox.toArray();
    if (!op) throw new Error('Missing application');
    await db.outbox.update(op.clientOpId, { status: 'transient_retry', attemptCount: 4 });
    vi.spyOn(db.outbox, 'delete').mockRejectedValueOnce(new Error('Storage failure'));
    await expect(getSyncOrchestrator().revertFailedOperation(op.clientOpId)).rejects.toThrow(
      'Storage failure',
    );
    expect(await dx()).toBe(11);
    expect(await skills()).toMatchObject([{ name: 'Swimming' }]);
    expect(await db.characterBuildReceipts.get(APPLICATION)).toBeDefined();
    expect(await db.outbox.get(op.clientOpId)).toBeDefined();
  });

  it('keeps the queued build for a user-chosen reload when the server refuses this client', async () => {
    await apply();
    stubServer(() => json({ error: 'client_outdated' }, 426));

    await drain();

    expect(requestClientUpdate).toHaveBeenCalledTimes(1);
    expect(await dx()).toBe(11);
    expect(await getLocalDb().outbox.toArray()).toMatchObject([
      { entityClass: 'character_build_application', status: 'pending', attemptCount: 0 },
    ]);
  });

  it('purges templates, receipts and drafts at sign-out', async () => {
    await apply();
    await saveDraft();

    await getSyncOrchestrator().purge();

    const db = getLocalDb();
    expect(await db.campaignLibraryBuildTemplates.count()).toBe(0);
    expect(await db.characterBuildReceipts.count()).toBe(0);
    expect(await db.workingDrafts.count()).toBe(0);
  });
});
