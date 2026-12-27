import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { activeEffectDefinitionCreate } from '../schemas/activeEffects.ts';
import {
  type LibraryYamlDoc,
  libraryEnchantmentCreate,
  libraryItemCreate,
  libraryLanguageCreate,
  libraryPortableFieldManifest,
  librarySkillCreate,
  librarySpellCreate,
  libraryStyleCreate,
  libraryTechniqueCreate,
  libraryTraitCreate,
  libraryYamlDoc,
} from '../schemas/campaignLibrary.ts';
import { libraryModifierCreate, librarySourceCreate } from '../schemas/libraryMetadata.ts';
import { libraryManeuverCreate } from '../schemas/maneuver.ts';
import { libraryRaceCreate } from '../schemas/race.ts';
import {
  LIBRARY_YAML_MAX_BYTES,
  LibraryYamlError,
  emitLibraryYaml,
  parseLibraryYaml,
  sourceScopedLibrary,
} from './library.ts';
import { portableLibraryEntry } from './sourceReferences.ts';

it('keeps the ordinary sample Backpack capacity separate from magical Hideaway weight reduction', () => {
  const source = readFileSync(
    new URL('../../../bootstrap/sample_library.yaml', import.meta.url),
    'utf8',
  );
  const doc = parseLibraryYaml(source);
  const backpack = doc.library.items.find((item) => item.name === 'Backpack');
  expect(backpack).toMatchObject({
    weightLbs: 3,
    cost: 60,
    isContainer: true,
    hideawayCapacityLbs: 0,
  });
  expect(backpack?.description).toContain('40 lb ordinary storage capacity');
});

it('packages selected sourcebooks and retains explicit GM restrictions', () => {
  const doc = parseLibraryYaml(
    emitLibraryYaml({
      scope: { kind: 'sources', sourceKeys: ['alpha'] },
      sources: [
        { key: 'alpha', name: 'Alpha', abbreviation: 'A', priority: 100 },
        { key: 'beta', name: 'Beta', abbreviation: 'B', priority: 100 },
      ],
      traits: [
        {
          ...libraryTraitCreate.parse({ name: 'Secret', kind: 'advantage', restricted: true }),
          sourceKey: 'alpha',
        } as LibraryYamlDoc['library']['traits'][number],
        {
          ...libraryTraitCreate.parse({ name: 'Public', kind: 'advantage' }),
          sourceKey: 'beta',
        } as LibraryYamlDoc['library']['traits'][number],
      ],
      skills: [],
      spells: [],
      items: [],
      languages: [],
      techniques: [],
      styles: [],
    }),
  );
  const selected = sourceScopedLibrary(doc.library, ['alpha']);
  expect(selected.sources?.map((source) => source.key)).toEqual(['alpha']);
  expect(selected.traits.map((trait) => trait.name)).toEqual(['Secret']);
  expect(selected.traits[0]?.restricted).toBe(true);
  expect(() => sourceScopedLibrary(doc.library, ['missing'])).toThrow('missing its source record');
});

describe('library portability field manifest', () => {
  it('exhaustively matches every portable schema shape', () => {
    const shapes = {
      campaign: libraryYamlDoc.shape.campaign.unwrap().shape,
      sources: librarySourceCreate.shape,
      modifiers: libraryModifierCreate.shape,
      activeEffects: activeEffectDefinitionCreate.shape,
      maneuvers: libraryManeuverCreate.shape,
      traits: libraryTraitCreate.shape,
      skills: librarySkillCreate.shape,
      spells: librarySpellCreate.shape,
      items: libraryItemCreate.shape,
      enchantments: libraryEnchantmentCreate.shape,
      languages: libraryLanguageCreate.shape,
      techniques: libraryTechniqueCreate.shape,
      styles: libraryStyleCreate.shape,
    };
    for (const key of Object.keys(shapes) as (keyof typeof shapes)[]) {
      expect(Object.keys(libraryPortableFieldManifest[key]).sort()).toEqual(
        Object.keys(shapes[key]).sort(),
      );
    }
  });
});

