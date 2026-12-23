/** What a bonus changes, by how much, with what and when. */
import { HIT_LOCATIONS, locationLabel } from '../../constants/hitLocations.ts';
import type { TraitEffect, WeaponSelector } from '../../schemas/effects.ts';
import type { EnchantmentEffect } from '../../schemas/inventory.ts';
import {
  type Breakdown,
  type Marker,
  type Part,
  amount,
  byClause,
  cutAt,
  when,
} from './clauses.ts';
import { signed } from './words.ts';

type Items = Extract<Part, { is: 'what' }>['items'];
type Told = { readonly kind: string; readonly item: Items[number] };

const TARGETS: Readonly<Record<string, readonly [kind: string, text: string]>> = {
  st: ['attribute', 'ST'],
  dx: ['attribute', 'DX'],
  iq: ['attribute', 'IQ'],
  ht: ['attribute', 'HT'],
  hp: ['attribute', 'HP'],
  fp: ['attribute', 'FP'],
  will: ['attribute', 'Will'],
  per: ['attribute', 'Perception'],
  basic_speed: ['attribute', 'Basic Speed'],
  basic_move: ['attribute', 'Basic Move'],
  dodge: ['defense', 'Dodge'],
  parry: ['defense', 'Parry'],
  block: ['defense', 'Block'],
  fright_check: ['roll', 'Fright Check'],
  damage_thrust: ['damage', 'Thrust'],
  damage_swing: ['damage', 'Swing'],
  dr: ['armor', 'DR'],
  weapon_attack: ['attack', 'To hit'],
  weapon_damage: ['attack', 'Damage'],
  weapon_accuracy: ['attack', 'Accuracy'],
  weapon_parry: ['defense', 'Parry'],
  weapon_block: ['defense', 'Block'],
};
export const DEFENSES: Part = {
  is: 'what',
  items: ['Dodge', 'Parry', 'Block'].map((text) => ({ text })),
  caption: 'defenses',
};

/** "Guns (Pistol)", linked to the skill itself. */
export function skillThing(name: string, specialty?: string | null): Items[number] {
  if (name === '*') return { text: `All skills${specialty === '*' ? ' (any)' : ''}` };
  const special = specialty ? ` (${specialty === '*' ? 'any' : specialty})` : '';
  return { text: `${name}${special}`, link: { section: 'skills', name } };
}
/** Things of one kind share a caption. */
function grouped(things: readonly Told[]): Part[] {
  const kinds = [...new Set(things.map(({ kind }) => kind))];
  return kinds.map((kind) => {
    const items = things.filter((thing) => thing.kind === kind).map(({ item }) => item);
    const several = items.length > 1 && !['damage', 'armor'].includes(kind);
    return { is: 'what', items, caption: several ? `${kind}s` : kind };
  });
}
export const change = (value: number, caption?: string): Part =>
  amount(signed(value), caption ?? (value < 0 ? 'penalty' : 'bonus'));

function weapons(selector: WeaponSelector): Part[] {
  const mode = selector.modeName ? [when(selector.modeName, 'attack')] : [];
  if (selector.kind === 'weapon_skill') {
    const { text, link } = skillThing(selector.skillName, selector.skillSpecialty);
    return [when(selector.skillName === '*' ? 'any skill' : text, 'using', link), ...mode];
  }
  const name =
    selector.kind === 'library_item'
      ? selector.libraryItemName
      : selector.kind === 'weapon_name'
        ? selector.weaponName
        : 'this weapon';
  return [when(name, 'with', { section: 'items', name }), ...mode];
}
const placeName = (place: string) =>
  (HIT_LOCATIONS as readonly string[]).includes(place) ? locationLabel(place) : place;

/** Bonuses that one phrase carries. `leveled` when what gives them has a level of its own. */
export function bonusParts(
  effects: readonly TraitEffect[],
  leveled: boolean,
): { readonly parts: readonly Part[]; readonly shown: readonly string[] } {
  const [first] = effects;
  if (!first) return { parts: [], shown: [] };
  const each = first.scaling === 'per_level';
  const things = effects.flatMap((effect, index): Told[] => {
    if (effect.target === 'skill')
      return [{ kind: 'skill', item: skillThing(effect.skillName ?? '', effect.skillSpecialty) }];
    // "DR on both arms" is one thing in two places.
    if (effect.hitLocation && index) return [];
    const [kind, text] = TARGETS[effect.target] ?? ['bonus', effect.target.replaceAll('_', ' ')];
    return [{ kind, item: { text } }];
  });
  const places = effects.flatMap(({ hitLocation }) =>
    hitLocation ? [placeName(hitLocation)] : [],
  );
  const situation = first.conditionLabel ?? first.conditionGroup?.replaceAll('_', ' ');
  return {
    parts: [
      ...grouped(things),
      change(first.value, each && leveled ? 'each level' : undefined),
      ...(first.weaponSelector ? weapons(first.weaponSelector) : []),
      ...(places.length ? [when(places.join(', '), 'on')] : []),
      ...(situation ? [when(situation, 'when')] : []),
    ],
    shown: each && !leveled ? ['per level'] : [],
  };
}

/** Another bonus starts after a semicolon, or after a comma or "and" before a number. */
const NEXT =
  /\s*;\s*(?:and\b\s*)?|(?:\s*[,&]\s*(?:and\s+)?|(?<=\s)and\s+)(?=[+\-−–]\s*\d|DR\s*\+?\d)/i;
const GIVES = /^\s*gives\b\s*:?\s*/i;
export const cutBonuses = (text: string) => cutAt(text, NEXT, GIVES);
export const markBonuses: Marker<readonly TraitEffect[]> = byClause(
  ({ text }) => cutBonuses(text),
  (effects, { section }): Breakdown => {
    const { parts, shown } = bonusParts(effects, section === 'traits');
    return { rows: [{ parts }], shown };
  },
);

// ------------------------------------------------------------- enchantments

/** Bonuses of one size that an enchantment gives its item. */
export function enchantmentParts(effects: readonly EnchantmentEffect[]): {
  readonly parts: readonly Part[];
  readonly shown: readonly string[];
} {
  const [first] = effects;
  if (!first) return { parts: [], shown: [] };
  const { target, value, damageType } = first;
  if (target === 'db') return { parts: [DEFENSES, change(value)], shown: [] };
  if (target === 'armor_divisor')
    return { parts: [...pill('Armor', 'against'), amount(value, 'divisor')], shown: [] };
  if (target === 'weight_reduction_percent')
    return {
      parts: [
        ...pill('Weight', 'item'),
        amount(`${Math.abs(value)}%`, value < 0 ? 'heavier' : 'lighter'),
      ],
      shown: [],
    };
  const things = effects.map((effect): Told => {
    if (effect.target === 'skill')
      return { kind: 'skill', item: skillThing(effect.skillName ?? '') };
    const [kind, text] = TARGETS[effect.target] ?? ['item', effect.target];
    return { kind, item: { text } };
  });
  return { parts: [...grouped(things), change(value)], shown: damageType ? [damageType] : [] };
}
const pill = (text: string, kind: string) => grouped([{ kind, item: { text } }]);
const NEXT_MAGIC =
  /\s*;\s*(?:and\b\s*)?|(?:\s*,\s*(?:and\s+)?|(?<=\s)and\s+)(?=[+\-−–]\s*\d|\d+\s*%|armou?r\s+divisor)/i;
export const cutEnchantment = (text: string) => cutAt(text, NEXT_MAGIC, GIVES);
