/**
 * Applying a build template through the outbox (AGENTS.md S1/S4/S5/S11).
 *
 * One application changes several sheet rows. They change locally in one Dexie
 * transaction together with a receipt and ONE operation, which the server
 * re-evaluates and applies atomically. The operation carries local-only before
 * images: a refusal restores the whole change, keeps newer intent and puts the
 * answers back into the builder's working draft.
 */
import { buildChildId } from '../../shared/domain/buildTemplates/childId.ts';
import type { BuildEvaluationInput } from '../../shared/domain/buildTemplates/contract.ts';
import { evaluateBuildTemplate } from '../../shared/domain/buildTemplates/index.ts';
import {
  skillPurchaseMechanics,
  traitPurchaseMechanics,
} from '../../shared/domain/libraryPurchaseMechanics.ts';
import { resolveLibrarySkillSpecialization } from '../../shared/domain/librarySkillSpecializations.ts';
import {
  type BuildAnswersV1,
  type BuildApplyCommandV1,
  type BuildReviewV1,
  buildApplyCommand,
} from '../../shared/schemas/buildTemplate.ts';
import { loadBuildInput } from '../buildTemplates/drafts/buildInput.ts';
import { buildDraftScope, buildDraftState } from '../buildTemplates/drafts/draftScope.ts';
import {
  ALL_STORE_NAMES,
  LIBRARY_STORE_NAMES,
  type LocalBuildRowChange,
  type LocalBuildUndo,
  type LocalCharacter,
  type OutboxEntry,
  coalesceKey,
  getLocalDb,
} from '../db/dexie.ts';
import { readDraftSession } from '../drafts/draftSession.ts';
import { draftScopeKey, writeStoredDraft } from '../drafts/draftStore.ts';
import { draftValuesEqual } from '../drafts/draftValues.ts';
import { assertWritableSession } from '../lib/guestSession.ts';
import { readUserIdFromToken } from '../lib/tokenStore.ts';
import { BUILD_APPLY_CLASS, isBuildApply } from './buildApplyOps.ts';
import { makeFlashKey } from './flashBus.ts';
import { newClientId } from './outbox.ts';
import { patchKeys } from './patchKeys.ts';

const LIVE = ['pending', 'in_flight', 'transient_retry'];
/** Cursor classes re-pulled from the start after a refusal, to converge. */
const REPULL = [
  'character',
  'character_trait',
  'character_skill',
  'character_spell',
  'character_language',
] as const;

const KINDS = {
  trait: { entityClass: 'character_trait', store: 'characterTraits', link: 'libraryTraitId' },
  skill: { entityClass: 'character_skill', store: 'characterSkills', link: 'librarySkillId' },
  spell: { entityClass: 'character_spell', store: 'characterSpells', link: 'librarySpellId' },
  language: {
    entityClass: 'character_language',
    store: 'characterLanguages',
    link: 'libraryLanguageId',
  },
} as const;

/** Columns a speculative row needs when its create body leaves them out. */
const EMPTY_ROW: Record<LocalBuildRowChange['kind'], Record<string, unknown>> = {
  trait: {
    level: null,
    variantName: null,
    notes: null,
    modifiers: [],
    libraryTraitId: null,
    customEffects: [],
    disadvantageLimitExempt: false,
  },
  skill: { techLevel: null, specialization: null, notes: null, librarySkillId: null },
  spell: {
    college: null,
    maintenanceCost: null,
    castingTime: null,
    duration: null,
    prerequisites: null,
    notes: null,
    librarySpellId: null,
  },
  language: { notes: null, libraryLanguageId: null },
};

type Row = Record<string, unknown> & { id: string; name?: string };

/** The reviewed build no longer matches this device's data. `review` is current. */
export class BuildReviewStaleError extends Error {
  constructor(readonly review: BuildReviewV1) {
    super('This build changed since you reviewed it. Review it again before applying.');
    this.name = 'BuildReviewStaleError';
  }
}

export interface EnqueueBuildApplyArgs {
  readonly characterId: string;
  readonly templateId: string;
  readonly answers: BuildAnswersV1;
  /** The exact ready review the player saw, evaluated with `applicationId`. */
  readonly review: BuildReviewV1;
  /** One attempt; reused across retries and for the preview's child ids. */
  readonly applicationId: string;
  /** The creation confirmation given for this exact review. */
  readonly stillBeingCreated: boolean;
}