it('keeps absent and explicitly empty maneuver sections distinct in canonical YAML', () => {
  const legacy = parseLibraryYaml('version: 15\nlibrary: {}');
  expect(parseLibraryYaml(emitLibraryYaml(legacy.library)).library.maneuvers).toBeUndefined();
  const optedIn = { ...legacy.library, maneuvers: [] };
  expect(parseLibraryYaml(emitLibraryYaml(optedIn)).library.maneuvers).toEqual([]);
});

it('round-trips mechanical enchantment definitions and portable owned snapshots', () => {
  const definition = libraryEnchantmentCreate.parse({
    name: 'Fortify',
    description: 'Reinforces armor.',
    source: 'M66',
    tags: ['armor'],
    applicability: 'armor',
    effects: [{ target: 'dr', value: 1 }],
    levels: [{ level: 2, label: 'Greater', effects: [{ target: 'dr', value: 2 }] }],
    stackingPolicy: { kind: 'highest', key: 'fortify' },
  });
  const yaml = emitLibraryYaml({
    traits: [],
    skills: [],
    spells: [],
    items: [
      {
        name: 'Enchanted mail',
        enchantments: [
          {
            spellName: definition.name,
            definitionId: '01990000-0000-7000-8000-000000000001',
            definitionRevision: 7,
            definitionSource: definition.source,
            level: 2,
            mechanics: {
              applicability: definition.applicability,
              effects: definition.effects,
              levels: definition.levels,
              stackingPolicy: definition.stackingPolicy,
            },
          },
        ],
      } as unknown as LibraryYamlDoc['library']['items'][number],
    ],
    languages: [],
    techniques: [],
    styles: [],
    enchantments: [definition],
  });
  expect(yaml).toContain('version: 16');
  expect(yaml).not.toContain('definitionId');
  const parsed = parseLibraryYaml(yaml).library;
  expect(parsed.enchantments).toEqual([definition]);
  expect(parsed.items[0]?.enchantments[0]).toMatchObject({
    spellName: 'Fortify',
    level: 2,
    definitionRevision: 7,
    mechanics: { applicability: 'armor', stackingPolicy: { kind: 'highest', key: 'fortify' } },
  });
});

it('round-trips v15 racial profiles and keeps source-scoped race and lens entries together', () => {
  const portableRace = portableLibraryEntry(libraryRaceCreate);
  const race = portableRace.parse({
    key: 'stonekin',
    name: 'Stonekin',
    sourceKey: 'alpha',
    source: 'Fantasy, p. 106',
    points: 25,
    attributeModifiers: { st: 2, hp: 1, sizeModifier: 1 },
    traits: [{ key: 'night-vision', name: 'Night Vision', points: 2, level: 2 }],
    skills: [
      {
        key: 'stonecraft',
        name: 'Stonecraft',
        attribute: 'IQ',
        difficulty: 'A',
        points: 2,
      },
    ],
    variants: [{ key: 'deep', name: 'Deep Stonekin', points: 5, attributeModifiers: { ht: 1 } }],
    forms: [
      { key: 'granite', name: 'Granite Form', features: ['Cannot speak while transformed.'] },
    ],
    tags: ['underground'],
  });
  const lens = portableRace.parse({
    key: 'abyssal',
    name: 'Abyssal',
    sourceKey: 'alpha',
    kind: 'lens',
    compatibleRaceKeys: ['stonekin'],
    removesTraits: ['night-vision'],
    traits: [{ key: 'dark-vision', name: 'Dark Vision', points: 25 }],
  });
  const other = portableRace.parse({
    key: 'moonfolk',
    name: 'Moonfolk',
    sourceKey: 'beta',
  });
  const first = emitLibraryYaml({
    scope: { kind: 'sources', sourceKeys: ['alpha'] },
    sources: [
      { key: 'alpha', name: 'Alpha', abbreviation: 'A', priority: 100 },
      { key: 'beta', name: 'Beta', abbreviation: 'B', priority: 100 },
    ],
    traits: [],
    skills: [],
    spells: [],
    items: [],
    languages: [],
    techniques: [],
    styles: [],
    races: [race, lens, other],
  });
  expect(first).toContain('version: 16');
  const parsed = parseLibraryYaml(first);
  const selected = sourceScopedLibrary(parsed.library, ['alpha']);
  expect(selected.races?.map((entry) => entry.key)).toEqual(['abyssal', 'stonekin']);
  expect(selected.races?.[1]?.variants[0]?.attributeModifiers).toEqual({ ht: 1 });
  expect(selected.races?.[0]?.removesTraits).toEqual(['night-vision']);

  const second = emitLibraryYaml({
    sources: parsed.library.sources ?? [],
    traits: parsed.library.traits,
    skills: parsed.library.skills,
    spells: parsed.library.spells ?? [],
    items: parsed.library.items,
    languages: parsed.library.languages ?? [],
    techniques: parsed.library.techniques ?? [],
    styles: parsed.library.styles ?? [],
    races: parsed.library.races ?? [],
  });
  expect(parseLibraryYaml(second).library.races?.map((entry) => entry.key)).toEqual([
    'abyssal',
    'moonfolk',
    'stonekin',
  ]);
});

