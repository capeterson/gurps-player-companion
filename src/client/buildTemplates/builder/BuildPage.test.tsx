/** The player's flow through the builder, on real local data and a stubbed server. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { traitPurchaseMechanics } from '../../../shared/domain/libraryPurchaseMechanics.ts';
import type { BuildNode } from '../../../shared/schemas/buildTemplate.ts';
import type { OperationEnvelope } from '../../../shared/schemas/sync.ts';
import { getLocalDb, resetLocalDb } from '../../db/dexie.ts';
import { ToastProvider, useToasts } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
  setRejectionNotifier,
} from '../../sync/orchestrator.ts';
import { syncStateStore } from '../../sync/state.ts';
import { rejectionToastText } from '../../sync/syncLogPresentation.ts';
import { BuildPage } from './BuildPage.tsx';

const USER = '0193b3c0-f1f0-7000-8000-0000000c0001';
const CAMPAIGN = '0193b3c0-f1f0-7000-8000-0000000c0002';
const CHARACTER = '0193b3c0-f1f0-7000-8000-0000000c0003';
const TEMPLATE = '0193b3c0-f1f0-7000-8000-0000000c0004';
const AT = '2026-01-01T00:00:00.000Z';

const enc = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: USER })}.signature`;

const stat = (id: string, axis: 'st' | 'dx' | 'iq' | 'ht' | 'per', value: number): BuildNode => ({
  id,
  kind: 'buy',
  target: { kind: 'stat', axis, basis: 'score', value },
});

async function seed(children: BuildNode[], extra: BuildNode[] = []) {
  const db = getLocalDb();
  await db.syncMeta.put({ key: `bootstrap:${USER}`, value: {} });
  await db.characters.put({
    id: CHARACTER,
    ownerId: USER,
    campaignId: CAMPAIGN,
    name: 'Mara Venn',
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
  });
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
  await db.campaignLibraryBuildTemplates.put({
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
        { id: 'all', kind: 'all', children: children.map((c) => c.id) },
        ...children,
        ...extra,
      ],
    },
  });
}

function Rejections() {
  const toasts = useToasts();
  useEffect(() => {
    setRejectionNotifier((record) => {
      toasts.push(rejectionToastText(record), { kind: 'error', persistent: true, id: record.id });
    });
    return () => setRejectionNotifier(null);
  }, [toasts]);
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <Rejections />
        {children}
      </ToastProvider>
    </QueryClientProvider>
  );
}

function open(search = `?template=${TEMPLATE}`) {
  render(
    <MemoryRouter initialEntries={[`/characters/${CHARACTER}/build${search}`]}>
      <Routes>
        <Route path="/characters/:id/build" element={<BuildPage />} />
        <Route path="/characters/:id" element={<p>Sheet</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
  return userEvent.setup();
}

const libraryRow = {
  campaignId: CAMPAIGN,
  sourceId: null,
  sourceLocator: null,
  status: 'complete' as const,
  role: 'definition' as const,
  preferredEdition: false,
  restricted: false,
  extraction: null,
  source: null,
  description: null,
  tags: [],
  createdAt: AT,
  updatedAt: AT,
  revision: 5,
};

const button = (name: string | RegExp) => screen.findByRole('button', { name });
const enabled = async (name: string) => {
  const found = await button(name);
  await waitFor(() => expect(found).toBeEnabled());
  return found;
};
const dx = async () => (await getLocalDb().characters.get(CHARACTER))?.dx;

beforeEach(() => {
  tokenStore.write({ accessToken: jwt, refreshToken: 'refresh', accessTokenExpiresIn: 0 });
  getSyncOrchestrator().setCurrentUser(USER);
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  syncStateStore.reset('synced');
  await resetLocalDb();
});

describe('building from a template', () => {
  it('lists the templates, then applies the reviewed change once', async () => {
    await seed([stat('dx', 'dx', 11)]);
    const user = open('');
    await user.click(await screen.findByRole('link', { name: /Harbor Runner/ }));
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Raise DX')).toBeVisible();
    expect(screen.getByText('0 → 20 pts')).toBeVisible();
    await user.click(await enabled('Apply changes'));
    expect(await screen.findByText('Raised DX')).toBeVisible();
    expect(await dx()).toBe(11);
    expect(await getLocalDb().outbox.count()).toBe(1);
  });

  it('rolls a refused application back with a toast, a flash and the kept choices', async () => {
    await seed([stat('dx', 'dx', 11)]);
    const user = open();
    await user.click(
      await screen.findByRole('checkbox', { name: /Combine with current character/ }),
    );
    await user.click(await enabled('Review changes'));
    await user.click(await enabled('Apply changes'));
    await screen.findByText('Raised DX');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const sync = String(input).endsWith('/sync/operations');
        const operations: OperationEnvelope[] = sync
          ? JSON.parse(String(init?.body)).operations
          : [];
        return new Response(
          JSON.stringify(
            sync
              ? {
                  outcomes: operations.map((op) => ({
                    clientOpId: op.clientOpId,
                    status: 'rejected',
                    reason: 'The template changed',
                  })),
                }
              : { changes: [], nextCursor: {}, hasMore: {} },
          ),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    await (
      getSyncOrchestrator() as unknown as { maybeDrainOnce(): Promise<unknown> }
    ).maybeDrainOnce();

    expect(await screen.findByText(/Couldn't sync Apply Harbor Runner/)).toBeVisible();
    const banner = await screen.findByText(/The sheet was restored/);
    expect(banner.closest('[data-flashing]')).toHaveAttribute('data-flashing', 'true');
    expect(await dx()).toBe(10);
    await waitFor(() =>
      expect(
        screen.getByRole('checkbox', { name: /Combine with current character/ }),
      ).toBeChecked(),
    );
  });

  it('refuses a review the sheet has moved past', async () => {
    await seed([stat('dx', 'dx', 12)]);
    const user = open();
    await user.click(await enabled('Review changes'));
    const apply = await enabled('Apply changes');
    // Change the sheet and apply before the preview can follow.
    const changed = getLocalDb().characters.update(CHARACTER, { dx: 11 });
    await user.click(apply);
    await changed;
    expect(await screen.findByText(/changed since you reviewed it/)).toBeVisible();
    expect(await dx()).toBe(11);
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('asks for the creation confirmation again after any change or reopening', async () => {
    await seed([stat('st', 'st', 9)]);
    const user = open();
    const consent = () => screen.findByRole('checkbox', { name: /still being created/ });
    await user.click(await enabled('Review changes'));
    expect(await button('Apply changes')).toBeDisabled();
    await user.click(await consent());
    await enabled('Apply changes');

    await user.click(await button('Back to choices'));
    await user.click(await enabled('Review changes'));
    expect(await consent()).not.toBeChecked();

    await user.click(await consent());
    await getLocalDb().characters.update(CHARACTER, { dx: 11 });
    await waitFor(async () => expect(await consent()).not.toBeChecked());
    expect(await button('Apply changes')).toBeDisabled();
  });

  it('withdraws approval when a new edition revision has the same prices and answers', async () => {
    await seed([stat('st', 'st', 9)]);
    const user = open();
    await user.click(await enabled('Review changes'));
    const consent = await screen.findByRole('checkbox', { name: /still being created/ });
    await user.click(consent);
    await enabled('Apply changes');
    await getLocalDb().campaignLibraryBuildTemplates.update(TEMPLATE, { revision: 6 });
    await waitFor(() => expect(consent).not.toBeChecked());
    expect(await button('Apply changes')).toBeDisabled();
  });

  it('keeps unfinished added and changed lines on return and blocks a direct review', async () => {
    await seed([stat('dx', 'dx', 11)]);
    const user = open();
    await user.click(await button('Change line DX 11'));
    const changed = screen.getByRole('textbox', { name: 'Line for DX 11' });
    await user.clear(changed);
    await user.type(changed, 'DX 12');
    await user.click(await button('Add a purchase'));
    await user.type(screen.getByRole('textbox', { name: 'Add to All of these' }), 'IQ +');
    expect(await button('Review problems')).toBeVisible();
    cleanup();

    const resumed = open(`?template=${TEMPLATE}&step=review`);
    expect(await screen.findByText(/Go back to choices to finish/)).toBeVisible();
    expect(await button('Apply changes')).toBeDisabled();
    await resumed.click(await button('Back to choices'));
    const added = await screen.findByRole('textbox', { name: 'Add to All of these' });
    expect(added).toHaveValue('IQ +');
    const line = screen.getByRole('textbox', { name: 'Line for DX 11' });
    expect(line).toHaveValue('DX 12');
    await resumed.type(added, '1{Enter}');
    await resumed.click(line);
    await resumed.keyboard('{Enter}');
    await resumed.click(await enabled('Review changes'));
    expect(await screen.findByText('0 → 60 pts')).toBeVisible();
    await resumed.click(await enabled('Apply changes'));
    expect(await screen.findByText('Raised IQ')).toBeVisible();
    expect(await dx()).toBe(12);
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('keeps the choices open if device storage fails and retries on leaving', async () => {
    await seed([stat('dx', 'dx', 11)]);
    const user = open();
    await user.click(await button('Add a purchase'));
    const put = vi.spyOn(getLocalDb().workingDrafts, 'put').mockRejectedValue(new Error('Full'));
    try {
      await user.type(screen.getByRole('textbox'), 'IQ 12');
      await user.click(screen.getByRole('link', { name: 'Build templates' }));
      expect(await screen.findByText('Unsaved changes — not stored on this device')).toBeVisible();
      expect(screen.getByRole('textbox')).toHaveValue('IQ 12');
    } finally {
      put.mockRestore();
    }
    await user.click(screen.getByRole('link', { name: 'Build templates' }));
    await user.click(await screen.findByRole('link', { name: /Harbor Runner.*Unsaved changes/ }));
    expect(await screen.findByRole('textbox')).toHaveValue('IQ 12');
  });

  it('keeps partial Speed text through blur and reload and buys the displayed quarters', async () => {
    await seed([
      {
        id: 'speed',
        kind: 'buy',
        target: { kind: 'stat', axis: 'speedQuarter', basis: 'score', value: { min: 4, max: 80 } },
      },
    ]);
    const user = open();
    const score = await screen.findByRole('textbox', { name: 'Score (1 to 20)' });
    await user.type(score, '5.25e');
    await user.tab();
    expect(score).toHaveValue('5.25e');
    expect(score).toHaveAccessibleDescription('Use steps of 0.25.');
    cleanup();
    const resumed = open();
    const restored = await screen.findByRole('textbox', { name: 'Score (1 to 20)' });
    expect(restored).toHaveValue('5.25e');
    await resumed.click(await enabled('Review problems'));
    expect(restored).toHaveFocus();
    await resumed.clear(restored);
    await resumed.type(restored, '5.25');
    await resumed.click(await enabled('Review changes'));
    expect(await screen.findByText('5 → 5.25')).toBeVisible();
    await resumed.click(await enabled('Apply changes'));
    expect(await screen.findByText('Raised Speed')).toBeVisible();
    expect((await getLocalDb().characters.get(CHARACTER))?.speedQuarterMod).toBe(1);
  });

  it('resumes a deselected pick but sends only the purchases from the active package', async () => {
    await seed(
      [{ id: 'pick', kind: 'choose', min: 1, max: 1, children: ['pack', 'ht'] }],
      [
        { id: 'pack', kind: 'all', children: ['dx'] },
        stat('dx', 'dx', 11),
        {
          id: 'ht',
          kind: 'buy',
          target: { kind: 'stat', axis: 'ht', basis: 'score', value: { min: 11, max: 13 } },
        },
      ],
    );
    const user = open();
    await user.click(await screen.findByRole('radio', { name: 'HT 11 to 13' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Score' }), '12');
    await user.click(screen.getByRole('radio', { name: 'All of these' }));
    await user.click(await button('Change line DX 11'));
    const line = screen.getByRole('textbox', { name: 'Line for DX 11' });
    await user.clear(line);
    await user.type(line, 'DX 13{Enter}');
    await user.click(screen.getByRole('radio', { name: 'HT 11 to 13' }));
    expect(screen.getByRole('combobox', { name: 'Score' })).toHaveValue('12');
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Raise HT')).toBeVisible();
    expect(screen.queryByText('Raise DX')).toBeNull();
    await user.click(await enabled('Apply changes'));
    expect(await screen.findByText('Raised HT')).toBeVisible();
    const [receipt] = await getLocalDb().characterBuildReceipts.toArray();
    expect(receipt?.receipt.command.answers.decisions).toEqual([
      { id: 'ht', nodeId: 'ht', action: 'select', pick: { value: 12 } },
    ]);
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('links a new purchase to the sheet only after it exists', async () => {
    await seed([
      {
        id: 'home',
        kind: 'buy',
        target: { kind: 'culture', entry: { key: 'mainland', sourceId: null }, origin: 'home' },
      },
    ]);
    const db = getLocalDb();
    await db.campaignLibraryTraits.put({
      ...libraryRow,
      id: '0193b3c0-f1f0-7000-8000-0000000c0010',
      key: 'mainland',
      name: 'Mainland',
      kind: 'cultural_familiarity',
      basePoints: 1,
      pointsPerLevel: null,
      maxLevel: null,
      variants: [],
      availableModifiers: [],
      effects: [],
    } as never);
    const user = open();
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Add Mainland')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Mainland' })).toBeNull();
    await user.click(await enabled('Apply changes'));
    const link = await screen.findByRole('link', { name: 'Mainland' });
    const [owned] = await db.characterTraits.toArray();
    expect(link).toHaveAttribute('href', `/characters/${CHARACTER}#trait-${owned?.id}`);
  });

  it('offers no confirmation once points have been earned', async () => {
    await seed([stat('st', 'st', 9)]);
    await getLocalDb().characters.update(CHARACTER, { earnedPoints: -1 });
    const user = open();
    await user.click(await enabled('Review problems'));
    expect((await screen.findAllByText(/has earned points/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('checkbox', { name: /still being created/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeDisabled();
  });

  it('does nothing when the plan is already met', async () => {
    await seed([stat('dx', 'dx', 11)]);
    await getLocalDb().characters.update(CHARACTER, { dx: 11 });
    const user = open();
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Already satisfied.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Close' })).toBeVisible();
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('blocks an unanswered choice but accepts a deliberate deviation', async () => {
    await seed(
      [{ id: 'pick', kind: 'choose', min: 1, max: 1, children: ['dx', 'ht'] }],
      [stat('dx', 'dx', 11), stat('ht', 'ht', 11)],
    );
    const user = open();
    expect(await screen.findByText('Choose 1 options; 0 selected.')).toBeVisible();
    expect(await button('Review problems')).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'DX 11' }));
    await user.click(await enabled('Review changes'));
    await user.click(await button('Back to choices'));

    await user.click(await button('Change line DX 11'));
    const line = screen.getByRole('textbox', { name: 'Line for DX 11' });
    await user.clear(line);
    await user.type(line, 'DX 12{Enter}');
    expect(await screen.findByText(/1 deviation/)).toBeVisible();
    await user.click(await enabled('Review changes'));
    expect(
      await screen.findByRole('region', { name: 'Differences from the plan' }),
    ).toHaveTextContent('Adjust');
    await enabled('Apply changes');
  });

  it('omits a whole negative pool as a deviation, by skipping or allocating nothing', async () => {
    await seed(
      [stat('dx', 'dx', 11), { id: 'pool', kind: 'spend', points: -10, children: ['st'] }],
      [stat('st', 'st', 9)],
    );
    await getLocalDb().characters.update(CHARACTER, { earnedPoints: 2 });
    const user = open();
    await user.click(await button('Adjust the plan to 0 points'));
    expect(await screen.findByText(/1 deviation/)).toBeVisible();
    await enabled('Review changes');
    await user.click(await button('Use the printed amount'));
    await user.click(await button('Skip Spend −10 points'));
    await user.click(await enabled('Review changes'));
    await user.click(await enabled('Apply changes'));
    await screen.findByText('Raised DX');
    expect((await getLocalDb().characters.get(CHARACTER))?.st).toBe(10);
  });

  it('lets an unpaid ST 10 be kept against a lower template score', async () => {
    await seed([stat('st', 'st', 9)]);
    const user = open();
    expect(await screen.findByRole('radio', { name: 'Use template value' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Keep mine' }));
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Already satisfied.')).toBeVisible();
  });

  it('resolves a paid familiarity the template declares the free home culture', async () => {
    await seed([
      {
        id: 'home',
        kind: 'buy',
        target: { kind: 'culture', entry: { key: 'mainland', sourceId: null }, origin: 'home' },
      },
    ]);
    const db = getLocalDb();
    const trait = '0193b3c0-f1f0-7000-8000-0000000c0010';
    const definition = {
      ...libraryRow,
      id: trait,
      key: 'mainland',
      name: 'Mainland',
      kind: 'cultural_familiarity',
      basePoints: 1,
      pointsPerLevel: null,
      maxLevel: null,
      variants: [],
      availableModifiers: [],
      effects: [],
    };
    await db.campaignLibraryTraits.put(definition as never);
    await db.characterTraits.put({
      id: '0193b3c0-f1f0-7000-8000-0000000c0011',
      characterId: CHARACTER,
      kind: 'cultural_familiarity',
      name: 'Mainland',
      level: null,
      points: 1,
      variantName: null,
      notes: null,
      modifiers: [],
      customEffects: [],
      libraryTraitId: trait,
      libraryMechanics: traitPurchaseMechanics(definition as never),
      createdAt: AT,
      updatedAt: AT,
      revision: 4,
    } as never);
    const user = open();
    await user.click(await screen.findByRole('radio', { name: 'Use template value' }));
    await user.click(await enabled('Review changes'));
    await user.click(await screen.findByRole('checkbox', { name: /still being created/ }));
    await enabled('Apply changes');
  });

  it('claims the native language on a chosen pick and drops it with its branch', async () => {
    await seed(
      [{ id: 'extra', kind: 'choose', min: 0, max: 1, children: ['pack'] }],
      [
        { id: 'pack', kind: 'all', children: ['reef'] },
        {
          id: 'reef',
          kind: 'buy',
          target: {
            kind: 'language',
            entry: { key: 'reef', sourceId: null },
            spoken: ['native'],
            written: ['native'],
          },
        },
      ],
    );
    await getLocalDb().campaignLibraryLanguages.put({
      ...libraryRow,
      id: '0193b3c0-f1f0-7000-8000-0000000c0012',
      key: 'reef',
      name: 'Reef Cant',
      isSignLanguage: false,
    } as never);
    await getLocalDb().campaignLibraryLanguages.put({
      ...libraryRow,
      id: '0193b3c0-f1f0-7000-8000-0000000c0013',
      key: 'bay',
      name: 'Bay Tongue',
      isSignLanguage: false,
    } as never);
    const user = open();
    // A language the player adds can take the allowance too.
    await user.click(await screen.findByRole('button', { name: 'Add a purchase' }));
    await user.type(
      screen.getByRole('textbox'),
      'Bay Tongue, spoken Native, written Native{Enter}',
    );
    const added = await screen.findByRole('combobox', { name: 'Spoken' });
    await user.selectOptions(added, 'answer:all+add');
    await waitFor(() => expect(added).toHaveValue('answer:all+add'));
    await enabled('Review changes');
    await user.click(await button('Remove'));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Spoken' })).toBeNull());
    await user.click(await screen.findByRole('checkbox', { name: 'All of these' }));
    const spoken = await screen.findByRole('combobox', { name: 'Spoken' });
    await user.selectOptions(spoken, 'answer:reef');
    await waitFor(() => expect(spoken).toHaveValue('answer:reef'));
    await enabled('Review changes');
    await user.click(screen.getByRole('checkbox', { name: 'All of these' }));
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Spoken' })).toBeNull());
    await enabled('Review changes');
  });

  it('calls a lowered purchased score a lowering even when the score holds', async () => {
    await seed([stat('iq', 'iq', 13), stat('per', 'per', 10)]);
    const user = open();
    await user.click(await enabled('Review changes'));
    expect(await screen.findByText('Lower bought Per')).toBeVisible();
    expect(screen.getByText('Score stays 10 · adjustment −3')).toBeVisible();
    expect(screen.queryByText(/Raise Per/)).toBeNull();
  });
});