/**
 * Apply a reviewed build: re-evaluate inside the write transaction, then write
 * every purchase, the receipt and one operation, and drop the working draft.
 * Throws `BuildReviewStaleError` without writing when anything the review
 * depends on has changed. Repeating a queued `applicationId` does nothing.
 */
export async function enqueueBuildApply(args: EnqueueBuildApplyArgs): Promise<void> {
  assertWritableSession();
  const accountId = readUserIdFromToken();
  if (!accountId) throw new Error('Sign in to apply a build');
  const db = getLocalDb();
  const stores = [
    db.outbox,
    db.characters,
    db.characterTraits,
    db.characterSkills,
    db.characterSpells,
    db.characterLanguages,
    db.characterTechniques,
    db.campaigns,
    ...LIBRARY_STORE_NAMES.map((name) => db[name]),
    db.characterBuildReceipts,
    db.workingDrafts,
    db.syncMeta,
  ];
  await db.transaction('rw', stores, async () => {
    const queued = await db.characterBuildReceipts.get(args.applicationId);
    if (queued) {
      if (
        queued.characterId === args.characterId &&
        draftValuesEqual(queued.receipt.command.answers, args.answers)
      )
        return;
      throw new Error('This application was already used for another build');
    }
    const input = await loadBuildInput(args);
    const { review, writes } = evaluateBuildTemplate(input);
    if (review.state !== 'ready' || !draftValuesEqual(review, args.review))
      throw new BuildReviewStaleError(review);
    const command = buildApplyCommand.parse({
      version: 1,
      applicationId: args.applicationId,
      answers: args.answers,
      review,
      stillBeingCreated: args.stillBeingCreated,
    } satisfies BuildApplyCommandV1);

    // Strictly after every unsettled operation, all of which it may be planned on.
    const unsettled = await db.outbox.where('status').anyOf(LIVE).toArray();
    const now = new Date(
      Math.max(Date.now(), ...unsettled.map((op) => Date.parse(op.enqueuedAt) + 1)),
    ).toISOString();
    const undo: LocalBuildUndo = { stats: { before: {}, after: {} }, rows: [] };
    for (const write of writes) {
      if (write.kind === 'stats') {
        const character = input.sheet.character as unknown as Record<string, number>;
        for (const [key, value] of Object.entries(write.values)) {
          undo.stats.before[key] = character[key] as number;
          undo.stats.after[key] = value as number;
        }
        await db.characters.update(args.characterId, { ...write.values, updatedAt: now });
        continue;
      }
      const table = db.table<Row, string>(KINDS[write.kind].store);
      const before = (await table.get(write.id)) ?? null;
      let after: Row | null = null;
      if (write.operation === 'delete') await table.delete(write.id);
      else {
        after = {
          ...(before ?? {
            ...EMPTY_ROW[write.kind],
            characterId: args.characterId,
            createdAt: now,
            revision: -1,
          }),
          ...write.value,
          id: write.id,
          updatedAt: now,
        };
        withMechanics(write.kind, after, before, input);
        await table.put(after);
      }
      undo.rows.push({ kind: write.kind, id: write.id, before, after });
    }
    await db.characterBuildReceipts.add({
      id: args.applicationId,
      characterId: args.characterId,
      campaignId: review.campaignId,
      receipt: {
        version: 1,
        actorId: accountId,
        appliedAt: now,
        templateName: input.template.name,
        source: input.template.source ?? null,
        command,
      },
    });
    await db.outbox.add({
      clientOpId: newClientId(),
      entityClass: BUILD_APPLY_CLASS,
      entityId: args.applicationId,
      command: 'create',
      coalesceKey: `${coalesceKey(args.applicationId, undefined)}:create`,
      attemptedValue: command,
      parentId: args.characterId,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: now,
      attemptCount: 0,
      humanName: `Apply ${input.template.name}`,
      batchId: args.applicationId,
      localBuildUndo: undo,
    });
    const draftId = draftScopeKey(
      accountId,
      buildDraftScope(review.campaignId, args.characterId, args.templateId),
    );
    // Another tab may have saved newer answers since this review: keep those.
    const draft = await db.workingDrafts.get(draftId);
    if (draft && draftValuesEqual(draft.changes.answers, args.answers))
      await db.workingDrafts.delete(draftId);
  });
}

