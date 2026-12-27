/**
 * DefensesCard — shield Defense Bonus flows into Dodge/Parry/Block from
 * an equipped shield item, the highest location-aware armor DB stacks on
 * top of the shield once, Block is gated on that equipped shield (not a bare skill),
 * the ST shortfall lowers Parry, and 'No' parry weapons render a
 * non-rollable row.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterAttrs } from '../../../../../shared/domain/characterCalc.ts';
import { resolveManeuverIntent } from '../../../../../shared/domain/maneuvers.ts';
import { applyEffectsToAttrs, resolveEffects } from '../../../../../shared/domain/traitEffects.ts';
import { campaignHouseRules } from '../../../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import type { RollRequest } from '../rollTypes.ts';
import { AttacksCard } from './AttacksCard.tsx';
import { DefensesCard } from './DefensesCard.tsx';

interface WeaponItem {
  readonly id: string;
  readonly name: string;
  readonly equipped?: boolean;
  readonly parry?: string | null;
  readonly skill?: string | null;
  readonly db?: number | null;
  readonly stRequired?: number | null;
}

interface ArmorItem {
  readonly id: string;
  readonly name: string;
  readonly equipped?: boolean;
  /** armor.db — Defense Bonus from Deflect enchantments. */
  readonly db?: number | null;
  readonly locations?: string[];
  readonly frontOnly?: boolean;
  readonly backOnly?: boolean;
}

interface Skill {
  readonly name: string;
  readonly level: number;
}

function makeCharacter(
  items: WeaponItem[],
  skills: Skill[],
  armorItems: ArmorItem[] = [],
): CharacterDetail {
  const weaponRows = items.map((it) => ({
    id: it.id,
    name: it.name,
    equipped: it.equipped ?? true,
    weaponData: {
      damage: '',
      reach: '1',
      parry: it.parry ?? null,
      stRequired: it.stRequired ?? null,
      skill: it.skill ?? null,
      db: it.db ?? null,
      ranged: null,
    },
  }));
  const armorRows = armorItems.map((a) => ({
    id: a.id,
    name: a.name,
    equipped: a.equipped ?? true,
    isArmor: true,
    armor: {
      locations: a.locations ?? ['torso'],
      dr: 4,
      drCrushing: null,
      typedDr: {},
      flexible: false,
      frontOnly: a.frontOnly ?? false,
      backOnly: a.backOnly ?? false,
      db: a.db ?? null,
      notes: null,
    },
    weaponData: null,
  }));
  return {
    id: 'char-1',
    derived: { dodge: 9, basicMove: 5, effectiveSt: 10 },
    encumbrance: { level: 0, dodgePenalty: 0, moveMultiplier: 1, label: 'None', ratio: 1 },
    skills: skills.map((s, i) => ({ id: `s${i}`, name: s.name, level: s.level })),
    inventory: [...weaponRows, ...armorRows],
  } as unknown as CharacterDetail;
}

/** Read the baseTarget from a RollableRow by clicking it and inspecting openRoll. */
function targetFor(openRoll: ReturnType<typeof vi.fn>, index: number): number {
  const call = openRoll.mock.calls[index] as [RollRequest];
  return call[0].baseTarget as number;
}

