import { beforeEach, describe, expect, it } from 'vitest';
import { getLocalDb } from '../db/dexie.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import {
  type DraftAccessSweep,
  type DraftScope,
  applyLibraryDraftAccess,
  draftScopeKey,
  listDraftSummaries,
  readRevokedDraftScopes,
  sweepDraftAccess,
  writeStoredDraft,
} from './draftStore.ts';

const entry = (campaignId: string | null, entityId: string): DraftScope => ({
  campaignId,
  characterId: null,
  kind: 'adventure_log.entry',
  target: { entityId },
});

function signIn(sub: string): string {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
  return tokenStore.read()?.sessionId as string;
}

beforeEach(() => {
  localStorage.clear();
});

/** Writes as `accountId`, signing that account in first. */
async function store(accountId: string, scope: DraftScope, label = 'Entry') {
  return writeStoredDraft({
    accountId,
    sessionId: signIn(accountId),
    writerId: 'w1',
    scope,
    label,
    state: { changes: { body: 'Draft text' }, base: { body: 'Saved text' } },
  });
}

describe('draftScopeKey', () => {
  it('separates account, campaign, character, kind and entity versus creation', () => {
    const base: DraftScope = {
      campaignId: 'c1',
      characterId: 'ch1',
      kind: 'sheet.create.language',
      target: { creationKey: 'new' },
    };
    const keys = new Set([
      draftScopeKey('a1', base),
      draftScopeKey('a2', base),
      draftScopeKey('a1', { ...base, campaignId: 'c2' }),
      draftScopeKey('a1', { ...base, campaignId: null }),
      draftScopeKey('a1', { ...base, characterId: null }),
      draftScopeKey('a1', { ...base, kind: 'sheet.create.technique' }),
      draftScopeKey('a1', { ...base, target: { entityId: 'new' } }),
      // Separators inside ids cannot forge another scope.
      draftScopeKey('a1', { ...base, campaignId: 'c1|ch1' }),
    ]);
    expect(keys.size).toBe(8);
  });

  it('rejects malformed kinds', () => {
    expect(() => draftScopeKey('a1', { ...entry('c1', 'e1'), kind: 'Bad Kind' })).toThrow(
      /Invalid draft kind/,
    );
  });
});