/** Optimistic trait and skill copies carry the declarations the server will capture. */
function withMechanics(
  kind: LocalBuildRowChange['kind'],
  after: Row,
  before: Row | null,
  { catalog, isCampaignOwner }: BuildEvaluationInput,
): void {
  if (kind !== 'trait' && kind !== 'skill') return;
  const { link } = KINDS[kind];
  if (before && before[link] === after[link]) return;
  if (kind === 'trait') {
    const source = catalog.traits.find((row) => row.id === after[link]);
    after.libraryMechanics = source ? traitPurchaseMechanics(source) : null;
  } else {
    const source = catalog.skills.find((row) => row.id === after[link]);
    after.libraryMechanics = source
      ? skillPurchaseMechanics(
          source,
          resolveLibrarySkillSpecialization(source, after.specialization as string | null),
          { isCampaignOwner, prior: before?.libraryMechanics },
        )
      : null;
  }
}

/**
 * Keep unsettled applications ahead of cursor rows (S4). Removes the fields
 * an application owns from `merged`; returns false when it removed the row, so
 * the server copy must not bring it back.
 */
export async function protectPendingBuild(
  entityClass: string,
  id: string,
  merged: Record<string, unknown>,
  characterId: unknown,
): Promise<boolean> {
  const owner = entityClass === 'character' ? id : characterId;
  if (typeof owner !== 'string') return true;
  const builds = await getLocalDb()
    .outbox.where('status')
    .anyOf(LIVE)
    .filter((op) => isBuildApply(op) && op.parentId === owner)
    .toArray();
  for (const build of builds) {
    const undo = build.localBuildUndo;
    if (!undo) continue;
    if (entityClass === 'character') {
      for (const key of Object.keys(undo.stats.after)) delete merged[key];
      continue;
    }
    const change = undo.rows.find(
      (row) => KINDS[row.kind].entityClass === entityClass && row.id === id,
    );
    if (!change) continue;
    if (!change.after) return false;
    for (const key of changedKeys(change.before, change.after)) delete merged[key];
  }
  return true;
}

/** Row metadata the server owns even for a speculative purchase. */
const ROW_METADATA: Readonly<Record<string, true>> = {
  id: true,
  characterId: true,
  createdAt: true,
  updatedAt: true,
  revision: true,
  libraryMechanics: true,
};

function changedKeys(before: Record<string, unknown> | null, after: Record<string, unknown>) {
  return Object.keys(after).filter(
    (key) =>
      !Object.hasOwn(ROW_METADATA, key) && (!before || !draftValuesEqual(before[key], after[key])),
  );
}

/** Where a refused application pulses (S5). */
export function buildFlashKeys(op: OutboxEntry): string[] {
  const characterId = op.parentId ?? '';
  return [
    makeFlashKey(BUILD_APPLY_CLASS, characterId, 'entry'),
    ...Object.keys(op.localBuildUndo?.stats.after ?? {}).map((field) =>
      makeFlashKey('character', characterId, field),
    ),
    ...(op.localBuildUndo?.rows ?? []).map((row) =>
      makeFlashKey(KINDS[row.kind].entityClass, row.id, 'entry'),
    ),
  ];
}

/**
 * Undo a refused application as a whole. Later applications of the same
 * character were planned on it and are withdrawn newest first, as are queued
 * edits of purchases it created. Newer edits of anything else it changed keep
 * their values and inherit the restored baseline. Returns the applications and
 * edits to report through `withdraw`.
 */
