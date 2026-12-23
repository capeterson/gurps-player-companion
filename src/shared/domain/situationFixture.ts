/** Characters for the tests of situations, with rules in the words an author writes. */
import { characterCreate } from '../schemas/character.ts';
import { type TraitEffect, traitEffect } from '../schemas/effects.ts';
import { libraryMechanics } from '../schemas/libraryMechanics.ts';
import type { SkillDefaults } from '../schemas/skill.ts';
import { type SkillProcedures, skillProcedures } from '../schemas/skillProcedures.ts';
import {
  type CharacterDetailInput,
  type CharacterDetailInputSkill,
  buildCharacterDetail,
} from './characterDetail.ts';
import { exampleLibrary } from './entryText/lineTests.ts';
import { ENTRY_LINES } from './entryText/sections.ts';
import type { SituationSheet } from './rollSituations.ts';

const at = '2026-01-01T00:00:00.000Z';
export const effect = (value: object): TraitEffect => traitEffect.parse(value);
/** A stored rule from the words an author writes. */
export function rules(...lines: string[]): SkillProcedures {
  const line = ENTRY_LINES.skills.find(({ id }) => id === 'when');
  const read = lines.map((text) => {
    const result = line?.read(text, exampleLibrary, undefined);
    if (!result?.ok) throw new Error(`${text}: ${result?.problem.message}`);
    return result.value;
  });
  return skillProcedures.parse(line?.fields(read, {}).procedures);
}
export function skill(
  name: string,
  options: { points?: number; defaults?: SkillDefaults; procedures?: SkillProcedures } = {},
): CharacterDetailInputSkill {
  return {
    id: name.toLowerCase(),
    characterId: 'c',
    name,
    attribute: 'DX',
    difficulty: 'A',
    points: options.points ?? 2,
    techLevel: null,
    specialization: null,
    notes: null,
    librarySkillId: null,
    defaults: options.defaults ?? [],
    ...(options.procedures
      ? {
          libraryMechanics: libraryMechanics.parse({
            sourceId: '00000000-0000-4000-8000-000000000001',
            campaignId: null,
            sourceRevision: 1,
            effects: [],
            skillRules: {
              techLevelPolicy: { kind: 'not_applicable' },
              prerequisites: null,
              defaults: options.defaults ?? [],
              groups: [],
              tags: [],
              procedures: options.procedures,
            },
          }),
        }
      : {}),
    createdAt: at,
    updatedAt: at,
  };
}
interface SheetOptions {
  /** Anything else about the character. */
  more?: Partial<CharacterDetailInput>;
  traits?: TraitEffect[][];
  skills?: CharacterDetailInputSkill[];
  on?: string[];
}
export function sheetInput(options: SheetOptions): CharacterDetailInput {
  return {
    character: {
      ...characterCreate.parse({ name: 'Orin' }),
      id: 'c',
      ownerId: 'o',
      campaignId: null,
      height: null,
      weight: null,
      age: null,
      birthdate: null,
      appearance: null,
      dismissedWarnings: [],
      activeConditionGroups: options.on ?? [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
    },
    traits: (options.traits ?? []).map((customEffects, index) => ({
      id: `t${index}`,
      characterId: 'c',
      name: `Trait ${index}`,
      kind: 'advantage' as const,
      points: 1,
      level: null,
      notes: null,
      libraryTraitId: null,
      modifiers: [],
      customEffects,
      createdAt: at,
      updatedAt: at,
    })),
    skills: options.skills ?? [],
    spells: [],
    languages: [],
    techniques: [],
    inventory: [],
    combat: null,
    campaign: null,
    ...options.more,
  };
}
export function sheet(options: SheetOptions): SituationSheet {
  const input = sheetInput(options);
  return { ...buildCharacterDetail(input), rebuild: (state) => buildCharacterDetail(input, state) };
}
