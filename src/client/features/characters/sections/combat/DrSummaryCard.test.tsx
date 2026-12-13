import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { locationLabel } from '../../../../../shared/constants/hitLocations.ts';
import { resolveEffects } from '../../../../../shared/domain/traitEffects.ts';
import { campaignHouseRules } from '../../../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import { type ArmorData, weaponData } from '../../../../../shared/schemas/inventory.ts';
import { getLocalDb } from '../../../../db/dexie.ts';
import { useCombatPatch } from '../useCombatPatch.ts';
import { usePoolBumpers } from '../usePoolBumpers.ts';
import { DrSummaryCard } from './DrSummaryCard.tsx';
vi.mock('../../../../lib/toast.tsx', () => ({ useToasts: () => ({ push: vi.fn() }) }));

function makeCharacter(
  armor: Array<{ dr: number; locations: string[]; typedDr?: ArmorData['typedDr'] }>,
): CharacterDetail {
  return {
    id: 'char-1',
    houseRules: campaignHouseRules.parse({ protectNaturalDr: false }),
    inventory: armor.map((a, i) => ({
      id: `a${i}`,
      name: `Armor ${i}`,
      worn: true,
      quantity: 1,
      equipped: true,
      isArmor: true,
      armor: {
        locations: a.locations,
        dr: a.dr,
        drCrushing: null,
        typedDr: a.typedDr ?? {},
        flexible: true,
        concealable: true,
        frontOnly: false,
        backOnly: false,
        db: null,
        notes: null,
      },
      weaponData: null,
    })),
  } as unknown as CharacterDetail;
}

