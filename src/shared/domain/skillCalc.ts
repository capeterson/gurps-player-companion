/**
 * GURPS 4e skill level calculation.  Reference: Basic Set p. 170.
 *
 *   level = attribute + offset(difficulty, points)
 *
 * The offset table for invested points is:
 *
 *   points | E   A   H   VH
 *   -------+----------------
 *   1      |  0  -1  -2  -3
 *   2      |  1   0  -1  -2
 *   4      |  2   1   0  -1
 *   8      |  3   2   1   0
 *   12     |  4   3   2   1
 *   ...
 *
 * The first doubling steps and then each additional 4 points grant +1:
 *
 *   if points >= 4:  offset = base + 2 + (points - 4) // 4
 *   if points == 1:  offset = base
 *   if points >= 2:  offset = base + 1   (covers 2-3 → base+1)
 *
 * Defaults are skill-specific declarations (B173), never inferred from
 * difficulty. Unknown legacy defaults and explicit no-default skills have
 * no rollable level until points are invested or declarations are supplied.
 */

import {
  DIFFICULTY_BASE_OFFSET,
  OTHER_ATTRIBUTE_DEFAULT,
  type SkillAttribute,
  type SkillDifficulty,
} from '../constants/skills.ts';
import type { SkillDefaults } from '../schemas/skill.ts';
import type { DerivedStats } from './characterCalc.ts';
import { skillDisplayName, splitSkillReference } from './defenseCalc.ts';
import {
  type DefaultConditionContext,
  conditionsProven,
  crossTechLevelPenalty,
  evaluateSkillDefaultConditions,
} from './skillRules.ts';

/**
 * Offset for an invested skill, per the B170 ladder.  Callers must
 * handle the 0-point case themselves (see `computeSkillLevel`);
 * points below 1 are clamped to the 1-point row defensively.
 */
export function skillOffset(difficulty: SkillDifficulty, points: number): number {
  const base = DIFFICULTY_BASE_OFFSET[difficulty];
  if (points <= 1) return base;
  if (points < 4) return base + 1;
  return base + 2 + Math.floor((points - 4) / 4);
}

/** Resolve which attribute level a skill uses. */
export function attributeLevelFor(attribute: SkillAttribute, derived: DerivedStats): number {
  switch (attribute) {
    case 'ST':
      return derived.effectiveSt;
    case 'DX':
      return derived.effectiveDx;
    case 'IQ':
      return derived.effectiveIq;
    case 'HT':
      return derived.effectiveHt;
    case 'Will':
      return derived.will;
    case 'Per':
      return derived.per;
    case 'Other':
      return OTHER_ATTRIBUTE_DEFAULT;
  }
}

/** B173 caps basic attributes only when used as a skill default source.
 * Will/Per are secondary characteristics; Other is the explicit placeholder.
 */
function defaultAttributeLevel(attribute: SkillAttribute, derived: DerivedStats): number {
  const level = attributeLevelFor(attribute, derived);
  return attribute === 'ST' || attribute === 'DX' || attribute === 'IQ' || attribute === 'HT'
    ? Math.min(20, level)
    : level;
}

export interface TrainedSkillDefaultSource {
  id?: string;
  name: string;
  specialization: string | null;
  groups?: readonly string[];
  tags?: readonly string[];
  techLevel?: number | null;
  /** Learned source level before Talent; caller must exclude dependency cycles. */
  level: number;
}

function sourceConditionContext(
  declaration: SkillSource,
  source: TrainedSkillDefaultSource,
  targetSpecialization: string | null | undefined,
  context: DefaultConditionContext | undefined,
): DefaultConditionContext {
  const dimensions = Object.fromEntries(
    (declaration.conditions ?? [])
      .filter((condition) => condition.kind === 'same_specialization_dimension')
      .map((condition) => [
        condition.dimension,
        source.specialization && targetSpecialization
          ? normalize(source.specialization) === normalize(targetSpecialization)
          : undefined,
      ]),
  );
  return {
    ...context,
    specializationDimensions: {
      ...dimensions,
      ...context?.specializationDimensions,
    },
  };
}

const normalize = (value: string | null | undefined) =>
  value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
type SkillSource = Extract<
  NonNullable<SkillDefaults>[number],
  { kind: 'skill' | 'skill_group' | 'skill_tag' }