const SAMPLE = `version: 1
campaign:
  name: Sample
  description: A sample campaign for tests.
library:
  traits:
    - name: Combat Reflexes
      kind: advantage
      basePoints: 15
      source: B-43
    - name: Bad Temper
      kind: disadvantage
      basePoints: -10
      availableModifiers:
        - name: Mitigator (-50%)
          category: limitation
          costType: percent
          costValue: -50
  skills:
    - name: Stealth
      attribute: DX
      difficulty: A
    - name: Acrobatics
      attribute: DX
      difficulty: H
  spells:
    - name: Light
      college: Light & Darkness
      difficulty: H
      baseEnergyCost: 1
      maintenanceCost: 1
    - name: Major Healing
      college: Healing
      difficulty: VH
      baseEnergyCost: 2
      prerequisites: Magery 1, Minor Healing
  items:
    - name: Mail Hauberk
      category: armor
      weightLbs: 25
      cost: 230
      isArmor: true
      armor:
        locations: [torso]
        dr: 4
        flexible: true
    - name: Backpack
      category: general
      weightLbs: 3
      cost: 60
`;

it('round-trips known, absent and explicit no-default skill declarations', () => {
  const skills = [
    librarySkillCreate.parse({ name: 'Karate', attribute: 'DX', difficulty: 'H', defaults: [] }),
    librarySkillCreate.parse({ name: 'Unknown', attribute: 'IQ', difficulty: 'A' }),
    librarySkillCreate.parse({
      name: 'Broadsword',
      attribute: 'DX',
      difficulty: 'A',
      defaults: [
        { kind: 'attribute', attribute: 'DX', modifier: -5 },
        { kind: 'skill', name: 'Shortsword', modifier: -2 },
      ],
    }),
  ];
  const yaml = emitLibraryYaml({
    traits: [],
    skills,
    spells: [],
    items: [],
    languages: [],
    techniques: [],
    styles: [],
  });
  const parsed = parseLibraryYaml(yaml).library.skills;
  expect(parsed.find((skill) => skill.name === 'Karate')?.defaults).toEqual([]);
  expect(parsed.find((skill) => skill.name === 'Unknown')?.defaults).toBeUndefined();
  expect(parsed.find((skill) => skill.name === 'Broadsword')?.defaults).toEqual(
    skills[2]?.defaults,
  );
});

it('round-trips specialization catalogs and structured default matchers', () => {
  const skill = librarySkillCreate.parse({
    name: 'Armoury',
    attribute: 'IQ',
    difficulty: 'A',
    specializationPolicy: {
      kind: 'required_catalog',
      options: [
        {
          name: 'Small Arms',
          description: 'Firearms and beam weapons.',
          defaults: [
            { kind: 'skill', name: 'Guns', specialization: { kind: 'any' }, modifier: -4 },
          ],
        },
      ],
    },
  });
  const yaml = emitLibraryYaml({
    traits: [],
    skills: [skill],
    spells: [],
    items: [],
    languages: [],
    techniques: [],
    styles: [],
  });
  expect(yaml).toContain('version: 16');
  expect(parseLibraryYaml(yaml).library.skills[0]).toEqual(skill);
});