describe('writeStoredDraft', () => {
  it('increments the version and deletes the row once nothing differs', async () => {
    expect(await store('a1', entry('c1', 'e1'))).toBe(1);
    expect(await store('a1', entry('c1', 'e1'))).toBe(2);
    await writeStoredDraft({
      accountId: 'a1',
      sessionId: signIn('a1'),
      writerId: 'w1',
      scope: entry('c1', 'e1'),
      label: 'Entry',
      state: { changes: {}, base: {} },
    });
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('stores incomplete and nested values as typed, undefined bases included', async () => {
    const state = {
      changes: {
        sessionNumber: Number.NaN,
        title: '',
        awardCharacterIds: ['ch1'],
        effects: [{ kind: 'attribute', amount: null, note: undefined }],
      },
      base: { sessionNumber: 3, title: 'Saved', awardCharacterIds: null, effects: undefined },
    };
    expect(
      await writeStoredDraft({
        accountId: 'a1',
        sessionId: signIn('a1'),
        writerId: 'w1',
        scope: entry('c1', 'e1'),
        label: 'Entry',
        state,
      }),
    ).toBe(1);
    const row = await getLocalDb().workingDrafts.get(draftScopeKey('a1', entry('c1', 'e1')));
    expect(row?.changes).toEqual(state.changes);
    expect(row?.base).toEqual(state.base);
    expect(Object.hasOwn(row?.base ?? {}, 'effects')).toBe(true);
  });

  it('rejects a value that is not form data and leaves the stored draft unchanged', async () => {
    expect(await store('a1', entry('c1', 'e1'))).toBe(1);
    await expect(
      writeStoredDraft({
        accountId: 'a1',
        sessionId: signIn('a1'),
        writerId: 'w2',
        scope: entry('c1', 'e1'),
        label: 'Entry',
        state: { changes: { body: new Map([['a', 1]]) }, base: {} },
      }),
    ).rejects.toThrow();
    const row = await getLocalDb().workingDrafts.get(draftScopeKey('a1', entry('c1', 'e1')));
    expect(row).toMatchObject({ version: 1, writerId: 'w1', changes: { body: 'Draft text' } });
  });
});

describe('listDraftSummaries', () => {
  it("lists only the account's drafts matching the filter", async () => {
    await store('a1', entry('c1', 'e1'), 'Session 1');
    await store('a1', entry('c2', 'e2'), 'Session 2');
    await store('a2', entry('c1', 'e3'), 'Other account');
    await store('a1', {
      campaignId: 'c1',
      characterId: null,
      kind: 'library.campaign_library_skill',
      target: { creationKey: 'new' },
    });

    const inCampaign = await listDraftSummaries('a1', { campaignId: 'c1' });
    expect(inCampaign.map((summary) => summary.label).sort()).toEqual(['Entry', 'Session 1']);
    const logEntries = await listDraftSummaries('a1', {
      campaignId: 'c1',
      kind: 'adventure_log.entry',
    });
    expect(logEntries).toEqual([
      expect.objectContaining({
        entityId: 'e1',
        creationKey: null,
        characterId: null,
        changedFields: ['body'],
      }),
    ]);
    const creations = await listDraftSummaries('a1', { kind: ['library.campaign_library_skill'] });
    expect(creations).toEqual([expect.objectContaining({ entityId: null, creationKey: 'new' })]);
  });
});

describe('writeStoredDraft session ownership', () => {
  it('refuses to write once the writer signed out or another account signed in', async () => {
    const sessionId = signIn('a1');
    const write = {
      accountId: 'a1',
      sessionId,
      writerId: 'w1',
      scope: entry('c1', 'e1'),
      label: 'Entry',
      state: { changes: { body: 'Late keystrokes' }, base: {} },
    };
    tokenStore.clear();
    expect(await writeStoredDraft(write)).toBeNull();
    signIn('a2');
    expect(await writeStoredDraft(write)).toBeNull();
    // Same account, new sign-in: the old session's editor still may not write.
    signIn('a1');
    expect(await writeStoredDraft(write)).toBeNull();
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it("does not let a stale session's clear delete the same account's newer draft", async () => {
    const staleSession = signIn('a1');
    // Signed in again (another tab): the new session drafts the same scope.
    expect(await store('a1', entry('c1', 'e1'))).toBe(1);
    // The old session's editor flushes an emptied form.
    const cleared = await writeStoredDraft({
      accountId: 'a1',
      sessionId: staleSession,
      writerId: 'old-tab',
      scope: entry('c1', 'e1'),
      label: 'Entry',
      state: { changes: {}, base: {} },
    });
    expect(cleared).toBeNull();
    const rows = await getLocalDb().workingDrafts.toArray();
    expect(rows.map((row) => row.changes)).toEqual([{ body: 'Draft text' }]);
  });
});

const characterDraft: DraftScope = {
  campaignId: 'c1',
  characterId: 'ch1',
  kind: 'sheet.create.language',
  target: { creationKey: 'new' },
};
const libraryDraft: DraftScope = {
  campaignId: 'c2',
  characterId: null,
  kind: 'library.campaign_library_trait',
  target: { entityId: 'secret-trait' },
};
const accountDraft: DraftScope = {
  campaignId: null,
  characterId: null,
  kind: 'account.profile',
  target: { creationKey: 'new' },
};

function sweep(overrides: Partial<DraftAccessSweep>): DraftAccessSweep {
  return {
    accessibleCharacterIds: new Set(['ch1']),
    accessibleCampaignIds: new Set(['c1', 'c2']),
    localOnlyCharacterIds: new Set(),
    localOnlyCampaignIds: new Set(),
    lostCharacterIds: [],
    lostCampaignIds: [],
    lostLibraryEntries: [],
    ...overrides,
  };
}

async function storedIds(): Promise<string[]> {
  return (await getLocalDb().workingDrafts.toArray()).map((row) => row.entityId || row.kind).sort();
}

describe('sweepDraftAccess', () => {
  it("deletes a lost campaign's drafts outright and never restores them", async () => {
    await store('a1', entry('c1', 'e1'));
    await store('a1', characterDraft);
    await store('a1', entry('c2', 'e2'));
    await store('a1', accountDraft);

    await sweepDraftAccess(
      sweep({ accessibleCampaignIds: new Set(['c2']), lostCampaignIds: ['c1'] }),
    );
    // Campaign-level and character-level drafts in c1 are gone, user text included.
    expect(await storedIds()).toEqual(['account.profile', 'e2']);
    expect((await readRevokedDraftScopes()).campaignIds).toEqual(['c1']);

    // Access returns: the scope is forgotten, but nothing comes back.
    await sweepDraftAccess(sweep({}));
    expect(await storedIds()).toEqual(['account.profile', 'e2']);
    expect((await readRevokedDraftScopes()).campaignIds).toEqual([]);
    // And new drafts in the regained campaign are accepted again.
    expect(await store('a1', entry('c1', 'e1'))).toBe(1);
  });

  it('refuses a stale write for a revoked scope, even with no stored draft at sweep time', async () => {
    // An open editor still holds unsaved text for a character the account lost.
    await sweepDraftAccess(sweep({ accessibleCharacterIds: new Set(), lostCharacterIds: ['ch1'] }));
    expect(await store('a1', characterDraft)).toBeNull();
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
    // Unrelated drafts still save.
    expect(await store('a1', entry('c2', 'e2'))).toBe(1);
  });

  it('removes draft rows outside the accessible sets without a cached entity row', async () => {
    // The character row was pruned by an earlier sweep whose draft cleanup failed.
    await store('a1', characterDraft);
    await store('a1', { ...characterDraft, characterId: 'local-new' });
    await sweepDraftAccess(
      sweep({ accessibleCharacterIds: new Set(), localOnlyCharacterIds: new Set(['local-new']) }),
    );
    const rows = await getLocalDb().workingDrafts.toArray();
    // A character created offline and not yet known to the server keeps its draft.
    expect(rows.map((row) => row.characterId)).toEqual(['local-new']);
    expect((await readRevokedDraftScopes()).characterIds).toEqual(['ch1']);
  });

  it('deletes drafts of a library entry the account can no longer read', async () => {
    await store('a1', libraryDraft);
    await store('a1', { ...libraryDraft, target: { entityId: 'open-trait' } });
    await sweepDraftAccess(
      sweep({ lostLibraryEntries: [{ entityId: 'secret-trait', campaignId: 'c2' }] }),
    );
    expect(await storedIds()).toEqual(['open-trait']);
    expect(await store('a1', libraryDraft)).toBeNull();

    // Later sweeps keep it revoked until the cursor delivers the entry again.
    await sweepDraftAccess(sweep({}));
    expect(await store('a1', libraryDraft)).toBeNull();
    await applyLibraryDraftAccess(new Map(), new Set(['secret-trait']));
    expect(await store('a1', libraryDraft)).toBe(1);
  });

  it('records a lost campaign instead of its entries', async () => {
    await store('a1', libraryDraft);
    await sweepDraftAccess(
      sweep({
        accessibleCampaignIds: new Set(['c1']),
        lostLibraryEntries: [{ entityId: 'secret-trait', campaignId: 'c2' }],
      }),
    );
    expect(await readRevokedDraftScopes()).toEqual({
      characterIds: [],
      campaignIds: ['c2'],
      entities: {},
    });
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
    expect(await store('a1', libraryDraft)).toBeNull();
  });
});

describe('applyLibraryDraftAccess', () => {
  it('keeps every hidden entry of a large campaign revoked, newest included', async () => {
    const ids = Array.from({ length: 3000 }, (_, index) => `restricted-${index}`);
    await store('a1', { ...libraryDraft, target: { entityId: 'restricted-0' } });
    await store('a1', { ...libraryDraft, target: { entityId: 'restricted-2999' } });
    // Cursor pages of 200 hide the entries cached on this device.
    for (let start = 0; start < ids.length; start += 200) {
      const page = ids.slice(start, start + 200);
      await applyLibraryDraftAccess(new Map(page.map((id) => [id, 'c2'])), new Set());
    }
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
    await applyLibraryDraftAccess(new Map([['restricted-new', 'c2']]), new Set());
    for (const entityId of ['restricted-0', 'restricted-2999', 'restricted-new']) {
      expect(await store('a1', { ...libraryDraft, target: { entityId } })).toBeNull();
    }
    expect(Object.keys((await readRevokedDraftScopes()).entities)).toHaveLength(3001);

    // Losing the campaign replaces its thousands of entries with one id.
    await sweepDraftAccess(
      sweep({ accessibleCampaignIds: new Set(['c1']), lostCampaignIds: ['c2'] }),
    );
    expect(await readRevokedDraftScopes()).toEqual({
      characterIds: [],
      campaignIds: ['c2'],
      entities: {},
    });
    expect(await store('a1', { ...libraryDraft, target: { entityId: 'restricted-1' } })).toBeNull();
  });

  it('records an uncached hidden entry only when a draft holds it', async () => {
    await store('a1', libraryDraft);
    await applyLibraryDraftAccess(
      new Map([
        ['secret-trait', null],
        ['never-seen', null],
      ]),
      new Set(),
    );
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
    expect((await readRevokedDraftScopes()).entities).toEqual({ 'secret-trait': 'c2' });
  });
});
