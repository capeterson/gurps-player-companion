/**
 * Variants and alternate forms are stored as complete profiles and follow their
 * race: a part that equals the race's part changes with it, and a part of the
 * variant's own stays. Parts are compared whole, so a trait with the same name
 * and a different description is the variant's own.
 */
import type { LibraryTraitEffect } from '../../../schemas/effects.ts';
import {
  RACE_ATTRIBUTE_AXES,
  type RaceOption,
  type RaceProfile,
  type RacialSkill,
  type RacialTrait,
} from '../../../schemas/race.ts';
import { canonicalLibraryKey } from '../../libraryIdentity.ts';
import { sameRule } from '../../ruleText.ts';
import type { EntryFields } from '../contract.ts';
import { recorded } from '../exactLine.ts';
import { fold } from '../words.ts';

export type Axis = (typeof RACE_ATTRIBUTE_AXES)[number];
export type OptionList = 'variants' | 'forms';

export function profileOf(entry: EntryFields): RaceProfile {
  return {
    points: Number(entry.points ?? 0),
    attributeModifiers: (entry.attributeModifiers as RaceProfile['attributeModifiers']) ?? {},
    traits: (entry.traits as RacialTrait[] | undefined) ?? [],
    skills: (entry.skills as RacialSkill[] | undefined) ?? [],
    features: (entry.features as string[] | undefined) ?? [],
    effects: (entry.effects as LibraryTraitEffect[] | undefined) ?? [],
  };
}
/** The fields a variant follows. Its points are its own. */
export const FOLLOWED = [
  'attributeModifiers',
  'traits',
  'skills',
  'features',
  'effects',
] as const satisfies readonly (keyof RaceProfile)[];

/** A key no other part has. Existing keys are never rewritten. */
export function unusedKey(name: string, used: readonly string[]): string {
  const slug =
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 150)
      .replace(/^-+|-+$/g, '') || 'entry';
  const taken = new Set(used.map(canonicalLibraryKey));
  for (let n = 1; ; n++) {
    const key = n === 1 ? slug : `${slug}-${n}`;
    if (!taken.has(key)) return key;
  }
}

/** What a part is called: a trait's name, or a skill with its specialty. */
export const labelOf = (part: RacialTrait | RacialSkill) =>
  'specialization' in part && part.specialization
    ? `${part.name} (${part.specialization})`
    : part.name;
type Part = RacialTrait | RacialSkill;
/** Whether two parts say the same, whatever their keys. Blank and missing details are alike. */
export function samePart(a: unknown, b: unknown): boolean {
  if (!a || !b) return !a && !b;
  const said = ({ key: _key, ...part }: Record<string, unknown>) =>
    recorded({ ...part, description: part.description || null });
  return typeof a === 'object' && typeof b === 'object'
    ? sameRule(said(a as Record<string, unknown>), said(b as Record<string, unknown>))
    : a === b;
}
/** The part with this one's key, or else one of its name that belongs to no other key. */
function counterpart<T extends Part>(
  part: T,
  list: readonly T[],
  keyed: readonly T[],
): T | undefined {
  const key = canonicalLibraryKey(part.key);
  return (
    list.find((other) => canonicalLibraryKey(other.key) === key) ??
    list.find(
      (other) =>
        fold(labelOf(other)) === fold(labelOf(part)) &&
        !keyed.some((item) => canonicalLibraryKey(item.key) === canonicalLibraryKey(other.key)),
    )
  );
}
function followParts<T extends Part>(
  old: readonly T[],
  next: readonly T[],
  own: readonly T[],
): T[] {
  const matched = new Set<T>();
  const kept = own.flatMap((part) => {
    const before = counterpart(part, old, own);
    const after = before ? counterpart(before, next, old) : counterpart(part, next, own);
    if (after) matched.add(after);
    if (!before || !samePart(part, before)) return [part];
    return after ? [samePart(part, after) ? part : { ...after, key: part.key }] : [];
  });
  const added = next.filter(
    (part) =>
      !matched.has(part) &&
      !counterpart(part, old, next) &&
      !kept.some((item) => canonicalLibraryKey(item.key) === canonicalLibraryKey(part.key)),
  );
  return [...kept, ...added];
}
/** Which entries of an unkeyed list were rewritten in place, and to what. */
export function rewritten<T>(old: readonly T[], next: readonly T[]): (item: T) => T | undefined {
  const has = (list: readonly T[], item: T) => list.some((other) => sameRule(other, item));
  return (item) => {
    if (old.length !== next.length || has(next, item)) return undefined;
    const now = next[old.findIndex((other) => sameRule(other, item))];
    return now !== undefined && !has(old, now) ? now : undefined;
  };
}
function followList<T>(old: readonly T[], next: readonly T[], own: readonly T[]): T[] {
  const has = (list: readonly T[], item: T) => list.some((other) => sameRule(other, item));
  const now = rewritten(old, next);
  const edits = old.flatMap((item) => now(item) ?? []);
  const kept = own.flatMap((item) => {
    if (!has(old, item) || has(next, item)) return [item];
    return now(item) ?? [];
  });
  return [
    ...kept,
    ...next.filter((item) => !has(old, item) && !has(edits, item) && !has(kept, item)),
  ];
}