describe('DrSummaryCard', () => {
  it('names illegal armor in the readout and damage dialog, and prevents applying injury', () => {
    const character = makeCharacter([
      { dr: 4, locations: ['torso'] },
      { dr: 3, locations: ['torso'] },
    ]);
    const vest = character.inventory[0];
    const shirt = character.inventory[1];
    if (!vest?.armor || !shirt?.armor) throw new Error('missing armor fixtures');
    vest.name = 'Brigandine vest';
    shirt.name = 'Mail shirt';
    vest.armor = { ...vest.armor, flexible: false, concealable: false };
    shirt.armor = { ...shirt.armor, flexible: false, concealable: false };
    const bumpHp = vi.fn();

    render(<DrSummaryCard character={character} canWrite hpMax={10} bumpHp={bumpHp} />);

    expect(screen.getByText(/DR unavailable: resolve overlapping armor layers/)).toHaveTextContent(
      '“Brigandine vest”, “Mail shirt” at Torso, Vitals',
    );
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('—');
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    expect(
      screen.getByText(/Resolve overlapping armor layers in Inventory before applying damage/),
    ).toHaveTextContent('“Brigandine vest”, “Mail shirt” at Torso, Vitals');
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '10' } });
    const unavailable = screen.getByRole('button', { name: 'Damage unavailable' });
    expect(unavailable).toBeDisabled();
    fireEvent.submit(unavailable.closest('form') as HTMLFormElement);
    expect(bumpHp).not.toHaveBeenCalled();
  });

  it('links an armor layer to its inventory anchor', () => {
    const character = makeCharacter([{ dr: 4, locations: ['torso'] }]);
    render(<DrSummaryCard character={character} />);
    expect(screen.getByRole('link', { name: 'Armor 0' })).toHaveAttribute('href', '#inventory-a0');
  });

  it('names and links active DR sources, groups declarations, and filters inactive or other-location DR', () => {
    const character = makeCharacter([]);
    character.effects = [
      {
        sourceKind: 'trait',
        sourceName: 'Iron Skin',
        sourceId: 'trait-iron-skin',
        target: 'dr',
        value: 2,
        active: true,
      },
      {
        sourceKind: 'trait',
        sourceName: 'Iron Skin',
        sourceId: 'trait-iron-skin',
        target: 'dr',
        value: 1,
        active: true,
      },
      {
        sourceKind: 'trait',
        sourceName: 'Dragon Scales',
        sourceId: 'trait-dragon-scales',
        target: 'dr',
        value: 4,
        active: true,
      },
      {
        sourceKind: 'trait',
        sourceName: 'Skull Ward',
        sourceId: 'trait-skull-ward',
        target: 'dr',
        value: 6,
        hitLocation: 'skull',
        active: true,
      },
      {
        sourceKind: 'trait',
        sourceName: 'Inactive Ward',
        sourceId: 'trait-inactive-ward',
        target: 'dr',
        value: 20,
        active: false,
      },
      {
        sourceKind: 'skill',
        sourceName: 'Shield Training',
        sourceId: 'skill-shield-training',
        target: 'dr',
        value: 2,
        active: true,
      },
      {
        sourceKind: 'item',
        sourceName: 'Wardstone',
        sourceId: 'item-wardstone',
        target: 'dr',
        value: 1,
        active: true,
      },
      {
        sourceKind: 'active_effect',
        sourceName: 'Stoneguard Aura',
        sourceId: 'effect-stoneguard',
        target: 'dr',
        value: 1,
        active: true,
      },
    ] as CharacterDetail['effects'];

    render(<DrSummaryCard character={character} />);

    const layers = screen.getByRole('list', { name: 'Protection layers' });
    expect(within(layers).getByRole('link', { name: 'Iron Skin' })).toHaveAttribute(
      'href',
      '#trait-trait-iron-skin',
    );
    expect(within(layers).getByRole('link', { name: 'Dragon Scales' })).toHaveAttribute(
      'href',
      '#trait-trait-dragon-scales',
    );
    expect(within(layers).getByRole('link', { name: 'Shield Training' })).toHaveAttribute(
      'href',
      '#skill-skill-shield-training',
    );
    expect(within(layers).getByRole('link', { name: 'Wardstone' })).toHaveAttribute(
      'href',
      '#inventory-item-wardstone',
    );
    expect(within(layers).getByText('Stoneguard Aura')).toBeVisible();
    expect(within(layers).queryByRole('link', { name: 'Stoneguard Aura' })).not.toBeInTheDocument();
    expect(within(layers).getAllByRole('link', { name: 'Iron Skin' })).toHaveLength(1);
    expect(within(layers).getByRole('link', { name: 'Iron Skin' }).closest('li')).toHaveTextContent(
      '3 DR',
    );
    expect(layers).not.toHaveTextContent('Skull Ward');
    expect(layers).not.toHaveTextContent('Inactive Ward');
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('11');

    fireEvent.click(screen.getByRole('button', { name: /^Skull, DR/ }));
    expect(screen.getByRole('list', { name: 'Protection layers' })).toHaveTextContent('Skull Ward');
  });
  it('combines defense bonus context with damage resistance controls', () => {
    const character = makeCharacter([{ dr: 4, locations: ['torso'] }]);
    character.derived = {
      hp: 10,
      fp: 10,
      dodge: 9,
      basicMove: 5,
      effectiveSt: 10,
    } as CharacterDetail['derived'];
    character.encumbrance = {
      level: 0,
      dodgePenalty: 0,
      moveMultiplier: 1,
      label: 'None',
      ratio: 1,
    } as CharacterDetail['encumbrance'];
    character.skills = [];
    const item = character.inventory[0];
    if (!item?.armor) throw new Error('missing armor fixture');
    item.name = 'Deflect Plate';
    item.armor = { ...item.armor, db: 2, frontOnly: true };
    const onFacingChange = vi.fn();
    render(<DrSummaryCard character={character} onFacingChange={onFacingChange} />);
    expect(screen.getByRole('heading', { name: 'Incoming attack' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Incoming attack' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('table', { name: 'Defenses' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Incoming attack' }));
    expect(screen.queryByRole('table', { name: 'Defenses' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Armor facing')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Incoming attack' }));
    expect(screen.getByRole('table', { name: 'Defenses' })).toBeVisible();
    expect(
      screen
        .getAllByRole('link', { name: 'Deflect Plate' })
        .find((link) => link.closest('p')?.textContent?.includes('Armor DB +2 from Deflect Plate'))
        ?.closest('p'),
    ).toHaveTextContent('Armor DB +2 from Deflect Plate');
    expect(screen.getByText(/Applied to Dodge, Parry, and Block/)).toBeInTheDocument();
    expect(screen.getByLabelText('Armor facing')).toHaveTextContent('Front view');
    expect(screen.queryByRole('combobox', { name: 'Armor facing' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Hit location' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 11' }));
    expect(
      screen.getByText(/Selected defense: Dodge 11 against Torso from the front/),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Rotate to left view' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rotate to back view' }));
    expect(screen.queryByText(/Selected defense: Dodge/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dodge 11' })).toBeVisible();
    expect(onFacingChange).toHaveBeenCalledWith('back');
  });

  it('uses the selected facing for both DR and armor DB', () => {
    const character = makeCharacter([
      { dr: 4, locations: ['torso'] },
      { dr: 2, locations: ['torso'] },
    ]);
    const directional = character.inventory[1];
    if (!directional?.armor) throw new Error('missing directional armor fixture');
    directional.name = 'Front plate';
    directional.armor = { ...directional.armor, frontOnly: true, db: 1 };

    render(<DrSummaryCard character={character} />);
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('6');
    expect(screen.getAllByRole('link', { name: 'Front plate' })[0]?.closest('p')).toHaveTextContent(
      'Armor DB +1 from Front plate',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Rotate to left view' }));
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('4');
    expect(screen.getAllByRole('link', { name: 'Front plate' })[0]?.closest('p')).toHaveTextContent(
      'Armor DB +1 from Front plate',
    );
  });

  it('clears a selected defense when its score changes and after injury is applied', async () => {
    const character = makeCharacter([{ dr: 4, locations: ['torso'] }]);
    character.derived = {
      hp: 10,
      fp: 10,
      dodge: 9,
      basicMove: 5,
      effectiveSt: 10,
    } as CharacterDetail['derived'];
    character.encumbrance = {
      dodgePenalty: 0,
      moveMultiplier: 1,
      label: 'None',
      ratio: 1,
    } as CharacterDetail['encumbrance'];
    character.skills = [];
    const bumpHp = vi.fn();
    const { rerender } = render(
      <DrSummaryCard character={character} canWrite hpMax={10} bumpHp={bumpHp} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dodge 9' }));
    expect(screen.getByText(/Selected defense: Dodge 9/)).toBeVisible();

    const changed = { ...character, derived: { ...character.derived, dodge: 8 } };
    rerender(<DrSummaryCard character={changed} canWrite hpMax={10} bumpHp={bumpHp} />);
    expect(screen.getByRole('button', { name: 'Dodge 8' })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByText(/Selected defense: Dodge/)).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dodge 8' }));
    fireEvent.click(screen.getByRole('button', { name: 'Incoming damage…' }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply −6 HP/ }));
    expect(bumpHp).toHaveBeenCalledWith(-6);
    await waitFor(() =>
      expect(screen.queryByText(/Selected defense: Dodge/)).not.toBeInTheDocument(),
    );
  });

  it('applies a side-specific shield DB to the front and matching side', () => {
    const character = makeCharacter([]);
    character.inventory.push({
      id: 'left-shield',
      name: 'Left Shield',
      equipped: true,
      isArmor: false,
      armor: null,
      weaponData: weaponData.parse({ db: 2, wieldedSide: 'left' }),
    } as CharacterDetail['inventory'][number]);

    render(<DrSummaryCard character={character} />);
    expect(screen.getByRole('link', { name: 'Left Shield' }).closest('p')).toHaveTextContent(
      'Shield DB +2 from Left Shield',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Rotate to right view' }));
    expect(screen.queryByRole('link', { name: 'Left Shield' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rotate to back view' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rotate to left view' }));
    expect(screen.getByRole('link', { name: 'Left Shield' }).closest('p')).toHaveTextContent(
      'Shield DB +2 from Left Shield',
    );
  });

  it.each(['cr', 'imp', 'burn', 'cut', ' CUT '])(
    'only describes severing when destruction uses cutting damage (%s)',
    (type) => {
      render(<DrSummaryCard character={makeCharacter([])} canWrite hpMax={10} bumpHp={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /^Left Arm, DR/ }));
      fireEvent.change(screen.getByLabelText('Damage type'), {
        target: { value: type === ' CUT ' ? '__other' : type },
      });
      if (type === ' CUT ')
        fireEvent.change(screen.getByLabelText('Custom damage type'), { target: { value: type } });
      fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
      fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '20' } });
      const hint = screen.getByText(/body part is destroyed/);
      if (type.trim().toLowerCase() === 'cut')
        expect(hint).toHaveTextContent('severed by cutting damage');
      else expect(hint).not.toHaveTextContent('severed');
      expect(screen.getByRole('button', { name: 'Apply −6 HP' })).toBeEnabled();
    },
  );

  it('blocks damage while linked effects are unavailable, then uses the loaded DR', () => {
    const bumpHp = vi.fn();
    const character = { ...makeCharacter([]), libraryEffectsKnown: false };
    const { rerender } = render(
      <DrSummaryCard character={character} canWrite hpMax={10} bumpHp={bumpHp} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('DR unavailable');
    expect(screen.queryByText('All locations and DR types')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '12' } });
    expect(screen.getByRole('button', { name: 'Damage unavailable' })).toBeDisabled();
    fireEvent.submit(
      screen.getByRole('button', { name: 'Damage unavailable' }).closest('form') as HTMLFormElement,
    );
    expect(bumpHp).not.toHaveBeenCalled();
    rerender(
      <DrSummaryCard
        character={{
          ...character,
          libraryEffectsKnown: true,
          effects: resolveEffects(
            [
              {
                id: 'skin',
                name: 'Skin',
                level: 1,
                libraryEffects: [{ target: 'dr', value: 5, scaling: 'flat' }],
              },
            ],
            [],
            new Set(),
          ),
        }}
        canWrite
        hpMax={10}
        bumpHp={bumpHp}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apply −7 HP' }));
    expect(bumpHp).toHaveBeenCalledWith(-7);
  });

  it('marks illegal armor overlap unavailable and disables incoming injury until the layers are fixed', () => {
    const bumpHp = vi.fn();
    const character = makeCharacter([
      { dr: 4, locations: ['torso'] },
      { dr: 3, locations: ['torso'] },
    ]);
    for (const layer of character.inventory) {
      if (layer.armor) layer.armor = { ...layer.armor, flexible: false, concealable: false };
    }
    render(<DrSummaryCard character={character} canWrite hpMax={10} bumpHp={bumpHp} />);
    expect(screen.getByText(/DR unavailable/)).toHaveTextContent('DR unavailable');
    expect(screen.getByText(/DR unavailable/)).toHaveTextContent('overlapping armor layers');
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '12' } });
    const apply = screen.getByRole('button', { name: 'Damage unavailable' });
    expect(apply).toBeDisabled();
    expect(
      screen.getByText(/Resolve overlapping armor layers in Inventory before applying damage/),
    ).toBeVisible();
    fireEvent.submit(apply.closest('form') as HTMLFormElement);
    expect(bumpHp).not.toHaveBeenCalled();
  });

  it('stacks rigid armor and applies injury when the campaign waives the layering rules', () => {
    const bumpHp = vi.fn();
    const character = makeCharacter([
      { dr: 4, locations: ['torso'] },
      { dr: 3, locations: ['torso'] },
    ]);
    for (const layer of character.inventory) {
      if (layer.armor) layer.armor = { ...layer.armor, flexible: false, concealable: false };
    }
    character.houseRules = campaignHouseRules.parse({ armorLayeringLimits: false });
    render(<DrSummaryCard character={character} canWrite hpMax={20} bumpHp={bumpHp} />);
    expect(screen.queryByText(/DR unavailable/)).toBeNull();
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('7');
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    expect(screen.queryByText(/Resolve overlapping armor layers/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '12' } });
    expect(screen.getByText(/12 .* − DR 7/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Apply −\d+ HP$/ }));
    expect(bumpHp).toHaveBeenCalled();
  });

  it.each([
    ['arm_left', 6],
    ['hand_right', 4],
  ] as const)('caps actual HP loss for a destroyed %s', async (location, cap) => {
    const character = makeCharacter([]);
    character.id = '0193b3c0-f1f0-7000-8000-00000000d046';
    character.derived = { hp: 10, fp: 10 } as CharacterDetail['derived'];
    character.combat = null;
    function Sheet() {
      const patch = useCombatPatch(character);
      const pools = usePoolBumpers(character, true, patch);
      return <DrSummaryCard character={character} canWrite hpMax={10} bumpHp={pools.bumpHp} />;
    }
    render(<Sheet />);
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(`^${locationLabel(location)}, DR`) }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '20' } });
    expect(screen.getByText(/20 injury; capped/)).toBeInTheDocument();
    expect(screen.getByText(/body part is destroyed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `Apply −${cap} HP` }));
    await waitFor(async () =>
      expect((await getLocalDb().characterCombat.get(character.id))?.currentHp).toBe(10 - cap),
    );
    expect((await getLocalDb().outbox.toArray())[0]?.attemptedValue).toBe(10 - cap);
  });

  it.each([
    ['torso', false, 'cr', '', 5, 1],
    ['skull', false, 'cr', '', 9, 0],
    ['torso', true, 'cut', '2', 9, 1],
    ['eye', false, 'cr', '', 0, 24],
  ] as const)(
    'displays effective DR and applies actual HP loss at %s (armor %s)',
    async (location, armored, type, divisor, dr, injury) => {
      const character = makeCharacter(
        armored ? [{ dr: 4, locations: ['torso'], typedDr: { cut: 5 } }] : [],
      );
      character.id = '0193b3c0-f1f0-7000-8000-00000000d044';
      character.derived = { hp: 30, fp: 10 } as CharacterDetail['derived'];
      character.combat = null;
      character.effects = resolveEffects(
        [
          {
            id: 'skin',
            name: 'Skin',
            level: 1,
            libraryEffects: [
              { target: 'dr', value: 5, scaling: 'flat' },
              { target: 'dr', value: 2, scaling: 'flat', hitLocation: 'skull' },
              { target: 'dr', value: 10, scaling: 'flat', conditionGroup: 'shield' },
            ],
          },
        ],
        [],
        new Set(),
      );
      function Sheet() {
        const patch = useCombatPatch(character);
        const { bumpHp } = usePoolBumpers(character, true, patch);
        return <DrSummaryCard character={character} canWrite hpMax={30} bumpHp={bumpHp} />;
      }
      render(<Sheet />);
      const label = location === 'torso' ? 'Torso' : location === 'skull' ? 'Skull' : 'Eye';
      if (dr > 0)
        expect(screen.getAllByRole('button', { name: `${label}, DR ${dr}` })).toHaveLength(1);
      fireEvent.change(screen.getByLabelText('Damage type'), { target: { value: type } });
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(`^${locationLabel(location)}, DR`) }),
      );
      if (divisor)
        fireEvent.change(screen.getByLabelText('Armor penetration'), {
          target: { value: divisor },
        });
      fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
      fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '6' } });
      const apply = screen.getByRole('button', { name: `Apply −${injury} HP` });
      if (injury === 0) {
        expect(apply).toBeDisabled();
        expect(await getLocalDb().outbox.count()).toBe(0);
      } else {
        fireEvent.click(apply);
        await waitFor(async () =>
          expect((await getLocalDb().characterCombat.get(character.id))?.currentHp).toBe(
            30 - injury,
          ),
        );
        expect((await getLocalDb().outbox.toArray())[0]).toMatchObject({
          fieldPath: 'currentHp',
          attemptedValue: 30 - injury,
        });
      }
    },
  );

  it('shows natural skull protection when no equipped armor exists', () => {
    render(<DrSummaryCard character={{ id: 'c', inventory: [] } as unknown as CharacterDetail} />);
    expect(screen.getByRole('button', { name: 'Skull, DR 2' })).toBeVisible();
  });

  it('aggregates and displays DR per hit location', () => {
    render(
      <DrSummaryCard
        character={makeCharacter([
          { dr: 2, locations: ['torso'] },
          { dr: 3, locations: ['torso', 'arm_left'] },
        ])}
      />,
    );
    expect(screen.getAllByRole('button', { name: /^Torso, DR/ })).toHaveLength(1);
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('5');
    expect(screen.getAllByRole('button', { name: 'Left Arm, DR 3' })).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Protection layers' })).toHaveTextContent('3 DR');
  });

  it('nests Fortify DR under base armor and identifies the highest-only winner', () => {
    const character = makeCharacter([{ dr: 3, locations: ['torso'] }]);
    const armor = character.inventory[0];
    if (!armor?.armor) throw new Error('missing armor fixture');
    armor.baseArmor = { ...armor.armor, dr: 3 };
    armor.armor = { ...armor.armor, dr: 6 };
    armor.enchantmentBreakdown = [
      {
        sourceName: 'Armor 0: Fortify I',
        target: 'dr',
        value: 1,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: true,
      },
      {
        sourceName: 'Armor 0: Fortify III',
        target: 'dr',
        value: 1,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: false,
      },
      {
        sourceName: 'Armor 0: Fortify III',
        target: 'dr',
        value: 2,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: false,
      },
    ];

    render(<DrSummaryCard character={character} />);

    const breakdown = screen.getByRole('list', { name: 'Armor 0 DR breakdown' });
    expect(breakdown).toHaveTextContent('Base armor3 DR');
    expect(within(breakdown).getByText('Fortify I').closest('li')).toHaveTextContent(
      /suppressed — Fortify III wins.*\+1 DR/,
    );
    const applied = within(breakdown).getByText('Fortify III').closest('li');
    expect(applied).toHaveTextContent(/\+3 DR/);
    expect(applied).not.toHaveTextContent('winning');
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('6');
  });

  it('shows which armor layer wins a highest-only Fortify conflict', () => {
    const character = makeCharacter([
      { dr: 5, locations: ['torso'] },
      { dr: 3, locations: ['torso'] },
    ]);
    const coif = character.inventory[0];
    const hat = character.inventory[1];
    if (!coif?.armor || !hat?.armor) throw new Error('missing armor fixtures');
    coif.baseArmor = { ...coif.armor, dr: 2 };
    hat.baseArmor = { ...hat.armor, dr: 1 };
    coif.enchantmentBreakdown = [
      {
        sourceName: 'Armor 0: Fortify',
        target: 'dr',
        value: 3,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: false,
      },
    ];
    hat.enchantmentBreakdown = [
      {
        sourceName: 'Armor 1: Fortify',
        target: 'dr',
        value: 2,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: false,
      },
    ];

    render(<DrSummaryCard character={character} />);

    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('6');
    const applied = within(screen.getByRole('list', { name: 'Armor 0 DR breakdown' }))
      .getByText('Fortify')
      .closest('li');
    expect(applied).toHaveTextContent(/\+3 DR/);
    expect(applied).not.toHaveTextContent('winning');
    expect(
      within(screen.getByRole('list', { name: 'Armor 1 DR breakdown' }))
        .getByText('Fortify')
        .closest('li'),
    ).toHaveTextContent(/suppressed — Armor 0: Fortify wins.*\+2 DR/);
    expect(screen.getByRole('list', { name: 'Protection layers' })).toHaveTextContent(
      /Armor 0.*5 DR.*Armor 1.*1 DR/,
    );
  });

  it('does not mislabel effective DR when the base armor snapshot is unavailable', () => {
    const character = makeCharacter([{ dr: 6, locations: ['torso'] }]);
    const armor = character.inventory[0];
    if (!armor) throw new Error('missing armor fixture');
    armor.enchantmentBreakdown = [
      {
        sourceName: 'Armor 0: Fortify III',
        target: 'dr',
        value: 3,
        active: true,
        stackingKey: 'fortify',
        suppressedByStacking: false,
      },
    ];

    render(<DrSummaryCard character={character} />);

    const breakdown = screen.getByRole('list', { name: 'Armor 0 DR breakdown' });
    expect(breakdown).toHaveTextContent('Base armor unavailable');
    expect(breakdown).not.toHaveTextContent('Base armor6 DR');
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('6');
  });

  it('keeps effective DR when a partial payload omits the enchantment breakdown', () => {
    const character = makeCharacter([{ dr: 5, locations: ['torso'] }]);
    const armor = character.inventory[0];
    if (!armor?.armor) throw new Error('missing armor fixture');
    armor.baseArmor = { ...armor.armor, dr: 2 };

    render(<DrSummaryCard character={character} />);

    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('5');
    expect(screen.getByRole('list', { name: 'Protection layers' })).toHaveTextContent(
      'Armor 05 DR',
    );
  });

  it.each([
    ['cr', 3],
    ['cut', 1],
  ] as const)('explains the zero floor for negative enchantment DR using %s DR', (type, baseDr) => {
    const character = makeCharacter([{ dr: 3, locations: ['torso'], typedDr: { cut: 1 } }]);
    const armor = character.inventory[0];
    if (!armor?.armor) throw new Error('missing armor fixture');
    armor.baseArmor = { ...armor.armor };
    armor.armor = {
      ...armor.armor,
      dr: 0,
      typedDr: { ...armor.armor.typedDr, cut: 0 },
    };
    armor.enchantmentBreakdown = [
      {
        sourceName: 'Armor 0: Frailty',
        target: 'dr',
        value: -5,
        active: true,
        stackingKey: null,
        suppressedByStacking: false,
      },
    ];

    render(<DrSummaryCard character={character} />);
    fireEvent.change(screen.getByLabelText('Damage type'), { target: { value: type } });

    const breakdown = screen.getByRole('list', { name: 'Armor 0 DR breakdown' });
    expect(breakdown).toHaveTextContent(`Base armor${baseDr} DR`);
    expect(breakdown).toHaveTextContent('Frailty-5 DR');
    expect(breakdown).toHaveTextContent(`Minimum DR floor+${5 - baseDr} DR`);
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('0');
  });

  it('resolves incoming damage through DR and applies injury to HP', () => {
    const bumpHp = vi.fn();
    // Torso DR 4; 12 cut => 8 penetrating × 1.5 = 12 injury.
    render(
      <DrSummaryCard
        character={makeCharacter([{ dr: 4, locations: ['torso'] }])}
        canWrite
        hpMax={10}
        bumpHp={bumpHp}
      />,
    );

    // Type defaults to 'cr'; switch to cut for the ×1.5 multiplier.
    const typeSelect = screen.getByLabelText('Damage type');
    fireEvent.change(typeSelect as HTMLElement, { target: { value: 'cut' } });
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '12' } });

    const apply = screen.getByRole('button', { name: /Apply −12 HP/ });
    fireEvent.click(apply);
    expect(bumpHp).toHaveBeenCalledWith(-12);
  });

  it('shows the winning armor DB as defense information without reducing injury', () => {
    const bumpHp = vi.fn();
    const character = makeCharacter([
      { dr: 0, locations: ['torso'] },
      { dr: 0, locations: ['torso'] },
    ]);
    const first = character.inventory[0];
    const second = character.inventory[1];
    if (!first?.armor || !second?.armor) throw new Error('missing armor fixture');
    first.name = 'Deflect Coat';
    first.armor = { ...first.armor, db: 1, flexible: true, concealable: true };
    second.name = 'Deflect Plate';
    second.armor = { ...second.armor, db: 3 };
    render(<DrSummaryCard character={character} canWrite hpMax={20} bumpHp={bumpHp} />);
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '10' } });
    expect(screen.getByText(/Armor DB 3 \(Deflect Plate\).*defense only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply −10 HP' }));
    expect(bumpHp).toHaveBeenCalledWith(-10);
  });

  it('offers no incoming-damage button without write access', () => {
    render(<DrSummaryCard character={makeCharacter([{ dr: 4, locations: ['torso'] }])} />);
    expect(screen.queryByRole('button', { name: /Incoming damage/ })).not.toBeInTheDocument();
  });

  it('skips unequipped armor', () => {
    const character = {
      id: 'c',
      inventory: [
        {
          id: 'a0',
          name: 'Unequipped',
          equipped: false,
          isArmor: true,
          armor: {
            locations: ['torso'],
            dr: 10,
            drCrushing: null,
            typedDr: {},
            flexible: false,
            frontOnly: false,
            backOnly: false,
            db: null,
            notes: null,
          },
          weaponData: null,
        },
      ],
    } as unknown as CharacterDetail;
    render(<DrSummaryCard character={character} />);
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('0');
    expect(screen.getAllByRole('button', { name: 'Skull, DR 2' })).toHaveLength(1);
  });

  it('shows typed DR overrides on the graphical armor map', () => {
    render(
      <DrSummaryCard
        character={makeCharacter([{ dr: 4, locations: ['torso'], typedDr: { cut: 7, imp: 10 } }])}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'Torso, DR 4' })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Damage type'), { target: { value: 'cut' } });
    expect(screen.getAllByRole('button', { name: 'Torso, DR 7' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Vitals, DR 7' })).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Damage type'), { target: { value: 'imp' } });
    expect(screen.getAllByRole('button', { name: 'Torso, DR 10' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Vitals, DR 10' })).toHaveLength(1);
  });

  it('resolves typed DR through the incoming-damage dialog', () => {
    const bumpHp = vi.fn();
    // Torso base DR 4, cut override 6: 12 cut => 6 penetrating × 1.5 = 9 injury.
    render(
      <DrSummaryCard
        character={makeCharacter([{ dr: 4, locations: ['torso'], typedDr: { cut: 6 } }])}
        canWrite
        hpMax={10}
        bumpHp={bumpHp}
      />,
    );
    const typeSelect = screen.getByLabelText('Damage type');
    fireEvent.change(typeSelect as HTMLElement, { target: { value: 'cut' } });
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '12' } });
    // Base DR is 4 but the cut override stops 6 — the breakdown shows DR 6.
    expect(screen.getByText(/− DR 6 →/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply −9 HP/ })).toBeInTheDocument();
  });
});

