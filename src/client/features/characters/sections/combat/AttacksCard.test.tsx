/**
 * AttacksCard — the vitals/eye hit-location presets are only offered
 * when the weapon's damage can plausibly target them (B399: imp/pi
 * only). A cutting weapon must not offer "Vitals"/"Eye" presets; an
 * impaling or piercing weapon must.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { damageForSt, formatDamageDice } from '../../../../../shared/constants/damage.ts';
import { computeDerived } from '../../../../../shared/domain/characterCalc.ts';
import { resolveManeuverIntent } from '../../../../../shared/domain/maneuvers.ts';
import { applyEffectsToAttrs, resolveEffects } from '../../../../../shared/domain/traitEffects.ts';
import type {
  CharacterDetail,
  ResolvedEffectOut,
} from '../../../../../shared/schemas/character.ts';
import type { RollRequest } from '../rollTypes.ts';
import { AttacksCard } from './AttacksCard.tsx';
import { DualWeaponProvider } from './DualWeaponContext.tsx';
import { clearAllAttackTablePreferences } from './attackTablePreferences.ts';

function attackFrom(openRoll: ReturnType<typeof vi.fn>) {
  const call = openRoll.mock.calls[0] as [RollRequest] | undefined;
  return call?.[0]?.attack;
}

interface WeaponOverrides {
  readonly name?: string;
  readonly skill?: string | null;
  readonly stRequired?: number | null;
  readonly weaponSt?: number | null;
  readonly strengthKind?: 'ordinary' | 'bow' | 'crossbow' | 'natural';
  readonly ranged?: Record<string, unknown> | null;
}

function makeCharacter(damage: string, overrides: WeaponOverrides = {}): CharacterDetail {
  return {
    id: 'char-1',
    derived: { effectiveSt: 10, thrust: '1d-2', swing: '1d' },
    skills: [{ id: 's1', name: 'Broadsword', level: 14 }],
    inventory: [
      {
        id: 'w1',
        name: overrides.name ?? 'Broadsword',
        equipped: true,
        weaponData: {
          damage,
          reach: '1',
          parry: '0',
          stRequired: overrides.stRequired ?? null,
          ...(overrides.weaponSt == null ? {} : { weaponSt: overrides.weaponSt }),
          ...(overrides.strengthKind == null ? {} : { strengthKind: overrides.strengthKind }),
          skill: overrides.skill ?? null,
          ranged: overrides.ranged ?? null,
        },
      },
    ],
  } as unknown as CharacterDetail;
}

describe('AttacksCard', () => {
  beforeEach(() => clearAllAttackTablePreferences());

  it('links a weapon to its durable inventory anchor', () => {
    render(<AttacksCard character={makeCharacter('sw+1 cut')} openRoll={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Broadsword' })).toHaveAttribute(
      'href',
      '#inventory-w1',
    );
  });

  it('does not list stashed or zero-quantity weapons even if equipped remains true', () => {
    const character = makeCharacter('sw cut');
    const weapon = character.inventory[0];
    if (!weapon) throw new Error('Missing weapon fixture');
    character.inventory = [
      { ...weapon, id: 'stashed', name: 'Stashed sword', worn: false, quantity: 1, parentId: null },
      { ...weapon, id: 'empty', name: 'Empty sword', worn: true, quantity: 0, parentId: null },
    ] as CharacterDetail['inventory'];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(screen.queryByRole('rowgroup', { name: 'Stashed sword' })).not.toBeInTheDocument();
    expect(screen.queryByRole('rowgroup', { name: 'Empty sword' })).not.toBeInTheDocument();
  });

  it('caps displayed and rolled ordinary melee damage at three times MinST', () => {
    const character = makeCharacter('sw cut', { stRequired: 6 });
    character.derived = { ...character.derived, effectiveSt: 30, thrust: '3d', swing: '5d+2' };
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    const damage = screen.getByRole('button', { name: '3d cut' });
    fireEvent.click(damage);
    expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual({ dice: 3, adds: 0 });
    expect(screen.queryByRole('button', { name: '5d+2 cut' })).not.toBeInTheDocument();
  });

  it.each([
    ['all_out_strong', 10, '1d+2 cut', 1, 2],
    ['committed_strong', 10, '1d+1 cut', 1, 1],
    ['committed_strong', 13, '2d cut', 2, 0],
    ['committed_strong', 17, '3d cut', 3, 0],
    ['committed_strong', 21, '4d+1 cut', 4, 1],
    ['defensive', 10, '1d-2 cut', 1, -2],
  ] as const)(
    'uses the %s damage rule at ST %i from the declared campaign maneuver',
    (rule, st, label, dice, adds) => {
      const character = makeCharacter('sw cut');
      const base = damageForSt(st);
      character.derived = {
        ...character.derived,
        effectiveSt: st,
        thrust: formatDamageDice(base.thrust),
        swing: formatDamageDice(base.swing),
      };
      character.combat = {
        id: 'combat',
        characterId: character.id,
        createdAt: '',
        updatedAt: '',
        currentHp: 10,
        currentFp: 10,
        conditions: [],
        posture: 'standing',
        maneuver: 'Training drill',
        maneuverSelection: {
          kind: 'campaign',
          campaignId: 'campaign',
          definitionId: 'definition',
          declarationId: 'declaration',
          assignment: 1,
          definitionRevision: 1,
          label: 'Training drill',
          mechanics: { attack: { mode: 'melee', swingThrustBonus: rule } },
        },
      };
      const openRoll = vi.fn();
      render(<AttacksCard character={character} openRoll={openRoll} />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual({ dice, adds });
    },
  );

  it.each([
    [7, 20, '4d cut', 4, 0],
    [7, 21, '4d cut', 4, 0],
    [11, 28, '6d+1 cut', 6, 1],
    [11, 33, '6d+1 cut', 6, 1],
  ] as const)(
    'uses the weapon ST %i damage cap for All-Out Strong at ST %i while keeping printed adds',
    (minSt, st, label, dice, adds) => {
      const character = makeCharacter('sw+1 cut', { stRequired: minSt });
      const base = damageForSt(st);
      character.derived = {
        ...character.derived,
        effectiveSt: st,
        thrust: formatDamageDice(base.thrust),
        swing: formatDamageDice(base.swing),
      };
      character.combat = {
        id: 'combat',
        characterId: character.id,
        createdAt: '',
        updatedAt: '',
        currentHp: 10,
        currentFp: 10,
        conditions: [],
        posture: 'standing',
        maneuver: 'All-Out Attack',
        maneuverSelection: resolveManeuverIntent(
          {
            kind: 'catalog',
            key: 'all_out_attack',
            variant: 'melee_strong',
            declarationId: '00000000-0000-4000-8000-000000000023',
            previousId: null,
            assignment: 0,
          },
          { campaignId: null, assignment: 0 },
        ),
      };
      const openRoll = vi.fn<(request: RollRequest) => void>();
      render(<AttacksCard character={character} openRoll={openRoll} />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(openRoll.mock.lastCall?.[0].damage?.dice).toEqual({ dice, adds });
    },
  );

  it('refuses an open bow damage roll when a situational change reduces usable ST', () => {
    const character = makeCharacter('thr imp', {
      name: 'Short Bow',
      skill: 'Bow',
      weaponSt: 10,
      strengthKind: 'bow',
      ranged: { acc: 3 },
    });
    character.skills = [
      { id: 'bow', name: 'Bow', level: 14 },
    ] as unknown as CharacterDetail['skills'];
    const openRoll = vi.fn<(request: RollRequest) => void>();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: '1d-2 imp' }));
    expect(
      openRoll.mock.lastCall?.[0].from?.({
        ...character,
        derived: { ...character.derived, effectiveSt: 9 },
      })?.blocked,
    ).toBe('Bow ST now exceeds usable ST (B275).');
  });

  it('uses purchased bow ST for displayed and rolled damage and weapon-ST range', () => {
    const character = makeCharacter('thr+1 imp', {
      name: 'Short Bow',
      skill: 'Bow',
      stRequired: 8,
      weaponSt: 8,
      strengthKind: 'bow',
      ranged: {
        acc: 3,
        range: {
          kind: 'st_multiplier',
          halfDamageFactor: 15,
          maxFactor: 20,
          strengthSource: 'weapon',
        },
        rof: '1',
        shots: null,
        bulk: null,
        recoil: null,
      },
    });
    character.derived = { ...character.derived, effectiveSt: 15, thrust: '1d+1', swing: '2d+1' };
    character.skills = [
      { id: 'bow', name: 'Bow', level: 14 },
    ] as unknown as CharacterDetail['skills'];
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: '1d-2 imp' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual({ dice: 1, adds: -2 });
    fireEvent.click(
      within(screen.getByRole('rowgroup', { name: 'Short Bow' })).getByRole('button', {
        name: 'Bow 14',
      }),
    );
    expect(openRoll.mock.calls.at(-1)?.[0].attack?.range).toMatchObject({
      halfDamageYards: 120,
      maxYards: 160,
    });
  });

  it('uses legacy crossbow ST for range without applying an attack ST shortfall penalty', () => {
    const character = makeCharacter('thr imp', {
      name: 'Heavy Crossbow',
      skill: 'Crossbow',
      stRequired: 96,
      strengthKind: 'crossbow',
      ranged: {
        acc: 4,
        range: {
          kind: 'st_multiplier',
          halfDamageFactor: 15,
          maxFactor: 20,
          strengthSource: 'weapon',
        },
        rof: '1',
        shots: null,
        bulk: null,
        recoil: null,
      },
    });
    character.derived = { ...character.derived, effectiveSt: 15, thrust: '1d+1', swing: '2d+1' };
    character.skills = [
      { id: 'crossbow', name: 'Crossbow', level: 14 },
    ] as CharacterDetail['skills'];
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    const row = screen.getByRole('rowgroup', { name: 'Heavy Crossbow' });
    expect(row).not.toHaveTextContent(/ST 96 \(−/);
    fireEvent.click(within(row).getByRole('button', { name: 'Crossbow 14' }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(14);
    expect(openRoll.mock.calls.at(-1)?.[0].attack?.range).toMatchObject({
      halfDamageYards: 1440,
      maxYards: 1920,
    });
  });

  function withMultipleWeapons() {
    const character = makeCharacter('sw+1 cut', { name: 'Sword', skill: 'Broadsword' });
    const sword = character.inventory[0];
    if (!sword?.weaponData) throw new Error('Missing weapon fixture');
    character.inventory = [
      sword,
      {
        ...sword,
        id: 'w2',
        name: 'Bow',
        weaponData: { ...sword.weaponData, damage: '1d imp', skill: 'Bow' },
      },
      {
        ...sword,
        id: 'w3',
        name: 'Axe',
        weaponData: { ...sword.weaponData, damage: '2d cr', skill: 'Axe/Mace' },
      },
    ];
    return character;
  }

  function weaponOrder() {
    return screen
      .getAllByRole('rowgroup')
      .filter((row) => row.hasAttribute('aria-label'))
      .map((row) => row.getAttribute('aria-label'));
  }

  it('sorts weapon, governing skill and damage type in either direction without losing custom order', () => {
    render(<AttacksCard character={withMultipleWeapons()} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
    fireEvent.click(screen.getByRole('button', { name: 'Weapon' }));
    expect(weaponOrder()).toEqual(['Axe', 'Bow', 'Sword']);
    fireEvent.click(screen.getByRole('button', { name: 'Weapon' }));
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
    fireEvent.click(screen.getByRole('button', { name: 'Governing skill' }));
    expect(weaponOrder()).toEqual(['Axe', 'Bow', 'Sword']);
    fireEvent.click(screen.getByRole('button', { name: 'Type' }));
    expect(weaponOrder()).toEqual(['Axe', 'Sword', 'Bow']);
    expect(screen.getByRole('columnheader', { name: /Type/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    // Headers are the only sort control; there is no separate order selector.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('3 equipped weapons')).not.toBeInTheDocument();
  });

  it('keeps reorder handles in every sort and turns a sorted view into custom order when moved', () => {
    render(<AttacksCard character={withMultipleWeapons()} openRoll={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Weapon' }));
    expect(weaponOrder()).toEqual(['Axe', 'Bow', 'Sword']);
    for (const name of ['Axe', 'Bow', 'Sword']) {
      expect(
        within(screen.getByRole('rowgroup', { name })).getByRole('button', { name: /Reorder/ }),
      ).toBeVisible();
    }
    fireEvent.keyDown(
      within(screen.getByRole('rowgroup', { name: 'Sword' })).getByRole('button', {
        name: /Reorder/,
      }),
      { key: 'ArrowUp' },
    );
    // The sorted order on screen seeds the new custom order.
    expect(weaponOrder()).toEqual(['Axe', 'Sword', 'Bow']);
    expect(screen.getByRole('columnheader', { name: /Weapon/ })).toHaveAttribute(
      'aria-sort',
      'none',
    );
    expect(screen.getByText('Sword moved to position 2.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Governing skill' }));
    fireEvent.click(screen.getByRole('button', { name: 'Governing skill' }));
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
    fireEvent.keyDown(
      within(screen.getByRole('rowgroup', { name: 'Axe' })).getByRole('button', {
        name: /Reorder/,
      }),
      { key: 'ArrowUp' },
    );
    expect(weaponOrder()).toEqual(['Sword', 'Axe', 'Bow']);
  });

  it('persists keyboard custom ordering across remounts and keeps preferences separate per character', () => {
    const character = withMultipleWeapons();
    const view = render(<AttacksCard character={character} openRoll={vi.fn()} />);
    const bow = screen.getByRole('rowgroup', { name: 'Bow' });
    const handle = within(bow).getByRole('button', { name: /Reorder/ });
    expect(handle.querySelector('.lucide-grip-vertical')).toBeInTheDocument();
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(weaponOrder()).toEqual(['Bow', 'Sword', 'Axe']);
    view.unmount();
    const remount = render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Bow', 'Sword', 'Axe']);
    remount.rerender(
      <AttacksCard character={{ ...character, id: 'another-character' }} openRoll={vi.fn()} />,
    );
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
    remount.rerender(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Bow', 'Sword', 'Axe']);
  });

  it('drags a weapon and all its modes together, then restores that order after a reload', () => {
    const character = withMultipleWeapons();
    const view = render(<AttacksCard character={character} openRoll={vi.fn()} />);
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(
      within(screen.getByRole('rowgroup', { name: 'Axe' })).getByRole('button', {
        name: /Reorder/,
      }),
      { dataTransfer },
    );
    fireEvent.dragEnter(screen.getByRole('rowgroup', { name: 'Sword' }), { dataTransfer });
    fireEvent.dragOver(screen.getByRole('rowgroup', { name: 'Sword' }), { dataTransfer });
    fireEvent.drop(screen.getByRole('rowgroup', { name: 'Sword' }), { dataTransfer });
    expect(weaponOrder()).toEqual(['Axe', 'Sword', 'Bow']);
    view.unmount();
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Axe', 'Sword', 'Bow']);
  });

  it('appends newly equipped weapons and tolerates removed IDs or invalid saved preferences', () => {
    localStorage.setItem(
      'gurps:attackTable:char-1',
      JSON.stringify({ order: ['gone', 'w2', 'w2', 5], sort: 'custom' }),
    );
    const character = withMultipleWeapons();
    const view = render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Bow', 'Sword', 'Axe']);
    view.unmount();
    localStorage.setItem('gurps:attackTable:char-1', 'invalid JSON');
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
  });

  it('clears local attack preferences at logout without deleting unrelated storage', () => {
    localStorage.setItem('gurps:attackTable:char-1', '{}');
    localStorage.setItem('gurps:attackTable:char-2', '{}');
    localStorage.setItem('test-unrelated-setting', 'keep');
    clearAllAttackTablePreferences();
    expect(localStorage.getItem('gurps:attackTable:char-1')).toBeNull();
    expect(localStorage.getItem('gurps:attackTable:char-2')).toBeNull();
    expect(localStorage.getItem('test-unrelated-setting')).toBe('keep');
    localStorage.removeItem('test-unrelated-setting');
  });
  it('applies scoped attack, damage, and Accuracy bonuses with source breakdowns', () => {
    const character = makeCharacter('thr imp', { ranged: { acc: 2 } });
    character.effects = [
      {
        sourceKind: 'trait',
        sourceName: 'Weapon Bond',
        sourceId: '11111111-1111-4111-8111-111111111111',
        target: 'weapon_attack',
        value: 1,
        active: true,
        weaponSelector: { kind: 'weapon_name', weaponName: 'Broadsword' },
        matchedInventoryItemIds: ['w1'],
        weaponMatchStatus: 'one',
      },
      {
        sourceKind: 'trait',
        sourceName: 'Puissance',
        sourceId: '22222222-2222-4222-8222-222222222222',
        target: 'weapon_damage',
        value: 2,
        active: true,
        weaponSelector: { kind: 'weapon_name', weaponName: 'Broadsword' },
        matchedInventoryItemIds: ['w1'],
        weaponMatchStatus: 'one',
      },
      {
        sourceKind: 'trait',
        sourceName: 'Accuracy',
        sourceId: '33333333-3333-4333-8333-333333333333',
        target: 'weapon_accuracy',
        value: 1,
        active: true,
        weaponSelector: { kind: 'weapon_name', weaponName: 'Broadsword' },
        matchedInventoryItemIds: ['w1'],
        weaponMatchStatus: 'one',
      },
    ];
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: '1d imp' }));
    expect(openRoll.mock.calls[0]?.[0].damage.dice).toEqual({ dice: 1, adds: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword 15' }));
    expect(openRoll.mock.calls[1]?.[0].baseTarget).toBe(15);
    expect(openRoll.mock.calls[1]?.[0].attack.accuracy).toBe(3);
    expect(screen.queryByText('Weapon Bond')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Modifiers: Broadsword' });
    fireEvent.click(trigger);
    const tooltip = screen.getByRole('tooltip');
    const attack = within(tooltip).getByRole('region', { name: 'Attack' });
    expect(attack).toHaveTextContent('Skill after ST: 14');
    expect(within(attack).getByText('Weapon Bond')).toBeInTheDocument();
    expect(attack).toHaveTextContent('Final: 15');
    const accuracy = within(tooltip).getByRole('region', { name: 'Accuracy' });
    expect(accuracy).toHaveTextContent('Accuracy: 2');
    expect(accuracy).toHaveTextContent('+1 Accuracy');
    expect(accuracy).toHaveTextContent('Final: 3');
    const damage = within(tooltip).getByRole('region', { name: 'Damage' });
    expect(within(damage).getByText('Puissance')).toBeInTheDocument();
    expect(damage).toHaveTextContent('Final: 1d');
    // Escape dismisses the breakdown.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows one row per attack mode with its skill, level, damage, type and reach', () => {
    const character = makeCharacter('sw+1 cut', { name: 'Rapier', skill: 'Broadsword' });
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing weapon fixture');
    weapon.weaponData.reach = '1,2';
    weapon.weaponData.alternateModes = [{ name: 'Thrust', damage: 'thr+2 imp' }];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    const rows = within(screen.getByRole('rowgroup', { name: 'Rapier' })).getAllByRole('row');
    expect(rows).toHaveLength(2);
    const [primary, thrust] = rows as [HTMLElement, HTMLElement];
    expect(within(primary).getByRole('link', { name: 'Rapier' })).toBeInTheDocument();
    expect(within(primary).getByRole('button', { name: 'Broadsword 14' })).toHaveTextContent(
      /Broadsword\s*14/,
    );
    expect(within(primary).getByRole('button', { name: '1d+1 cut' })).toHaveTextContent('1d+1');
    expect(within(primary).getByRole('cell', { name: 'cut' })).toBeInTheDocument();
    expect(within(primary).getByRole('cell', { name: /^(Reach )?1,2$/ })).toBeInTheDocument();
    const thrustSkill = within(thrust).getByRole('button', { name: 'Broadsword · Thrust 14' });
    expect(within(thrustSkill).getByText('Thrust')).toBeVisible();
    expect(within(thrustSkill).getByText('14')).toBeVisible();
    expect(within(thrust).getByRole('button', { name: '1d imp' })).toBeInTheDocument();
    expect(within(thrust).getByRole('cell', { name: 'imp' })).toBeInTheDocument();
    expect(within(thrust).getByRole('cell', { name: /^(Reach )?1,2$/ })).toBeInTheDocument();
    // No effects and no ST shortfall: no modifier control.
    expect(screen.queryByRole('button', { name: /^Modifiers/ })).not.toBeInTheDocument();
  });

  it('shows ranged stats in the same row and a modifier control only on affected modes', () => {
    const character = makeCharacter('1d+1 imp', { name: 'Pistol' });
    character.skills = [
      { id: 's1', name: 'Pistol', level: 15 },
    ] as unknown as CharacterDetail['skills'];
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing weapon fixture');
    weapon.weaponData.modes = [
      {
        key: 'shot',
        name: 'Shot',
        damage: '1d+1 imp',
        stRequired: 12,
        ranged: {
          acc: 3,
          range: { kind: 'fixed', halfDamageYards: 55, maxYards: 540 },
          rof: '1',
          shots: '1(3)',
          bulk: null,
          recoil: 3,
        },
      },
      { key: 'grip', name: 'Pistol grip', damage: 'thr cr', reach: 'C', ranged: null },
    ] as never;
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    const [shot, grip] = within(screen.getByRole('rowgroup', { name: 'Pistol' })).getAllByRole(
      'row',
    ) as [HTMLElement, HTMLElement];
    expect(within(shot).getByRole('button', { name: 'Pistol · Shot 13' })).toBeInTheDocument();
    expect(within(shot).getByText('ST 12 (−2)')).toBeVisible();
    expect(
      within(shot).getByRole('cell', { name: 'Acc 3 · 55/540 · RoF 1 · Shots 1(3) · Rcl 3' }),
    ).toBeInTheDocument();
    expect(within(grip).getByRole('button', { name: 'Pistol · Pistol grip 15' })).toBeVisible();
    expect(within(grip).getByRole('cell', { name: /^(Reach )?C$/ })).toBeInTheDocument();
    expect(within(grip).queryByRole('button', { name: /^Modifiers/ })).not.toBeInTheDocument();
    fireEvent.click(within(shot).getByRole('button', { name: 'Modifiers: Pistol, Shot' }));
    const attack = within(screen.getByRole('tooltip')).getByRole('region', { name: 'Attack' });
    expect(attack).toHaveTextContent('15 − 2 ST (B270)');
    expect(attack).toHaveTextContent('Final: 13');
  });

  it('disables the attack roll and explains when a bow is stronger than usable ST', () => {
    const character = makeCharacter('thr imp', {
      name: 'Longbow',
      skill: 'Bow',
      stRequired: 14,
      weaponSt: 14,
      strengthKind: 'bow',
    });
    character.skills = [{ id: 'bow', name: 'Bow', level: 13 }] as CharacterDetail['skills'];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    const group = screen.getByRole('rowgroup', { name: 'Longbow' });
    expect(within(group).getByText('Bow ST exceeds usable ST (B275)')).toBeVisible();
    expect(within(group).getByRole('button', { name: /^Bow/ })).toBeDisabled();
  });

  function scopedEffect(
    target: 'weapon_attack' | 'weapon_damage' | 'weapon_accuracy',
    value: number,
    modeName: string,
  ): ResolvedEffectOut {
    return {
      sourceKind: 'trait',
      sourceId: '11111111-1111-4111-8111-111111111111',
      sourceName: `${modeName} ${target}`,
      target,
      value,
      active: true,
      weaponSelector: { kind: 'weapon_name', weaponName: 'Broadsword', modeName },
      matchedInventoryItemIds: ['w1'],
      weaponMatchStatus: 'one',
    };
  }

  it('keeps alternate-mode attack, damage and Aim bonuses scoped while carrying effective armor divisors', () => {
    const character = makeCharacter('sw+1 cut', { ranged: { acc: 2 } });
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing weapon fixture');
    weapon.weaponData.alternateModes = [{ name: 'Thrust', damage: 'thr(2) imp' }];
    weapon.effectiveArmorDivisor = 5;
    character.effects = [
      scopedEffect('weapon_attack', 1, 'primary'),
      scopedEffect('weapon_attack', 3, 'Thrust'),
      scopedEffect('weapon_accuracy', 2, 'Thrust'),
      scopedEffect('weapon_damage', 4, 'Thrust'),
    ];
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword 15' }));
    expect(openRoll.mock.calls.at(-1)?.[0]).toMatchObject({
      baseTarget: 15,
      attack: expect.objectContaining({ accuracy: 2 }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword · Thrust 17' }));
    expect(openRoll.mock.calls.at(-1)?.[0]).toMatchObject({
      baseTarget: 17,
      attack: expect.objectContaining({ accuracy: 4 }),
    });
    fireEvent.click(screen.getByRole('button', { name: '1d+1 cut (5)' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage).toEqual({
      dice: { dice: 1, adds: 1 },
      damageType: 'cut',
      armorDivisor: '5',
    });
    fireEvent.click(screen.getByRole('button', { name: '1d+2 imp (5)' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage).toEqual({
      dice: { dice: 1, adds: 2 },
      damageType: 'imp',
      armorDivisor: '5',
    });
    expect(screen.queryByText('Thrust weapon_damage')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Modifiers: Broadsword, Thrust' }));
    expect(
      within(screen.getByRole('tooltip')).getByText('Thrust weapon_damage'),
    ).toBeInTheDocument();
  });

  it('offers an unmodified alternate roll when only the primary mode gets an attack bonus', () => {
    const character = makeCharacter('sw+1 cut');
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing weapon fixture');
    weapon.weaponData.alternateModes = [{ name: 'Thrust', damage: 'thr imp' }];
    character.effects = [scopedEffect('weapon_attack', 2, 'primary')];
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword · Thrust 14' }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(14);
  });

  it('retains weapon selector diagnostics alongside the sortable table', () => {
    const character = withMultipleWeapons();
    character.effects = [
      {
        ...scopedEffect('weapon_attack', 1, 'primary'),
        weaponMatchStatus: 'zero',
        matchedInventoryItemIds: [],
      },
      {
        ...scopedEffect('weapon_damage', 1, 'primary'),
        weaponMatchStatus: 'multiple',
        matchedInventoryItemIds: ['w1', 'w2'],
      },
    ];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(screen.getByText('Weapon effect matches (2)')).toBeInTheDocument();
    expect(screen.getByText(/selector matches no equipped weapons/)).toBeInTheDocument();
    expect(
      screen.getByText(/selector matches 2 equipped weapons \(Sword, Bow\)/),
    ).toBeInTheDocument();
    expect(weaponOrder()).toEqual(['Sword', 'Bow', 'Axe']);
  });

  it('withholds ST-based damage while effects are unknown, keeping fixed dice usable', () => {
    const character = {
      ...makeCharacter('thr+1 imp / sw+1 cut / 2d pi'),
      libraryEffectsKnown: false,
      unavailableMechanics: [
        { id: 'trait-1', kind: 'trait' as const, name: 'Unusual Strength' },
        { id: 'skill-1', kind: 'skill' as const, name: 'Bow (Longbow)' },
      ],
    };
    const openRoll = vi.fn();
    const view = render(<AttacksCard character={character} openRoll={openRoll} />);
    expect(screen.getByText(/ST-based damage is unavailable/)).toHaveTextContent(
      'trait “Unusual Strength”, skill “Bow (Longbow)”',
    );
    expect(screen.queryByRole('button', { name: '1d-1 imp' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '1d+1 cut' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2d pi' }));
    expect(openRoll.mock.calls[0]?.[0].damage.dice).toEqual({ dice: 2, adds: 0 });
    view.rerender(
      <AttacksCard character={{ ...character, libraryEffectsKnown: true }} openRoll={openRoll} />,
    );
    expect(screen.getByRole('button', { name: '1d-1 imp' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '1d+1 cut' })).toBeEnabled();
  });

  it('retains high-ST damage and fixed weapon modes independently', () => {
    const character = makeCharacter('2d+1 pi / sw+1 cut');
    character.derived = {
      ...character.derived,
      effectiveSt: 1000,
      thrust: '101d',
      swing: '103d+2',
    };
    const openRoll = vi.fn();
    const view = render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: '2d+1 pi' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual({ dice: 2, adds: 1 });
    fireEvent.click(screen.getByRole('button', { name: '103d+3 cut' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual({ dice: 103, adds: 3 });
    // An unavailable unrelated derived mode cannot block valid fixed/swing modes.
    view.rerender(
      <AttacksCard
        character={{ ...character, derived: { ...character.derived, thrust: 'unknown' } }}
        openRoll={openRoll}
      />,
    );
    expect(screen.getByRole('button', { name: '2d+1 pi' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '103d+3 cut' })).toBeEnabled();
  });

  it('uses each mode’s governing skill for its stable-key attack effect', () => {
    const character = makeCharacter('thr imp');
    character.skills = [
      { id: 's1', name: 'Broadsword', level: 14 },
      { id: 's2', name: 'Axe/Mace', level: 11 },
    ] as unknown as CharacterDetail['skills'];
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing weapon fixture');
    weapon.weaponData.modes = [
      { key: 'thrust', name: 'Thrust', skill: 'Broadsword', damage: 'thr imp' },
      { key: 'swing', name: 'Swing', skill: 'Axe/Mace', damage: 'sw cut' },
    ];
    character.effects = [
      {
        sourceId: '0193b3c0-f1f0-7000-8000-00000000f101',
        sourceName: 'Thrust training',
        target: 'weapon_attack',
        value: 1,
        active: true,
        weaponSelector: { kind: 'weapon_skill', skillName: 'Broadsword', modeKey: 'thrust' },
        matchedInventoryItemIds: ['w1'],
      },
      {
        sourceId: '0193b3c0-f1f0-7000-8000-00000000f102',
        sourceName: 'Swing training',
        target: 'weapon_attack',
        value: 2,
        active: true,
        weaponSelector: { kind: 'weapon_skill', skillName: 'Axe/Mace', modeKey: 'swing' },
        matchedInventoryItemIds: ['w1'],
      },
    ] as never;

    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /Broadsword · Thrust 15/ }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(15);
    fireEvent.click(screen.getByRole('button', { name: /Axe\/Mace · Swing 13/ }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(13);
  });

  it.each([
    ['thr+1 imp', '1d+3 imp', { dice: 1, adds: 3 }],
    ['sw-1 cut', '2d+2 cut', { dice: 2, adds: 2 }],
    ['2d+1 pi', '2d+1 pi', { dice: 2, adds: 1 }],
  ] as const)(
    'dispatches the shared adjusted dice for %s with weapon adds applied once',
    (damage, label, dice) => {
      const character = makeCharacter(damage);
      const effects = resolveEffects(
        [
          {
            id: 'power',
            name: 'Power',
            level: 1,
            libraryEffects: [
              { target: 'damage_thrust', value: 1, scaling: 'flat' },
              { target: 'damage_swing', value: 2, scaling: 'flat' },
            ],
          },
        ],
        [],
        new Set(),
      );
      character.derived = computeDerived(
        applyEffectsToAttrs(
          {
            st: 10,
            dx: 10,
            iq: 10,
            ht: 10,
            hpMod: 0,
            fpMod: 0,
            perMod: 0,
            willMod: 0,
            speedQuarterMod: 0,
            moveMod: 0,
            dodgeMod: 0,
            parryMod: 0,
            blockMod: 0,
            drMod: 0,
            frightCheckMod: 0,
            tempEffects: [{ id: 'might', name: 'Might', mods: { st: 5 } }],
          },
          effects,
        ),
      );
      expect(character.derived.thrust).toBe('1d+2');
      expect(character.derived.swing).toBe('2d+3');
      const openRoll = vi.fn();
      render(<AttacksCard character={character} openRoll={openRoll} />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(openRoll).toHaveBeenCalledTimes(1);
      expect(openRoll.mock.calls[0]?.[0].damage.dice).toEqual(dice);
    },
  );

  it('excludes Vitals/Eye presets for a cutting-only weapon (B399)', () => {
    const openRoll = vi.fn();
    render(<AttacksCard character={makeCharacter('sw+1 cut')} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    expect(attackFrom(openRoll)?.canTargetVitals).toBe(false);
  });

  it('includes Vitals/Eye presets for an impaling weapon (B399)', () => {
    const openRoll = vi.fn();
    render(<AttacksCard character={makeCharacter('thr imp')} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    expect(attackFrom(openRoll)?.canTargetVitals).toBe(true);
  });

  it('includes Vitals/Eye presets for a piercing weapon (B399)', () => {
    const openRoll = vi.fn();
    render(<AttacksCard character={makeCharacter('1d(2) pi+')} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    expect(attackFrom(openRoll)?.canTargetVitals).toBe(true);
  });

  it('keeps the full preset list for unparseable homebrew damage text', () => {
    const openRoll = vi.fn();
    render(<AttacksCard character={makeCharacter('special')} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    expect(attackFrom(openRoll)?.canTargetVitals).toBe(true);
  });

  it('an explicit skill binding beats the fuzzy name match', () => {
    const openRoll = vi.fn();
    // 'Excalibur' would never fuzzy-match 'Broadsword'; the explicit
    // binding must resolve it and roll at the bound skill's level.
    const character = makeCharacter('sw+1 cut', { name: 'Excalibur', skill: 'Broadsword' });
    render(<AttacksCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].baseTarget).toBe(14);
  });

  it('an explicitly bound skill missing from the sheet shows a hint, not a roll', () => {
    const openRoll = vi.fn();
    const character = makeCharacter('sw+1 cut', { name: 'Katana', skill: 'Katana' });
    render(<AttacksCard character={character} openRoll={openRoll} />);

    expect(screen.getByText(/Skill 'Katana' not on sheet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Katana\b.*\d/ })).not.toBeInTheDocument();
  });

  it('binds to the correct specialization when two skill rows share a name', () => {
    const openRoll = vi.fn();
    // Two "Guns" rows distinguished only by specialization; the rifle must
    // bind to its own (lower-level) row, not the higher-level pistol row.
    const character = {
      id: 'char-1',
      derived: { effectiveSt: 10, thrust: '1d-2', swing: '1d' },
      skills: [
        { id: 's1', name: 'Guns', specialization: 'Pistol', level: 15 },
        { id: 's2', name: 'Guns', specialization: 'Rifle', level: 12 },
      ],
      inventory: [
        {
          id: 'w1',
          name: 'Hunting Rifle',
          equipped: true,
          weaponData: {
            damage: '6d pi',
            reach: null,
            parry: null,
            stRequired: null,
            skill: 'Guns (Rifle)',
            ranged: null,
          },
        },
      ],
    } as unknown as CharacterDetail;
    render(<AttacksCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Guns\/Rifle/ }));
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].baseTarget).toBe(12);
  });

  it('subtracts the ST shortfall from the roll target (B270)', () => {
    const openRoll = vi.fn();
    // stRequired 12 vs effective ST 10 => −2; Broadsword 14 rolls at 12.
    const character = makeCharacter('sw+1 cut', { stRequired: 12 });
    render(<AttacksCard character={character} openRoll={openRoll} />);

    expect(screen.getByText('ST 12 (−2)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword 12' }));
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].baseTarget).toBe(12);
  });

  it('a ranged weapon offers Aim and range-penalty presets', () => {
    const openRoll = vi.fn();
    const character = makeCharacter('1d+1 imp', {
      ranged: {
        acc: 3,
        range: { kind: 'fixed', halfDamageYards: 100, maxYards: 150 },
        rof: '1',
        shots: null,
        bulk: null,
        recoil: null,
      },
    });
    render(<AttacksCard character={character} openRoll={openRoll} />);

    // Stat line renders from present fields only.
    expect(screen.getByText('Acc 3 · 100/150 · RoF 1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Broadsword/ }));
    expect(attackFrom(openRoll)).toMatchObject({
      ranged: true,
      accuracy: 3,
      range: { maxYards: 150 },
    });
  });

  it('a damage chip opens a damage roll with resolved dice', () => {
    const openRoll = vi.fn();
    // sw at ST 10 = 1d; sw+1 cut => 1d+1 cut.
    render(<AttacksCard character={makeCharacter('sw+1 cut')} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: '1d+1 cut' }));
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].label).toBe('Broadsword damage');
    expect(call[0].damage).toEqual({
      dice: { dice: 1, adds: 1 },
      damageType: 'cut',
      armorDivisor: null,
    });
  });

  it('uses the enchanted armor divisor in both the damage chip and roll payload', () => {
    const openRoll = vi.fn();
    const character = makeCharacter('1d(2) pi');
    const weapon = character.inventory[0];
    if (!weapon) throw new Error('expected weapon fixture');
    weapon.effectiveArmorDivisor = 5;
    render(<AttacksCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: '1d pi (5)' }));
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].damage?.armorDivisor).toBe('5');
  });

  it('renders each alternate mode as its own damage chip, reach inherited when unset', () => {
    const openRoll = vi.fn();
    // Primary: swing; alternates: thrust (reach set) + thrown (reach unset
    // => inherited from the weapon's "1").
    const character = {
      id: 'char-1',
      derived: { effectiveSt: 10, thrust: '1d-2', swing: '1d' },
      skills: [{ id: 's1', name: 'Broadsword', level: 14 }],
      inventory: [
        {
          id: 'w1',
          name: 'Rapier',
          equipped: true,
          weaponData: {
            damage: 'sw-1 cut',
            reach: '1',
            parry: '0',
            stRequired: null,
            skill: 'Broadsword',
            ranged: null,
            alternateModes: [
              { name: 'Thrust', damage: 'thr imp', reach: '2' },
              { name: 'Thrown', damage: 'thr imp' },
            ],
          },
        },
      ],
    } as unknown as CharacterDetail;
    render(<AttacksCard character={character} openRoll={openRoll} />);

    // Primary chip (swing) plus two mode chips.
    expect(screen.getByRole('button', { name: '1d-1 cut' })).toBeInTheDocument();
    // Mode names render as labels.
    expect(screen.getByText('Thrust')).toBeInTheDocument();
    expect(screen.getByText('Thrown')).toBeInTheDocument();

    // Two impulse damage chips (thrust + thrown) at ST 10 (thr = 1d-2).
    expect(screen.getAllByRole('button', { name: '1d-2 imp' })).toHaveLength(2);

    // Reach / Range cells align each mode's inherited or overridden reach.
    expect(screen.getByRole('cell', { name: /^(Reach )?2$/ })).toBeInTheDocument();
    expect(screen.getAllByRole('cell', { name: /^(Reach )?1$/ })).toHaveLength(2);

    // Rolling the thrust mode labels the roll with "Rapier (Thrust)".
    const thrustChips = screen.getAllByRole('button', { name: '1d-2 imp' });
    fireEvent.click(thrustChips[0] as HTMLElement);
    const call = openRoll.mock.calls[0] as [RollRequest];
    expect(call[0].label).toBe('Rapier (Thrust) damage');
  });

  it('uses each damage mode to determine hit-location eligibility', () => {
    const openRoll = vi.fn();
    const character = {
      id: 'char-1',
      derived: { effectiveSt: 10, thrust: '1d-2', swing: '1d' },
      skills: [{ id: 's1', name: 'Broadsword', level: 14 }],
      inventory: [
        {
          id: 'w1',
          name: 'Broadsword',
          equipped: true,
          weaponData: {
            damage: 'sw+1 cut',
            reach: '1',
            parry: '0',
            stRequired: null,
            skill: 'Broadsword',
            ranged: null,
            alternateModes: [{ name: 'Thrust', damage: 'thr imp' }],
          },
        },
      ],
    } as unknown as CharacterDetail;
    render(<AttacksCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: 'Broadsword 14' }));
    expect(attackFrom(openRoll)?.canTargetVitals).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Broadsword · Thrust 14' }));
    expect(openRoll.mock.calls[1]?.[0].attack.canTargetVitals).toBe(true);
  });
});

it.each([false, true])(
  'displays and rolls Pride’s Remedy with conversion %s without editing inventory',
  (enabled) => {
    const character = makeCharacter('sw+4 cut', { name: 'Pride’s Remedy' });
    character.derived = { ...character.derived, effectiveSt: 15, thrust: '1d+1', swing: '2d+1' };
    character.houseRules = {
      ruleSet: 'j_talisar',
      convertDamageAddsToDice: enabled,
    } as CharacterDetail['houseRules'];
    const original = JSON.stringify(character.inventory);
    const openRoll = vi.fn();
    render(<AttacksCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: enabled ? '3d+1 cut' : '2d+5 cut' }));
    expect(openRoll.mock.calls.at(-1)?.[0].damage.dice).toEqual(
      enabled ? { dice: 3, adds: 1 } : { dice: 2, adds: 5 },
    );
    expect(JSON.stringify(character.inventory)).toBe(original);
  },
);

it('displays and rolls 2d+3 as 3d-1 when conversion is enabled', () => {
  const character = makeCharacter('sw+2 cut', { name: "Milton's Legacy" });
  character.derived = { ...character.derived, effectiveSt: 15, swing: '2d+1' };
  character.houseRules = { ruleSet: 'j_talisar' } as CharacterDetail['houseRules'];
  const openRoll = vi.fn();
  render(<AttacksCard character={character} openRoll={openRoll} />);

  fireEvent.click(screen.getByRole('button', { name: '3d-1 cut' }));
  expect(openRoll.mock.calls.at(-1)?.[0].damage).toMatchObject({
    dice: { dice: 3, adds: -1 },
    unconvertedDice: { dice: 2, adds: 3 },
  });
});

it('converts fixed dice after weapon bonuses and keeps a fire component separate', () => {
  const character = makeCharacter('2d+3(2) cut / 1d+3 burn');
  character.houseRules = { ruleSet: 'j_talisar' } as CharacterDetail['houseRules'];
  character.effects = [
    {
      target: 'weapon_damage',
      value: 1,
      active: true,
      matchedInventoryItemIds: ['w1'],
      sourceName: 'Bonus',
      sourceId: 'bonus',
      sourceKind: 'trait',
    },
  ] as CharacterDetail['effects'];
  const openRoll = vi.fn();
  render(<AttacksCard character={character} openRoll={openRoll} />);
  fireEvent.click(screen.getByRole('button', { name: '3d cut (2)' }));
  expect(openRoll.mock.calls.at(-1)?.[0].damage).toMatchObject({
    dice: { dice: 3, adds: 0 },
    damageType: 'cut',
    armorDivisor: '2',
  });
  fireEvent.click(screen.getByRole('button', { name: '2d burn' }));
  expect(openRoll.mock.calls.at(-1)?.[0].damage).toMatchObject({
    dice: { dice: 2, adds: 0 },
    damageType: 'burn',
    armorDivisor: null,
  });
});

describe('AttacksCard Dual-Weapon Attack', () => {
  beforeEach(() => clearAllAttackTablePreferences());

  function dualCharacter(traits: { name: string }[] = []): CharacterDetail {
    const character = makeCharacter('sw cut');
    const sword = character.inventory[0];
    if (!sword?.weaponData) throw new Error('Missing weapon fixture');
    character.inventory = [
      sword,
      {
        ...sword,
        id: 'w2',
        name: 'Shortsword',
        weaponData: { ...sword.weaponData, skill: 'Shortsword' },
      },
      {
        ...sword,
        id: 'w3',
        name: 'Rapier',
        weaponData: { ...sword.weaponData, skill: 'Rapier' },
      },
    ] as CharacterDetail['inventory'];
    character.skills = [
      { id: 's1', name: 'Broadsword', level: 14 },
      { id: 's2', name: 'Shortsword', level: 12 },
      { id: 's3', name: 'Rapier', level: 13 },
    ] as unknown as CharacterDetail['skills'];
    character.traits = traits as unknown as CharacterDetail['traits'];
    return character;
  }

  function renderDual(character: CharacterDetail, openRoll = vi.fn()) {
    render(
      <DualWeaponProvider characterId={character.id} maneuver="Attack">
        <AttacksCard character={character} openRoll={openRoll} />
      </DualWeaponProvider>,
    );
    return openRoll;
  }

  const rowTarget = (weapon: string, skill: string) =>
    within(screen.getByRole('rowgroup', { name: weapon })).getByRole('button', {
      name: new RegExp(`^${skill}`),
    });

  function pickBoth() {
    fireEvent.click(screen.getByRole('button', { name: 'Dual-Weapon Attack' }));
    expect(screen.getByText('Choose two attacks.')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Broadsword' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Shortsword' }));
  }

  it('lowers each chosen attack by 4 and refuses a third pick', () => {
    renderDual(dualCharacter([{ name: 'Ambidexterity' }]));
    pickBoth();
    expect(rowTarget('Broadsword', 'Broadsword')).toHaveTextContent('10');
    expect(rowTarget('Shortsword', 'Shortsword')).toHaveTextContent('8');
    expect(rowTarget('Rapier', 'Rapier')).toHaveTextContent('13');
    expect(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Rapier' })).toBeDisabled();
  });

  it('frees a dual attack pick when switching equipment puts that weapon away', () => {
    const character = dualCharacter([{ name: 'Ambidexterity' }]);
    const attacks = (current: CharacterDetail) => (
      <DualWeaponProvider characterId={current.id} maneuver="Attack">
        <AttacksCard character={current} openRoll={vi.fn()} />
      </DualWeaponProvider>
    );
    const view = render(attacks(character));
    pickBoth();
    view.rerender(
      attacks({
        ...character,
        inventory: character.inventory.map((item) =>
          item.name === 'Broadsword' ? { ...item, equipped: false } : item,
        ),
      }),
    );
    expect(screen.getByText('Choose one more attack.')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Rapier' }));
    expect(rowTarget('Rapier', 'Rapier')).toHaveTextContent('9');
    expect(rowTarget('Shortsword', 'Shortsword')).toHaveTextContent('8');
  });

  it('asks which attack uses the off hand and applies a further -4 to that row only', () => {
    renderDual(dualCharacter());
    pickBoth();
    expect(screen.getByText('Which attack uses your off hand?')).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'Shortsword' }));
    expect(rowTarget('Broadsword', 'Broadsword')).toHaveTextContent('10');
    expect(rowTarget('Shortsword', 'Shortsword')).toHaveTextContent('4');
  });

  it('refuses an open paired attack if the partner is put away or the chosen pair changes', () => {
    const character = dualCharacter([{ name: 'Ambidexterity' }]);
    const openRoll = renderDual(character);
    pickBoth();
    fireEvent.click(rowTarget('Broadsword', 'Broadsword'));
    const request = openRoll.mock.lastCall?.[0] as RollRequest;
    expect(
      request.from?.({
        ...character,
        inventory: character.inventory.map((item) =>
          item.name === 'Shortsword' ? { ...item, equipped: false } : item,
        ),
      }),
    ).toMatchObject({
      target: null,
      blocked: 'Both attacks must still be ready for Dual-Weapon Attack.',
    });
    expect(request.from?.({ ...character, traits: [] })?.blocked).toBe(
      'Choose which attack uses your off hand.',
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Shortsword' }));
    expect(request.isCurrent?.()).toBe(false);
  });

  it('does not ask for an off hand with Ambidexterity', () => {
    renderDual(dualCharacter([{ name: 'Ambidexterity' }]));
    pickBoth();
    expect(screen.queryByText('Which attack uses your off hand?')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('describes the choice and the foe penalty without touching the attacker', () => {
    renderDual(dualCharacter([{ name: 'Ambidexterity' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Dual-Weapon Attack' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Broadsword' }));
    expect(screen.getByText('Choose one more attack.')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Shortsword' }));
    expect(
      screen.getByText(
        'Broadsword and Shortsword. Against the same foe, both attacks give -1 to defend.',
      ),
    ).toBeVisible();
  });

  it('disables a second line of an already-picked weapon', () => {
    const character = dualCharacter([{ name: 'Ambidexterity' }]);
    const sword = character.inventory[0];
    if (!sword?.weaponData) throw new Error('Missing weapon fixture');
    sword.weaponData.modes = [
      { key: 'thrust', name: 'Thrust', skill: 'Broadsword', damage: 'thr imp' },
      { key: 'swing', name: 'Swing', skill: 'Broadsword', damage: 'sw cut' },
    ] as never;
    renderDual(character);
    fireEvent.click(screen.getByRole('button', { name: 'Dual-Weapon Attack' }));
    const thrust = screen.getByRole('checkbox', {
      name: 'Dual-Weapon Attack with Broadsword · Thrust',
    });
    const swing = screen.getByRole('checkbox', {
      name: 'Dual-Weapon Attack with Broadsword · Swing',
    });
    fireEvent.click(thrust);
    expect(swing).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'Dual-Weapon Attack with Shortsword' }),
    ).toBeEnabled();
    fireEvent.click(thrust);
    expect(swing).toBeEnabled();
  });

  it('asks for a variant rather than giving legacy All-Out Attack an invented bonus', () => {
    const character = dualCharacter([{ name: 'Ambidexterity' }]);
    character.combat = { maneuver: 'all_out_attack' } as unknown as CharacterDetail['combat'];
    renderDual(character);
    expect(
      screen.getAllByText('Choose an All-Out Attack variant to calculate the attack.'),
    ).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Broadsword/ })).not.toBeInTheDocument();
  });

  it('does not waive the Dual-Weapon penalty for a Custom maneuver named All-Out Attack', () => {
    const character = dualCharacter();
    character.combat = {
      maneuver: 'All-Out Attack',
      maneuverSelection: {
        kind: 'custom',
        label: 'All-Out Attack',
        declarationId: '00000000-0000-4000-8000-000000000023',
      },
    } as CharacterDetail['combat'];
    renderDual(character);
    pickBoth();
    fireEvent.click(screen.getByRole('radio', { name: 'Shortsword' }));
    expect(rowTarget('Broadsword', 'Broadsword')).toHaveTextContent('10');
    expect(rowTarget('Shortsword', 'Shortsword')).toHaveTextContent('4');
  });

  it('shows the foe defends at -1 in the modifier tooltip of a picked row', async () => {
    renderDual(dualCharacter([{ name: 'Ambidexterity' }]));
    pickBoth();
    const group = screen.getByRole('rowgroup', { name: 'Broadsword' });
    fireEvent.click(within(group).getByRole('button', { name: /^Modifiers/ }));
    expect(await screen.findByText('Same foe: -1 to defend (B417)')).toBeVisible();
  });

  it('rolls with the reduced target and a Dual-Weapon Attack label', () => {
    const openRoll = renderDual(dualCharacter([{ name: 'Ambidexterity' }]));
    pickBoth();
    fireEvent.click(rowTarget('Broadsword', 'Broadsword'));
    const request = openRoll.mock.calls.at(-1)?.[0] as RollRequest;
    expect(request.baseTarget).toBe(10);
    expect(request.label.endsWith('(Dual-Weapon Attack)')).toBe(true);
  });

  it('shows a resolved weapon damage effect beside the damage button', () => {
    const character = makeCharacter('sw+1 cut');
    character.effects = [
      {
        sourceKind: 'active_effect',
        sourceName: 'Broadsword: Flaming Weapon',
        sourceId: '44444444-4444-4444-8444-444444444444',
        target: 'weapon_damage',
        value: 2,
        active: true,
        matchedInventoryItemIds: ['w1'],
        weaponMatchStatus: 'one',
      },
    ] as unknown as CharacterDetail['effects'];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
    expect(screen.getByText('+2 Flaming Weapon')).toBeVisible();
  });

  function withDamageType(damageType: string) {
    const character = makeCharacter('sw+1 cut');
    character.effects = [
      {
        sourceKind: 'active_effect',
        sourceName: 'Broadsword: Flaming Weapon',
        sourceId: '44444444-4444-4444-8444-444444444444',
        target: 'weapon_damage',
        value: 2,
        damageType,
        active: true,
        matchedInventoryItemIds: ['w1'],
        weaponMatchStatus: 'one',
      },
    ] as unknown as CharacterDetail['effects'];
    render(<AttacksCard character={character} openRoll={vi.fn()} />);
  }

  it('names a differing damage type on the weapon damage effect', () => {
    withDamageType('fire');
    const line = screen.getByText(/Flaming Weapon/, { selector: 'li' });
    expect(line).toBeVisible();
    expect(line.textContent).toMatch(/\+2\s+fire\s+Flaming Weapon/);
  });

  it("does not repeat the weapon's own damage type", () => {
    withDamageType('cut');
    const line = screen.getByText(/Flaming Weapon/, { selector: 'li' });
    expect(line).toBeVisible();
    expect(line.textContent).toBe('+2 Flaming Weapon');
  });
});
