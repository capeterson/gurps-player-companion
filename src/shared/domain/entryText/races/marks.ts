/** What the parts of a race, its variants and forms were understood as. */
import type { LibraryTraitEffect } from '../../../schemas/effects.ts';
import type { RacialSkill, RacialTrait } from '../../../schemas/race.ts';
import { bonusParts, change, skillThing } from '../bonusParts.ts';
import { type Breakdown, type Part, amount, explain, what, when } from '../clauses.ts';
import { phrases, together } from '../effects.ts';
import { plain } from '../words.ts';
import { AXES, type AttributePart, type SkillPart, type TraitPart, ratingText } from './parts.ts';
import type { VariantChange } from './profile.ts';

type Told = { readonly parts: readonly Part[]; readonly shown: readonly string[] };

/** Null for Size Modifier, which the sheet only shows. */
export function attributeParts({
  axis,
  value,
}: Pick<AttributePart, 'axis' | 'value'>): Told | null {
  if (axis === 'sizeModifier') return null;
  const name = AXES.find(([item]) => item === axis)?.[1] ?? axis;
  return {
    parts: [what(name, 'attribute'), change(axis === 'speedQuarter' ? value / 4 : value)],
    shown: [],
  };
}
export const traitParts = ({ name, level, points }: Omit<TraitPart, 'is' | 'kind'>): Told => ({
  parts: [
    what(name, 'trait', { section: 'traits', name }),
    ...(level === null ? [] : [amount(level, 'level')]),
  ],
  shown: [`${plain(points)} ${Math.abs(points) === 1 ? 'point' : 'points'}`],
});
export function skillParts(skill: Omit<SkillPart, 'is'>): Told {
  const { name, specialization, techLevel, points } = skill;
  return {
    parts: [
      { is: 'what', items: [skillThing(name, specialization)], caption: 'skill' },
      amount(points, 'points'),
      ...(techLevel === null ? [] : [amount(techLevel, 'TL')]),
      when(ratingText(skill), 'rated'),
    ],
    shown: [],
  };
}
export const toldAs = (items: readonly (Told | null)[]): Breakdown | null => {
  const told = items.filter((item) => item !== null);
  return told.length
    ? explain(
        told.map(({ parts }) => parts),
        told.flatMap(({ shown }) => shown),
      )
    : null;
};
export const bonusesOf = (
  effects: readonly LibraryTraitEffect[],
  leveled: boolean,
): readonly Told[] => phrases(effects, together).map((group) => bonusParts(group, leveled));

/** A value a variant takes over from its race. */
export function changeBreakdown(
  change: VariantChange,
  value: NonNullable<VariantChange['before']>,
  race: string,
): Breakdown | null {
  const told =
    change.part === 'attribute'
      ? attributeParts({ axis: change.axis, value: value as number })
      : change.part === 'trait'
        ? traitParts(value as RacialTrait)
        : change.part === 'skill'
          ? skillParts(value as RacialSkill)
          : change.part === 'bonus'
            ? (bonusesOf([value as LibraryTraitEffect], false)[0] ?? null)
            : null;
  return told && explain([[...told.parts, when(race, 'from')]], told.shown);
}