// v3: a fully-loaded item (weapon w/ skill/db/ranged, container fields,
// powerstone, magic item), a leveled trait with variants + effects, and a
// campaign block with manaLevel.
const SAMPLE_V3 = `version: 3
campaign:
  name: Sample
  description: A sample campaign for tests.
  pointTarget: 150
  disadvantageCap: 50
  quirkCap: 5
  manaLevel: high
library:
  traits:
    - name: Magery
      kind: advantage
      basePoints: 5
      pointsPerLevel: 10
      maxLevel: 6
      variants:
        - name: Ritual Magic Only
          pointCostMultiplier: 0.5
      effects:
        - target: skill
          skillName: Thaumatology
          value: 1
          scaling: per_level
  skills: []
  spells: []
  items:
    - name: Boarding Cutlass
      category: weapon
      weightLbs: 3
      cost: 300
      isArmor: false
      weaponData:
        damage: sw+1 cut
        reach: '1'
        parry: '0'
        stRequired: 9
        skill: Shortsword
        db: 1
        ranged:
          acc: 0
          range: 10/15
          rof: '1'
          shots: '1'
          bulk: -2
          recoil: 1
    - name: Explorer's Pack
      category: general
      weightLbs: 4
      cost: 80
      isContainer: true
      hideawayCapacityLbs: 30
      weightReductionPercent: 25
    - name: Charged Powerstone
      category: magic
      weightLbs: 1
      cost: 500
      powerstoneData:
        maxEnergy: 20
        currentEnergy: 15
        notes: Attuned to fire.
    - name: Wand of Light
      category: magic
      weightLbs: 1
      cost: 400
      magicItemData:
        spellName: Light
        spellSkillLevel: 18
        mode: charged
        chargesMax: 20
        chargesCurrent: 20
`;

