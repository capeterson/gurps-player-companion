import {
  type BuildAnswer,
  type BuildAnswersV1,
  type BuildNode,
  type BuildTarget,
  type LibraryBuildTemplateCreate,
  buildAnswers,
  buildReview,
  libraryBuildTemplateOut,
} from '../../schemas/buildTemplate.ts';
import {
  type LibrarySkillOut,
  type LibraryTraitOut,
  libraryLanguageOut,
  librarySkillOut,
  librarySpellOut,
  libraryTraitOut,
} from '../../schemas/campaignLibrary.ts';
import { languageOut } from '../../schemas/language.ts';
import { skillOut } from '../../schemas/skill.ts';
import { spellOut } from '../../schemas/spell.ts';
import { traitOut } from '../../schemas/trait.ts';
import { sheetInput } from '../situationFixture.ts';
import type { BuildCatalog, BuildEvaluationInput } from './contract.ts';
import { buildChildId, evaluateBuildTemplate } from './index.ts';

export const id = (n: number) => `00000000-0000-4000-8000-00000000${String(n).padStart(4, '0')}`;
const at = '2026-01-01T00:00:00Z';
const stamps = { createdAt: at, updatedAt: at };
export const entry = (key: string) => ({ key, sourceId: null });
export const buy = (id: string, target: BuildTarget): BuildNode => ({ kind: 'buy', id, target });
export const select = (
  nodeId: string,
  pick?: Extract<BuildAnswer, { action: 'select' }>['pick'],
  answerId = nodeId,
): BuildAnswer => ({ id: answerId, nodeId, action: 'select', pick });
export const stat = (
  axis: Extract<BuildTarget, { kind: 'stat' }>['axis'],
  value: number,
  basis: 'score' | 'add' | 'adjustment' = 'score',
) => buy(axis, { kind: 'stat', axis, basis, value });
export const stats = (st: number, dx: number, iq: number, ht: number) => [
  stat('st', st),
  stat('dx', dx),
  stat('iq', iq),
  stat('ht', ht),
];

export class Example {
  catalog: { [K in keyof BuildCatalog]: BuildCatalog[K][number][] } = {
    traits: [],
    skills: [],
    spells: [],
    languages: [],
    modifiers: [],
    sources: [],
    items: [],
  };
  sheet: BuildEvaluationInput['sheet'];
  constructor() {
    const blank = sheetInput({});
    this.sheet = {
      ...blank,
      character: {
        ...blank.character,
        id: id(2),
        ownerId: id(3),
        campaignId: id(1),
        earnedPoints: 0,
      },
      campaign: { pointTarget: 150, disadvantageCap: 75, quirkCap: 5 },
    };
  }
  private definition(name: string, offset: number) {
    return {
      name,
      ...entry(name),
      id: id(offset),
      campaignId: id(1),
      revision: 1,
      source: null,
      description: null,
      ...stamps,
    };
  }
  trait(name: string, points: number, extra: Partial<LibraryTraitOut> = {}) {
    const source = libraryTraitOut.parse({
      ...this.definition(name, 100 + this.catalog.traits.length),
      basePoints: points,
      pointsPerLevel: null,
      maxLevel: null,
      kind: points < 0 ? 'disadvantage' : 'advantage',
      ...extra,
    });
    this.catalog.traits.push(source);
    if (source.kind === 'cultural_familiarity')
      return buy(name, { kind: 'culture', entry: entry(name), origin: 'home' });
    if (source.kind === 'language') throw new Error('Use language');
    return buy(name, { kind: 'trait', entry: entry(name), traitKind: source.kind });
  }
  skill(
    name: string,
    attribute: LibrarySkillOut['attribute'],
    difficulty: LibrarySkillOut['difficulty'],
    value: number,
    unit: 'points' | 'relative' | 'level' = 'points',
    extra: Partial<LibrarySkillOut> = {},
  ) {
    this.catalog.skills.push(
      librarySkillOut.parse({
        ...this.definition(name, 200 + this.catalog.skills.length),
        attribute,
        difficulty,
        defaults: [],
        prerequisites: null,
        specializationPolicy: { kind: 'none' },
        defaultSpecialization: null,
        techLevel: null,
        ...extra,
      }),
    );
    return buy(name, { kind: 'skill', entry: entry(name), unit, value });
  }
  spell(name: string, difficulty: 'H' | 'VH' = 'H') {
    this.catalog.spells.push(
      librarySpellOut.parse({
        ...this.definition(name, 300 + this.catalog.spells.length),
        difficulty,
        college: 'Mist',
        baseEnergyCost: 2,
        maintenanceCost: null,
        duration: null,
        castingTime: null,
        prerequisites: 'Check the circle at the table.',
      }),
    );
  }
  language(name: string, sign = false) {
    this.catalog.languages.push(
      libraryLanguageOut.parse({
        ...this.definition(name, 400 + this.catalog.languages.length),
        isSignLanguage: sign,
      }),
    );
    return buy(name, {
      kind: 'language',
      entry: entry(name),
      spoken: ['accented'],
      written: [sign ? 'n/a' : 'accented'],
    });
  }
  input(
    nodes: BuildNode[],
    decisions: BuildAnswer[] = [],
    answers: Partial<BuildAnswersV1> = {},
    printedPoints?: number,
  ): BuildEvaluationInput {
    const children = new Set(nodes.flatMap((n) => ('children' in n ? n.children : [])));
    const root: BuildNode = {
      kind: 'all',
      id: 'root',
      children: nodes.map((n) => n.id).filter((n) => !children.has(n)),
    };
    return this.forTemplate(
      {
        name: 'Harbor',
        tags: [],
        printedPoints,
        plan: { version: 1, root: root.id, nodes: [root, ...nodes] },
      },
      decisions,
      answers,
    );
  }

