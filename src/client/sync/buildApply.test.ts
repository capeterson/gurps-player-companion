/**
 * Applying a build template offline (docs/proposals/build-templates.md §8):
 * one local transaction and one ordered operation, protected from cursor rows,
 * rolled back as a whole with a toast, flashes and the answers recovered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildReviewV1 } from '../../shared/schemas/buildTemplate.ts';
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
import { enqueueFieldPatch, readDrainableOps } from './outbox.ts';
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