/** A stored variant after its race changed from `old` to `next`. Its own parts win. */
export function followBase<T extends RaceProfile>(old: RaceProfile, next: RaceProfile, own: T): T {
  const attributeModifiers = { ...own.attributeModifiers };
  for (const axis of RACE_ATTRIBUTE_AXES) {
    if (own.attributeModifiers[axis] !== old.attributeModifiers[axis]) continue;
    const value = next.attributeModifiers[axis];
    if (value === undefined) delete attributeModifiers[axis];
    else attributeModifiers[axis] = value;
  }
  return {
    ...own,
    attributeModifiers,
    traits: followParts(old.traits, next.traits, own.traits),
    skills: followParts(old.skills, next.skills, own.skills),
    features: followList(old.features, next.features, own.features),
    effects: followList(old.effects, next.effects, own.effects),
  };
}

// --------------------------------------------------- what a base edit changed

/** One part of a variant that changed because the race did. */
export type VariantChange = {
  readonly list: OptionList;
  /** The variant's or form's key and name. */
  readonly option: string;
  readonly name: string;
} & (
  | {
      readonly part: 'attribute';
      readonly axis: Axis;
      readonly before?: number | undefined;
      readonly after?: number | undefined;
    }
  | {
      readonly part: 'trait';
      readonly before?: RacialTrait | undefined;
      readonly after?: RacialTrait | undefined;
    }
  | {
      readonly part: 'skill';
      readonly before?: RacialSkill | undefined;
      readonly after?: RacialSkill | undefined;
    }
  | {
      readonly part: 'feature';
      readonly before?: string | undefined;
      readonly after?: string | undefined;
    }
  | {
      readonly part: 'bonus';
      readonly before?: LibraryTraitEffect | undefined;
      readonly after?: LibraryTraitEffect | undefined;
    }
);
const optionsOf = (entry: EntryFields, list: OptionList) =>
  (entry[list] as readonly RaceOption[] | undefined) ?? [];

/**
 * The values a base edit changes in each variant and form, comparing the stored
 * race with the one about to be saved. Edits to a variant itself are not listed.
 */
