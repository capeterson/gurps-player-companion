import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CharacterDetailInput } from '../../../../../shared/domain/characterDetail.ts';
import { characterCombatAdjustments } from '../../../../../shared/domain/combatAdjustments.ts';
import {
  type SituationSheet,
  sheetFor,
  standingOf,
} from '../../../../../shared/domain/rollSituations.ts';
import { effect, rules, sheet, skill } from '../../../../../shared/domain/situationFixture.ts';
import { situationState } from '../../../../../shared/domain/situations.ts';
import { characterCreate } from '../../../../../shared/schemas/character.ts';
import { skillAction } from '../../../../../shared/schemas/skillProcedures.ts';
import { getLocalDb, resetLocalDb } from '../../../../db/dexie.ts';
import { ToastProvider } from '../../../../lib/toast.tsx';
import { tokenStore } from '../../../../lib/tokenStore.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
} from '../../../../sync/orchestrator.ts';
import { useCharacterDetail } from '../../useCharacterDetail.ts';
import { RollSheet } from '../RollSheet.tsx';
import { ProseActionPreview } from '../SkillActionDetails.tsx';
import { SkillsPanel } from '../SkillsPanel.tsx';
import { AttacksCard } from '../combat/AttacksCard.tsx';
import { CombatStatusProvider, useCombatStatus } from '../combat/CombatStatusProvider.tsx';
import { DefensesCard } from '../combat/DefensesCard.tsx';
import { DrSummaryCard } from '../combat/DrSummaryCard.tsx';
import { SituationTag } from './SituationTag.tsx';
import { SituationsOn } from './SituationsOn.tsx';

const id = '00000000-0000-4000-8000-000000000001';
const at = new Date().toISOString();
const given = (label: string, value: object) =>
  effect({ ...value, conditionGroup: label.replaceAll(' ', '_'), conditionLabel: label });
const axe = {
  id: 'axe',
  characterId: 'c',
  name: 'Axe',
  quantity: 1,
  weightLbs: 4,
  cost: 50,
  notes: null,
  parentId: null,
  externalLocation: null,
  worn: true,
  equipped: true,
  isContainer: false,
  hideawayCapacityLbs: 0,
  weightReductionPercent: 0,
  isArmor: false,
  armor: null,
  weaponData: {
    damage: 'sw+2 cut',
    reach: '1',
    parry: '0',
    stRequired: 10,
    skill: 'Axe',
    db: null,
    ranged: null,
    alternateModes: [],
  },
  powerstoneData: null,
  magicItemData: null,
  enchantments: [],
  libraryItemId: null,
  createdAt: at,
  updatedAt: at,
} satisfies CharacterDetailInput['inventory'][number];

function Cards({ character }: { character: SituationSheet }) {
  const { openRoll } = useCombatStatus();
  return (
    <>
      <AttacksCard character={character} openRoll={openRoll} />
      <DefensesCard character={character} openRoll={openRoll} />
    </>
  );
}
/** The cards of the Combat tab with the roll they open. */
function Combat({ character }: { character: SituationSheet }) {
  return (
    <ToastProvider>
      <CombatStatusProvider character={character} canWrite userId={undefined}>
        <Cards character={character} />
      </CombatStatusProvider>
    </ToastProvider>
  );
}
const dialog = () => within(screen.getByRole('dialog', { name: /^Roll / }));
const press = (name: RegExp | string) => fireEvent.click(dialog().getByRole('button', { name }));
const close = () =>
  fireEvent.click(dialog().getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetSyncOrchestratorForTests();
  tokenStore.clear();
  await resetLocalDb();
});

