/**
 * Regression tests for the accessible-set prune (issue: stale local
 * data after access revocation).
 *
 * The server never emits a tombstone to an ex-member -- tombstone
 * queries are scoped to campaigns the viewer *currently* belongs to,
 * so after removal the campaign (and its characters) drop out of the
 * tombstone scope too.  The only signal left is the authoritative
 * `accessible.{characterIds,campaignIds}` set the cursor response now
 * carries on every page; the client prunes local rows that fell out of
 * it.  See `pruneInaccessibleLocally` in orchestrator.ts.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLocalDb, resetLocalDb } from '../db/dexie.ts';
import { writeStoredDraft } from '../drafts/draftStore.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { getSyncOrchestrator, resetSyncOrchestratorForTests } from './orchestrator.ts';
import { syncStateStore } from './state.ts';

function jwtForUser(userId: string): string {
  const enc = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: userId })}.signature`;
}

function loginAs(userId: string): void {
  tokenStore.write({
    accessToken: jwtForUser(userId),
    refreshToken: 'refresh',
    accessTokenExpiresIn: 0,
  });
}

function cursorResponse(
  changes: unknown[],
  accessible?: { characterIds: string[]; campaignIds: string[] },
): Response {
  const body: Record<string, unknown> = { changes, nextCursor: {}, hasMore: {} };
  if (accessible) body.accessible = accessible;
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  syncStateStore.reset('synced');
  await resetLocalDb();
});

const OWNED_CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000d001';
const STALE_CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000d002';
const STALE_CAMPAIGN_ID = '0193b3c0-f1f0-7000-8000-00000000dc01';
const SPECULATIVE_CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000d003';
const KEPT_CAMPAIGN_ID = '0193b3c0-f1f0-7000-8000-00000000dc02';

function draftRow(
  id: string,
  scope: { campaignId: string; characterId?: string; kind: string; entityId: string },
) {
  const now = new Date().toISOString();
  return {
    id,
    accountId: 'user-1',
    sessionId: 's1',
    campaignId: scope.campaignId,
    characterId: scope.characterId ?? '',
    kind: scope.kind,
    entityId: scope.entityId,
    creationKey: scope.entityId ? '' : 'new',
    label: id,
    changes: { body: 'Unsaved private text' },
    base: {},
    version: 1,
    writerId: 'w1',
    createdAt: now,
    updatedAt: now,
  };
}

/** An open editor's late write for `scope`, as the signed-in user-1. */
function lateWrite(scope: {
  campaignId: string;
  characterId?: string;
  kind: string;
  entityId: string;
}) {
  return writeStoredDraft({
    accountId: 'user-1',
    sessionId: tokenStore.read()?.sessionId as string,
    writerId: 'open-editor',
    scope: {
      campaignId: scope.campaignId,
      characterId: scope.characterId ?? null,
      kind: scope.kind,
      target: { entityId: scope.entityId },
    },
    label: 'Late',
    state: { changes: { body: 'Typed after revocation' }, base: {} },
  });
}