export function variantChanges(stored: EntryFields, next: EntryFields): readonly VariantChange[] {
  const old = profileOf(stored);
  const base = profileOf(next);
  return (['variants', 'forms'] as const).flatMap((list) =>
    optionsOf(stored, list).flatMap((before) => {
      const after = optionsOf(next, list).find((option) => option.key === before.key);
      if (!after) return [];
      const where = { list, option: before.key, name: after.name };
      const changes: VariantChange[] = [];
      for (const axis of RACE_ATTRIBUTE_AXES) {
        const [was, is] = [before.attributeModifiers[axis], after.attributeModifiers[axis]];
        if (
          was !== is &&
          was === old.attributeModifiers[axis] &&
          is === base.attributeModifiers[axis]
        )
          changes.push({ ...where, part: 'attribute', axis, before: was, after: is });
      }
      const parts = <T extends Part>(
        was: readonly T[],
        is: readonly T[],
        wasBase: readonly T[],
        isBase: readonly T[],
      ) => [
        ...was.flatMap((part) => {
          const now = counterpart(part, is, was);
          return !samePart(part, now) &&
            wasBase.some((item) => samePart(item, part)) &&
            (now ? isBase.some((item) => samePart(item, now)) : !counterpart(part, isBase, was))
            ? [{ before: part, ...(now ? { after: now } : {}) }]
            : [];
        }),
        ...is
          .filter(
            (part) =>
              !counterpart(part, was, is) &&
              !counterpart(part, wasBase, is) &&
              isBase.some((item) => samePart(item, part)),
          )
          .map((part) => ({ after: part })),
      ];
      for (const change of parts(before.traits, after.traits, old.traits, base.traits))
        changes.push({ ...where, part: 'trait', ...change });
      for (const change of parts(before.skills, after.skills, old.skills, base.skills))
        changes.push({ ...where, part: 'skill', ...change });
      const lists = <T>(
        was: readonly T[],
        is: readonly T[],
        wasBase: readonly T[],
        isBase: readonly T[],
      ) => {
        const has = (items: readonly T[], item: T) => items.some((other) => sameRule(other, item));
        const now = rewritten(wasBase, isBase);
        const edits = new Set<T>();
        const gone = was
          .filter((item) => !has(is, item) && has(wasBase, item) && !has(isBase, item))
          .map((item) => {
            const edit = now(item);
            if (edit === undefined || !has(is, edit)) return { before: item };
            edits.add(edit);
            return { before: item, after: edit };
          });
        const added = is.filter(
          (item) =>
            !has(was, item) && !has(wasBase, item) && has(isBase, item) && !has([...edits], item),
        );
        return [...gone, ...added.map((item) => ({ after: item }))];
      };
      for (const change of lists(before.features, after.features, old.features, base.features))
        changes.push({ ...where, part: 'feature', ...change });
      for (const change of lists(before.effects, after.effects, old.effects, base.effects))
        changes.push({ ...where, part: 'bonus', ...change });
      return changes;
    }),
  );
}

/** The race about to be saved, with one variant keeping the value it had before the edit. */
export function keepVariantValue(
  next: EntryFields,
  change: VariantChange,
): Record<string, unknown> {
  /** Puts `before` where `after` stands, or at the end when the edit had removed it. */
  const restore = <T>(items: readonly T[], same: (a: T, b: T) => boolean, was?: T, is?: T): T[] => {
    const at = is === undefined ? -1 : items.findIndex((item) => same(item, is));
    if (at < 0) return was === undefined ? [...items] : [...items, was];
    return items.flatMap((item, index) => (index !== at ? [item] : was === undefined ? [] : [was]));
  };
  return {
    ...next,
    [change.list]: optionsOf(next, change.list).map((option) => {
      if (option.key !== change.option) return option;
      switch (change.part) {
        case 'attribute': {
          const attributeModifiers = { ...option.attributeModifiers };
          if (change.before === undefined) delete attributeModifiers[change.axis];
          else attributeModifiers[change.axis] = change.before;
          return { ...option, attributeModifiers };
        }
        case 'trait':
          return {
            ...option,
            traits: restore(option.traits, samePart, change.before, change.after),
          };
        case 'skill':
          return {
            ...option,
            skills: restore(option.skills, samePart, change.before, change.after),
          };
        case 'feature':
          return {
            ...option,
            features: restore(option.features, sameRule, change.before, change.after),
          };
        case 'bonus':
          return {
            ...option,
            effects: restore(option.effects, sameRule, change.before, change.after),
          };
      }
    }),
  };
}