describe('parseLibraryYaml', () => {
  it('parses a valid sample document', () => {
    const doc = parseLibraryYaml(SAMPLE);
    expect(doc.version).toBe(1);
    expect(doc.campaign?.name).toBe('Sample');
    expect(doc.library.traits).toHaveLength(2);
    expect(doc.library.skills).toHaveLength(2);
    expect(doc.library.spells).toHaveLength(2);
    expect(doc.library.items).toHaveLength(2);
  });

  it('defaults spell difficulty to H and accepts VH', () => {
    const doc = parseLibraryYaml(SAMPLE);
    const light = doc.library.spells?.find((s) => s.name === 'Light');
    const major = doc.library.spells?.find((s) => s.name === 'Major Healing');
    expect(light?.difficulty).toBe('H');
    expect(major?.difficulty).toBe('VH');
  });

  it('leaves the spells section undefined when absent (pre-spell-library exports)', () => {
    // Undefined (not []) so replace-mode imports can distinguish "old
    // file with no spells section" from an explicit empty spell list.
    const doc = parseLibraryYaml('version: 1\nlibrary:\n  traits: []\n  skills: []\n  items: []\n');
    expect(doc.library.spells).toBeUndefined();
  });

  it('rejects a wrong version', () => {
    expect(() =>
      parseLibraryYaml('version: 999\nlibrary:\n  traits: []\n  skills: []\n  items: []\n'),
    ).toThrow(LibraryYamlError);
  });

  it('rejects duplicate trait keys', () => {
    const dup = `version: 1
library:
  traits:
    - name: Sense of Duty
      kind: disadvantage
      basePoints: -5
    - name: Sense of Duty
      kind: disadvantage
      basePoints: -10
  skills: []
  items: []
`;
    expect(() => parseLibraryYaml(dup)).toThrow(/duplicate trait/);
  });

  it('rejects duplicate skill names regardless of case', () => {
    const dup = `version: 1
library:
  traits: []
  skills:
    - name: Stealth
      attribute: DX
      difficulty: A
    - name: stealth
      attribute: DX
      difficulty: A
  items: []
`;
    expect(() => parseLibraryYaml(dup)).toThrow(/duplicate skill/);
  });

  it('rejects duplicate spell names regardless of case', () => {
    const dup = `version: 1
library:
  traits: []
  skills: []
  spells:
    - name: Light
    - name: light
  items: []
`;
    expect(() => parseLibraryYaml(dup)).toThrow(/duplicate spell/);
  });

  it('rejects unparseable YAML', () => {
    expect(() => parseLibraryYaml(': : : :')).toThrow(LibraryYamlError);
  });

  it('rejects payload exceeding the size limit', () => {
    const huge = 'x'.repeat(LIBRARY_YAML_MAX_BYTES + 1);
    expect(() => parseLibraryYaml(huge)).toThrow(LibraryYamlError);
    expect(() => parseLibraryYaml(huge)).toThrow(/exceeds/);
  });

  it('rejects an invalid trait kind enum value', () => {
    const bad = `version: 1
library:
  traits:
    - name: SuperPower
      kind: superpower
      basePoints: 10
  skills: []
  items: []
`;
    expect(() => parseLibraryYaml(bad)).toThrow(LibraryYamlError);
    expect(() => parseLibraryYaml(bad)).toThrow(/schema validation/);
  });

  it('parses a v3 document with the full item/trait/campaign shape', () => {
    const doc = parseLibraryYaml(SAMPLE_V3);
    expect(doc.version).toBe(3);
    expect(doc.campaign?.manaLevel).toBe('high');

    const magery = doc.library.traits.find((t) => t.name === 'Magery');
    expect(magery?.pointsPerLevel).toBe(10);
    expect(magery?.maxLevel).toBe(6);
    expect(magery?.variants).toEqual([{ name: 'Ritual Magic Only', pointCostMultiplier: 0.5 }]);
    expect(magery?.effects).toEqual([
      { target: 'skill', skillName: 'Thaumatology', value: 1, scaling: 'per_level' },
    ]);

    const cutlass = doc.library.items.find((i) => i.name === 'Boarding Cutlass');
    expect(cutlass?.weaponData?.skill).toBe('Shortsword');
    expect(cutlass?.weaponData?.db).toBe(1);
    expect(cutlass?.weaponData?.ranged).toEqual({
      acc: 0,
      range: { kind: 'fixed', halfDamageYards: 10, maxYards: 15 },
      rof: '1',
      shots: '1',
      bulk: -2,
      recoil: 1,
    });

    const pack = doc.library.items.find((i) => i.name === "Explorer's Pack");
    expect(pack?.isContainer).toBe(true);
    expect(pack?.hideawayCapacityLbs).toBe(30);
    expect(pack?.weightReductionPercent).toBe(25);

    const stone = doc.library.items.find((i) => i.name === 'Charged Powerstone');
    expect(stone?.powerstoneData).toEqual({
      maxEnergy: 20,
      currentEnergy: 15,
      notes: 'Attuned to fire.',
    });

    const wand = doc.library.items.find((i) => i.name === 'Wand of Light');
    // Legacy "charged" wands import as ordinary user-powered items (M19).
    expect(wand?.magicItemData).toEqual({
      spellName: 'Light',
      spellSkillLevel: 18,
      mode: 'powered',
    });
  });

  it('still parses v1 and v2 documents (new v3 fields default/absent)', () => {
    const v1 = parseLibraryYaml(SAMPLE);
    expect(v1.version).toBe(1);
    expect(v1.library.items[0]?.isContainer).toBe(false);
    expect(v1.library.items[0]?.powerstoneData).toBeUndefined();
    expect(v1.campaign?.manaLevel).toBeUndefined();

    const v2 = `version: 2
library:
  traits:
    - name: Fearlessness
      kind: advantage
      basePoints: 2
      effects: []
  skills: []
  items: []
`;
    const doc = parseLibraryYaml(v2);
    expect(doc.version).toBe(2);
    expect(doc.library.traits[0]?.pointsPerLevel).toBeUndefined();
  });
});