it.each([
  [true, '2', 7, 52],
  [false, '2', 4, 64],
  [true, 'ignore', 5, 60],
  [false, 'ignore', 0, 80],
] as const)(
  'keeps the map and actual HP outbox consistent with house rule %s and divisor %s',
  async (enabled, divisor, dr, injury) => {
    const character = makeCharacter([{ dr: 4, locations: ['skull'] }]);
    character.id = '0193b3c0-f1f0-7000-8000-00000000d048';
    character.derived = { hp: 100, fp: 10 } as CharacterDetail['derived'];
    character.combat = null;
    character.houseRules = campaignHouseRules.parse({ protectNaturalDr: enabled });
    character.effects = resolveEffects(
      [
        {
          id: 'skin',
          name: 'Tough Skin',
          level: 1,
          libraryEffects: [{ target: 'dr', value: 3, scaling: 'flat' }],
        },
      ],
      [],
      new Set(),
    );
    function Sheet() {
      const patch = useCombatPatch(character);
      const pools = usePoolBumpers(character, true, patch);
      return <DrSummaryCard character={character} canWrite hpMax={100} bumpHp={pools.bumpHp} />;
    }
    render(<Sheet />);
    fireEvent.click(screen.getByRole('button', { name: /^Skull, DR/ }));
    fireEvent.change(screen.getByLabelText('Armor penetration'), { target: { value: divisor } });
    expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent(String(dr));
    expect(screen.getAllByRole('button', { name: `Skull, DR ${dr}` })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
    fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: `Apply −${injury} HP` }));
    await waitFor(async () =>
      expect((await getLocalDb().characterCombat.get(character.id))?.currentHp).toBe(100 - injury),
    );
    expect((await getLocalDb().outbox.toArray())[0]?.attemptedValue).toBe(100 - injury);
  },
);