describe('in a roll', () => {
  const orin = () =>
    sheet({
      traits: [
        [
          given('facing the undead', {
            target: 'weapon_attack',
            value: 1,
            weaponSelector: { kind: 'weapon_skill', skillName: 'Axe' },
          }),
        ],
        [given('enraged', { target: 'st', value: 2 })],
      ],
      skills: [
        skill('Axe', {
          points: 4,
          procedures: rules('mounted: −2 to the roll', 'swung two-handed: +2 to damage'),
        }),
      ],
      more: { inventory: [axe] },
    });
  it('offers an attack what its skill and its weapon ask, and adds up under it', () => {
    render(<Combat character={orin()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Axe 11/ }));
    expect(dialog().getByRole('button', { name: 'Roll vs 11' })).toBeEnabled();
    press('facing the undead +1');
    press('mounted −2');
    expect(dialog().getByText(/^Base 11/)).toHaveTextContent(
      'Base 11 · mounted −2 · facing the undead +1 · Torso +0 · Other +0',
    );
    expect(dialog().getByRole('button', { name: 'Roll vs 10' })).toBeEnabled();
    expect(dialog().getByRole('button', { name: 'mounted −2', pressed: true })).toBeVisible();
    // Only the damage roll asks what changes damage.
    expect(dialog().queryByRole('button', { name: /two-handed/ })).toBeNull();
    // Nothing was left on.
    close();
    fireEvent.click(screen.getByRole('button', { name: /^Axe 11/ }));
    expect(dialog().getByRole('button', { name: 'Roll vs 11' })).toBeEnabled();
  });
  it('carries what an attack was rolled with to its damage', () => {
    render(<Combat character={orin()} />);
    fireEvent.click(screen.getByRole('button', { name: '1d+2 cut' }));
    expect(dialog().getByRole('button', { name: 'enraged +2', pressed: false })).toBeVisible();
    close();
    const strong = sheet({
      traits: [
        [
          given('enraged', { target: 'dx', value: 1 }),
          given('enraged', { target: 'damage_swing', value: 3 }),
        ],
      ],
      skills: [skill('Axe', { points: 4 })],
      more: { inventory: [axe] },
    });
    cleanup();
    render(<Combat character={strong} />);
    fireEvent.click(screen.getByRole('button', { name: /^Axe 11/ }));
    press('enraged +1');
    press('Roll vs 12');
    close();
    fireEvent.click(screen.getByRole('button', { name: '1d+2 cut' }));
    expect(dialog().getByRole('button', { name: 'enraged +3', pressed: true })).toBeVisible();
    expect(dialog().getByRole('button', { name: 'Roll 1d+5' })).toBeEnabled();
    // The sheet itself still reads as it did.
    expect(screen.getByRole('button', { name: '1d+2 cut' })).toBeVisible();
  });
  it('counts for the damage what was left on, or ended, after the attack', () => {
    const haft = (on: string[]) =>
      sheet({
        traits: [
          [
            given('enraged', { target: 'damage_swing', value: 3 }),
            given('swung in both hands', { target: 'damage_swing', value: 2 }),
          ],
          [given('hasty', { target: 'dx', value: 1 })],
        ],
        skills: [skill('Axe', { points: 4 })],
        more: { inventory: [axe] },
        on,
      });
    const view = render(<Combat character={haft(['enraged'])} />);
    fireEvent.click(screen.getByRole('button', { name: /^Axe 11/ }));
    press('hasty +1');
    press('Roll vs 12');
    close();
    view.rerender(<Combat character={haft(['enraged', 'swung_in_both_hands'])} />);
    fireEvent.click(screen.getByRole('button', { name: '1d+7 cut' }));
    expect(dialog().getByRole('button', { name: 'swung in both hands +2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(dialog().getByRole('button', { name: 'Roll 1d+7' })).toBeEnabled();
    close();
    view.rerender(<Combat character={haft(['swung_in_both_hands'])} />);
    fireEvent.click(screen.getByRole('button', { name: '1d+4 cut' }));
    expect(dialog().getByRole('button', { name: 'enraged +3', pressed: false })).toBeVisible();
    expect(dialog().getByRole('button', { name: 'Roll 1d+4' })).toBeEnabled();
  });
  it('keeps a typed amount outside its range, names the range and holds the roll', () => {
    const character = sheet({
      skills: [skill('Surgery', { procedures: rules('hurried: −50 to 0 to the roll') })],
    });
    render(
      <RollSheet
        character={character}
        request={{
          label: 'Surgery',
          baseTarget: 10,
          from: ({ skills: [surgery] }) => ({
            target: surgery?.effectiveLevel ?? null,
            skill: surgery,
          }),
        }}
        onClose={() => {}}
      />,
    );
    press(/^hurried/);
    const field = dialog().getByRole('textbox', { name: 'hurried amount' });
    fireEvent.change(field, { target: { value: '25' } });
    fireEvent.blur(field);
    expect(field).toHaveValue('25');
    expect(dialog().getByRole('alert')).toHaveTextContent('−50 to +0');
    expect(dialog().getByRole('button', { name: 'Fix the amount' })).toBeDisabled();
    fireEvent.change(field, { target: { value: '-3' } });
    expect(dialog().queryByRole('alert')).toBeNull();
    expect(dialog().getByRole('button', { name: /^Roll vs/ })).toBeEnabled();
    fireEvent.change(field, { target: { value: '25' } });
    press(/^hurried/);
    expect(dialog().getByRole('button', { name: /^Roll vs/ })).toBeEnabled();
  });
  it('names every chip behind a change of the time', () => {
    const character = sheet({
      skills: [
        skill('Surgery', {
          procedures: rules('hurried: −1 to −5 to the time', 'by candlelight: +10 to the time'),
        }),
      ],
    });
    render(
      <RollSheet
        character={character}
        request={{
          label: 'Surgery',
          baseTarget: 10,
          action: skillAction.parse({
            id: 'a',
            label: 'Set a bone',
            time: { amount: { kind: 'constant', value: 10 }, unit: 'minutes' },
          }),
          from: ({ skills: [surgery] }) => ({
            target: surgery?.effectiveLevel ?? null,
            skill: surgery,
          }),
        }}
        onClose={() => {}}
      />,
    );
    press(/^hurried/);
    expect(dialog().getByText(/^Time: 10 minutes/)).toHaveTextContent(
      'Time: 10 minutes · hurried −1',
    );
    press('by candlelight time +10');
    expect(dialog().getByText(/^Time: 10 minutes/)).toHaveTextContent(
      'Time: 10 minutes · hurried, by candlelight +9',
    );
  });
  it('clears one answer of an action nothing is rolled for, and keeps the other', () => {
    const asked = (label: string) => ({
      kind: 'input',
      input: { key: label, label, domain: 'task' },
    });
    render(
      <ProseActionPreview
        context={{}}
        action={skillAction.parse({
          id: 'a',
          label: 'Set a bone',
          time: { amount: asked('patients'), unit: 'minutes' },
          costs: [{ resource: 'quantity', label: 'bandages', amount: asked('wounds') }],
        })}
      />,
    );
    fireEvent.click(screen.getByText('Procedure details'));
    fireEvent.click(screen.getByRole('button', { name: 'patients' }));
    fireEvent.click(screen.getByRole('button', { name: 'wounds' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'wounds' }), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'patients', pressed: true }));
    expect(screen.getByText(/^Time:/)).toHaveTextContent('Time: patients minutes');
    expect(screen.getByText(/^Cost:/)).toHaveTextContent('Cost: 4 quantity bandages');
  });
  it('offers a defense what moves it, and not what its skill asks of a skill roll', () => {
    const character = sheet({
      traits: [[given('braced', { target: 'dodge', value: 1 })]],
      skills: [
        skill('Axe', {
          points: 4,
          procedures: rules('mounted: −2 to the roll', 'tired: −2 to the skill level'),
        }),
      ],
      more: { inventory: [axe] },
    });
    render(<Combat character={character} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 8' }));
    press('braced +1');
    expect(dialog().getByRole('button', { name: 'Roll vs 9' })).toBeEnabled();
    close();
    fireEvent.click(screen.getByRole('button', { name: 'Parry (Axe) 8' }));
    expect(dialog().queryByRole('button', { name: /mounted/ })).toBeNull();
    press('tired −1');
    expect(dialog().getByRole('button', { name: 'Roll vs 7' })).toBeEnabled();
  });
  it('steps an amount, types a number, and drops a result rolled with other numbers', () => {
    const character = sheet({
      skills: [
        skill('Surgery', {
          procedures: rules(
            'always: +1 to the roll for each point of helpers',
            'hurried: −1 to −5 to the roll',
            'by candlelight: +10 to the time',
          ),
        }),
      ],
    });
    const surgery = (detail: SituationSheet) => detail.skills[0];
    render(
      <RollSheet
        character={character}
        request={{
          label: 'Surgery',
          baseTarget: 10,
          action: skillAction.parse({
            id: 'a',
            label: 'Set a bone',
            time: { amount: { kind: 'constant', value: 10 }, unit: 'minutes' },
          }),
          from: (detail) => ({
            target: surgery(detail)?.effectiveLevel ?? null,
            skill: surgery(detail),
          }),
        }}
        onClose={() => {}}
      />,
    );
    press('helpers +1');
    press('Increase helpers');
    expect(dialog().getByLabelText('Effective target 12')).toBeVisible();
    fireEvent.change(dialog().getByRole('textbox', { name: 'helpers' }), {
      target: { value: '4' },
    });
    expect(dialog().getByLabelText('Effective target 14')).toBeVisible();
    // Blank is not the last number typed: nothing is rolled until it says one.
    fireEvent.change(dialog().getByRole('textbox', { name: 'helpers' }), { target: { value: '' } });
    expect(dialog().getByRole('alert')).toHaveTextContent('Enter a whole number');
    expect(dialog().getByRole('button', { name: 'Fix the amount' })).toBeDisabled();
    fireEvent.change(dialog().getByRole('textbox', { name: 'helpers' }), {
      target: { value: '4' },
    });
    press('Roll vs 14');
    expect(dialog().getByText('vs 14')).toBeVisible();
    press('hurried −1 to −5');
    expect(dialog().queryByText('vs 14')).toBeNull();
    press('Decrease hurried amount');
    expect(dialog().getByLabelText('Effective target 12')).toBeVisible();
    // The time is named, never worked out.
    press('by candlelight time +10');
    expect(dialog().getByText(/^Time: 10 minutes/)).toHaveTextContent(
      'Time: 10 minutes · by candlelight +10',
    );
    expect(dialog().getByLabelText('Effective target 12')).toBeVisible();
  });
  it('opens a skill without a level and waits for a situation', () => {
    const character = sheet({
      skills: [
        skill('Physician', {
          points: 0,
          defaults: [
            {
              kind: 'attribute',
              attribute: 'IQ',
              modifier: 1,
              conditions: [{ kind: 'task', task: 'dressing wounds' }],
            },
          ],
        }),
        skill('Forgery', { points: 0 }),
      ],
    });
    render(
      <ToastProvider>
        <SkillsPanel character={character} canWrite={false} />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Roll Forgery' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Roll Physician' }));
    expect(dialog().getByRole('button', { name: 'Choose a situation' })).toBeDisabled();
    press('dressing wounds level 11');
    expect(dialog().getByRole('button', { name: 'Roll vs 11' })).toBeEnabled();
  });
});

