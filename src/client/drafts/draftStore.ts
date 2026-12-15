/**
 * Dexie storage for explicit-save working drafts. Drafts are device-local:
 * they never enter the outbox, /sync, history or the server, and logout's
 * purge clears them with every other local store.
 *
 * Losing access to a campaign, character or library entry deletes its drafts
 * outright and records the revoked scope in the same transaction, so an
 * editor that is still open cannot write the draft back afterwards.
 */

import { workingDraftState } from '../../shared/schemas/workingDraft.ts';
import { type LocalWorkingDraft, getLocalDb } from '../db/dexie.ts';
import { isDraftSessionCurrent } from './draftSession.ts';
import type { DraftChangeState } from './draftValues.ts';

/** Lowercase dotted draft family, e.g. `adventure_log.entry`, `sheet.create.language`. */
export type DraftKind = string;

export type DraftTarget = { readonly entityId: string } | { readonly creationKey: string };

export interface DraftScope {
  readonly campaignId: string | null;
  readonly characterId: string | null;
  readonly kind: DraftKind;
  readonly target: DraftTarget;
}

export interface DraftFilter {
  readonly campaignId?: string | null;
  readonly characterId?: string | null;
  readonly kind?: DraftKind | readonly DraftKind[];
  readonly entityId?: string;
  readonly creationKey?: string;
}

export interface DraftSummary {
  readonly id: string;
  readonly kind: DraftKind;
  readonly campaignId: string | null;
  readonly characterId: string | null;
  readonly entityId: string | null;
  readonly creationKey: string | null;
  readonly label: string;
  readonly changedFields: readonly string[];
  readonly updatedAt: string;
}

const DRAFT_KIND = /^[a-z][a-z0-9_.:-]{0,63}$/;

/** Stable row id for one account's draft in one scope. */
export function draftScopeKey(accountId: string, scope: DraftScope): string {
  if (!DRAFT_KIND.test(scope.kind)) throw new Error(`Invalid draft kind: ${scope.kind}`);
  const target =
    'entityId' in scope.target ? `e:${scope.target.entityId}` : `n:${scope.target.creationKey}`;
  return [accountId, scope.campaignId ?? '', scope.characterId ?? '', scope.kind, target]
    .map(encodeURIComponent)
    .join('|');
}

export interface DraftWrite {
  readonly accountId: string;
  readonly sessionId: string;
  readonly writerId: string;
  readonly scope: DraftScope;
  readonly label: string;
  readonly state: DraftChangeState;
}

/**
 * Ids whose drafts were deleted because access ended. Kept in `syncMeta`
 * (cleared by the logout purge) and consulted by every draft write. Nothing
 * is truncated: an id leaves only when access returns, and a lost campaign
 * replaces the individual entries recorded under it.
 */
export interface RevokedDraftScopes {
  readonly characterIds: readonly string[];
  readonly campaignIds: readonly string[];
  /**
   * Library entries hidden (Restricted or deleted) in campaigns the account
   * can still read: entry id → campaign id.
   */
  readonly entities: Readonly<Record<string, string>>;
}

const REVOKED_DRAFT_SCOPES_KEY = 'drafts:revokedScopes';
const NO_REVOCATIONS: RevokedDraftScopes = { characterIds: [], campaignIds: [], entities: {} };

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function entityMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

export async function readRevokedDraftScopes(): Promise<RevokedDraftScopes> {
  const value = (await getLocalDb().syncMeta.get(REVOKED_DRAFT_SCOPES_KEY))?.value as
    | Partial<Record<keyof RevokedDraftScopes, unknown>>
    | undefined;
  if (!value) return NO_REVOCATIONS;
  return {
    characterIds: stringList(value.characterIds),
    campaignIds: stringList(value.campaignIds),
    entities: entityMap(value.entities),
  };
}

async function writeRevokedDraftScopes(
  previous: RevokedDraftScopes,
  next: RevokedDraftScopes,
): Promise<void> {
  if (JSON.stringify(next) === JSON.stringify(previous)) return;
  await getLocalDb().syncMeta.put({ key: REVOKED_DRAFT_SCOPES_KEY, value: next });
}

/** Whether `scope` belongs to a campaign, character or entry the account lost. */
export function isDraftScopeRevoked(revoked: RevokedDraftScopes, scope: DraftScope): boolean {
  return (
    (scope.characterId !== null && revoked.characterIds.includes(scope.characterId)) ||
    (scope.campaignId !== null && revoked.campaignIds.includes(scope.campaignId)) ||
    ('entityId' in scope.target && Object.hasOwn(revoked.entities, scope.target.entityId))
  );
}