describe('DefensesCard', () => {
  it('links defense equipment and armor DB sources to inventory', () => {
    const character = makeCharacter(
      [{ id: 'sword', name: 'Sword', parry: '0', skill: 'Broadsword' }],
      [{ name: 'Broadsword', level: 14 }],
      [{ id: 'coat', name: 'Coat', db: 1 }],
    );
    render(<DefensesCard character={character} openRoll={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Parry (Sword)' })).toHaveAttribute(
      'href',
      '#inventory-sword',
    );
    fireEvent.click(screen.getByText('Defense bonus +1'));
    expect(screen.getAllByRole('link', { name: 'Coat' })[0]).toHaveAttribute(
      'href',
      '#inventory-coat',
    );
  });

  it('applies a fencing encumbrance penalty directly to Parry after skill division', () => {
    const character = makeCharacter(
      [{ id: 'rapier', name: 'Rapier', parry: '0F', skill: 'Rapier' }],
      [{ name: 'Rapier', level: 14 }],
    );
    character.encumbrance = {
      ...character.encumbrance,
      level: 3,
      dodgePenalty: -3,
      moveMultiplier: 0.4,
      label: 'Heavy',
      ratio: 4,
    };
    const openRoll = vi.fn();
    render(<DefensesCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Parry \(Rapier\)/ }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(7);
    expect(screen.getByText(/3 fencing encumbrance/)).toBeInTheDocument();
  });

  it('applies Deflect DB to defenses from a sword without creating Block', () => {
    const character = makeCharacter(
      [{ id: 'sword', name: 'Sword', parry: '0', skill: 'Broadsword' }],
      [{ name: 'Broadsword', level: 14 }],
    );
    const sword = character.inventory[0];
    if (!sword) throw new Error('Missing sword fixture');
    sword.enchantmentBreakdown = [
      {
        instanceKey: 'Deflect:0',
        sourceName: 'Sword: Deflect',
        target: 'db',
        value: 1,
        active: true,
        stackingKey: null,
        suppressedByStacking: false,
      },
    ];
    const openRoll = vi.fn();
    render(<DefensesCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(10);
    fireEvent.click(screen.getByRole('button', { name: /^Parry \(Sword\)/ }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(11);
    expect(screen.queryByRole('button', { name: /^Block/ })).not.toBeInTheDocument();
    expect(screen.getAllByText(/1 enchanted DB/).length).toBeGreaterThan(0);
  });

  it('shows a negative enchanted DB and applies it to active defenses', () => {
    const character = makeCharacter(
      [{ id: 'sword', name: 'Cursed sword', parry: '0', skill: 'Broadsword' }],
      [{ name: 'Broadsword', level: 14 }],
    );
    const sword = character.inventory[0];
    if (!sword) throw new Error('missing sword fixture');
    sword.enchantmentBreakdown = [
      {
        instanceKey: 'curse',
        sourceName: 'Cursed sword: Deflect',
        target: 'db',
        value: -2,
        active: true,
        stackingKey: null,
        suppressedByStacking: false,
      },
    ];
    const openRoll = vi.fn();
    render(<DefensesCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByText('Defense bonus -2'));
    expect(screen.getByText(/-2 enchanted DB/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 7' }));
    expect(openRoll.mock.calls.at(-1)?.[0].baseTarget).toBe(7);
  });

  function withMultipleDefenses(): CharacterDetail {
    return makeCharacter(
      [
        { id: 'sword', name: 'Sword', parry: '0', skill: 'Broadsword' },
        { id: 'bow', name: 'Bow', parry: '0', skill: 'Bow' },
        { id: 'axe', name: 'Axe', parry: '0', skill: 'Axe/Mace' },
      ],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Bow', level: 12 },
        { name: 'Axe/Mace', level: 13 },
      ],
    );
  }

  it('shows rollable scores in gameplay order with skill math on demand', () => {
    render(<DefensesCard character={withMultipleDefenses()} openRoll={vi.fn()} />);
    const list = within(screen.getByRole('list', { name: 'Defenses' }));
    expect(
      list
        .getAllByRole('button', { name: /[0-9]+$/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Dodge 9', 'Parry (Sword) 10', 'Parry (Bow) 9', 'Parry (Axe) 9']);
    expect(list.queryByRole('button', { name: /Reorder|Sort by/ })).not.toBeInTheDocument();
    fireEvent.click(list.getByText('Broadsword'));
    expect(list.getByText('Base 10')).toBeVisible();
  });

  it('keeps the list focused on rollable active defenses', () => {
    render(<DefensesCard character={makeCharacter([], [])} openRoll={vi.fn()} />);
    expect(screen.queryByText('Move')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Defense hit location')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Defense facing')).not.toBeInTheDocument();
  });

  it('applies weapon-scoped Parry and Block only to their matched items', () => {
    const character = makeCharacter(
      [
        { id: 'sword', name: 'Broadsword', parry: '0', skill: 'Broadsword' },
        { id: 'saber', name: 'Saber', parry: '0', skill: 'Broadsword' },
        { id: 'shield', name: 'Shield', db: 0, skill: 'Shield' },
      ],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Shield', level: 14 },
      ],
    );
    character.effects = [
      {
        sourceKind: 'trait',
        sourceName: 'Weapon Bond',
        sourceId: '11111111-1111-4111-8111-111111111111',
        target: 'weapon_parry',
        value: 1,
        active: true,
        weaponSelector: {
          kind: 'inventory_item',
          inventoryItemId: '11111111-1111-4111-8111-111111111111',
        },
        matchedInventoryItemIds: ['sword'],
        weaponMatchStatus: 'one',
      },
      {
        sourceKind: 'trait',
        sourceName: 'Shield Mastery',
        sourceId: '22222222-2222-4222-8222-222222222222',
        target: 'weapon_block',
        value: 2,
        active: true,
        weaponSelector: { kind: 'weapon_name', weaponName: 'Shield' },
        matchedInventoryItemIds: ['shield'],
        weaponMatchStatus: 'one',
      },
    ];
    const openRoll = vi.fn();
    render(<DefensesCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Parry \(Broadsword\)/ }));
    expect(targetFor(openRoll, 0)).toBe(11);
    fireEvent.click(screen.getByRole('button', { name: /Parry \(Saber\)/ }));
    expect(targetFor(openRoll, 1)).toBe(10);
    fireEvent.click(screen.getByRole('button', { name: /Block \(Shield\)/ }));
    expect(targetFor(openRoll, 2)).toBe(12);
    expect(screen.getAllByText('Weapon Bond').length).toBeGreaterThan(0);
  });

  it.each(['All-Out Attack', 'Move and Attack'])(
    'preserves permanent parry diagnostics during %s',
    (maneuver) => {
      const character = makeCharacter(
        [
          { id: 'no', name: 'No blade', parry: 'No', skill: 'Sword' },
          { id: 'custom', name: 'Custom blade', parry: 'homebrew', skill: 'Sword' },
          { id: 'missing', name: 'Missing skill blade', parry: '0', skill: 'Absent' },
          { id: 'valid', name: 'Valid blade', parry: '0', skill: 'Sword' },
        ],
        [{ name: 'Sword', level: 14 }],
      );
      character.combat = { maneuver } as CharacterDetail['combat'];
      render(<DefensesCard character={character} openRoll={vi.fn()} />);
      fireEvent.click(screen.getByText(/Unavailable defenses/));
      expect(screen.getByText('Parry (Valid blade)')).toBeVisible();
      expect(screen.getByText(/no active defenses|parry unavailable/)).toBeVisible();
      expect(screen.queryByRole('button', { name: /^Parry/ })).not.toBeInTheDocument();
      for (const [item, reason] of [
        ['No blade', 'lists Parry as “No”'],
        ['Custom blade', '“homebrew” is not a recognized modifier'],
        ['Missing skill blade', 'No usable level for Absent'],
        ['Valid blade', maneuver],
      ] as const) {
        const trigger = screen.getByRole('button', { name: `Why is Parry (${item}) unavailable?` });
        fireEvent.focus(trigger);
        expect(screen.getByRole('tooltip')).toHaveTextContent(reason);
        fireEvent.blur(trigger);
      }
    },
  );

  it.each([
    [10, 3, 14, 10],
    [11, 3, 14, 10],
    [10, 4, 14, 10],
  ])('does not recalculate weapon skill for fatigue (ST%s, FP%s)', (st, fp, attack, parry) => {
    const character = makeCharacter(
      [{ id: 'sword', name: 'Sword', parry: '0', skill: 'Sword', stRequired: 10 }],
      [{ name: 'Sword', level: 14 }],
    );
    character.derived = {
      ...character.derived,
      effectiveSt: st,
      hp: 12,
      fp: 12,
      thrust: '1d-2',
      swing: '1d',
    };
    character.combat = { currentHp: 12, currentFp: fp } as CharacterDetail['combat'];
    const weapon = character.inventory[0];
    if (!weapon?.weaponData) throw new Error('Missing test weapon');
    weapon.weaponData = { ...weapon.weaponData, damage: 'sw+1 cut' };
    const openRoll = vi.fn();
    const sheet = () => (
      <>
        <AttacksCard character={character} openRoll={openRoll} />
        <DefensesCard character={character} openRoll={openRoll} />
      </>
    );
    const view = render(sheet());
    fireEvent.click(screen.getByRole('button', { name: /^Sword/ }));
    expect(targetFor(openRoll, 0)).toBe(attack);
    fireEvent.click(screen.getByRole('button', { name: /^Parry/ }));
    expect(targetFor(openRoll, 1)).toBe(parry);
    // B426 leaves ST-based damage intact even when usable ST is halved.
    fireEvent.click(screen.getByRole('button', { name: '1d+1 cut' }));
    expect(openRoll.mock.calls[2]?.[0].damage.dice).toEqual({ dice: 1, adds: 1 });
    character.combat = { ...character.combat, currentFp: 12 } as CharacterDetail['combat'];
    view.rerender(sheet());
    fireEvent.click(screen.getByRole('button', { name: /^Sword/ }));
    expect(targetFor(openRoll, 3)).toBe(14);
    fireEvent.click(screen.getByRole('button', { name: /^Parry/ }));
    expect(targetFor(openRoll, 4)).toBe(10);
  });

  function liveCharacter() {
    const c = makeCharacter(
      [
        { id: 'sword', name: 'Sword', parry: '0', skill: 'Sword' },
        { id: 'shield', name: 'Shield', db: 2, skill: 'Shield' },
      ],
      [
        { name: 'Sword', level: 14 },
        { name: 'Shield', level: 14 },
      ],
    );
    c.derived = { ...c.derived, hp: 12, fp: 12, parryMod: 1, blockMod: 1 };
    c.encumbrance = { ...c.encumbrance, dodgePenalty: -1, moveMultiplier: 0.8, label: 'Light' };
    c.combat = {
      id: c.id,
      characterId: c.id,
      createdAt: '',
      updatedAt: '',
      currentHp: 12,
      currentFp: 12,
      posture: 'standing',
      conditions: [],
      maneuver: null,
    } as CharacterDetail['combat'];
    return c;
  }
  it('dispatches adjusted Dodge with encumbrance and DB, then clears restrictions', () => {
    const c = liveCharacter();
    c.combat = {
      ...c.combat,
      currentHp: 3,
      currentFp: 3,
      conditions: ['Reeling'],
    } as CharacterDetail['combat'];
    const openRoll = vi.fn();
    const view = render(<DefensesCard character={c} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(4); // ceil((9-1)/4) + DB2
    fireEvent.click(screen.getByRole('button', { name: /^Parry/ }));
    expect(targetFor(openRoll, 1)).toBe(13); // 7+3+trait1+DB2
    c.combat = {
      ...c.combat,
      currentHp: 12,
      currentFp: 12,
      posture: 'prone',
      conditions: ['Stunned'],
    } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 2)).toBe(3); // 8+2-3-4
    c.combat = { ...c.combat, posture: 'standing', conditions: [] } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 3)).toBe(10);
  });

  it('shows unavailable defenses for All-Out Attack and limits All-Out Defense to a chosen option', () => {
    const c = liveCharacter();
    c.combat = { ...c.combat, maneuver: 'All-Out Attack' } as CharacterDetail['combat'];
    const openRoll = vi.fn();
    const view = render(<DefensesCard character={c} openRoll={openRoll} />);
    expect(screen.queryByRole('button', { name: /^Dodge/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Parry/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Block/ })).not.toBeInTheDocument();
    expect(screen.getByText(/All-Out Attack: no active defenses/)).toBeVisible();
    const baseSelection = {
      kind: 'catalog' as const,
      key: 'all_out_defense',
      label: 'All-Out Defense',
      declarationId: '00000000-0000-4000-8000-000000000033',
    };
    c.combat = {
      ...c.combat,
      maneuver: 'All-Out Defense',
      maneuverSelection: {
        ...baseSelection,
        variant: 'dodge',
        mechanics: { defense: { bonus: { kind: 'dodge', amount: 2 } } },
      },
    } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(12);
    fireEvent.click(screen.getByRole('button', { name: /^Block/ }));
    expect(targetFor(openRoll, 1)).toBe(13);
    c.combat = {
      ...c.combat,
      maneuverSelection: { ...baseSelection, variant: 'double', mechanics: {} },
    } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    expect(screen.getByText(/After a failed defense/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 2)).toBe(10);
    c.combat = {
      ...c.combat,
      maneuver: 'Move and Attack',
      maneuverSelection: null,
    } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    expect(screen.queryByRole('button', { name: /^Parry/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Block/ })).toBeInTheDocument();
    c.combat = { ...c.combat, maneuver: 'All-Out Defense' } as CharacterDetail['combat'];
    view.rerender(<DefensesCard character={c} openRoll={openRoll} />);
    expect(screen.getByText('Choose an All-Out Defense variant to declare again.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Dodge/ }));
    expect(targetFor(openRoll, 3)).toBe(10);
  });

  it('keeps Dodge manual until the incoming weapon and any required declaration are confirmed', () => {
    const character = liveCharacter();
    character.houseRules = campaignHouseRules.parse({
      combatOptions: { restricted_firearm_dodge: 'revised' },
    });
    const openRoll = vi.fn<(request: RollRequest) => void>();
    const view = render(<DefensesCard character={character} canWrite openRoll={openRoll} />);
    const dodge = () => screen.queryByRole('button', { name: /^Dodge \d+$/ });
    const firearm = () => screen.getByRole('combobox', { name: 'Firearm attack?' });
    const declarationLabel = 'Firearm Dodge declared at the table?';

    fireEvent.click(screen.getByText('Confirm defense facts'));
    expect(firearm()).toBeVisible();
    expect(firearm()).toHaveValue('');
    expect(dodge()).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: declarationLabel })).not.toBeInTheDocument();

    fireEvent.change(firearm(), { target: { value: 'no' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 10' }));
    const ordinary = openRoll.mock.calls[0]?.[0];
    expect(ordinary?.from?.(character).target).toBe(10);

    fireEvent.change(firearm(), { target: { value: 'yes' } });
    const declaration = screen.getByRole('combobox', { name: declarationLabel });
    expect(declaration).toHaveValue('');
    expect(dodge()).not.toBeInTheDocument();
    expect(ordinary?.isCurrent?.()).toBe(false);
    expect(ordinary?.from?.(character).target).toBeNull();

    fireEvent.change(declaration, { target: { value: 'no' } });
    expect(dodge()).not.toBeInTheDocument();

    fireEvent.change(declaration, { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 10' }));
    const declared = openRoll.mock.calls[1]?.[0];
    expect(declared?.from?.(character).target).toBe(10);

    fireEvent.change(firearm(), { target: { value: 'no' } });
    fireEvent.change(firearm(), { target: { value: 'yes' } });
    expect(screen.getByRole('combobox', { name: declarationLabel })).toHaveValue('');
    expect(dodge()).not.toBeInTheDocument();
    expect(declared?.isCurrent?.()).toBe(false);

    fireEvent.change(screen.getByRole('combobox', { name: declarationLabel }), {
      target: { value: 'yes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 10' }));
    const previousLocation = openRoll.mock.calls[2]?.[0];
    view.rerender(
      <DefensesCard character={character} canWrite openRoll={openRoll} hitLocation="skull" />,
    );
    expect(previousLocation?.isCurrent?.()).toBe(false);
    expect(dodge()).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Confirm defense facts'));
    expect(firearm()).toHaveValue('');

    view.rerender(<DefensesCard character={character} openRoll={openRoll} hitLocation="skull" />);
    expect(screen.queryByText('Confirm defense facts')).not.toBeInTheDocument();
    expect(dodge()).not.toBeInTheDocument();
  });

  it.each(['committed_attack', 'parry_not_attacking_source'] as const)(
    'asks only eligible defense sources and clears the answers on redeclaration (%s)',
    (source) => {
      const committed = source === 'committed_attack';
      const character = liveCharacter();
      const declaration = {
        declarationId: '00000000-0000-4000-8000-000000000033',
        label: committed ? 'Committed Attack' : 'Passing guard',
        ...(committed
          ? { kind: 'catalog', key: 'committed_attack', variant: 'determined' }
          : {
              kind: 'campaign',
              campaignId: '00000000-0000-4000-8000-000000000031',
              assignment: 1,
              definitionId: '00000000-0000-4000-8000-000000000032',
              definitionRevision: 1,
            }),
        mechanics: { defense: { source, ...(committed ? { penalty: -2 } : {}) } },
      };
      character.combat = {
        ...character.combat,
        maneuver: declaration.label,
        maneuverSelection: declaration,
      } as CharacterDetail['combat'];
      const openRoll = vi.fn<(request: RollRequest) => void>();
      const view = render(<DefensesCard character={character} canWrite openRoll={openRoll} />);
      const dodge = () => screen.queryByRole('button', { name: /^Dodge \d+$/ });
      const block = () => screen.queryByRole('button', { name: /^Block \(Shield\) \d+$/ });
      const parry = () => screen.queryByRole('button', { name: /^Parry \(Sword\) \d+$/ });

      fireEvent.click(screen.getByText('Confirm defense facts'));
      const sword = screen.getByRole('combobox', { name: 'Was Sword used to attack?' });
      const shield = screen.queryByRole('combobox', { name: 'Was Shield used to attack?' });
      const kicked = screen.queryByRole('combobox', { name: 'Kicked during Committed Attack?' });
      expect(sword).toHaveValue('');
      expect(parry()).not.toBeInTheDocument();
      if (committed) {
        expect(shield).toHaveValue('');
        expect(kicked).toHaveValue('');
        expect(dodge()).not.toBeInTheDocument();
        expect(block()).not.toBeInTheDocument();
        if (!kicked || !shield) throw new Error('Missing Committed Attack confirmations');
        fireEvent.change(kicked, { target: { value: 'yes' } });
        expect(dodge()).not.toBeInTheDocument();
        fireEvent.change(kicked, { target: { value: 'no' } });
        expect(dodge()).toBeVisible();
        fireEvent.change(shield, { target: { value: 'no' } });
        expect(block()).toBeVisible();
      } else {
        expect(shield).not.toBeInTheDocument();
        expect(kicked).not.toBeInTheDocument();
        expect(dodge()).toBeVisible();
        expect(block()).toBeVisible();
      }

      fireEvent.change(sword, { target: { value: 'yes' } });
      expect(parry()).not.toBeInTheDocument();
      fireEvent.change(sword, { target: { value: 'no' } });
      fireEvent.click(screen.getByRole('button', { name: /^Parry \(Sword\) \d+$/ }));
      const opened = openRoll.mock.calls[0]?.[0];
      expect(opened?.from?.(character).target).toBe(committed ? 11 : 13);
      const unequipped = {
        ...character,
        inventory: character.inventory.map((item) =>
          item.id === 'sword' ? { ...item, equipped: false } : item,
        ),
      };
      expect(opened?.from?.(unequipped).target).toBeNull();

      const redeclared: CharacterDetail = {
        ...character,
        combat: {
          ...character.combat,
          maneuverSelection: {
            ...declaration,
            declarationId: '00000000-0000-4000-8000-000000000034',
          },
        } as CharacterDetail['combat'],
      };
      view.rerender(<DefensesCard character={redeclared} canWrite openRoll={openRoll} />);
      expect(opened?.isCurrent?.()).toBe(false);
      expect(parry()).not.toBeInTheDocument();
      fireEvent.click(screen.getByText('Confirm defense facts'));
      expect(screen.getByRole('combobox', { name: 'Was Sword used to attack?' })).toHaveValue('');
    },
  );

  it('distinguishes the parrying arm, blocking shield and non-arm attack during expanded Move and Attack', () => {
    const character = liveCharacter();
    const shield = character.inventory.find((item) => item.id === 'shield');
    if (!shield?.weaponData) throw new Error('Missing shield fixture');
    shield.weaponData = { ...shield.weaponData, parry: '0' };

    character.houseRules = campaignHouseRules.parse({
      combatOptions: { ma_move_attack: 'martial_arts', restricted_firearm_dodge: 'revised' },
    });
    const campaignId = '00000000-0000-4000-8000-000000000031';
    const maneuverSelection = resolveManeuverIntent(
      {
        kind: 'catalog',
        key: 'move_and_attack',
        variant: 'expanded',
        previousId: null,
        declarationId: '00000000-0000-4000-8000-000000000034',
        assignment: 1,
        scope: { campaignId, source: 'martial_arts' },
      },
      { campaignId, assignment: 1, options: character.houseRules.combatOptions },
    );
    character.combat = {
      ...character.combat,
      maneuver: 'Move and Attack',
      maneuverSelection,
    } as CharacterDetail['combat'];
    const openRoll = vi.fn<(request: RollRequest) => void>();
    render(<DefensesCard character={character} canWrite openRoll={openRoll} />);

    fireEvent.click(screen.getByText('Confirm defense facts'));
    const firearm = screen.getByRole('combobox', { name: 'Firearm attack?' });
    const nonArm = screen.getByRole('combobox', {
      name: 'Did you attack with a body part other than an arm?',
    });
    const shieldArm = screen.getByRole('combobox', {
      name: 'Did you attack with an arm you’d use to Parry with Shield?',
    });
    const shieldBlock = screen.getByRole('combobox', { name: 'Was Shield used to attack?' });
    expect(screen.queryByLabelText('Kicked during Committed Attack?')).not.toBeInTheDocument();
    expect(screen.getByText('No retreat')).toBeVisible();

    expect(nonArm).toHaveValue('');
    expect(shieldArm).toHaveValue('');
    expect(shieldBlock).toHaveValue('');
    fireEvent.change(firearm, { target: { value: 'no' } });
    expect(screen.queryByRole('button', { name: /^Dodge \d+$/ })).not.toBeInTheDocument();
    fireEvent.change(nonArm, { target: { value: 'yes' } });
    expect(screen.queryByRole('button', { name: /^Dodge \d+$/ })).not.toBeInTheDocument();
    fireEvent.change(nonArm, { target: { value: 'no' } });
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 10' }));
    const dodge = openRoll.mock.calls[0]?.[0];
    expect(dodge?.from?.(character).target).toBe(10);
    fireEvent.change(nonArm, { target: { value: 'yes' } });
    expect(dodge?.from?.(character).target).toBeNull();

    fireEvent.change(shieldArm, { target: { value: 'yes' } });
    expect(
      screen.queryByRole('button', { name: /^Parry \(Shield\) \d+$/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Block \(Shield\) \d+$/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(shieldBlock, { target: { value: 'yes' } });
    expect(
      screen.queryByRole('button', { name: /^Block \(Shield\) \d+$/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(shieldBlock, { target: { value: 'no' } });
    expect(screen.getByRole('button', { name: 'Block (Shield) 13' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /^Parry \(Shield\) \d+$/ }),
    ).not.toBeInTheDocument();

    fireEvent.change(shieldArm, { target: { value: 'no' } });
    expect(screen.getByRole('button', { name: 'Parry (Shield) 13' })).toBeVisible();
  });

  it.each([0, 2])('dispatches trait-adjusted defense targets exactly once with DB %i', (db) => {
    const openRoll = vi.fn();
    const base = makeCharacter(
      [
        { id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' },
        { id: 'w2', name: 'Saber', parry: '0F', skill: 'Saber' },
        { id: 'missing', name: 'Axe', parry: '0', skill: 'Axe/Mace' },
        { id: 'shield', name: 'Shield', db, skill: 'Shield' },
      ],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Saber', level: 14 },
        { name: 'Shield', level: 14 },
      ],
    );
    const withEffects = (enabled: boolean): CharacterDetail => {
      const resolved = resolveEffects(
        [
          {
            id: 'cr',
            name: 'Combat Reflexes',
            level: null,
            libraryEffects: [
              { target: 'dodge', value: 1, scaling: 'flat' },
              { target: 'parry', value: 1, scaling: 'flat' },
              { target: 'block', value: 1, scaling: 'flat' },
            ],
          },
          {
            id: 'enhanced',
            name: 'Enhanced Defenses',
            level: 2,
            libraryEffects: [
              { target: 'parry', value: 1, scaling: 'per_level', conditionGroup: 'ready' },
              { target: 'block', value: 1, scaling: 'flat', conditionGroup: 'ready' },
            ],
          },
        ],
        [],
        new Set(enabled ? ['ready'] : []),
      );
      const mods = applyEffectsToAttrs(
        { dodgeMod: 0, parryMod: 0, blockMod: 0 } as CharacterAttrs,
        resolved,
      );
      return {
        ...base,
        derived: {
          ...base.derived,
          dodge: 9 + mods.dodgeMod,
          parryMod: mods.parryMod,
          blockMod: mods.blockMod,
        },
      };
    };
    const view = render(<DefensesCard character={withEffects(false)} openRoll={openRoll} />);
    const rollTargets = () => {
      openRoll.mockClear();
      for (const name of ['Dodge', 'Parry (Broadsword)', 'Parry (Saber)', 'Block (Shield)']) {
        fireEvent.click(
          screen.getByRole('button', { name: new RegExp(name.replace(/[()]/g, '\\$&')) }),
        );
      }
      return openRoll.mock.calls.map((call) => (call[0] as RollRequest).baseTarget);
    };
    expect(rollTargets()).toEqual([10 + db, 11 + db, 11 + db, 11 + db]);
    expect(screen.queryByRole('button', { name: /^Parry \(Axe\)/ })).not.toBeInTheDocument();
    view.rerender(<DefensesCard character={withEffects(true)} openRoll={openRoll} />);
    expect(rollTargets()).toEqual([10 + db, 13 + db, 13 + db, 12 + db]);
    expect(screen.getAllByText(/\+ 3 defense modifiers/)).toHaveLength(2);
    view.rerender(<DefensesCard character={withEffects(false)} openRoll={openRoll} />);
    expect(rollTargets()).toEqual([10 + db, 11 + db, 11 + db, 11 + db]);
  });

  it('adds shield DB to Dodge, Parry, and Block', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [
        { id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' },
        { id: 'sh', name: 'Medium Shield', db: 2, skill: 'Shield' },
      ],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Shield', level: 12 },
      ],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    // Dodge 9 + 2 DB = 11.
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(11);

    // Parry = floor(14/2)+3 + 0 mod + 2 DB = 12.
    fireEvent.click(screen.getByRole('button', { name: /Parry \(Broadsword\)/ }));
    expect(targetFor(openRoll, 1)).toBe(12);

    // Block = floor(12/2)+3 + 2 DB = 11.
    fireEvent.click(screen.getByRole('button', { name: /Block \(Medium Shield\)/ }));
    expect(targetFor(openRoll, 2)).toBe(11);
  });

  it('shows a Block row only when an actual shield is equipped', () => {
    const openRoll = vi.fn();
    // A Shield skill but no shield item => no Block row (RAW: you block
    // with a shield, not a skill alone).
    const character = makeCharacter(
      [{ id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' }],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Shield', level: 12 },
      ],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);
    expect(screen.queryByRole('button', { name: /Block/ })).not.toBeInTheDocument();
  });

  it('hints when an equipped shield has no usable Shield skill', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [{ id: 'sh', name: 'Buckler', db: 1, skill: 'Shield (Buckler)' }],
      [{ name: 'Broadsword', level: 14 }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);
    const hint = screen.getByText(/is equipped but has no usable Shield skill/);
    expect(hint).toHaveTextContent('Buckler is equipped but has no usable Shield skill');
    expect(within(hint).getByRole('link', { name: 'Buckler' })).toHaveAttribute(
      'href',
      '#inventory-sh',
    );
    expect(screen.getByText(/skill 'Shield \(Buckler\)' is not on the sheet/)).toBeInTheDocument();
  });

  it('renders a non-rollable row for a "No" parry weapon', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [{ id: 'w1', name: 'Musket', parry: 'No', skill: 'Guns' }],
      [{ name: 'Guns', level: 12 }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    expect(screen.queryByRole('button', { name: /^Parry \(Musket\)/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Unavailable defenses (1)'));
    expect(screen.getByText('Parry (Musket)')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Why is Parry (Musket) unavailable?' }),
    ).toBeVisible();
  });

  it('lowers Parry by the ST shortfall before halving (B270)', () => {
    const openRoll = vi.fn();
    // stRequired 12 vs ST 10 => −2 to skill: 14 → 12; Parry = floor(12/2)+3 = 9.
    const character = makeCharacter(
      [{ id: 'w1', name: 'Greatsword', parry: '0', skill: 'Two-Handed Sword', stRequired: 12 }],
      [{ name: 'Two-Handed Sword', level: 14 }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Parry \(Greatsword\)/ }));
    expect(targetFor(openRoll, 0)).toBe(9);
  });

  it('adds armor DB to Dodge, Parry, and Block (no shield)', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [{ id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' }],
      [{ name: 'Broadsword', level: 14 }],
      [{ id: 'a1', name: 'Deflect Hauberk', db: 1 }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    // Dodge 9 + 1 armor DB = 10.
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(10);

    // Parry = floor(14/2)+3 + 0 mod + 1 armor DB = 11.
    fireEvent.click(screen.getByRole('button', { name: /Parry \(Broadsword\)/ }));
    expect(targetFor(openRoll, 1)).toBe(11);

    fireEvent.click(screen.getByText('Defense bonus +1'));
    expect(screen.getByText(/1 armor DB/)).toHaveTextContent('+ 1 armor DB (Deflect Hauberk)');
    expect(screen.getAllByRole('link', { name: 'Deflect Hauberk' })[0]).toHaveAttribute(
      'href',
      '#inventory-a1',
    );
  });

  it('stacks armor DB with shield DB on Dodge, Parry, and Block', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [
        { id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' },
        { id: 'sh', name: 'Medium Shield', db: 2, skill: 'Shield' },
      ],
      [
        { name: 'Broadsword', level: 14 },
        { name: 'Shield', level: 12 },
      ],
      [{ id: 'a1', name: 'Deflect Breastplate', db: 1 }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    // Dodge 9 + 2 shield DB + 1 armor DB = 12.
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(12);

    // Parry = floor(14/2)+3 + 0 mod + 3 total DB = 13.
    fireEvent.click(screen.getByRole('button', { name: /Parry \(Broadsword\)/ }));
    expect(targetFor(openRoll, 1)).toBe(13);

    // Block = floor(12/2)+3 + 3 total DB = 12.
    fireEvent.click(screen.getByRole('button', { name: /Block \(Medium Shield\)/ }));
    expect(targetFor(openRoll, 2)).toBe(12);

    fireEvent.click(screen.getByText('Defense bonus +3'));
    expect(screen.getByText(/1 armor DB/)).toHaveTextContent(
      '+ 2 DB (Medium Shield) + 1 armor DB (Deflect Breastplate)',
    );
  });

  it('uses one maximum armor DB for the selected location and facing', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [],
      [],
      [
        { id: 'torso-low', name: 'Low Coat', db: 1 },
        { id: 'torso-high', name: 'High Plate', db: 3, frontOnly: true },
        { id: 'head', name: 'Helm', db: 2, locations: ['skull'] },
      ],
    );
    const view = render(<DefensesCard character={character} openRoll={openRoll} />);
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(12); // 9 + max(1, 3), never +4
    view.rerender(<DefensesCard character={character} openRoll={openRoll} hitLocation="skull" />);
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 1)).toBe(12);
    view.rerender(
      <DefensesCard character={character} openRoll={openRoll} hitLocation="torso" facing="back" />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 2)).toBe(12);
  });

  it('ignores armor DB on unequipped armor', () => {
    const openRoll = vi.fn();
    const character = makeCharacter(
      [{ id: 'w1', name: 'Broadsword', parry: '0', skill: 'Broadsword' }],
      [{ name: 'Broadsword', level: 14 }],
      [{ id: 'a1', name: 'Deflect Hauberk', db: 1, equipped: false }],
    );
    render(<DefensesCard character={character} openRoll={openRoll} />);

    fireEvent.click(screen.getByRole('button', { name: /Dodge/ }));
    expect(targetFor(openRoll, 0)).toBe(9);
    expect(screen.queryByText(/armor DB/)).not.toBeInTheDocument();
  });
});