export async function revertBuildApply(
  op: OutboxEntry,
  withdraw: (entry: OutboxEntry, reason: string) => Promise<void>,
): Promise<void> {
  const db = getLocalDb();
  const characterId = op.parentId ?? '';
  const reason = `${op.humanName ?? 'A build'} was refused, so this change made after it was undone`;
  await db.transaction('rw', ALL_STORE_NAMES, async () => {
    const later = (
      await db.outbox
        .where('status')
        .anyOf(LIVE)
        .filter(
          (entry) =>
            isBuildApply(entry) &&
            entry.parentId === characterId &&
            entry.enqueuedAt > op.enqueuedAt,
        )
        .toArray()
    ).sort((a, b) => b.enqueuedAt.localeCompare(a.enqueuedAt));
    for (const build of later) {
      await undoApplication(build, reason, withdraw);
      await withdraw(build, reason);
    }
    await undoApplication(op, reason, withdraw);
    await db.syncCursors.bulkDelete([...REPULL]);
  });
}

async function undoApplication(
  build: OutboxEntry,
  reason: string,
  withdraw: (entry: OutboxEntry, reason: string) => Promise<void>,
): Promise<void> {
  const db = getLocalDb();
  const undo = build.localBuildUndo;
  const characterId = build.parentId ?? '';
  const newerEdits = (entityId: string) =>
    db.outbox
      .where('entityId')
      .equals(entityId)
      .filter(
        (entry) =>
          !isBuildApply(entry) &&
          entry.enqueuedAt > build.enqueuedAt &&
          LIVE.includes(entry.status),
      )
      .toArray();

  /** Keys a newer edit owns keep its value; it now rolls back to `before`. */
  async function restoreFields(
    entityId: string,
    before: Record<string, unknown>,
    keys: readonly string[],
  ): Promise<Record<string, unknown>> {
    const newer = await newerEdits(entityId);
    const patch: Record<string, unknown> = {};
    for (const key of keys) {
      const owners = newer.filter((entry) => patchKeys(entry).includes(key));
      const first = owners.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt))[0];
      if (!first) {
        patch[key] = before[key];
        continue;
      }
      await db.outbox.update(first.clientOpId, {
        prevValue:
          first.fieldPath === undefined
            ? { ...(first.prevValue as Record<string, unknown>), [key]: before[key] }
            : before[key],
      });
    }
    return patch;
  }

  for (const change of [...(undo?.rows ?? [])].reverse()) {
    const table = db.table<Row, string>(KINDS[change.kind].store);
    if (!change.before) {
      for (const entry of await newerEdits(change.id)) await withdraw(entry, reason);
      await table.delete(change.id);
      continue;
    }
    const newer = await newerEdits(change.id);
    const removal = newer.find((entry) => entry.command === 'delete');
    if (removal) {
      await db.outbox.update(removal.clientOpId, { prevValue: change.before });
      continue;
    }
    if (!change.after) {
      // A row another device deleted meanwhile stays deleted.
      if (!(await db.tombstones.get([KINDS[change.kind].entityClass, change.id])))
        await table.put(change.before as Row);
      continue;
    }
    const patch = await restoreFields(
      change.id,
      change.before,
      changedKeys(change.before, change.after),
    );
    if ('libraryMechanics' in change.after)
      patch.libraryMechanics = change.before.libraryMechanics ?? null;
    await table.update(change.id, patch);
  }
  if (undo) {
    const patch = await restoreFields(
      characterId,
      undo.stats.before,
      Object.keys(undo.stats.after),
    );
    if (Object.keys(patch).length)
      await db.characters.update(characterId, patch as Partial<LocalCharacter>);
  }
  await restoreAnswers(build);
  await db.characterBuildReceipts.delete(build.entityId);
}

/** Put the refused answers back into the builder, unless newer ones are there. */
async function restoreAnswers(build: OutboxEntry): Promise<void> {
  const db = getLocalDb();
  const stored = await db.characterBuildReceipts.get(build.entityId);
  const session = readDraftSession();
  if (!stored || !session.sessionId || session.accountId !== stored.receipt.actorId) return;
  const { command, templateName } = stored.receipt;
  const scope = buildDraftScope(stored.campaignId, stored.characterId, command.review.templateId);
  if (await db.workingDrafts.get(draftScopeKey(session.accountId, scope))) return;
  await writeStoredDraft({
    accountId: session.accountId,
    sessionId: session.sessionId,
    writerId: newClientId(),
    scope,
    label: `Build: ${templateName}`,
    state: buildDraftState(command.answers),
  });
}