/**
 * Store a draft, or delete it when nothing differs. Returns the stored
 * version (0 after a delete), or null when the write was refused: the scope's
 * access was revoked (its row is deleted) or the writer's session ended.
 */
export async function writeStoredDraft(write: DraftWrite): Promise<number | null> {
  const db = getLocalDb();
  const id = draftScopeKey(write.accountId, write.scope);
  // Validate only; the caller's objects are stored as given, not the parsed copy.
  workingDraftState.parse(write.state);
  // Signed out or signed in again while this write waited: the purge may
  // already have run, and the row key is per account, so a stale session
  // must neither restore old text nor delete the new session's draft.
  const owner = { accountId: write.accountId, sessionId: write.sessionId, guest: false };
  return db.transaction('rw', db.workingDrafts, db.syncMeta, async () => {
    if (!isDraftSessionCurrent(owner)) return null;
    if (Object.keys(write.state.changes).length === 0) {
      await db.workingDrafts.delete(id);
      return 0;
    }
    if (isDraftScopeRevoked(await readRevokedDraftScopes(), write.scope)) {
      await db.workingDrafts.delete(id);
      return null;
    }
    const existing = await db.workingDrafts.get(id);
    const now = new Date().toISOString();
    const version = (existing?.version ?? 0) + 1;
    const { scope } = write;
    await db.workingDrafts.put({
      id,
      accountId: write.accountId,
      sessionId: write.sessionId,
      campaignId: scope.campaignId ?? '',
      characterId: scope.characterId ?? '',
      kind: scope.kind,
      entityId: 'entityId' in scope.target ? scope.target.entityId : '',
      creationKey: 'creationKey' in scope.target ? scope.target.creationKey : '',
      label: write.label,
      changes: write.state.changes,
      base: write.state.base,
      version,
      writerId: write.writerId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    return version;
  });
}

export async function discardStoredDraft(accountId: string, scope: DraftScope): Promise<void> {
  await getLocalDb().workingDrafts.delete(draftScopeKey(accountId, scope));
}

/** Drafts on this device for any account: all of them go with a sign-out purge. */
export async function countAllDrafts(): Promise<number> {
  return getLocalDb().workingDrafts.count();
}

function matchesFilter(row: LocalWorkingDraft, filter: DraftFilter): boolean {
  if (filter.campaignId !== undefined && row.campaignId !== (filter.campaignId ?? '')) return false;
  if (filter.characterId !== undefined && row.characterId !== (filter.characterId ?? ''))
    return false;
  if (filter.kind !== undefined) {
    const kinds: readonly string[] = typeof filter.kind === 'string' ? [filter.kind] : filter.kind;
    if (!kinds.includes(row.kind)) return false;
  }
  if (filter.entityId !== undefined && row.entityId !== filter.entityId) return false;
  if (filter.creationKey !== undefined && row.creationKey !== filter.creationKey) return false;
  return true;
}

/** The current account's drafts matching `filter`, newest first. */
export async function listDraftSummaries(
  accountId: string,
  filter: DraftFilter = {},
): Promise<DraftSummary[]> {
  const table = getLocalDb().workingDrafts;
  const collection =
    filter.characterId !== undefined
      ? table.where('[accountId+characterId]').equals([accountId, filter.characterId ?? ''])
      : filter.campaignId !== undefined
        ? table.where('[accountId+campaignId]').equals([accountId, filter.campaignId ?? ''])
        : typeof filter.kind === 'string'
          ? table.where('[accountId+kind]').equals([accountId, filter.kind])
          : table.where('accountId').equals(accountId);
  const rows = await collection.filter((row) => matchesFilter(row, filter)).toArray();
  return rows
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      campaignId: row.campaignId || null,
      characterId: row.characterId || null,
      entityId: row.entityId || null,
      creationKey: row.entityId ? null : row.creationKey,
      label: row.label,
      changedFields: Object.keys(row.changes),
      updatedAt: row.updatedAt,
    }));
}

export interface LostLibraryEntry {
  readonly entityId: string;
  readonly campaignId: string;
}

export interface DraftAccessSweep {
  /**
   * The cursor's authoritative accessible sets. Characters shown only in
   * minimal view are excluded: the account cannot edit them.
   */
  readonly accessibleCharacterIds: ReadonlySet<string>;
  readonly accessibleCampaignIds: ReadonlySet<string>;
  /** Local creations the server cannot list yet (revision < 0). */
  readonly localOnlyCharacterIds: ReadonlySet<string>;
  readonly localOnlyCampaignIds: ReadonlySet<string>;
  /**
   * Cached characters and campaigns that fell out of the accessible sets.
   * Recorded even without a stored draft: an open editor may still hold
   * unsaved text for them.
   */
  readonly lostCharacterIds: readonly string[];
  readonly lostCampaignIds: readonly string[];
  /**
   * Cached library entries this account can no longer read. An entry whose
   * campaign is lost revokes that campaign instead of being listed.
   */
  readonly lostLibraryEntries: readonly LostLibraryEntry[];
}

