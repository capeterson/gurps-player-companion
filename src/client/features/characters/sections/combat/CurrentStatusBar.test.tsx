import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { campaignHouseRules } from '../../../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import type { ManeuverProcedure } from '../../../../../shared/schemas/maneuver.ts';
import {
  type LocalCampaign,
  type LocalCharacter,
  getLocalDb,
  resetLocalDb,
} from '../../../../db/dexie.ts';
import type { StatusBarPreferences } from '../../../../lib/statusBarPreferences.ts';
import { tokenStore } from '../../../../lib/tokenStore.ts';
import { flashBus, makeFlashKey } from '../../../../sync/flashBus.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
} from '../../../../sync/orchestrator.ts';
import { useCombatPatch } from '../useCombatPatch.ts';
import type { PoolBumpers } from '../usePoolBumpers.ts';
import { usePoolBumpers } from '../usePoolBumpers.ts';
import { CurrentStatusBar, rangePointPercent } from './CurrentStatusBar.tsx';

vi.mock('../../../../lib/toast.tsx', () => ({ useToasts: () => ({ push: vi.fn() }) }));

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  await resetLocalDb();
});

const LIVE_CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000f001';
const PICKER_CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000f005';
const PICKER_OWNER_ID = '0193b3c0-f1f0-7000-8000-00000000aaaa';

async function seedPicker() {
  tokenStore.write({
    accessToken: jwtForUser(PICKER_OWNER_ID),
    refreshToken: 'refresh',
    accessTokenExpiresIn: 3600,
  });
  await getLocalDb().characters.put({
    id: PICKER_CHAR_ID,
    ownerId: PICKER_OWNER_ID,
    campaignId: null,
  } as LocalCharacter);
}