describe('beside a number', () => {
  it('is amber only while a situation raises the number', () => {
    const dodge = (value: number, on: string[]) =>
      sheet({ traits: [[given('mounted', { target: 'dodge', value })]], on });
    const show = (character: SituationSheet) => (
      <ToastProvider>
        <DefensesCard character={character} canWrite openRoll={() => {}} />
      </ToastProvider>
    );
    const view = render(show(dodge(1, [])));
    expect(screen.getByRole('button', { name: 'Situations for Dodge' })).not.toHaveClass('on');
    expect(screen.getByRole('button', { name: 'Dodge 8' })).not.toHaveClass('text-warning');
    view.rerender(show(dodge(1, ['mounted'])));
    expect(screen.getByRole('button', { name: 'Situations for Dodge, on' })).toHaveClass('raised');
    expect(screen.getByRole('button', { name: 'Dodge 9' })).toHaveClass('text-warning');
    expect(screen.getByText('8 +1')).toBeVisible();
    view.rerender(show(dodge(-1, ['mounted'])));
    expect(screen.getByRole('button', { name: 'Situations for Dodge, on' })).toHaveClass('on');
    expect(screen.getByRole('button', { name: 'Situations for Dodge, on' })).not.toHaveClass(
      'raised',
    );
    expect(screen.getByRole('button', { name: 'Dodge 7' })).not.toHaveClass('text-warning');
  });
  it('signs the body figure and switches beside the selected location', () => {
    const character = sheet({
      traits: [[given('facing the undead', { target: 'dr', value: 2, hitLocation: 'skull' })]],
      on: ['facing_the_undead'],
    });
    render(
      <ToastProvider>
        <DrSummaryCard character={character} canWrite />
      </ToastProvider>,
    );
    expect(screen.queryByRole('button', { name: /^Situations for/ })).toBeNull();
    const skull = screen.getByRole('button', { name: 'Skull, DR 4' });
    expect(skull.querySelector('.situation-sign')).toHaveAttribute('fill', 'currentColor');
    expect(
      screen.getByRole('button', { name: 'Torso, DR 0' }).querySelector('.situation-sign'),
    ).toBeNull();
    fireEvent.click(skull);
    expect(screen.getByLabelText('Selected effective DR')).toHaveClass('text-warning');
    expect(screen.getByText('2 +2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Situations for Skull DR, on' }));
    expect(screen.getByRole('checkbox', { name: /^facing the undead/ })).toBeChecked();
  });
});