>;
type DefaultSource = Pick<TrainedSkillDefaultSource, 'name' | 'specialization' | 'groups' | 'tags'>;
const referenceOf = ({ name, specialization }: DefaultSource) => {
  const reference = splitSkillReference(skillDisplayName(name, specialization));
  return {
    name: normalize(reference.name),
    specialization: normalize(reference.specialization),
  };
};
/** Judges which skills a declaration means. Its own words are read once for all of them. */
function defaultMatcher(
  declaration: SkillSource,
  targetSpecialization: string | null | undefined,
): (source: DefaultSource, reference?: ReturnType<typeof referenceOf>) => boolean {
  const legacy = declaration.kind === 'skill' ? splitSkillReference(declaration.name) : null;
  const name = legacy && normalize(legacy.name);
  const matcher = declaration.specialization;
  const wanted =
    matcher === undefined
      ? normalize(legacy?.specialization)
      : typeof matcher === 'string'
        ? normalize(matcher)
        : matcher.kind === 'any'
          ? null
          : normalize(matcher.kind === 'same' ? targetSpecialization : matcher.value);
  const listed =
    declaration.kind === 'skill_group'
      ? normalize(declaration.group)
      : declaration.kind === 'skill_tag'
        ? normalize(declaration.tag)
        : null;
  return (source, reference = referenceOf(source)) => {
    if (
      listed !== null &&
      !(declaration.kind === 'skill_group' ? source.groups : source.tags)?.some(
        (item) => normalize(item) === listed,
      )
    )
      return false;
    return (
      reference.name === (name ?? normalize(source.name)) &&
      (wanted === null || reference.specialization === wanted)
    );
  };
}
const sourcesFor = (
  declaration: SkillSource,
  targetSpecialization: string | null | undefined,
  sources: readonly TrainedSkillDefaultSource[],
) => {
  const matches = defaultMatcher(declaration, targetSpecialization);
  return sources.filter((source) => matches(source));
};

/** Minimum points on the target skill's learning ladder, before default credit.
 * Below the ladder a default is worth zero, but actual training still needs one. */
export function pointsForSkillLevel(
  level: number,
  attribute: number,
  difficulty: SkillDifficulty,
): number {
  const steps = level - attribute - DIFFICULTY_BASE_OFFSET[difficulty];
  if (steps < 0) return 0;
  if (steps === 0) return 1;
  if (steps === 1) return 2;
  return 4 * (steps - 1);
}

/** Best declared default or purchased level. Points are actual points spent;
 * skill-default credits are virtual and never enter the point ledger.
 * The whole-list resolver below supplies learned sources without cycles.
 * See official FAQ 3.3.1 for buy-up examples.
 */
export interface SkillLevelBreakdown {
  level: number | null;
  attribute: SkillAttribute;
  attributeLevel: number;
  points: number;
  purchasedLevel: number | null;
  defaultSource: {
    kind: 'attribute' | 'skill';
    id?: string;
    name: string;
    level: number;
    modifier: number;
    techLevelPenalty: number;
    defaultLevel: number;
    pointCredit: number;
    boughtIncrease: number;
  } | null;
}

/** The calculation and its winning source are returned together, including
 * virtual default credit. The credit never changes actual points spent. */
export function computeSkillLevelBreakdown(
  attribute: SkillAttribute,
  difficulty: SkillDifficulty,
  points: number,
  derived: DerivedStats,
  defaults: SkillDefaults = null,
  trainedSkills: readonly TrainedSkillDefaultSource[] = [],
  targetSpecialization?: string | null,
  conditionContext?: DefaultConditionContext,
  targetTechLevel?: number | null,
  preferCredit = false,
): SkillLevelBreakdown {
  const attr = attributeLevelFor(attribute, derived);
  let best = points > 0 ? attr + skillOffset(difficulty, points) : null;
  const result: SkillLevelBreakdown = {
    level: best,
    attribute,
    attributeLevel: attr,
    points,
    purchasedLevel: best,
    defaultSource: null,
  };
  for (const candidate of defaults ?? []) {
    const levels =
      candidate.kind === 'attribute'
        ? conditionsProven(candidate.conditions, conditionContext)
          ? [
              {
                kind: 'attribute' as const,
                name: candidate.attribute,
                level: defaultAttributeLevel(candidate.attribute, derived),
                techLevelPenalty: 0,
              },
            ]
          : []
        : sourcesFor(candidate, targetSpecialization, trainedSkills)
            .filter((source) =>
              conditionsProven(
                candidate.conditions,
                sourceConditionContext(candidate, source, targetSpecialization, conditionContext),
              ),
            )
            .flatMap((source) => {
              const tlPenalty =
                source.techLevel != null && targetTechLevel != null
                  ? crossTechLevelPenalty(attribute, source.techLevel, targetTechLevel)
                  : 0;
              return tlPenalty === null
                ? []
                : [
                    {
                      kind: 'skill' as const,
                      ...(source.id ? { id: source.id } : {}),
                      name: skillDisplayName(source.name, source.specialization),
                      level: source.level,
                      techLevelPenalty: tlPenalty,
                    },
                  ];
            });
    for (const source of levels) {
      const level = source.level + candidate.modifier + source.techLevelPenalty;
      const pointCredit = points > 0 ? pointsForSkillLevel(level, attr, difficulty) : 0;
      let improved = level;
      if (points > 0) {
        improved = Math.max(level, attr + skillOffset(difficulty, points + pointCredit));
      }
      if (
        best === null ||
        improved > best ||
        (preferCredit &&
          improved === best &&
          pointCredit > (result.defaultSource?.pointCredit ?? 0))
      ) {
        best = improved;
        result.defaultSource = {
          ...source,
          modifier: candidate.modifier,
          defaultLevel: level,
          pointCredit,
          boughtIncrease: improved - level,
        };
      }
    }
  }
  return { ...result, level: best };
}

