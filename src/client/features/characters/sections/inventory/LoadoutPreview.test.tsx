import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  type CharacterDetailInput,
  buildCharacterDetail,
} from '../../../../../shared/domain/characterDetail.ts';
import { planLoadoutSwitch } from '../../../../../shared/domain/loadouts.ts';
import { characterCreate } from '../../../../../shared/schemas/character.ts';
import { libraryMechanics } from '../../../../../shared/schemas/libraryMechanics.ts';
import type { LoadoutEntry } from '../../../../../shared/schemas/loadout.ts';
import { type LocalCharacterInventory, getLocalDb, resetLocalDb } from '../../../../db/dexie.ts';
import { type EffectAwareCharacterDetail, useCharacterDetail } from '../../useCharacterDetail.ts';
import { LoadoutPreview, LoadoutThreshold } from './LoadoutPreview.tsx';
import { describeSwitch, withStackKeys } from './loadoutPresentation.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const dates = { createdAt: NOW, updatedAt: NOW, revision: 1 };
const hero = {
  ...characterCreate.parse({
    name: 'Ash',
    st: 9,
    tempEffects: [{ id: 'manual', name: 'Might', mods: { st: 1 } }],
  }),
  ...dates,
  id: 'hero',
  ownerId: 'owner',
  campaignId: null,
  height: null,
  weight: null,
  age: null,
  birthdate: null,
  appearance: null,
  dismissedWarnings: [],
};

function item(
  id: string,
  weightLbs: number,
  fields: Partial<LocalCharacterInventory> = {},
): LocalCharacterInventory {
  return {
    ...dates,
    id,
    characterId: hero.id,
    name: id,
    weightLbs,
    quantity: 1,
    cost: 0,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: true,
    equipped: false,
    isContainer: false,
    hideawayCapacityLbs: 0,
    weightReductionPercent: 0,
    isArmor: false,
    armor: null,
    weaponData: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
    libraryItemId: null,
    ...fields,
  };
}

function sheet(inventory: LocalCharacterInventory[], fields: Partial<CharacterDetailInput> = {}) {
  return buildCharacterDetail({
    character: hero,
    inventory,
    campaign: null,
    combat: null,
    skills: [],
    spells: [],
    languages: [],
    techniques: [],
    traits: [],
    ...fields,
  });
}

function plan(character: EffectAwareCharacterDetail, itemIds: LoadoutEntry[]) {
  let created = 0;
  return planLoadoutSwitch(
    withStackKeys(character.inventory),
    { id: 'combat', name: 'Combat', itemIds },
    null,
    NOW,
    () => `created-${++created}`,
  );
}