describe('emitLibraryYaml', () => {
  it('round-trips without losing content', () => {
    const doc = parseLibraryYaml(SAMPLE);
    const reemit = emitLibraryYaml({
      campaign: doc.campaign,
      traits: doc.library.traits,
      skills: doc.library.skills,
      spells: doc.library.spells ?? [],
      items: doc.library.items,
      languages: doc.library.languages ?? [],
      techniques: doc.library.techniques ?? [],
      styles: doc.library.styles ?? [],
    });
    const reparsed = parseLibraryYaml(reemit);
    expect(reparsed.library.spells).toHaveLength(2);
    expect(reparsed.library.traits).toEqual(
      [...doc.library.traits].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
        return a.name.localeCompare(b.name);
      }),
    );
  });

  it('produces byte-stable output (idempotent re-export)', () => {
    const doc = parseLibraryYaml(SAMPLE);
    const first = emitLibraryYaml({
      campaign: doc.campaign,
      traits: doc.library.traits,
      skills: doc.library.skills,
      spells: doc.library.spells ?? [],
      items: doc.library.items,
      languages: doc.library.languages ?? [],
      techniques: doc.library.techniques ?? [],
      styles: doc.library.styles ?? [],
    });
    const docB = parseLibraryYaml(first);
    const second = emitLibraryYaml({
      campaign: docB.campaign,
      traits: docB.library.traits,
      skills: docB.library.skills,
      spells: docB.library.spells ?? [],
      items: docB.library.items,
      languages: docB.library.languages ?? [],
      techniques: docB.library.techniques ?? [],
      styles: docB.library.styles ?? [],
    });
    expect(second).toBe(first);
  });

  it('upgrades a v3 document to the current v10 shape byte-stably', () => {
    const doc = parseLibraryYaml(SAMPLE_V3);
    const first = emitLibraryYaml({
      campaign: doc.campaign,
      traits: doc.library.traits,
      skills: doc.library.skills,
      spells: doc.library.spells ?? [],
      items: doc.library.items,
      languages: doc.library.languages ?? [],
      techniques: doc.library.techniques ?? [],
      styles: doc.library.styles ?? [],
    });
    expect(first).toContain('version: 16');
    expect(first).toContain('manaLevel: high');

    const docB = parseLibraryYaml(first);
    const second = emitLibraryYaml({
      campaign: docB.campaign,
      traits: docB.library.traits,
      skills: docB.library.skills,
      spells: docB.library.spells ?? [],
      items: docB.library.items,
      languages: docB.library.languages ?? [],
      techniques: docB.library.techniques ?? [],
      styles: docB.library.styles ?? [],
    });
    expect(second).toBe(first);

    const cutlass = docB.library.items.find((i) => i.name === 'Boarding Cutlass');
    expect(cutlass?.weaponData?.ranged?.range).toEqual({
      kind: 'fixed',
      halfDamageYards: 10,
      maxYards: 15,
    });
    const stone = docB.library.items.find((i) => i.name === 'Charged Powerstone');
    expect(stone?.powerstoneData?.currentEnergy).toBe(15);
  });

  it('drops empty arrays and null fields from compact output', () => {
    const out = emitLibraryYaml({
      traits: [
        {
          name: 'Hard to Kill',
          kind: 'advantage',
          basePoints: 2,
          availableModifiers: [],
          variants: [],
          effects: [],
          tags: [],
        },
      ],
      skills: [],
      spells: [],
      items: [],
      languages: [],
      techniques: [],
      styles: [],
    });
    expect(out).not.toMatch(/tags:/);
    expect(out).toMatch(/Hard to Kill/);
  });

  it('exports library-item weapon selectors without campaign-local UUIDs', () => {
    const out = emitLibraryYaml({
      traits: [
        {
          name: 'Named Blade Training',
          kind: 'perk',
          basePoints: 1,
          availableModifiers: [],
          variants: [],
          tags: [],
          effects: [
            {
              target: 'weapon_attack',
              value: 1,
              scaling: 'flat',
              weaponSelector: {
                kind: 'library_item',
                libraryItemId: '11111111-1111-4111-8111-111111111111',
                libraryItemName: 'Fine Broadsword',
              },
            },
          ],
        },
      ],
      skills: [],
      spells: [],
      items: [],
      languages: [],
      techniques: [],
      styles: [],
    });
    expect(out).toContain('libraryItemName: Fine Broadsword');
    expect(out).not.toContain('libraryItemId');
    expect(parseLibraryYaml(out).library.traits[0]?.effects[0]?.weaponSelector).toEqual({
      kind: 'library_item',
      libraryItemName: 'Fine Broadsword',
    });
  });

  it('preserves explicit null campaign settings while omitting undefined ones', () => {
    const out = emitLibraryYaml({
      campaign: {
        name: 'Portable',
        description: null,
        pointTarget: null,
        disadvantageCap: null,
        quirkCap: null,
        manaLevel: 'normal',
        techLevel: null,
      },
      traits: [],
      skills: [],
      spells: [],
      items: [],
      languages: [],
      techniques: [],
      styles: [],
    });
    const parsed = parseLibraryYaml(out);
    expect(parsed.campaign).toMatchObject({
      description: null,
      pointTarget: null,
      disadvantageCap: null,
      quirkCap: null,
      techLevel: null,
    });
  });

  it.each([
    'version: 6\nfutureRoot: true\nlibrary: { traits: [], skills: [], items: [] }',
    'version: 6\nlibrary: { traits: [], skils: [], items: [] }',
    'version: 6\nlibrary: { traits: [{ name: X, kind: advantage, basePoints: 1, basPoints: 2 }], skills: [], items: [] }',
    'version: 6\nlibrary: { traits: [], skills: [], items: [{ name: Coat, armor: { locations: [torso], dr: 2, dbr: 4 } }] }',
    'version: 6\nlibrary: { traits: [{ name: X, kind: advantage, effects: [{ target: st, value: 1, valu: 2 }] }], skills: [], items: [] }',
  ])('rejects unknown YAML keys instead of stripping them before replace (%s)', (raw) => {
    expect(() => parseLibraryYaml(raw)).toThrow(LibraryYamlError);
  });
});