function jwtForUser(userId: string): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: userId })}.signature`;
}

function LivePoolsHarness({ observed }: { observed: number[] }) {
  const db = getLocalDb();
  const combat = useLiveQuery(() => db.characterCombat.get(LIVE_CHAR_ID), [db]);
  const character = {
    id: LIVE_CHAR_ID,
    derived: { hp: 10, fp: 12 },
    combat: combat ?? {
      currentHp: 10,
      currentFp: 8,
      conditions: [],
      maneuver: null,
      posture: 'standing',
    },
  } as unknown as CharacterDetail;
  const patchCombat = useCombatPatch(character);
  const bumpers = usePoolBumpers(character, true, patchCombat);
  useEffect(() => {
    observed.push(bumpers.fp);
  }, [bumpers.fp, observed]);
  return (
    <CurrentStatusBar
      character={character}
      bumpers={bumpers}
      canWrite
      patchCombat={patchCombat}
      openRoll={vi.fn()}
    />
  );
}

function setup(
  hp = 10,
  fp = 10,
  max = 12,
  maneuver: string | null = null,
  preferences: StatusBarPreferences = { showStatusHeader: true },
  canWrite = true,
  overrides: Partial<CharacterDetail> = {},
) {
  const character = {
    id: PICKER_CHAR_ID,
    derived: { effectiveHt: 10, hp: max, fp: max },
    combat: { conditions: [], posture: 'standing', maneuver },
    ...overrides,
  } as unknown as CharacterDetail;
  const bumpHp = vi.fn();
  const bumpFp = vi.fn();
  const setHp = vi.fn();
  const setFp = vi.fn();
  const bumpers: PoolBumpers = {
    hp,
    fp,
    hpMax: max,
    fpMax: max,
    bumpHp,
    bumpFp,
    setHp,
    setFp,
    commitHpDeltas: vi.fn().mockResolvedValue(hp),
    commitFpDeltas: vi.fn().mockResolvedValue(fp),
    resetHp: vi.fn(),
    resetFp: vi.fn(),
    flashHp: false,
  };
  const patchCombat = vi.fn().mockResolvedValue(undefined);
  const openRoll = vi.fn();
  const view = render(
    <CurrentStatusBar
      character={character}
      bumpers={bumpers}
      canWrite={canWrite}
      patchCombat={patchCombat}
      openRoll={openRoll}
      preferences={preferences}
    />,
  );
  const rerenderPools = (nextHp: number, nextFp = fp) =>
    view.rerender(
      <CurrentStatusBar
        character={character}
        bumpers={{ ...bumpers, hp: nextHp, fp: nextFp }}
        canWrite
        patchCombat={patchCombat}
        openRoll={openRoll}
        preferences={preferences}
      />,
    );
  return { bumpHp, bumpFp, setHp, setFp, patchCombat, openRoll, rerenderPools, ...view };
}

describe('Current Status', () => {
  it('shows HP and FP by default while hiding the status header controls', () => {
    setup(10, 10, 12, 'Attack', { showStatusHeader: false });

    expect(screen.getByRole('button', { name: /^Adjust HP,/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Adjust FP,/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Change posture/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change maneuver/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change conditions/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Show status details:/ })).not.toBeInTheDocument();
  });

  it('shows enabled maneuver and conditions controls together with posture', () => {
    setup(10, 10, 12, 'Attack');
    expect(screen.getByRole('button', { name: 'Change posture, current Standing' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change maneuver, current Attack' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change conditions, current None' })).toBeVisible();
  });

  it('closes an open choice panel when the status header is turned off', () => {
    const { rerender, container } = setup(10, 10, 12, 'Attack');
    fireEvent.click(screen.getByRole('button', { name: 'Change maneuver, current Attack' }));
    expect(screen.getByRole('heading', { name: 'Maneuver' })).toBeVisible();
    const props = {
      character: {
        id: 'character-1',
        derived: { effectiveHt: 10 },
        combat: { conditions: [], posture: 'standing', maneuver: 'Attack' },
      } as unknown as CharacterDetail,
      bumpers: {
        hp: 10,
        fp: 10,
        hpMax: 12,
        fpMax: 12,
        bumpHp: vi.fn(),
        bumpFp: vi.fn(),
        setHp: vi.fn(),
        setFp: vi.fn(),
        commitHpDeltas: vi.fn(),
        commitFpDeltas: vi.fn(),
        resetHp: vi.fn(),
        resetFp: vi.fn(),
        flashHp: false,
      } as PoolBumpers,
      patchCombat: vi.fn(),
      openRoll: vi.fn(),
    };
    rerender(<CurrentStatusBar {...props} canWrite preferences={{ showStatusHeader: false }} />);
    expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument();
    expect(container.querySelector('[aria-label^="Change maneuver"]')).toBeNull();
    expect(screen.getByRole('button', { name: /^Adjust HP,/ })).toBeVisible();
  });

  it('anchors visible uneven-threshold labels at their corresponding range values', () => {
    // Exhaust every positive maximum the character schema can produce:
    // base ST/HT (99) + permanent modifier (50) + temporary pool modifier (50).
    for (let maximum = 1; maximum <= 199; maximum += 1) {
      expect(rangePointPercent(-maximum, -maximum, maximum)).toBe(0);
      expect(rangePointPercent(0, -maximum, maximum)).toBe(50);
      expect(rangePointPercent(Math.ceil(maximum / 3), -maximum, maximum)).toBeCloseTo(
        ((Math.ceil(maximum / 3) + maximum) / (2 * maximum)) * 100,
        8,
      );
      expect(rangePointPercent(maximum, -maximum, maximum)).toBe(100);
    }

    setup(0, 8, 15);
    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    for (const [value, left, anchor] of [
      [-15, '0%', 'start'],
      [0, '50%', 'center'],
      [5, '66.66666666666666%', 'center'],
      [15, '100%', 'end'],
    ] as const) {
      expect(document.querySelector(`[data-range-point="${value}"]`)).toHaveStyle({ left });
      expect(document.querySelector(`[data-range-label="${value}"]`)).toHaveStyle({ left });
      expect(document.querySelector(`[data-range-label="${value}"]`)).toHaveAttribute(
        'data-range-anchor',
        anchor,
      );
    }
  });

  it('derives rendered threshold labels from each character pool maximum', () => {
    for (const maximum of [1, 7, 15, 37, 99, 199]) {
      const { unmount } = setup(maximum, maximum, maximum);
      fireEvent.click(screen.getByLabelText(/^Adjust HP,/));

      const threshold = Math.ceil(maximum / 3);
      const thresholdLabel = screen.getByText('Reeling ends').closest('[data-range-label]');
      expect(thresholdLabel).toHaveAttribute('data-range-label', String(threshold));
      expect(thresholdLabel).toHaveStyle({
        left: `${rangePointPercent(threshold, -maximum, maximum)}%`,
      });
      expect(screen.getByText('Death check').closest('[data-range-label]')).toHaveAttribute(
        'data-range-label',
        String(-maximum),
      );
      expect(screen.getByText('Full').closest('[data-range-label]')).toHaveAttribute(
        'data-range-label',
        String(maximum),
      );

      unmount();
    }
  });

  it('labels and exposes both pools with range controls and recovery notes', () => {
    setup();
    const hpButton = screen.getByLabelText(/^Adjust HP,/);
    const fpButton = screen.getByLabelText(/^Adjust FP,/);
    expect(hpButton).toHaveTextContent('HP10/ 12');
    expect(fpButton).toHaveTextContent('FP10/ 12');
    expect(hpButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('slider', { name: 'Set HP' })).not.toBeInTheDocument();

    fireEvent.click(hpButton);
    expect(screen.getByRole('slider', { name: 'Set HP' })).toHaveClass('range');
    expect(screen.getByText(/HT roll per day/)).toBeInTheDocument();
    expect(screen.getByText(/certain death is −60 HP/)).toHaveClass('text-xs', 'text-dim');

    fireEvent.click(fpButton);
    expect(screen.queryByRole('slider', { name: 'Set HP' })).not.toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Set FP' })).toHaveClass('range');
    expect(screen.getByText(/1 FP per 10 minutes/)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: / adjustment$/ })).toHaveLength(1);
  });

  it('sends range movement as an absolute transactional target', () => {
    const { setHp, setFp } = setup();
    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    fireEvent.change(screen.getByRole('slider', { name: 'Set HP' }), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByLabelText(/^Adjust FP,/));
    fireEvent.change(screen.getByRole('slider', { name: 'Set FP' }), {
      target: { value: '8' },
    });
    expect(setHp).toHaveBeenCalledWith(7);
    expect(setFp).toHaveBeenCalledWith(8);
  });

  it('offers precise minus-one and plus-one controls for both pools', () => {
    const { bumpHp, bumpFp } = setup();

    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    expect(screen.getByLabelText('HP step controls')).toHaveClass('join', 'grid', 'w-full');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease HP by 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase HP by 1' }));
    expect(bumpHp).toHaveBeenNthCalledWith(1, -1);
    expect(bumpHp).toHaveBeenNthCalledWith(2, 1);

    fireEvent.click(screen.getByLabelText(/^Adjust FP,/));
    expect(screen.getByLabelText('FP step controls')).toHaveClass('join', 'grid', 'w-full');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease FP by 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase FP by 1' }));
    expect(bumpFp).toHaveBeenNthCalledWith(1, -1);
    expect(bumpFp).toHaveBeenNthCalledWith(2, 1);
  });

  it('renders only the durable prop when local observations are skipped or batched', () => {
    const { rerenderPools } = setup(10, 10, 20);
    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    rerenderPools(11);
    expect(screen.getByLabelText('Current HP')).toHaveTextContent('11');
    rerenderPools(14);
    expect(screen.getByLabelText('Current HP')).toHaveTextContent('14');
  });

  it('never decreases rendered FP while an upload and stale cursor settle around later clicks', async () => {
    const db = getLocalDb();
    await db.characterCombat.put({
      id: LIVE_CHAR_ID,
      characterId: LIVE_CHAR_ID,
      currentHp: 10,
      currentFp: 8,
      conditions: [],
      maneuver: null,
      posture: 'standing',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 1,
    });
    tokenStore.write({
      accessToken: jwtForUser('0193b3c0-f1f0-7000-8000-00000000aaaa'),
      refreshToken: 'refresh',
      accessTokenExpiresIn: 3600,
    });
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let operationCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/sync/operations')) {
          operationCalls += 1;
          const body = JSON.parse(String(init?.body)) as {
            operations: Array<{ clientOpId: string }>;
          };
          if (operationCalls === 1) await firstHeld;
          return new Response(
            JSON.stringify({
              outcomes: body.operations.map((operation) => ({
                clientOpId: operation.clientOpId,
                status: 'applied',
                newRevision: operationCalls + 1,
              })),
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            changes:
              operationCalls === 0
                ? []
                : [
                    {
                      entityClass: 'character_combat',
                      entityId: LIVE_CHAR_ID,
                      command: 'patch',
                      revision: operationCalls,
                      data: {
                        id: LIVE_CHAR_ID,
                        characterId: LIVE_CHAR_ID,
                        currentHp: 10,
                        currentFp: operationCalls === 1 ? 8 : 9,
                        conditions: [],
                        maneuver: null,
                        posture: 'standing',
                        revision: operationCalls,
                      },
                    },
                  ],
            nextCursor: {},
            hasMore: {},
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const observed: number[] = [];
    render(<LivePoolsHarness observed={observed} />);
    const orchestrator = getSyncOrchestrator();
    orchestrator.start();
    try {
      fireEvent.click(screen.getByLabelText(/^Adjust FP,/));
      const increase = screen.getByRole('button', { name: 'Increase FP by 1' });
      fireEvent.click(increase);
      await waitFor(() => expect(screen.getByLabelText('Current FP')).toHaveTextContent('9'));
      await waitFor(() => expect(operationCalls).toBe(1));

      fireEvent.click(increase);
      fireEvent.click(increase);
      fireEvent.click(increase);
      await waitFor(() => expect(screen.getByLabelText('Current FP')).toHaveTextContent('12'));

      releaseFirst();
      await waitFor(() => expect(operationCalls).toBe(2), { timeout: 5_000 });
      await waitFor(async () => expect(await db.outbox.count()).toBe(0));

      expect(screen.getByLabelText('Current FP')).toHaveTextContent('12');
      expect((await db.characterCombat.get(LIVE_CHAR_ID))?.currentFp).toBe(12);
      expect(observed.at(-1)).toBe(12);
      expect(
        observed.every((value, index) => index === 0 || value >= (observed[index - 1] ?? value)),
      ).toBe(true);
    } finally {
      orchestrator.stop();
    }
  });

  it('shows the real soft-cap result instead of predicting a value that rolls back', async () => {
    const db = getLocalDb();
    await db.characterCombat.put({
      id: LIVE_CHAR_ID,
      characterId: LIVE_CHAR_ID,
      currentHp: 10,
      currentFp: 12,
      conditions: [],
      maneuver: null,
      posture: 'standing',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 1,
    });
    render(<LivePoolsHarness observed={[]} />);
    await waitFor(() => expect(screen.getByLabelText(/^Adjust FP,/)).toHaveTextContent('FP12'));
    fireEvent.click(screen.getByLabelText(/^Adjust FP,/));
    const increase = screen.getByRole('button', { name: 'Increase FP by 1' });

    fireEvent.click(increase);
    await db.transaction('rw', db.characterCombat, db.outbox, () => undefined);
    expect(screen.getByLabelText('Current FP')).toHaveTextContent('12');
    expect((await db.characterCombat.get(LIVE_CHAR_ID))?.currentFp).toBe(12);

    fireEvent.click(increase);
    await waitFor(() => expect(screen.getByLabelText('Current FP')).toHaveTextContent('13'));
    expect((await db.characterCombat.get(LIVE_CHAR_ID))?.currentFp).toBe(13);
  });

  it('keeps one panel viewport-fixed when narrow and trigger-anchored on desktop', () => {
    setup();
    fireEvent.click(screen.getByLabelText(/^Adjust FP,/));
    const panel = screen.getByRole('group', { name: 'FP adjustment' });
    expect(panel).toHaveClass(
      'dropdown-content',
      'fixed!',
      'left-1/2!',
      'w-[calc(100dvw_-_2rem)]',
      'max-w-[min(32rem,var(--viewport-overlay-available-width,calc(100dvw-1rem)))]',
      'translate-x-[calc(-50%+var(--viewport-overlay-shift-x,0px))]',
      'min-[1280px]:absolute!',
      'min-[1280px]:left-0!',
      'min-[1280px]:top-full!',
      'min-[1280px]:mt-[9px]',
      'min-[1280px]:translate-x-[var(--viewport-overlay-shift-x,0px)]',
    );
    expect(panel.parentElement).toHaveClass('dropdown', 'dropdown-start', 'dropdown-open');
    expect(screen.getAllByRole('group', { name: / adjustment$/ })).toHaveLength(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'FP adjustment' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('group', { name: 'HP adjustment' })).not.toBeInTheDocument();
  });

  it('summarizes threshold warnings beside each pool', () => {
    setup(-12, -12);
    for (const status of ['Death checks', 'Exhausted']) {
      expect(screen.getByText(status, { selector: '.badge' })).toBeInTheDocument();
    }
  });

  it('distinguishes consciousness rolls at zero HP from death checks at negative maximum', () => {
    const atZero = setup(0, 12, 12);
    expect(screen.getByText('Stay conscious', { selector: '.badge' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    expect(
      within(screen.getByRole('group', { name: 'HP adjustment' })).getByRole('button', {
        name: /Stay conscious/,
      }),
    ).toBeVisible();
    expect(screen.getByText(/Death checks begin at −12 HP/)).toBeInTheDocument();
    atZero.unmount();

    setup(-12, 12, 12);
    fireEvent.click(screen.getByLabelText(/^Adjust HP,/));
    expect(
      within(screen.getByRole('group', { name: 'HP adjustment' })).getByRole('button', {
        name: /Death check/,
      }),
    ).toBeVisible();
  });

  it('keeps the manual Reeling reminder in the conditions editor', () => {
    setup(3, 12, 12);
    fireEvent.click(screen.getByLabelText('Change conditions, current None'));
    expect(screen.getByText('Reeling suggested')).toBeInTheDocument();
  });

  it('keeps posture, maneuver, and conditions in one mutually exclusive status editor', () => {
    const { patchCombat } = setup();

    fireEvent.click(screen.getByLabelText('Change posture, current Standing'));
    expect(screen.getByRole('heading', { name: 'Posture' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'kneeling' }));
    expect(patchCombat).toHaveBeenCalledWith('posture', 'kneeling');
    expect(screen.queryByRole('heading', { name: 'Posture' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Change maneuver, current None'));
    expect(screen.getByRole('heading', { name: 'Maneuver' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Attack' }));
    expect(screen.getByRole('heading', { name: 'Maneuver' })).toBeVisible();
    expect(patchCombat).not.toHaveBeenCalledWith('maneuver', 'Attack');

    fireEvent.click(screen.getByLabelText('Change conditions, current None'));
    expect(screen.getByRole('heading', { name: 'Conditions' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stunned' }));
    expect(patchCombat).toHaveBeenCalledWith('conditions', ['stunned']);
    expect(screen.getByRole('heading', { name: 'Conditions' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('heading', { name: 'Conditions' })).not.toBeInTheDocument();
  });

  it('does not infer a variant for an unresolved legacy declaration and clears separately', async () => {
    await seedPicker();
    setup(12, 12, 12, 'All-Out Attack');

    fireEvent.click(
      screen.getByRole('button', { name: 'Change maneuver, current All-Out Attack' }),
    );
    expect(screen.getByText(/Choose a variant to declare again/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'All-Out Attack' }));
    expect(screen.getByText(/Give up active defenses/)).toBeVisible();
    const declare = screen.getByRole('button', { name: /^Declare$/ });
    await waitFor(() => expect(declare).toBeEnabled());
    fireEvent.click(declare);
    expect(screen.getByText('Choose a maneuver variant.')).toBeVisible();
    expect(await getLocalDb().characterCombat.get(PICKER_CHAR_ID)).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(async () =>
      expect(
        (await getLocalDb().characterCombat.get(PICKER_CHAR_ID))?.maneuverSelection,
      ).toMatchObject({ kind: 'clear' }),
    );
  });

  it('preserves raw custom text on dismissal and validates before explicit declaration', async () => {
    await seedPicker();
    setup();
    const trigger = screen.getByRole('button', { name: 'Change maneuver, current None' });

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const input = () => screen.getByRole('textbox', { name: 'Custom maneuver' });
    const declare = () => screen.getByRole('button', { name: /^Declare$/ });
    expect(input()).toHaveValue('');
    await waitFor(() => expect(declare()).toBeEnabled());
    fireEvent.change(input(), { target: { value: '   ' } });
    fireEvent.click(declare());
    expect(screen.getByText('Enter a maneuver.')).toBeVisible();
    const boundary = 'A'.repeat(80);
    fireEvent.change(input(), { target: { value: `${boundary}A` } });
    expect(screen.getByText('Use 80 characters or fewer.')).toBeVisible();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument();
    expect(await getLocalDb().characterCombat.get(PICKER_CHAR_ID)).toBeUndefined();
    fireEvent.click(trigger);
    expect(input()).toHaveValue(`${boundary}A`);
    fireEvent.change(input(), { target: { value: ` ${boundary} ` } });
    fireEvent.compositionStart(input());
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    fireEvent.compositionEnd(input());
    expect(screen.getByRole('heading', { name: 'Maneuver' })).toBeVisible();
    expect(await getLocalDb().characterCombat.get(PICKER_CHAR_ID)).toBeUndefined();
    fireEvent.click(declare());

    await waitFor(async () =>
      expect(
        (await getLocalDb().characterCombat.get(PICKER_CHAR_ID))?.maneuverSelection,
      ).toMatchObject({ kind: 'custom', label: boundary }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument(),
    );
  });

  it.each([false, true])(
    'recovers a refused custom declaration after remount (newer draft: %s)',
    async (newer) => {
      await seedPicker();
      const db = getLocalDb();
      const original = '  Keep watch over the door  ';
      const replacement = 'Watch the western window instead';
      const reason = 'The declaration was superseded.';
      const view = setup();
      const trigger = screen.getByRole('button', { name: 'Change maneuver, current None' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Custom maneuver' }), {
        target: { value: original },
      });
      const declare = screen.getByRole('button', { name: /^Declare$/ });
      await waitFor(() => expect(declare).toBeEnabled());
      fireEvent.click(declare);
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument(),
      );

      const row = await db.characterCombat.get(PICKER_CHAR_ID);
      const operationId = row?.maneuverSelection?.declarationId;
      if (!operationId) throw new Error('Expected the local declaration');
      if (newer) {
        fireEvent.click(trigger);
        fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Custom maneuver' }), {
          target: { value: replacement },
        });
        act(() =>
          flashBus.emit({
            key: makeFlashKey('character_combat', PICKER_CHAR_ID, 'maneuverSelection'),
            operationId,
            reason,
          }),
        );
        expect(trigger).toHaveAttribute('data-flashing', 'true');
      }
      view.unmount();

      // Mirror the atomic storage outcome that an outbox refusal writes while
      // this route is absent. No live flash callback can restore the old input.
      await db.transaction('rw', [db.characterCombat, db.outbox, db.rejectionToasts], async () => {
        await db.characterCombat.delete(PICKER_CHAR_ID);
        await db.outbox.delete(operationId);
        await db.rejectionToasts.put({
          id: operationId,
          clientOpId: operationId,
          userId: PICKER_OWNER_ID,
          entityClass: 'character_combat',
          entityId: PICKER_CHAR_ID,
          fieldPath: 'maneuverSelection',
          reason,
          status: 'rejected',
          createdAt: '2026-01-01T00:00:00.000Z',
        });
      });

      setup();
      fireEvent.click(screen.getByRole('button', { name: 'Change maneuver, current None' }));
      const restored = await screen.findByRole('textbox', { name: 'Custom maneuver' });
      expect(restored).toHaveValue(newer ? replacement : original);
      if (!newer) expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    },
  );

  it('requires a fresh defense answer on reopening Wait without discarding the next declaration', async () => {
    await seedPicker();
    const db = getLocalDb();
    const now = '2026-01-01T00:00:00.000Z';
    const combat = {
      id: PICKER_CHAR_ID,
      characterId: PICKER_CHAR_ID,
      createdAt: now,
      updatedAt: now,
      currentHp: 12,
      currentFp: 12,
      conditions: [],
      posture: 'standing',
      maneuver: 'Wait',
      maneuverSelection: {
        kind: 'catalog',
        key: 'wait',
        label: 'Wait',
        declarationId: '0193b3c0-f1f0-7000-8000-00000000f009',
        wait: {
          trigger: 'The guard crosses the doorway.',
          response: 'all_out_attack',
          variant: 'melee_determined',
        },
        mechanics: { movement: { allowance: 'none' }, attack: { mode: 'none' } },
      },
    } satisfies NonNullable<CharacterDetail['combat']>;
    await db.characterCombat.put({ ...combat, revision: 1 });
    const mountWait = (saved: NonNullable<CharacterDetail['combat']>) => {
      const view = setup(12, 12, 12, 'Wait', { showStatusHeader: true }, true, { combat: saved });
      fireEvent.click(
        screen.getByRole('button', { name: 'Change maneuver, current Wait (Standard)' }),
      );
      return view;
    };
    const trigger = () => screen.getByRole('button', { name: 'Trigger Wait' });
    const defense = () =>
      within(screen.getByRole('group', { name: 'Did you use an active defense while waiting?' }));
    const first = mountWait(combat);
    fireEvent.click(defense().getByRole('radio', { name: 'No' }));
    await waitFor(() => expect(trigger()).toBeEnabled());
    fireEvent.change(screen.getByRole('textbox', { name: 'Wait trigger' }), {
      target: { value: 'When the second guard arrives.' },
    });
    const picker = screen.getByRole('button', { name: 'Change maneuver, current Wait (Standard)' });
    fireEvent.click(picker);
    expect(screen.queryByRole('button', { name: 'Trigger Wait' })).not.toBeInTheDocument();
    fireEvent.click(picker);
    expect(defense().getByRole('radio', { name: 'No' })).not.toBeChecked();
    expect(trigger()).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Wait trigger' })).toHaveValue(
      'When the second guard arrives.',
    );
    fireEvent.click(defense().getByRole('radio', { name: 'Yes' }));
    expect(trigger()).toBeDisabled();
    expect(screen.getByText(/Wait cannot become All-Out Attack/)).toBeVisible();
    first.unmount();

    const second = mountWait(combat);
    expect(defense().getByRole('radio', { name: 'Yes' })).not.toBeChecked();
    expect(defense().getByRole('radio', { name: 'No' })).not.toBeChecked();
    expect(trigger()).toBeDisabled();
    fireEvent.click(defense().getByRole('radio', { name: 'No' }));
    await waitFor(() => expect(trigger()).toBeEnabled());
    fireEvent.click(trigger());
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Maneuver' })).not.toBeInTheDocument(),
    );
    const converted = await db.characterCombat.get(PICKER_CHAR_ID);
    if (!converted) throw new Error('Expected the converted Wait declaration');
    second.unmount();

    mountWait(converted);
    const active = screen.getByRole('region', {
      name: 'Active response: All-Out Attack — Melee Determined',
    });
    expect(active).toHaveTextContent('Half Move, forward only');
    expect(active).toHaveTextContent('Melee; +4 to skill');
    expect(active).toHaveTextContent('No dodge, parry, block');
    const nextWait = screen.getByRole('region', { name: /Next Wait declaration/ });
    expect(nextWait).toHaveTextContent('Movement: None');
    expect(nextWait).toHaveTextContent('Attack: None');
    expect(screen.queryByRole('button', { name: 'Trigger Wait' })).not.toBeInTheDocument();
  });

  it('shows ordered, repeated campaign procedure steps and preserves their qualifiers and variant ownership', async () => {
    await seedPicker();
    const db = getLocalDb();
    const campaignId = '0193b3c0-f1f0-7000-8000-00000000f006';
    const now = '2026-01-01T00:00:00.000Z';
    await db.campaigns.put({
      id: campaignId,
      name: 'Kestrel',
      ownerId: PICKER_OWNER_ID,
      houseRules: campaignHouseRules.parse({ combatOptions: { prediction_shot: 'revised' } }),
    } as LocalCampaign);
    const repeat: ManeuverProcedure = {
      phase: 'action',
      operation: 'contest',
      relation: 'on_success',
      target: 'same',
      inputs: ['weapon', 'range'],
      guidance: 'Compare the two positions.',
    };
    await db.campaignLibraryManeuvers.put({
      id: '0193b3c0-f1f0-7000-8000-00000000f007',
      campaignId,
      revision: 1,
      name: 'Gate Watch',
      createdAt: now,
      updatedAt: now,
      procedures: [
        repeat,
        { phase: 'defense', operation: 'roll', guidance: 'Check the flank.' },
        repeat,
      ],
      variants: [
        {
          key: 'stand_ready',
          name: 'Stand Ready',
          procedures: [
            {
              phase: 'trigger',
              operation: 'ready',
              relation: 'on_failure',
              target: 'chosen',
              inputs: ['limb'],
              guidance: 'Prepare the lantern.',
            },
          ],
        },
      ],
    });
    setup(12, 12, 12, null, { showStatusHeader: true }, true, { campaignId });
    fireEvent.click(screen.getByRole('button', { name: 'Change maneuver, current None' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gate Watch' }));
    const candidate = within(screen.getByRole('region', { name: 'Gate Watch' }));
    const steps = candidate.getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent('During the action — contest');
    expect(steps[0]).toHaveTextContent('On success · Target: same · Inputs: weapon, range');
    expect(steps[0]).toHaveTextContent('Compare the two positions.');
    expect(steps[1]).toHaveTextContent('When defending — roll');
    expect(steps[1]).toHaveTextContent('Check the flank.');
    expect(steps[2]).toHaveTextContent('Compare the two positions.');
    expect(candidate.queryByText('Prepare the lantern.')).not.toBeInTheDocument();
    fireEvent.click(candidate.getByRole('radio', { name: 'Stand Ready' }));
    expect(candidate.getByRole('heading', { name: 'Stand Ready procedure' })).toBeVisible();
    expect(candidate.getAllByRole('listitem')[3]).toHaveTextContent(
      'On failure · Target: chosen · Inputs: limb',
    );

    fireEvent.click(screen.getByRole('button', { name: /^Attack$/ }));
    fireEvent.click(screen.getByText('Optional procedures'));
    expect(screen.getByText('Prediction Shot (B577)')).toBeVisible();
  });

  it('requires reselecting a published variant when campaign policy changes its source', async () => {
    await seedPicker();
    const db = getLocalDb();
    const campaignId = '0193b3c0-f1f0-7000-8000-00000000f006';
    await db.characters.update(PICKER_CHAR_ID, { campaignId });
    await db.campaigns.put({
      id: campaignId,
      name: 'Kestrel',
      ownerId: PICKER_OWNER_ID,
      houseRules: campaignHouseRules.parse({ combatOptions: { ranged_feint: 'revised' } }),
    } as LocalCampaign);
    setup(12, 12, 12, null, { showStatusHeader: true }, true, { campaignId });
    fireEvent.click(screen.getByRole('button', { name: 'Change maneuver, current None' }));
    const feint = screen.getByRole('button', { name: /^Feint$/ });
    fireEvent.click(feint);
    fireEvent.click(await screen.findByRole('radio', { name: 'Ranged Feint' }));
    const declare = screen.getByRole('button', { name: /^Declare$/ });
    await waitFor(() => expect(declare).toBeEnabled());
    expect(screen.getByRole('region', { name: /Feint.*B577/ })).toBeVisible();

    await db.campaigns.update(campaignId, {
      houseRules: campaignHouseRules.parse({ combatOptions: { ranged_feint: 'martial_arts' } }),
    });
    await screen.findByText('This combat option changed. Choose the maneuver or variant again.');
    expect(declare).toBeDisabled();
    expect(await db.characterCombat.get(PICKER_CHAR_ID)).toBeUndefined();

    fireEvent.click(feint);
    fireEvent.click(screen.getByRole('radio', { name: 'Ranged Feint' }));
    expect(screen.getByRole('region', { name: /Feint.*MA121/ })).toBeVisible();
    fireEvent.click(declare);
    await waitFor(async () =>
      expect((await db.characterCombat.get(PICKER_CHAR_ID))?.maneuverSelection).toMatchObject({
        kind: 'catalog',
        key: 'feint',
        variant: 'ranged_feint',
        source: 'martial_arts',
      }),
    );
  });

  it('lets the campaign owner read a restricted exact guide without substituting a newer revision', async () => {
    await seedPicker();
    const db = getLocalDb();
    const campaignId = '0193b3c0-f1f0-7000-8000-00000000f006';
    const definitionId = '0193b3c0-f1f0-7000-8000-00000000f007';
    const now = '2026-01-01T00:00:00.000Z';
    await db.campaigns.put({
      id: campaignId,
      name: 'Kestrel',
      ownerId: PICKER_OWNER_ID,
      houseRules: campaignHouseRules.parse({ combatOptions: { all_out_concentrate: 'revised' } }),
    } as LocalCampaign);
    await db.campaignLibraryManeuvers.put({
      id: definitionId,
      campaignId,
      revision: 3,
      name: 'Attack',
      eligibility: 'Hold the gatehouse.',
      restricted: true,
      description: 'Guide for the accepted revision.',
      createdAt: now,
      updatedAt: now,
    });
    setup(12, 12, 12, 'Attack', { showStatusHeader: true }, true, {
      campaignId,
      maneuverAssignment: 4,
      combat: {
        id: PICKER_CHAR_ID,
        characterId: PICKER_CHAR_ID,
        createdAt: now,
        updatedAt: now,
        conditions: [],
        posture: 'standing',
        maneuver: 'Attack',
        currentHp: 12,
        currentFp: 12,
        maneuverSelection: {
          kind: 'campaign',
          campaignId,
          assignment: 4,
          declarationId: '0193b3c0-f1f0-7000-8000-00000000f008',
          label: 'Attack',
          definitionId,
          definitionRevision: 3,
          mechanics: { attack: { mode: 'none' } },
        },
      },
    });
    const trigger = screen.getByRole('button', {
      name: 'Change maneuver, current Attack (Campaign)',
    });
    fireEvent.click(trigger);
    await screen.findByText('Hold the gatehouse.');
    expect(
      within(screen.getByRole('group', { name: 'Standard' })).getByRole('button', {
        name: /^Attack$/,
      }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Campaign' })).getByRole('button', {
        name: 'Attack (Campaign)',
      }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Published options' })).getByRole('button', {
        name: 'All-Out Concentrate',
      }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Declare again' })).toBeVisible();

    await db.campaignLibraryManeuvers.update(definitionId, {
      revision: 4,
      eligibility: 'Leave the gatehouse.',
    });
    await screen.findByText('Guidance for this declaration is unavailable.');
    expect(screen.getByText('No longer available for a new declaration.')).toBeVisible();
    expect(screen.queryByText('Leave the gatehouse.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Declare again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Attack (Campaign)' }));
    expect(screen.getByText('Leave the gatehouse.')).toBeVisible();
    expect(screen.getByRole('button', { name: /^Declare$/ })).toBeVisible();
    expect(trigger).toHaveAccessibleName('Change maneuver, current Attack (Campaign)');
    act(() => {
      tokenStore.write({
        accessToken: jwtForUser('0193b3c0-f1f0-7000-8000-00000000bbbb'),
        refreshToken: 'member-refresh',
        accessTokenExpiresIn: 3600,
      });
    });
    await screen.findByRole('group', { name: 'Published options' });
    expect(screen.queryByRole('button', { name: 'Attack (Campaign)' })).not.toBeInTheDocument();
    expect(screen.queryByText('Leave the gatehouse.')).not.toBeInTheDocument();
  });

  it('shows read-only reference without draft, declare or clear controls', () => {
    setup(12, 12, 12, 'Attack', { showStatusHeader: true }, false);
    fireEvent.click(screen.getByRole('button', { name: 'View maneuver, current Attack' }));
    fireEvent.click(screen.getByRole('button', { name: 'Attack' }));
    expect(screen.getByText(/Attack using a ready weapon/)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /^(Declare|Custom|Clear)/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});