export function computeSkillLevel(
  ...args: Parameters<typeof computeSkillLevelBreakdown>
): number | null {
  return computeSkillLevelBreakdown(...args).level;
}

interface DefaultableSkill {
  id: string;
  name: string;
  specialization: string | null;
  attribute: SkillAttribute;
  difficulty: SkillDifficulty;
  points: number;
  techLevel?: number | null;
  groups?: readonly string[];
  tags?: readonly string[];
  defaults?: SkillDefaults;
}

/** Resolve one consistent, acyclic set of defaults for the whole sheet.
 * A learned buy-up can supply another default; a zero-point bridge cannot.
 * Strict improvements preserve the current direction on ties. Stable ID order
 * makes reciprocal choices independent of row ordering. Reversing a bought-up
 * pair requires redistributing actual points (B173), not claiming both discounts.
 */
export function resolveSkillLevelBreakdowns(
  skills: readonly DefaultableSkill[],
  derived: DerivedStats,
  conditionContext?: DefaultConditionContext,
  // Pricing a target level needs the best buy-up credit even on a tie.
  // Normal sheet display keeps its strict-improvement policy.
  preferCredit = false,
): Map<string, SkillLevelBreakdown> {
  const ordered = [...skills].sort((a, b) => a.id.localeCompare(b.id));
  const learned = ordered
    .filter((skill) => skill.points > 0)
    .map((skill) => ({ skill, reference: referenceOf(skill) }));
  // Which skills a default names never depends on their levels, so it is settled once.
  const routes = new Map(
    ordered.map((skill) => [
      skill,
      (skill.defaults ?? []).flatMap((declaration) => {
        if (declaration.kind === 'attribute') return [];
        const matches = defaultMatcher(declaration, skill.specialization);
        const sources = learned.flatMap((item) =>
          matches(item.skill, item.reference) ? [item.skill] : [],
        );
        return [{ declaration, sources }];
      }),
    ]),
  );
  const selected = new Map<string, { source: DefaultableSkill; declaration: SkillSource }>();
  const levels = new Map<string, number | null>();
  const breakdowns = new Map<string, SkillLevelBreakdown>();
  const levelFor = (skill: DefaultableSkill): number | null => {
    if (levels.has(skill.id)) return levels.get(skill.id) ?? null;
    const parent = selected.get(skill.id);
    const sourceLevel = parent ? levelFor(parent.source) : null;
    const breakdown = computeSkillLevelBreakdown(
      skill.attribute,
      skill.difficulty,
      skill.points,
      derived,
      parent ? [parent.declaration] : skill.defaults?.filter((d) => d.kind === 'attribute'),
      parent && sourceLevel !== null
        ? [
            {
              id: parent.source.id,
              name: parent.source.name,
              specialization: parent.source.specialization,
              level: sourceLevel,
              ...(parent.source.groups ? { groups: parent.source.groups } : {}),
              ...(parent.source.tags ? { tags: parent.source.tags } : {}),
              techLevel: parent.source.techLevel ?? null,
            },
          ]
        : [],
      skill.specialization,
      conditionContext,
      skill.techLevel,
      preferCredit,
    );
    levels.set(skill.id, breakdown.level);
    breakdowns.set(skill.id, breakdown);
    return breakdown.level;
  };
  const wouldCycle = (target: string, source: string): boolean => {
    let cursor: string | undefined = source;
    while (cursor !== undefined) {
      if (cursor === target) return true;
      cursor = selected.get(cursor)?.source.id;
    }
    return false;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const skill of ordered) {
      let best = levelFor(skill);
      let credit = preferCredit ? (breakdowns.get(skill.id)?.defaultSource?.pointCredit ?? 0) : 0;
      let choice = selected.get(skill.id);
      for (const { declaration, sources } of routes.get(skill) ?? []) {
        for (const source of sources) {
          if (wouldCycle(skill.id, source.id)) continue;
          const sourceLevel = levelFor(source);
          if (sourceLevel === null) continue;
          const candidate = computeSkillLevelBreakdown(
            skill.attribute,
            skill.difficulty,
            skill.points,
            derived,
            [declaration],
            [
              {
                id: source.id,
                name: source.name,
                specialization: source.specialization,
                level: sourceLevel,
                ...(source.groups ? { groups: source.groups } : {}),
                ...(source.tags ? { tags: source.tags } : {}),
                techLevel: source.techLevel ?? null,
              },
            ],
            skill.specialization,
            conditionContext,
            skill.techLevel,
            preferCredit,
          );
          const pointCredit = candidate.defaultSource?.pointCredit ?? 0;
          if (
            candidate.level !== null &&
            (best === null ||
              candidate.level > best ||
              (preferCredit && candidate.level === best && pointCredit > credit))
          ) {
            best = candidate.level;
            credit = pointCredit;
            choice = { source, declaration };
          }
        }
      }
      if (choice && choice !== selected.get(skill.id)) {
        selected.set(skill.id, choice);
        levels.clear(); // Ancestor improvements also raise every dependent skill.
        breakdowns.clear();
        changed = true;
      }
    }
  }
  for (const skill of ordered) levelFor(skill);
  return breakdowns;
}