// GURPS modifier cost formula (B102): percentages sum first, then apply
// once, rounded up.  +50% and −50% cancel to base — NOT base × 1.5 × 0.5.
describe('GURPS modifier cost formula', () => {
  function computeFinal(
    base: number,
    mods: Array<{ costType: 'percent' | 'flat'; costValue: number }>,
  ) {
    const sumPercent = mods
      .filter((m) => m.costType === 'percent')
      .reduce((s, m) => s + m.costValue, 0);
    const sumFlat = mods.filter((m) => m.costType === 'flat').reduce((s, m) => s + m.costValue, 0);
    return Math.ceil(base * (1 + sumPercent / 100)) + sumFlat;
  }

  it('+50% and −50% cancel exactly to base cost', () => {
    const result = computeFinal(10, [
      { costType: 'percent', costValue: 50 },
      { costType: 'percent', costValue: -50 },
    ]);
    expect(result).toBe(10);
  });

  it('+50% on 10 pts yields 15 pts', () => {
    expect(computeFinal(10, [{ costType: 'percent', costValue: 50 }])).toBe(15);
  });

  it('fractional result rounds up (not truncates)', () => {
    // +15% of 10 = 11.5 → rounds up to 12
    expect(computeFinal(10, [{ costType: 'percent', costValue: 15 }])).toBe(12);
  });

  it('flat modifier adds after percent application', () => {
    // +50% of 10 = 15, then +5 flat = 20
    const result = computeFinal(10, [
      { costType: 'percent', costValue: 50 },
      { costType: 'flat', costValue: 5 },
    ]);
    expect(result).toBe(20);
  });
});