it('defaults the natural DR house rule on and updates both views when campaign rules change', () => {
  const bumpHp = vi.fn();
  const character = { id: 'c', inventory: [] } as unknown as CharacterDetail;
  const view = render(<DrSummaryCard character={character} canWrite hpMax={10} bumpHp={bumpHp} />);
  fireEvent.click(screen.getByRole('button', { name: /^Skull, DR/ }));
  fireEvent.change(screen.getByLabelText('Armor penetration'), { target: { value: 'ignore' } });
  expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('2');
  fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
  fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '3' } });
  expect(screen.getByRole('button', { name: 'Apply −4 HP' })).toBeEnabled();
  view.rerender(
    <DrSummaryCard
      character={{
        ...character,
        houseRules: campaignHouseRules.parse({ protectNaturalDr: false }),
      }}
      canWrite
      hpMax={10}
      bumpHp={bumpHp}
    />,
  );
  expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('0');
  expect(screen.getByRole('button', { name: 'Apply −12 HP' })).toBeEnabled();
});

it('blocks damage when campaign rules are not yet known', () => {
  const bumpHp = vi.fn();
  render(
    <DrSummaryCard
      character={{ ...makeCharacter([]), houseRulesKnown: false }}
      canWrite
      hpMax={10}
      bumpHp={bumpHp}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Incoming damage/ }));
  fireEvent.change(screen.getByLabelText('Basic damage'), { target: { value: '10' } });
  const button = screen.getByRole('button', { name: 'Damage unavailable' });
  expect(button).toBeDisabled();
  fireEvent.submit(button.closest('form') as HTMLFormElement);
  expect(bumpHp).not.toHaveBeenCalled();
});

it('shows fractional-divisor minimum DR and removes skull protection for toxic damage', () => {
  render(<DrSummaryCard character={makeCharacter([])} />);
  fireEvent.change(screen.getByLabelText('Armor penetration'), { target: { value: '0.5' } });
  expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('1');
  expect(screen.getByText(/Unprotected target: DR 1/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Skull, DR/ }));
  fireEvent.change(screen.getByLabelText('Damage type'), { target: { value: 'tox' } });
  expect(screen.getByLabelText('Selected effective DR')).toHaveTextContent('1');
  expect(screen.queryByText('Natural skull protection')).not.toBeInTheDocument();
});