describe('Loadout preview', () => {
  it('counts only the carried part of a split stack', () => {
    const character = sheet([item('coins', 0.25, { quantity: 200 })]);
    const change = plan(character, [
      { itemId: 'coins', action: 'carry', quantity: 20, location: 'Bank' },
    ]);
    render(<LoadoutPreview character={character} plan={change} />);
    expect(screen.getByText('50 lb → 5 lb')).toBeVisible();
    expect(screen.getByText('Medium → None')).toBeVisible();
    expect(describeSwitch('Equipped Combat', change, character)).toBe(
      'Equipped Combat: 1 stack split. Encumbrance now None.',
    );
  });

  it('counts a stashed pack with its contents, extracting a weapon and preserving the current sheet', () => {
    const character = sheet([
      item('pack', 4, { isContainer: true, hideawayCapacityLbs: 3 }),
      item('supplies', 8, { parentId: 'pack', quantity: 2 }),
      item('sword', 5, { parentId: 'pack' }),
      item('mail', 26),
    ]);
    const change = plan(character, [
      { itemId: 'pack', action: 'stash', location: 'Camp' },
      'sword',
      'missing',
    ]);
    render(
      <>
        <LoadoutThreshold encumbrance={character.encumbrance} />
        <LoadoutPreview character={character} plan={change} />
      </>,
    );
    expect(screen.getByText('Remove 8 lb to reach Light.')).toBeVisible();
    expect(screen.getByText('48 lb → 31 lb')).toBeVisible();
    expect(screen.getByText('(−17 lb)')).toBeVisible();
    expect(screen.getByText('Medium → Light')).toBeVisible();
    expect(screen.getByText('Remove 11 lb to reach None.')).toBeVisible();
    expect(screen.getByText('Move')).toHaveTextContent('Move 3 → 4');
    expect(screen.getByText('Dodge')).toHaveTextContent('Dodge 6 → 7');
    expect(describeSwitch('Equipped Combat', change, character)).toBe(
      'Equipped Combat: 1 equipped, 1 stashed, 1 moved. Skipped 1 missing item. Encumbrance now Light.',
    );
    expect(character.inventory.find((row) => row.id === 'sword')).toMatchObject({
      parentId: 'pack',
      equipped: false,
    });
  });

  it('activates Lighten and Deflect only when worn and updates results when the instruction changes', () => {
    const armor = item('mail', 40, {
      isArmor: true,
      armor: { locations: ['torso'], dr: 3 },
      enchantments: [
        {
          spellName: 'Blessing',
          spellLevel: 15,
          mechanics: {
            applicability: 'armor',
            stackingPolicy: { kind: 'stack' },
            levels: [],
            effects: [
              { target: 'weight_reduction_percent', value: 50 },
              { target: 'db', value: 1 },
            ],
          },
        },
      ],
    });
    const character = sheet([armor]);
    const view = render(
      <LoadoutPreview character={character} plan={plan(character, ['mail'])} compact />,
    );
    expect(screen.getByText('20 lb')).toBeVisible();
    expect(screen.getByText('None')).toBeVisible();
    expect(screen.getByText('0 lb remaining before Light.')).toBeVisible();
    expect(screen.getByText('Move 5')).toBeVisible();
    expect(screen.getByText('Dodge 9 (front)')).toBeVisible();
    const wearing = sheet([{ ...armor, equipped: true }]);
    view.rerender(
      <LoadoutPreview
        character={wearing}
        plan={plan(wearing, [{ itemId: 'mail', action: 'carry' }])}
        compact
      />,
    );
    expect(screen.getByText('40 lb')).toBeVisible();
    expect(screen.getByText('(+20 lb)')).toBeVisible();
    expect(screen.getByText('Light')).toBeVisible();
    expect(screen.getByText('Dodge 7')).toBeVisible();
  });

  it('disables weight magic without mana, applies fatigue before shield DB and honors unavailable defenses', () => {
    const character = sheet(
      [
        item('pack', 3, { isContainer: true, hideawayCapacityLbs: 30 }),
        item('gear', 18, { parentId: 'pack' }),
        item('shield', 45, { weightReductionPercent: 50, weaponData: { db: 2 } }),
      ],
      {
        campaign: { pointTarget: null, disadvantageCap: null, quirkCap: null, manaLevel: 'none' },
        combat: {
          ...dates,
          id: 'state',
          characterId: hero.id,
          currentHp: 9,
          currentFp: 2,
          posture: 'standing',
          conditions: [],
          maneuver: null,
        },
      },
    );
    const change = plan(character, ['shield']);
    const view = render(<LoadoutPreview character={character} plan={change} compact />);
    expect(screen.getByText('66 lb')).toBeVisible();
    expect(screen.getByText('Heavy')).toBeVisible();
    expect(screen.getByText('Move 1')).toBeVisible();
    expect(screen.getByText('Dodge 5 (front)')).toBeVisible();
    if (!character.combat) throw new Error('Expected combat state');
    view.rerender(
      <LoadoutPreview
        character={{ ...character, combat: { ...character.combat, maneuver: 'All-Out Attack' } }}
        plan={change}
        compact
      />,
    );
    expect(screen.getByText('Dodge —')).toBeVisible();
    expect(screen.getByText('All-Out Attack: no active defenses')).toBeVisible();
  });

  it('withholds provisional results and identifies the missing linked rule', () => {
    const character = sheet([item('pack', 43)]);
    render(
      <LoadoutPreview
        character={{
          ...character,
          libraryEffectsKnown: false,
          unavailableMechanics: [{ id: 'trait', name: 'Lifting ST', kind: 'trait' }],
        }}
        plan={plan(character, ['pack'])}
      />,
    );
    expect(
      screen.getByText(
        'Loadout preview unavailable. Linked rules are unavailable for trait “Lifting ST”.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/43 lb|Medium|Move|Dodge/)).not.toBeInTheDocument();
  });

  it('re-evaluates skill benefits unlocked by equipment against the same live sheet, without saving', async () => {
    await resetLocalDb();
    const db = getLocalDb();
    await db.characters.put(hero);
    const sourceId = '0193b3c0-f1f0-7000-8000-00000000e012';
    await db.characterSkills.put({
      ...dates,
      id: 'skill',
      characterId: hero.id,
      name: 'Hiking',
      attribute: 'HT',
      difficulty: 'A',
      points: 2,
      specialization: null,
      techLevel: null,
      notes: null,
      librarySkillId: sourceId,
      libraryMechanics: libraryMechanics.parse({
        sourceId,
        campaignId: null,
        sourceRevision: 1,
        effects: [],
        skillRules: {
          techLevelPolicy: { kind: 'not_applicable' },
          prerequisites: null,
          defaults: null,
          groups: [],
          tags: [],
          procedures: {
            benefits: [
              {
                id: 'strong',
                label: 'Strong back',
                when: { minimumAbsoluteLevel: 11 },
                effects: [{ target: 'st', value: 5, scaling: 'flat' }],
              },
            ],
          },
        },
      }),
    });
    await db.characterInventory.put(
      item('harness', 31, {
        enchantments: [
          {
            spellName: 'Trailblazer',
            spellLevel: 18,
            mechanics: {
              applicability: 'any',
              stackingPolicy: { kind: 'stack' },
              levels: [],
              effects: [{ target: 'skill', skillName: 'Hiking', value: 2 }],
            },
          },
        ],
      }),
    );
    const { result } = renderHook(() => useCharacterDetail(hero.id));
    await waitFor(() => expect(result.current?.skills[0]?.effectiveLevel).toBe(10));
    const character = result.current;
    if (!character) throw new Error('Expected the live character');
    render(<LoadoutPreview character={character} plan={plan(character, ['harness'])} />);
    expect(screen.getByText('Light → None')).toBeVisible();
    expect(screen.getByText('14 lb remaining before Light.')).toBeVisible();
    expect(await db.characterInventory.get('harness')).toMatchObject({ equipped: false });
    expect(await db.outbox.count()).toBe(0);
  });
});