/** Existing consumers need only levels; explanations share this exact resolver. */
export function resolveSkillLevels(
  ...args: Parameters<typeof resolveSkillLevelBreakdowns>
): Map<string, number | null> {
  return new Map([...resolveSkillLevelBreakdowns(...args)].map(([id, value]) => [id, value.level]));
}

type Conditions = NonNullable<NonNullable<SkillDefaults>[number]['conditions']>;
/** Conditions the sheet settles by itself, and those only the player can. */
const settled = (conditions: Conditions = []) =>
  conditions.filter(({ kind }) => kind !== 'task' && kind !== 'character_fact');

/** Each default with its own conditions judged against every skill it could come from. */
function judgeDefaults(
  defaults: SkillDefaults,
  trainedSkills: readonly TrainedSkillDefaultSource[],
  targetSpecialization: string | null | undefined,
  context: DefaultConditionContext | undefined,
) {
  return (defaults ?? []).map((candidate) => {
    const conditions = settled(candidate.conditions);
    return {
      candidate,
      conditions,
      evaluations:
        candidate.kind === 'attribute'
          ? [evaluateSkillDefaultConditions(conditions, context)]
          : sourcesFor(candidate, targetSpecialization, trainedSkills).map((source) =>
              evaluateSkillDefaultConditions(
                conditions,
                sourceConditionContext(candidate, source, targetSpecialization, context),
              ),
            ),
    };
  });
}

/** The tasks and facts that would give this skill another default if the player said so. */
export function defaultSituations(...args: Parameters<typeof judgeDefaults>): string[] {
  return judgeDefaults(...args).flatMap(({ candidate, evaluations }) =>
    evaluations.some((group) => group.every(({ truth }) => truth === 'met'))
      ? (candidate.conditions ?? []).flatMap((item) =>
          item.kind === 'task'
            ? [item.task]
            : item.kind === 'character_fact'
              ? [item.fact.replaceAll('_', ' ')]
              : [],
        )
      : [],
  );
}

/** Explain conditional candidates that cannot currently apply. Unknown context
 * is intentionally visible rather than silently treated as false. */
export function unresolvedDefaultConditionMessages(
  ...args: Parameters<typeof judgeDefaults>
): string[] {
  const messages = new Set<string>();
  for (const { conditions, evaluations } of judgeDefaults(...args)) {
    if (!conditions.length) continue;
    if (evaluations.some((group) => group.every(({ truth }) => truth === 'met'))) continue;
    const attempted = evaluations.length
      ? evaluations.flat()
      : evaluateSkillDefaultConditions(conditions, args[3]);
    for (const result of attempted)
      if (result.truth !== 'met')
        messages.add(`${result.truth === 'unknown' ? 'Unknown' : 'Unmet'}: ${result.message}`);
  }
  return [...messages];
}