describe('accessible-set prune', () => {
  it('removes cached Restricted rows when the viewer loses campaign ownership', async () => {
    const db = getLocalDb();
    const traitId = '0193b3c0-f1f0-7000-8000-00000000e011';
    await db.campaigns.put({
      id: STALE_CAMPAIGN_ID,
      ownerId: 'user-1',
      name: 'Transferred campaign',
      revision: 1,
    } as never);
    await db.campaignLibraryTraits.put({
      id: traitId,
      campaignId: STALE_CAMPAIGN_ID,
      name: 'Former GM secret',
      kind: 'advantage',
      restricted: true,
      revision: 1,
    } as never);
    loginAs('user-1');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        cursorResponse(
          [
            {
              entityClass: 'campaign',
              entityId: STALE_CAMPAIGN_ID,
              command: 'patch',
              revision: 2,
              data: {
                id: STALE_CAMPAIGN_ID,
                ownerId: 'user-2',
                name: 'Transferred campaign',
                revision: 2,
              },
            },
          ],
          { characterIds: [], campaignIds: [STALE_CAMPAIGN_ID] },
        ),
      ),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();
    expect(await db.campaignLibraryTraits.get(traitId)).toBeUndefined();
  });

  it('deletes explicit-save drafts for a lost campaign and a now-Restricted entry', async () => {
    const db = getLocalDb();
    const keptCampaignId = KEPT_CAMPAIGN_ID;
    const traitId = '0193b3c0-f1f0-7000-8000-00000000e012';
    await db.campaigns.bulkPut([
      { id: STALE_CAMPAIGN_ID, ownerId: 'user-2', name: 'Left behind', revision: 1 } as never,
      { id: keptCampaignId, ownerId: 'user-2', name: 'Still a member', revision: 1 } as never,
    ]);
    await db.campaignLibraryTraits.put({
      id: traitId,
      campaignId: keptCampaignId,
      name: 'GM secret',
      kind: 'advantage',
      restricted: true,
      revision: 1,
    } as never);
    const log = { kind: 'adventure_log.entry', entityId: '' };
    await db.workingDrafts.bulkPut([
      draftRow('lost-campaign', { ...log, campaignId: STALE_CAMPAIGN_ID }),
      draftRow('restricted-entry', {
        campaignId: keptCampaignId,
        kind: 'library.campaign_library_trait',
        entityId: traitId,
      }),
      draftRow('kept', { ...log, campaignId: keptCampaignId }),
    ]);
    loginAs('user-1');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(cursorResponse([], { characterIds: [], campaignIds: [keptCampaignId] })),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();

    expect((await db.workingDrafts.toArray()).map((row) => row.id)).toEqual(['kept']);
  });

  it('revokes drafts of an entry the cursor hides as Restricted until it is delivered again', async () => {
    const db = getLocalDb();
    const traitId = '0193b3c0-f1f0-7000-8000-00000000e013';
    const scope = {
      campaignId: KEPT_CAMPAIGN_ID,
      kind: 'library.campaign_library_trait',
      entityId: traitId,
    };
    await db.campaigns.put({
      id: KEPT_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Still a member',
      revision: 1,
    } as never);
    const trait = {
      id: traitId,
      campaignId: KEPT_CAMPAIGN_ID,
      name: 'Soon secret',
      kind: 'advantage',
      revision: 1,
    };
    await db.campaignLibraryTraits.put(trait as never);
    await db.workingDrafts.put(draftRow('open-entry', scope));
    loginAs('user-1');
    const accessible = { characterIds: [], campaignIds: [KEPT_CAMPAIGN_ID] };
    const hidden = {
      entityClass: 'campaign_library_trait',
      entityId: traitId,
      command: 'delete',
      revision: 2,
      deletedAt: new Date().toISOString(),
    };
    const delivered = {
      entityClass: 'campaign_library_trait',
      entityId: traitId,
      command: 'patch',
      revision: 3,
      data: { ...trait, name: 'Shared again', revision: 3 },
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(cursorResponse([hidden], accessible))
        .mockResolvedValueOnce(cursorResponse([delivered], accessible)),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');

    await orchestrator.triggerCursorPull();
    expect(await db.campaignLibraryTraits.get(traitId)).toBeUndefined();
    expect(await db.workingDrafts.count()).toBe(0);
    expect(await lateWrite(scope)).toBeNull();
    expect(await db.workingDrafts.count()).toBe(0);

    await orchestrator.triggerCursorPull();
    expect(await lateWrite(scope)).toBe(1);
  });

  it("deletes a minimal-view character's drafts and refuses late writes", async () => {
    const db = getLocalDb();
    const scope = {
      campaignId: KEPT_CAMPAIGN_ID,
      characterId: STALE_CHAR_ID,
      kind: 'sheet.create.language',
      entityId: '',
    };
    await db.campaigns.put({
      id: KEPT_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Sheets now private',
      shareCharacterSheets: false,
      revision: 2,
    } as never);
    await db.characters.put({
      id: STALE_CHAR_ID,
      ownerId: 'user-2',
      campaignId: KEPT_CAMPAIGN_ID,
      name: 'Formerly editable',
      revision: 1,
    } as never);
    await db.workingDrafts.put(draftRow('character-draft', scope));
    loginAs('user-1');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async () =>
          cursorResponse([], { characterIds: [STALE_CHAR_ID], campaignIds: [KEPT_CAMPAIGN_ID] }),
        ),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();

    expect(await db.characters.get(STALE_CHAR_ID)).toMatchObject({ minimalViewMasked: true });
    expect(await db.workingDrafts.count()).toBe(0);
    expect(
      await writeStoredDraft({
        accountId: 'user-1',
        sessionId: tokenStore.read()?.sessionId as string,
        writerId: 'open-editor',
        scope: {
          campaignId: KEPT_CAMPAIGN_ID,
          characterId: STALE_CHAR_ID,
          kind: 'sheet.create.language',
          target: { creationKey: 'new' },
        },
        label: 'Late',
        state: { changes: { name: 'Typed after masking' }, base: {} },
      }),
    ).toBeNull();
  });

  it('keeps cached library rows when the draft sweep fails, so the next pull revokes them', async () => {
    const db = getLocalDb();
    const traitId = '0193b3c0-f1f0-7000-8000-00000000e014';
    const scope = {
      campaignId: KEPT_CAMPAIGN_ID,
      kind: 'library.campaign_library_trait',
      entityId: traitId,
    };
    await db.campaigns.put({
      id: KEPT_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Still a member',
      revision: 1,
    } as never);
    await db.campaignLibraryTraits.put({
      id: traitId,
      campaignId: KEPT_CAMPAIGN_ID,
      name: 'GM secret',
      kind: 'advantage',
      restricted: true,
      revision: 1,
    } as never);
    await db.workingDrafts.put(draftRow('restricted-entry', scope));
    loginAs('user-1');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async () =>
          cursorResponse([], { characterIds: [], campaignIds: [KEPT_CAMPAIGN_ID] }),
        ),
    );
    const failure = vi
      .spyOn(db.workingDrafts, 'toArray')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');

    // The sweep fault is a genuine error: the pull surfaces it and the
    // whole transaction rolls back.
    await expect(orchestrator.triggerCursorPull()).rejects.toThrow('QuotaExceededError');
    expect(failure).toHaveBeenCalled();
    // Nothing was half-applied: the row that proves the loss is still here.
    expect(await db.campaignLibraryTraits.get(traitId)).toBeTruthy();
    expect(await db.workingDrafts.count()).toBe(1);

    await orchestrator.triggerCursorPull();
    expect(await db.campaignLibraryTraits.get(traitId)).toBeUndefined();
    expect(await db.workingDrafts.count()).toBe(0);
    expect(await lateWrite(scope)).toBeNull();
  });

  it('backfills previously hidden library rows when a member becomes campaign owner', async () => {
    const db = getLocalDb();
    const traitId = '0193b3c0-f1f0-7000-8000-00000000e010';
    await db.campaigns.put({
      id: STALE_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Promoted campaign',
      revision: 1,
    } as never);
    await db.syncCursors.bulkPut([
      { entityClass: 'campaign', revision: 1 },
      { entityClass: 'campaign_library_trait', revision: 500 },
    ]);
    await db.syncMeta.put({
      key: 'accessible:user-1',
      value: { characterIds: [], campaignIds: [STALE_CAMPAIGN_ID] },
    });
    loginAs('user-1');
    const accessible = { characterIds: [], campaignIds: [STALE_CAMPAIGN_ID] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        cursorResponse(
          [
            {
              entityClass: 'campaign',
              entityId: STALE_CAMPAIGN_ID,
              command: 'patch',
              revision: 2,
              data: {
                id: STALE_CAMPAIGN_ID,
                ownerId: 'user-1',
                name: 'Promoted campaign',
                revision: 2,
              },
            },
          ],
          accessible,
        ),
      )
      .mockResolvedValueOnce(
        cursorResponse(
          [
            {
              entityClass: 'campaign_library_trait',
              entityId: traitId,
              command: 'patch',
              revision: 4,
              data: {
                id: traitId,
                campaignId: STALE_CAMPAIGN_ID,
                name: 'GM-only trait',
                kind: 'advantage',
                restricted: true,
                revision: 4,
              },
            },
          ],
          accessible,
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string) as {
      cursors: { entityClass: string; sinceRevision: number }[];
    };
    expect(
      secondBody.cursors.find((cursor) => cursor.entityClass === 'campaign_library_trait')
        ?.sinceRevision,
    ).toBe(0);
    expect(await db.campaignLibraryTraits.get(traitId)).toMatchObject({
      name: 'GM-only trait',
      restricted: true,
    });
  });

  it('moves a live guest to the replacement preview without signing in again', async () => {
    const db = getLocalDb();
    await db.campaigns.put({
      id: STALE_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Retired preview',
      revision: 1,
    } as never);
    const accessToken = jwtForUser('user-1');
    tokenStore.write({
      accessToken,
      refreshToken: '',
      accessTokenExpiresIn: 7200,
      guest: { campaignId: STALE_CAMPAIGN_ID },
    });
    const sessionId = tokenStore.read()?.sessionId;
    const data = {
      id: KEPT_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Replacement preview',
      revision: 2,
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          cursorResponse(
            [{ entityClass: 'campaign', entityId: data.id, command: 'patch', revision: 2, data }],
            { characterIds: [], campaignIds: [data.id] },
          ),
        ),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();

    expect(await db.campaigns.get(STALE_CAMPAIGN_ID)).toBeUndefined();
    expect(await db.campaigns.get(data.id)).toMatchObject({ name: data.name });
    expect(tokenStore.read()).toMatchObject({
      sessionId,
      accessToken,
      guest: { campaignId: data.id },
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('resets every cursor once when access expands so old rows are backfilled', async () => {
    const db = getLocalDb();
    await db.syncCursors.bulkPut([
      { entityClass: 'character', revision: 500 },
      { entityClass: 'character_trait', revision: 500 },
      { entityClass: 'campaign', revision: 500 },
    ]);
    await db.syncMeta.put({
      key: 'accessible:user-1',
      value: { characterIds: [], campaignIds: [], observedAt: '2026-01-01T00:00:00.000Z' },
    });
    loginAs('user-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        cursorResponse([], {
          characterIds: [STALE_CHAR_ID],
          campaignIds: [STALE_CAMPAIGN_ID],
        }),
      )
      .mockResolvedValueOnce(
        cursorResponse(
          [
            {
              entityClass: 'character',
              entityId: STALE_CHAR_ID,
              command: 'patch',
              revision: 12,
              data: {
                id: STALE_CHAR_ID,
                ownerId: 'user-2',
                campaignId: STALE_CAMPAIGN_ID,
                name: 'Newly shared old character',
                revision: 12,
              },
            },
          ],
          { characterIds: [STALE_CHAR_ID], campaignIds: [STALE_CAMPAIGN_ID] },
        ),
      )
      .mockResolvedValue(
        cursorResponse([], {
          characterIds: [STALE_CHAR_ID],
          campaignIds: [STALE_CAMPAIGN_ID],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    await orchestrator.triggerCursorPull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string) as {
      cursors: { sinceRevision: number }[];
    };
    expect(secondBody.cursors.every((cursor) => cursor.sinceRevision === 0)).toBe(true);
    expect(await db.characters.get(STALE_CHAR_ID)).toMatchObject({
      name: 'Newly shared old character',
    });

    await orchestrator.triggerCursorPull();
    expect(fetchMock).toHaveBeenCalledTimes(3); // unchanged access does not loop/reset again
  });

  it('pulls library rows into Dexie and drops them when the campaign becomes inaccessible', async () => {
    const db = getLocalDb();
    loginAs('user-1');
    const skill = {
      id: '0193b3c0-f1f0-7000-8000-00000000e001',
      campaignId: STALE_CAMPAIGN_ID,
      name: 'Stealth',
      attribute: 'DX',
      difficulty: 'A',
      revision: 9,
    };
    const dirtySkill = { ...skill, id: '0193b3c0-f1f0-7000-8000-00000000e002', name: 'Climbing' };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          cursorResponse(
            [
              {
                entityClass: 'campaign_library_skill',
                entityId: skill.id,
                command: 'patch',
                revision: 9,
                data: skill,
              },
              {
                entityClass: 'campaign_library_skill',
                entityId: dirtySkill.id,
                command: 'patch',
                revision: 10,
                data: { ...dirtySkill, revision: 10 },
              },
            ],
            { characterIds: [], campaignIds: [STALE_CAMPAIGN_ID] },
          ),
        )
        .mockResolvedValue(cursorResponse([], { characterIds: [], campaignIds: [] })),
    );
    const orchestrator = getSyncOrchestrator();
    orchestrator.setCurrentUser('user-1');
    // No WS frame is involved: the HTTP cursor alone delivers library rows.
    await orchestrator.triggerCursorPull();
    expect(await db.campaignLibrarySkills.get(skill.id)).toMatchObject({ name: 'Stealth' });

    // An unsettled local edit keeps its row through the prune (S7).
    await db.outbox.add({
      clientOpId: '0193b3c0-f1f0-7000-8000-00000000e0ff',
      entityClass: 'campaign_library_skill',
      entityId: dirtySkill.id,
      command: 'patch',
      coalesceKey: `${dirtySkill.id}|`,
      attemptedValue: { name: 'Climbing!' },
      parentId: STALE_CAMPAIGN_ID,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    });
    await orchestrator.triggerCursorPull();
    expect(await db.campaignLibrarySkills.get(skill.id)).toBeUndefined();
    expect(await db.campaignLibrarySkills.get(dirtySkill.id)).toMatchObject({ name: 'Climbing' });
  });

  it('prunes a stale foreign character + all child rows + a stale campaign', async () => {
    const db = getLocalDb();
    await db.characters.bulkPut([
      { id: OWNED_CHAR_ID, ownerId: 'user-1', name: 'Mine', revision: 1 } as never,
      {
        id: STALE_CHAR_ID,
        ownerId: 'user-2',
        campaignId: STALE_CAMPAIGN_ID,
        name: 'No longer visible',
        revision: 1,
      } as never,
    ]);
    await db.campaigns.put({
      id: STALE_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Campaign I got removed from',
      revision: 1,
    } as never);
    await db.syncLog.put({
      id: 'campaign-download',
      direction: 'pull',
      result: 'synced',
      entityClass: 'campaign',
      entityId: STALE_CAMPAIGN_ID,
      command: 'patch',
      previousValue: { name: 'Old private campaign name' },
      newValue: { name: 'Campaign I got removed from' },
      occurredAt: new Date().toISOString(),
    });
    await db.characterTraits.put({ id: 't-1', characterId: STALE_CHAR_ID, revision: 1 } as never);
    await db.characterSkills.put({ id: 's-1', characterId: STALE_CHAR_ID, revision: 1 } as never);
    await db.characterSpells.put({ id: 'sp-1', characterId: STALE_CHAR_ID, revision: 1 } as never);
    await db.characterInventory.put({
      id: 'i-1',
      characterId: STALE_CHAR_ID,
      revision: 1,
    } as never);
    await db.characterCombat.put({
      id: 'cs-1',
      characterId: STALE_CHAR_ID,
      currentHp: 10,
      revision: 1,
    } as never);

    loginAs('user-1');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(cursorResponse([], { characterIds: [OWNED_CHAR_ID], campaignIds: [] })),
    );

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.characters.get(STALE_CHAR_ID)).toBeUndefined();
    expect(await db.campaigns.get(STALE_CAMPAIGN_ID)).toBeUndefined();
    expect(await db.characterTraits.where('characterId').equals(STALE_CHAR_ID).count()).toBe(0);
    expect(await db.characterSkills.where('characterId').equals(STALE_CHAR_ID).count()).toBe(0);
    expect(await db.characterSpells.where('characterId').equals(STALE_CHAR_ID).count()).toBe(0);
    expect(await db.characterInventory.where('characterId').equals(STALE_CHAR_ID).count()).toBe(0);
    expect(await db.characterCombat.get(STALE_CHAR_ID)).toBeUndefined();
    expect(await db.syncLog.get('campaign-download')).toMatchObject({ redacted: true });
    // Still-accessible character is untouched.
    expect(await db.characters.get(OWNED_CHAR_ID)).toBeTruthy();
  });

  it('never prunes a speculative character (revision -1) with a pending outbox create', async () => {
    const db = getLocalDb();
    await db.characters.put({
      id: SPECULATIVE_CHAR_ID,
      ownerId: 'user-1',
      name: 'Not yet acked',
      revision: -1,
    } as never);
    await db.outbox.put({
      clientOpId: 'op-create-1',
      entityClass: 'character',
      entityId: SPECULATIVE_CHAR_ID,
      command: 'create',
      coalesceKey: `${SPECULATIVE_CHAR_ID}|:create`,
      attemptedValue: { name: 'Not yet acked' },
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    });

    loginAs('user-1');
    // The server doesn't know about this character yet, so it is
    // (correctly) absent from the accessible set.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(cursorResponse([], { characterIds: [], campaignIds: [] })),
    );

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.characters.get(SPECULATIVE_CHAR_ID)).toBeTruthy();
  });

  it('prunes nothing when the response omits `accessible` (old server)', async () => {
    const db = getLocalDb();
    await db.characters.put({
      id: STALE_CHAR_ID,
      ownerId: 'user-2',
      campaignId: STALE_CAMPAIGN_ID,
      name: 'Should survive because the server is old',
      revision: 1,
    } as never);
    await db.campaigns.put({
      id: STALE_CAMPAIGN_ID,
      ownerId: 'user-2',
      name: 'Campaign',
      revision: 1,
    } as never);

    loginAs('user-1');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(cursorResponse([])));

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.characters.get(STALE_CHAR_ID)).toBeTruthy();
    expect(await db.campaigns.get(STALE_CAMPAIGN_ID)).toBeTruthy();
  });
});