/**
 * Delete every draft whose campaign, character or library entry the account
 * can no longer read, and remember those scopes so a still-open editor
 * cannot write them back. Regained characters and campaigns are forgotten;
 * their drafts are gone, so the editor starts from the saved values.
 *
 * Errors propagate. Run it in the transaction that deletes the cached rows
 * it is told about, so a failure keeps them for the next attempt.
 */
export async function sweepDraftAccess(sweep: DraftAccessSweep): Promise<void> {
  const db = getLocalDb();
  await db.transaction('rw', db.workingDrafts, db.syncMeta, async () => {
    const previous = await readRevokedDraftScopes();
    const rows = await db.workingDrafts.toArray();
    const characters = new Set(
      previous.characterIds.filter((id) => !sweep.accessibleCharacterIds.has(id)),
    );
    for (const id of sweep.lostCharacterIds) characters.add(id);
    const campaigns = new Set(
      previous.campaignIds.filter((id) => !sweep.accessibleCampaignIds.has(id)),
    );
    for (const id of sweep.lostCampaignIds) campaigns.add(id);
    for (const row of rows) {
      if (
        row.characterId &&
        !sweep.accessibleCharacterIds.has(row.characterId) &&
        !sweep.localOnlyCharacterIds.has(row.characterId)
      ) {
        characters.add(row.characterId);
      }
      if (
        row.campaignId &&
        !sweep.accessibleCampaignIds.has(row.campaignId) &&
        !sweep.localOnlyCampaignIds.has(row.campaignId)
      ) {
        campaigns.add(row.campaignId);
      }
    }
    const entities: Record<string, string> = { ...previous.entities };
    for (const { entityId, campaignId } of sweep.lostLibraryEntries) {
      if (
        sweep.accessibleCampaignIds.has(campaignId) ||
        sweep.localOnlyCampaignIds.has(campaignId)
      ) {
        entities[entityId] = campaignId;
      } else {
        campaigns.add(campaignId);
      }
    }
    // A lost campaign covers every entry recorded under it.
    for (const [entityId, campaignId] of Object.entries(entities)) {
      if (campaigns.has(campaignId)) delete entities[entityId];
    }

    const revokedRows = rows
      .filter(
        (row) =>
          characters.has(row.characterId) ||
          campaigns.has(row.campaignId) ||
          (row.entityId !== '' && Object.hasOwn(entities, row.entityId)),
      )
      .map((row) => row.id);
    if (revokedRows.length > 0) await db.workingDrafts.bulkDelete(revokedRows);
    await writeRevokedDraftScopes(previous, {
      characterIds: [...characters],
      campaignIds: [...campaigns],
      entities,
    });
  });
}

/**
 * Apply one cursor page's library changes to draft access. `hidden` holds
 * entries the cursor deleted (including Restricted entries hidden from this
 * account) with the campaign of their cached row, or null when none was
 * cached; `delivered` holds entries the cursor sent as readable rows.
 * Cost follows the page, not the number of earlier revocations. Errors
 * propagate; run it in the transaction that applies the page.
 */
export async function applyLibraryDraftAccess(
  hidden: ReadonlyMap<string, string | null>,
  delivered: ReadonlySet<string>,
): Promise<void> {
  if (hidden.size === 0 && delivered.size === 0) return;
  const db = getLocalDb();
  await db.transaction('rw', db.workingDrafts, db.syncMeta, async () => {
    const previous = await readRevokedDraftScopes();
    const entities: Record<string, string> = { ...previous.entities };
    for (const id of delivered) delete entities[id];
    if (hidden.size > 0) {
      const drafted = await db.workingDrafts.filter((row) => hidden.has(row.entityId)).toArray();
      for (const [entityId, cachedCampaignId] of hidden) {
        const campaignId =
          cachedCampaignId ?? drafted.find((row) => row.entityId === entityId)?.campaignId;
        // Neither cached nor drafted here, so no editor can hold it.
        if (campaignId !== undefined) entities[entityId] = campaignId;
      }
      if (drafted.length > 0) await db.workingDrafts.bulkDelete(drafted.map((row) => row.id));
    }
    await writeRevokedDraftScopes(previous, { ...previous, entities });
  });
}
