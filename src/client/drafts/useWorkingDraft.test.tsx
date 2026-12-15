import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLocalDb } from '../db/dexie.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { type DraftScope, draftScopeKey, sweepDraftAccess } from './draftStore.ts';
import { type WorkingDraftOptions, settleOpenDrafts, useWorkingDraft } from './useWorkingDraft.ts';

interface Entry extends Record<string, unknown> {
  title: string;
  body: string;
}

const SCOPE: DraftScope = {
  campaignId: 'c1',
  characterId: null,
  kind: 'adventure_log.entry',
  target: { entityId: 'e1' },
};
const SAVED: Entry = { title: 'Harbor', body: 'Fog rolls in' };

function signIn(sub: string, guest = false) {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub }))}.s`,
    refreshToken: guest ? '' : 'refresh',
    accessTokenExpiresIn: 900,
    ...(guest ? { guest: { campaignId: 'c1' } } : {}),
  });
}

function mount(initial: Partial<WorkingDraftOptions<Entry>> = {}) {
  return renderHook((props: WorkingDraftOptions<Entry>) => useWorkingDraft<Entry>(props), {
    initialProps: {
      scope: SCOPE,
      latest: SAVED,
      label: 'Harbor',
      persistDelayMs: 0,
      ...initial,
    },
  });
}

async function storedRow(accountId = 'a1') {
  return getLocalDb().workingDrafts.get(draftScopeKey(accountId, SCOPE));
}

async function ready(result: { current: { status: string } }) {
  await waitFor(() => expect(result.current.status).not.toBe('loading'));
}

beforeEach(() => {
  localStorage.clear();
  signIn('a1');
});

describe('useWorkingDraft', () => {
  it('touches no storage or secure-context API while inactive, then works once a scope opens', async () => {
    // Sandboxed MCP views throw on any localStorage access and are not secure contexts.
    const randomUUID = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
      throw new TypeError('randomUUID is not a function');
    });
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const storage = window.localStorage;
    let blocked = true;
    const reads = vi.fn();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        reads();
        if (blocked) throw new DOMException('The document is sandboxed', 'SecurityError');
        return storage;
      },
    });
    try {
      const { result, rerender } = mount({ scope: null });
      act(() => result.current.setField('title', 'Ignored'));
      expect(result.current).toMatchObject({
        status: 'inactive',
        persistent: false,
        loaded: false,
        dirty: false,
      });
      expect(reads).not.toHaveBeenCalled();
      expect(randomUUID).not.toHaveBeenCalled();

      blocked = false;
      randomUUID.mockRestore();
      rerender({ scope: SCOPE, latest: SAVED, label: 'Harbor', persistDelayMs: 0 });
      await ready(result);
      expect(result.current).toMatchObject({ status: 'clean', persistent: true });
      expect(reads).toHaveBeenCalled();
      act(() => result.current.setField('body', 'Draft text'));
      await waitFor(async () =>
        expect((await storedRow())?.changes).toEqual({ body: 'Draft text' }),
      );
    } finally {
      randomUUID.mockRestore();
      if (original) Object.defineProperty(window, 'localStorage', original);
      else Reflect.deleteProperty(window, 'localStorage');
    }
  });

  it('stays loading until both the stored draft and the saved values are known', async () => {
    const { result, rerender } = mount({ latest: undefined });
    expect(result.current.status).toBe('loading');
    expect(result.current.values).toBeUndefined();
    rerender({ scope: SCOPE, latest: SAVED, label: 'Harbor', persistDelayMs: 0 });
    await ready(result);
    expect(result.current).toMatchObject({ status: 'clean', dirty: false, values: SAVED });
  });

  it('persists edits and resumes them after a reload', async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setField('body', 'Draft text'));
    expect(first.result.current).toMatchObject({ status: 'dirty', dirty: true });
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ body: 'Draft text' }));
    first.unmount();

    const second = mount();
    await ready(second.result);
    expect(second.result.current.values).toEqual({ ...SAVED, body: 'Draft text' });
    expect(second.result.current.hasStoredDraft).toBe(true);
    expect([...second.result.current.dirtyFields]).toEqual(['body']);
  });

  it('flushes a debounced edit when the editor unmounts', async () => {
    const { result, unmount } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    unmount();
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ title: 'Harbour' }));
  });

  it('typing the saved value back is clean and removes the stored draft', async () => {
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    act(() => result.current.setField('title', 'Harbor'));
    expect(result.current.status).toBe('clean');
    await waitFor(async () => expect(await storedRow()).toBeUndefined());
  });

  it('auto-merges a non-overlapping change and asks about an overlapping one', async () => {
    const { result, rerender } = mount();
    await ready(result);
    act(() => result.current.setField('body', 'Mine'));
    const props = { scope: SCOPE, label: 'Harbor', persistDelayMs: 0 };
    rerender({ ...props, latest: { title: 'Harbour', body: 'Fog rolls in' } });
    expect(result.current.values).toEqual({ title: 'Harbour', body: 'Mine' });
    expect(result.current.status).toBe('dirty');

    rerender({ ...props, latest: { title: 'Harbour', body: 'Theirs' } });
    expect(result.current.status).toBe('conflict');
    expect(result.current.conflicts).toEqual([
      { key: 'body', base: 'Fog rolls in', mine: 'Mine', theirs: 'Theirs' },
    ]);
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.commit(async () => {
        throw new Error('must not save while conflicting');
      });
    });
    expect(outcome).toBe('blocked_conflicts');

    act(() => result.current.resolveConflict('body', 'mine'));
    expect(result.current.status).toBe('dirty');
    expect(result.current.values?.body).toBe('Mine');
    act(() => result.current.setField('body', 'Mine again'));
    rerender({ ...props, latest: { title: 'Harbour', body: 'Third' } });
    act(() => result.current.resolveAllConflicts('theirs'));
    expect(result.current).toMatchObject({
      status: 'clean',
      values: { title: 'Harbour', body: 'Third' },
    });
  });

  it('discard restores the newest saved values, not the ones the draft started from', async () => {
    const { result, rerender } = mount();
    await ready(result);
    act(() => result.current.setField('body', 'Mine'));
    const newest = { title: 'Harbour', body: 'Fog lifts' };
    rerender({ scope: SCOPE, latest: newest, label: 'Harbor', persistDelayMs: 0 });
    await act(() => result.current.discard());
    expect(result.current).toMatchObject({ status: 'clean', values: newest });
    expect(await storedRow()).toBeUndefined();
  });

  it('saves, clears the draft and keeps an edit typed while the save was in flight', async () => {
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('body', 'First'));
    let release!: () => void;
    const saved: Array<[Entry, Partial<Entry>]> = [];
    let commit!: Promise<string>;
    act(() => {
      commit = result.current.commit(
        (values, changes) =>
          new Promise<void>((resolve) => {
            saved.push([values, changes]);
            release = resolve;
          }),
      );
    });
    expect(result.current.saving).toBe(true);
    expect(saved).toEqual([[{ ...SAVED, body: 'First' }, { body: 'First' }]]);
    act(() => result.current.setField('body', 'Second'));
    await act(async () => {
      release();
      expect(await commit).toBe('saved_with_newer_edits');
    });
    // The saved values have not been refetched yet: no spurious conflict.
    expect(result.current).toMatchObject({ status: 'dirty', conflicts: [] });
    expect(result.current.values?.body).toBe('Second');
    await waitFor(async () =>
      expect(await storedRow()).toMatchObject({
        changes: { body: 'Second' },
        base: { body: 'First' },
      }),
    );
  });

  it('a plain save removes the stored draft and shows the saved value before the refetch', async () => {
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    await act(async () => {
      expect(await result.current.commit(async () => {})).toBe('saved');
    });
    expect(result.current).toMatchObject({
      status: 'clean',
      values: { ...SAVED, title: 'Harbour' },
    });
    await waitFor(async () => expect(await storedRow()).toBeUndefined());
  });

  it('keeps the draft when the save fails', async () => {
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    await act(async () => {
      await expect(
        result.current.commit(async () => {
          throw new Error('Title is taken');
        }),
      ).rejects.toThrow('Title is taken');
    });
    expect(result.current).toMatchObject({ status: 'dirty', saving: false });
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ title: 'Harbour' }));
  });

  it('never writes guest drafts to the device', async () => {
    signIn('guest-user', true);
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    expect(result.current).toMatchObject({ persistent: false, dirty: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('keeps transient fields in memory only', async () => {
    const { result } = mount({ transientFields: ['body'] });
    await ready(result);
    act(() => result.current.setValues({ title: 'Harbour', body: 'not stored' }));
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ title: 'Harbour' }));
  });

  it('stops writing once another tab signs in as a different account', async () => {
    const { result } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    signIn('a2');
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it("does not resume another account's draft", async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setField('title', 'Harbour'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    first.unmount();

    signIn('a2');
    const second = mount();
    await ready(second.result);
    expect(second.result.current).toMatchObject({ status: 'clean', values: SAVED });
  });

  it('adopts a draft written by another tab when it has no unsaved edits of its own', async () => {
    const mine = mount();
    const other = mount();
    await ready(mine.result);
    await ready(other.result);
    act(() => other.result.current.setField('body', 'From the other tab'));
    await waitFor(() => expect(mine.result.current.values?.body).toBe('From the other tab'));
    await act(() => other.result.current.discard());
    await waitFor(() => expect(mine.result.current.status).toBe('clean'));
  });

  it('reports a deleted entity while keeping its draft', async () => {
    const { result, rerender } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    rerender({ scope: SCOPE, latest: null, label: 'Harbor', persistDelayMs: 0 });
    expect(result.current).toMatchObject({ latestMissing: true, dirty: true, values: undefined });
    await act(async () => {
      expect(await result.current.commit(async () => {})).toBe('not_ready');
    });
  });

  it('drops an open draft when campaign access is revoked and never writes it back', async () => {
    const { result } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('body', 'Private plan'));
    expect(result.current.dirty).toBe(true);

    await act(() =>
      sweepDraftAccess({
        accessibleCharacterIds: new Set(),
        accessibleCampaignIds: new Set(),
        localOnlyCharacterIds: new Set(),
        localOnlyCampaignIds: new Set(),
        lostCharacterIds: [],
        lostCampaignIds: ['c1'],
        lostLibraryEntries: [],
      }),
    );
    await waitFor(() => expect(result.current).toMatchObject({ status: 'clean', values: SAVED }));

    // The pending debounce, a page hide, later typing and a save all stay inert.
    act(() => result.current.setField('body', 'Typed after revocation'));
    expect(result.current.values?.body).toBe('Fog rolls in');
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      expect(await result.current.commit(async () => {})).toBe('not_ready');
      expect(await settleOpenDrafts()).toBe(false);
    });
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('keeps changes in memory when the device write fails and reports them to sign-out', async () => {
    const table = getLocalDb().workingDrafts;
    const put = vi.spyOn(table, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    await waitFor(() => expect(result.current.storageFailed).toBe(true));
    expect(result.current).toMatchObject({ status: 'dirty', values: { title: 'Harbour' } });
    expect(await storedRow()).toBeUndefined();

    // The sign-out check retries the write; once stored, it is no longer memory-only.
    let memoryOnly: boolean | undefined;
    await act(async () => {
      memoryOnly = await settleOpenDrafts();
    });
    expect(memoryOnly).toBe(false);
    expect((await storedRow())?.changes).toEqual({ title: 'Harbour' });
    await waitFor(() => expect(result.current.storageFailed).toBe(false));
    put.mockRestore();
  });

  it('keeps the editor open on write failure and stores the latest edit before closing', async () => {
    const { result } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    const close = vi.fn();
    const put = vi
      .spyOn(getLocalDb().workingDrafts, 'put')
      .mockRejectedValueOnce(new Error('Full'));
    try {
      act(() => result.current.setField('title', 'Harbour'));
      await act(() => result.current.closeWhenStored(close));
      expect(close).not.toHaveBeenCalled();
      expect(result.current.storageFailed).toBe(true);
      act(() => result.current.setField('title', 'Harbour at night'));
      await act(() => result.current.closeWhenStored(close));
      expect(close).toHaveBeenCalledTimes(1);
      expect((await storedRow())?.changes).toEqual({ title: 'Harbour at night' });
    } finally {
      put.mockRestore();
    }
  });

  it('flushes debounced keystrokes before the sign-out check counts drafts', async () => {
    const { result } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    expect(await storedRow()).toBeUndefined();
    await act(async () => {
      expect(await settleOpenDrafts()).toBe(false);
    });
    expect((await storedRow())?.changes).toEqual({ title: 'Harbour' });
  });

  it('reports guest and transient-only changes as memory-only', async () => {
    const transient = mount({ transientFields: ['body'] });
    await ready(transient.result);
    act(() => transient.result.current.setField('body', 'Not stored'));
    await act(async () => {
      expect(await settleOpenDrafts()).toBe(true);
    });
    transient.unmount();

    signIn('guest-user', true);
    const guest = mount();
    await ready(guest.result);
    act(() => guest.result.current.setField('title', 'Harbour'));
    await act(async () => {
      expect(await settleOpenDrafts()).toBe(true);
    });
  });

  it('keeps the draft and rejects when discarding cannot delete the stored copy', async () => {
    const { result } = mount();
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    const remove = vi
      .spyOn(getLocalDb().workingDrafts, 'delete')
      .mockRejectedValueOnce(new Error('disk error'));
    await act(async () => {
      await expect(result.current.discard()).rejects.toThrow(
        "Couldn't discard changes to Harbor on this device",
      );
    });
    expect(result.current).toMatchObject({ status: 'dirty', values: { title: 'Harbour' } });
    expect((await storedRow())?.changes).toEqual({ title: 'Harbour' });
    remove.mockRestore();
    await act(() => result.current.discard());
    expect(await storedRow()).toBeUndefined();
  });

  it('shows an edit typed before the stored draft loads, merged over the stored fields', async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setValues({ title: 'Stored title', body: 'Stored body' }));
    await waitFor(async () =>
      expect((await storedRow())?.changes).toEqual({ title: 'Stored title', body: 'Stored body' }),
    );
    first.unmount();

    const second = mount();
    expect(second.result.current.status).toBe('loading');
    act(() => second.result.current.setField('title', 'Typed early'));
    // The keystroke is visible at once rather than reverting to the saved value.
    expect(second.result.current).toMatchObject({
      status: 'dirty',
      dirty: true,
      loaded: false,
      values: { title: 'Typed early', body: 'Fog rolls in' },
    });
    await waitFor(() => expect(second.result.current.loaded).toBe(true));
    expect(second.result.current.values).toEqual({ title: 'Typed early', body: 'Stored body' });
    await waitFor(async () =>
      expect((await storedRow())?.changes).toEqual({ title: 'Typed early', body: 'Stored body' }),
    );
  });

  it('resumes a memory-only draft immediately after switching scope and back', () => {
    localStorage.clear();
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const { result, rerender } = mount();
    expect(result.current.persistent).toBe(false);
    act(() => result.current.setField('title', 'Harbour'));
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 0 };
    rerender({ ...props, scope: other });
    expect(result.current).toMatchObject({ status: 'clean', values: SAVED });
    rerender({ ...props, scope: SCOPE });
    expect(result.current).toMatchObject({
      status: 'dirty',
      values: { title: 'Harbour', body: 'Fog rolls in' },
    });
  });

  it('stores a pending edit when the scope switches and shows it again on return', async () => {
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 60_000 };
    const { result, rerender } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('body', 'Pending'));
    rerender({ ...props, scope: other });
    // Leaving the scope writes the debounced edit instead of dropping it.
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ body: 'Pending' }));
    rerender({ ...props, scope: SCOPE });
    // A stored draft reloads on return rather than showing a cached copy.
    expect(result.current.status).toBe('loading');
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: 'dirty', values: { body: 'Pending' } }),
    );
  });

  it('stores an edit typed before the load when the editor unmounts at once', async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setField('body', 'Stored body'));
    await waitFor(async () =>
      expect((await storedRow())?.changes).toEqual({ body: 'Stored body' }),
    );
    first.unmount();

    const second = mount({ persistDelayMs: 60_000 });
    act(() => second.result.current.setField('title', 'Typed early'));
    expect(second.result.current.loaded).toBe(false);
    second.unmount();
    await waitFor(async () =>
      expect((await storedRow())?.changes).toEqual({ title: 'Typed early', body: 'Stored body' }),
    );

    const third = mount();
    await waitFor(() => expect(third.result.current.loaded).toBe(true));
    expect(third.result.current.values).toEqual({ title: 'Typed early', body: 'Stored body' });
  });

  it('refuses to save before the stored draft is merged, then saves the merged values', async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setField('body', 'Stored body'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    first.unmount();

    const second = mount();
    act(() => second.result.current.setField('title', 'Typed early'));
    const saves: Entry[] = [];
    await act(async () => {
      expect(await second.result.current.commit(async (values) => void saves.push(values))).toBe(
        'not_ready',
      );
    });
    expect(saves).toEqual([]);
    await waitFor(() => expect(second.result.current.loaded).toBe(true));
    await act(async () => {
      expect(await second.result.current.commit(async (values) => void saves.push(values))).toBe(
        'saved',
      );
    });
    expect(saves).toEqual([{ title: 'Typed early', body: 'Stored body' }]);
    await waitFor(async () => expect(await storedRow()).toBeUndefined());
  });

  it('discarding before the load removes the stored draft instead of resuming it', async () => {
    const first = mount();
    await ready(first.result);
    act(() => first.result.current.setField('body', 'Stored body'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    first.unmount();

    const second = mount();
    act(() => second.result.current.setField('title', 'Typed early'));
    await act(() => second.result.current.discard());
    expect(second.result.current).toMatchObject({ status: 'clean', values: SAVED });
    expect(await storedRow()).toBeUndefined();
  });

  it('does not show a stored draft revoked while the editor was on another scope', async () => {
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 0 };
    const { result, rerender } = mount();
    await ready(result);
    act(() => result.current.setField('body', 'Private plan'));
    await waitFor(async () => expect(await storedRow()).toBeDefined());
    rerender({ ...props, scope: other });
    await act(() =>
      sweepDraftAccess({
        accessibleCharacterIds: new Set(),
        accessibleCampaignIds: new Set(['c2']),
        localOnlyCharacterIds: new Set(),
        localOnlyCampaignIds: new Set(),
        lostCharacterIds: [],
        lostCampaignIds: ['c1'],
        lostLibraryEntries: [],
      }),
    );
    rerender({ ...props, scope: SCOPE });
    expect(result.current.values).toBeUndefined();
    await ready(result);
    expect(result.current).toMatchObject({ status: 'clean', values: SAVED });
  });

  it("shows another tab's newer draft after switching back, not the editor's old copy", async () => {
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 0 };
    const mine = mount();
    await ready(mine.result);
    act(() => mine.result.current.setField('body', 'Mine'));
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ body: 'Mine' }));
    mine.rerender({ ...props, scope: other });

    const tab = mount();
    await ready(tab.result);
    act(() => tab.result.current.setField('body', 'Theirs'));
    await waitFor(async () => expect((await storedRow())?.changes).toEqual({ body: 'Theirs' }));
    tab.unmount();

    mine.rerender({ ...props, scope: SCOPE });
    expect(mine.result.current.values).toBeUndefined();
    await ready(mine.result);
    expect(mine.result.current.values?.body).toBe('Theirs');
  });

  it("stores a departing scope's pending edit under its own label", async () => {
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const { result, rerender } = mount({ persistDelayMs: 60_000 });
    await ready(result);
    act(() => result.current.setField('title', 'Harbour'));
    rerender({ scope: other, latest: SAVED, label: 'Other entry', persistDelayMs: 60_000 });
    await waitFor(async () =>
      expect(await storedRow()).toMatchObject({ changes: { title: 'Harbour' }, label: 'Harbor' }),
    );
  });

  it('does not resume a memory-only draft after signing in and out again', () => {
    localStorage.clear();
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 0 };
    const { result, rerender } = mount();
    act(() => result.current.setField('title', 'Signed-out text'));
    rerender({ ...props, scope: other });
    act(() => signIn('a1'));
    rerender({ ...props, scope: other });
    act(() => tokenStore.clear());
    rerender({ ...props, scope: SCOPE });
    expect(result.current).toMatchObject({ status: 'clean', values: SAVED });
  });

  it('stores edits for a scope revisited after signing in again', async () => {
    const other: DraftScope = { ...SCOPE, campaignId: 'c2' };
    const props = { latest: SAVED, label: 'Harbor', persistDelayMs: 0 };
    const { result, rerender } = mount();
    await ready(result);
    rerender({ ...props, scope: other });
    act(() => signIn('a1'));
    rerender({ ...props, scope: SCOPE });
    await ready(result);
    // The earlier session's editor state must not be reused: it may no longer write.
    act(() => result.current.setField('body', 'After signing in again'));
    await waitFor(async () =>
      expect((await storedRow())?.changes).toEqual({ body: 'After signing in again' }),
    );
  });
});