  forTemplate(
    template: LibraryBuildTemplateCreate,
    decisions: BuildAnswer[],
    answers: Partial<BuildAnswersV1> = {},
  ): BuildEvaluationInput {
    return {
      template: libraryBuildTemplateOut.parse({
        ...this.definition(template.name, 5),
        ...template,
      }),
      answers: buildAnswers.parse({ version: 1, mode: 'build', decisions, ...answers }),
      sheet: this.sheet,
      catalog: this.catalog,
      enforceAttributeCaps: true,
      complete: true,
      createId: buildChildId(id(6)),
    };
  }
}

export function review(input: BuildEvaluationInput) {
  const result = evaluateBuildTemplate(input);
  buildReview.parse(result.review);
  return result;
}
export function ready(input: BuildEvaluationInput) {
  const result = review(input);
  if (result.review.state !== 'ready') throw new Error(JSON.stringify(result.review.issues));
  return { ...result, review: result.review };
}
export function applied(input: BuildEvaluationInput) {
  const sheet = input.sheet;
  const traits = [...sheet.traits];
  const skills = [...sheet.skills];
  const languages = [...sheet.languages];
  const spells = [...sheet.spells];
  const character = { ...sheet.character };
  for (const w of ready(input).writes) {
    if (w.kind === 'stats') {
      Object.assign(character, w.values);
      continue;
    }
    if (w.operation === 'delete') throw new Error('Unexpected removal');
    const common = { ...stamps, id: w.id, characterId: character.id, notes: null, ...w.value };
    function put<T extends { id: string }>(rows: T[], row: T) {
      const i = rows.findIndex((r) => r.id === row.id);
      if (i < 0) rows.push(row);
      else rows[i] = row;
    }
    switch (w.kind) {
      case 'trait': {
        const t = traitOut.parse(common);
        put(traits, { ...t, customEffects: t.customEffects ?? [], libraryMechanics: null });
        break;
      }
      case 'skill': {
        const s = skillOut.parse({ ...common, level: null, effectiveLevel: null });
        put(skills, { ...s, defaults: s.defaults ?? null, libraryMechanics: null });
        break;
      }
      case 'spell':
        put(
          spells,
          spellOut.parse({
            ...common,
            level: null,
            effectiveCost: 0,
            effectiveMaintenanceCost: null,
          }),
        );
        break;
      case 'language':
        put(languages, languageOut.parse(common));
        break;
    }
  }
  return { ...input, sheet: { ...sheet, character, traits, skills, languages, spells } };
}