describe('left on', () => {
  async function seed() {
    const db = getLocalDb();
    await db.characters.put({
      ...characterCreate.parse({ name: 'Orin' }),
      id,
      ownerId: 'owner',
      campaignId: null,
      height: null,
      weight: null,
      age: null,
      birthdate: null,
      appearance: null,
      dismissedWarnings: [],
      createdAt: at,
      updatedAt: at,
      revision: 1,
    });
    await db.characterTraits.put({
      id: '00000000-0000-4000-8000-000000000005',
      characterId: id,
      name: 'Rider',
      kind: 'advantage',
      points: 1,
      level: null,
      variantName: null,
      notes: null,
      modifiers: [],
      libraryTraitId: null,
      customEffects: [
        given('mounted', { target: 'dodge', value: 1 }),
        given('braced', { target: 'dodge', value: 2 }),
      ],
      createdAt: at,
      updatedAt: at,
      revision: 1,
    } as never);
  }
  function Live() {
    const character = useCharacterDetail(id);
    if (!character) return null;
    return (
      <ToastProvider>
        <SituationsOn character={character} canWrite />
        <output aria-label="Dodge">{character.derived.dodge}</output>
        <SituationTag
          character={character}
          canWrite
          name="Dodge"
          standing={standingOf(character, ({ derived }) => derived.dodge)}
        />
      </ToastProvider>
    );
  }
  const stored = async () => (await getLocalDb().characters.get(id))?.activeConditionGroups;
  function login() {
    tokenStore.write({
      accessToken: `${btoa('{}')}.${btoa(JSON.stringify({ sub: 'owner' }))}.signature`,
      refreshToken: 'refresh',
      accessTokenExpiresIn: 0,
    });
  }
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

  it('saves on this device while offline, as one queued change', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    await seed();
    render(<Live />);
    fireEvent.click(await screen.findByRole('button', { name: 'Situations for Dodge' }));
    // Two quick switches both hold.
    fireEvent.click(screen.getByRole('checkbox', { name: /^mounted/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^braced/ }));
    await waitFor(() => expect(screen.getByLabelText('Dodge')).toHaveTextContent('11'));
    expect((await stored())?.sort()).toEqual(['braced', 'mounted']);
    const queued = await getLocalDb().outbox.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      entityClass: 'character',
      fieldPath: 'activeConditionGroups',
      status: 'pending',
    });
    fireEvent.click(screen.getByRole('button', { name: 'End braced' }));
    await waitFor(() => expect(screen.getByLabelText('Dodge')).toHaveTextContent('9'));
    expect(await stored()).toEqual(['mounted']);
  });
  it('comes back off when refused, with the reason and a flash where it was pressed', async () => {
    await seed();
    login();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes('/sync/operations')
          ? json({
              outcomes: JSON.parse(init.body as string).operations.map(
                (operation: { clientOpId: string }) => ({
                  clientOpId: operation.clientOpId,
                  status: 'rejected',
                  reason: 'Blocked',
                }),
              ),
            })
          : json({ changes: [], nextRevision: 0, hasMore: false }),
      ),
    );
    render(<Live />);
    const tag = await screen.findByRole('button', { name: 'Situations for Dodge' });
    fireEvent.click(tag);
    fireEvent.click(screen.getByRole('checkbox', { name: /^mounted/ }));
    await waitFor(() => expect(screen.getByLabelText('Dodge')).toHaveTextContent('9'));
    await act(async () => {
      await getSyncOrchestrator()
        .syncNow()
        .catch(() => {});
    });
    await waitFor(() => expect(screen.getByLabelText('Dodge')).toHaveTextContent('8'));
    expect(await stored()).toEqual([]);
    expect(await getLocalDb().rejectionToasts.toArray()).toEqual([
      expect.objectContaining({ fieldPath: 'activeConditionGroups', reason: 'Blocked' }),
    ]);
    expect(screen.getByRole('button', { name: 'Situations for Dodge' })).toHaveAttribute(
      'data-flashing',
      'true',
    );
  });
  it('reuses calculations through a hit and new maneuver but still uses the live defense rules', async () => {
    await seed();
    const { result } = renderHook(() => useCharacterDetail(id));
    await waitFor(() => expect(result.current).toBeTruthy());
    const before = result.current?.rebuild;
    const db = getLocalDb();
    const hit = {
      id: '00000000-0000-4000-8000-000000000006',
      characterId: id,
      currentHp: 1,
      currentFp: 10,
      conditions: [],
      maneuver: null,
      posture: 'standing',
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
    await act(async () => void (await db.characterCombat.put(hit as never)));
    await waitFor(() => expect(result.current?.combat?.currentHp).toBe(1));
    expect(result.current?.rebuild).toBe(before);
    const untracked = result.current;
    if (!untracked) throw new Error('Expected the current sheet');
    const situation = situationState();
    expect(characterCombatAdjustments(sheetFor(untracked, situation)).defense('dodge', 8)).toBe(4);

    await act(
      async () =>
        void (await db.characterCombat.update(id, {
          maneuver: 'All-Out Attack',
          maneuverSelection: {
            kind: 'catalog',
            key: 'all_out_attack',
            label: 'All-Out Attack',
            declarationId: '00000000-0000-4000-8000-000000000007',
            mechanics: { defense: { unavailable: ['dodge', 'parry', 'block'] } },
          },
        })),
    );
    await waitFor(() => expect(result.current?.combat?.maneuver).toBe('All-Out Attack'));
    const declared = result.current;
    if (!declared) throw new Error('Expected the current declaration');
    expect(declared.rebuild).toBe(before);
    expect(
      characterCombatAdjustments(sheetFor(declared, situation)).defense('dodge', 8),
    ).toBeNull();

    await act(
      async () =>
        void (await db.characterTraits.update('00000000-0000-4000-8000-000000000005', {
          customEffects: [given('mounted', { target: 'dodge', value: 3 })],
        })),
    );
    await waitFor(() => expect(result.current?.rebuild).not.toBe(before));
    const character = result.current as SituationSheet;
    expect(
      standingOf(character, ({ derived }) => derived.dodge).changes.map(({ change }) => change),
    ).toEqual([3]);
  });
  it('cannot be changed by someone who can only read the sheet', () => {
    render(
      <ToastProvider>
        <SituationsOn
          character={sheet({
            traits: [[given('mounted', { target: 'dodge', value: 1 })]],
            on: ['mounted'],
          })}
          canWrite={false}
        />
      </ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'End mounted' })).toBeDisabled();
  });
});
