/** Enchantments: what they can be put on, what they give, and how copies combine. */
import {
  type EnchantmentApplicability,
  type EnchantmentEffect,
  type EnchantmentLevel,
  type EnchantmentStackingPolicy,
  enchantmentEffect,
} from '../../schemas/inventory.ts';
import { sameRule } from '../ruleText.ts';
import { repeatLine } from './activeEffects.ts';
import { cutEnchantment, enchantmentParts } from './bonusParts.ts';
import { byClause, explain, oneClause, what, when } from './clauses.ts';
import { plainLine, publicationLines, refused, tagsLine, understood } from './common.ts';
import { type EntryLine, entryLine } from './contract.ts';
import {
  type LineReader,
  WEAPON_WORDS,
  bareName,
  listed,
  phrases,
  quote,
  readLine,
  readSkill,
  signed,
  weaponWords,
} from './effects.ts';

const FITS = [
  ['weapon', 'weapons', /^weapons?$/i],
  ['armor', 'armor', /^armou?r$/i],
  ['shield', 'shields', /^shields?$/i],
  ['any', 'any item', /^any(?:thing| items?)?$/i],
] as const;
const fitsLine = entryLine<EnchantmentApplicability>({
  id: 'fits',
  label: 'Fits',
  owns: ['applicability'],
  examples: [
    { text: 'weapons', means: 'Does nothing on armor or other gear.' },
    { text: 'armor', means: 'Only for items worn as armor.' },
    { text: 'shields', means: 'Only for shields. Without this line it fits any item.' },
  ],
  marks: oneClause((kind) =>
    explain([[when(FITS.find(([value]) => value === kind)?.[1] ?? '', 'fits')]]),
  ),
  rules: ({ applicability }) =>
    applicability && applicability !== 'any' ? [applicability as EnchantmentApplicability] : [],
  write: (kind) => FITS.find(([value]) => value === kind)?.[1] ?? null,
  read: (text) => {
    const found = FITS.find(([, , words]) => words.test(plainLine(text)));
    return found
      ? understood(found[0])
      : refused(text, 'Write “weapons”, “armor”, “shields” or “any item”.');
  },
  fields: ([kind]) => ({ applicability: kind ?? 'any' }),
});

// ----------------------------------------------------------------- bonuses

/** Damage types a line carries bare. Another one is kept in quotes. */
const DAMAGE_TYPES = [
  ...['burn', 'burning', 'fire', 'cold', 'lightning', 'electrical', 'acid', 'cor', 'corrosion'],
  ...['cr', 'crushing', 'cut', 'cutting', 'imp', 'impaling', 'pi', 'piercing'],
  ...['tox', 'toxic', 'fat', 'fatigue', 'holy'],
];
const NEXT = /(?:,\s*(?:and\b\s*)?|and\s+)(?=[+\-−–]\s*\d|\d+\s*%|armou?r\s+divisor)/iy;

function readPart(reader: LineReader, skills: readonly string[]): Omit<EnchantmentEffect, 'value'> {
  reader.space();
  const start = reader.pos;
  const longer = reader.known(skills)?.length ?? 0;
  for (const [target, , pattern] of [
    ...WEAPON_WORDS,
    ['dr', 'DR', /DR|damage\s+resistance/iy] as const,
    ['db', 'DB', /DB|defen[sc]e\s+bonus/iy] as const,
  ]) {
    const found = reader.word(pattern);
    if (found && found[0].length >= longer) return { target };
    reader.pos = start;
  }
  const kept = reader.quoted();
  if (kept !== undefined && reader.take(/damage\b/iy))
    return { target: 'weapon_damage', damageType: kept };
  reader.pos = start;
  const type = longer
    ? null
    : reader.peek(/(\p{L}[\p{L}-]*(?:\s+(?!and\b|or\b|damage\b)[\p{L}-]+)*)\s+damage\b/iuy);
  if (type?.[1]) {
    const words = type[1];
    if (!DAMAGE_TYPES.includes(words.toLowerCase()))
      reader.fail(`${words} is not a damage type known here.`, start, start + words.length, [
        { label: `Keep “${words}”`, text: quote(words) },
      ]);
    reader.pos += type[0].length;
    return { target: 'weapon_damage', damageType: words };
  }
  if (!longer) reader.take(/the\s+/iy);
  const { skillName, skillSpecialty } = readSkill(reader, skills);
  reader.take(/skill\b/iy);
  return {
    target: 'skill',
    skillName:
      skillSpecialty === undefined || skillSpecialty === '*'
        ? skillName
        : `${skillName} (${skillSpecialty})`,
  };
}

function readBonus(reader: LineReader, skills: readonly string[]): EnchantmentEffect[] {
  const divisor = reader.take(/armou?r\s+divisor\s*\(?\s*([−–-]?\d+)\s*\)?(?![.\d])/iy);
  if (divisor)
    return [{ target: 'armor_divisor', value: Number(divisor[1]?.replace(/[−–]/, '-')) }];
  if (reader.peek(/armou?r\s+divisor\b/iy))
    reader.fail('Write a whole armor divisor, such as “armor divisor (2)”.');
  const weight = reader.take(/(\d+)\s*%\s*(lighter|heavier)\b/iy);
  if (weight) {
    const value = Number(weight[1]);
    return [
      {
        target: 'weight_reduction_percent',
        value: value && weight[2]?.toLowerCase() === 'heavier' ? -value : value,
      },
    ];
  }
  if (reader.peek(/[+\-−–]?\s*\d+\s*%/y))
    reader.fail('Write a weight change as “20% lighter” or “10% heavier”.');
  const printed = reader.take(/(DR|DB)\s*\+\s*(\d+)(?![\d.%×]|[dx]\b)/iy);
  if (printed)
    return [{ target: /^dr$/i.test(printed[1] ?? '') ? 'dr' : 'db', value: Number(printed[2]) }];
  const value = reader.amount();
  const effects: EnchantmentEffect[] = [];
  reader.take(/to\b/iy);
  do {
    reader.take(/to\b/iy);
    effects.push({ ...readPart(reader, skills), value });
  } while (!reader.peek(NEXT) && reader.another());
  return effects;
}
function readBonuses(reader: LineReader, skills: readonly string[]): EnchantmentEffect[] {
  const effects: EnchantmentEffect[] = [];
  for (;;) {
    reader.space();
    const start = reader.pos;
    for (const effect of readBonus(reader, skills)) {
      const checked = enchantmentEffect.safeParse(effect);
      if (!checked.success)
        reader.fail(
          `This bonus is not valid. ${checked.error.issues[0]?.message ?? ''}`.trim(),
          start,
          reader.pos,
        );
      else effects.push(checked.data);
    }
    if (reader.done) return effects;
    const at = reader.pos;
    if (reader.peek(/(?:\/|per\b)\s*level\b/iy))
      reader.fail(
        'Write what each level gives on its own Level line, such as “2 gives +2 damage”.',
      );
    if (!reader.take(/;\s*(?:and\b)?/iy) && !reader.take(NEXT))
      reader.fail(
        'This isn’t part of a bonus. An enchantment helps whenever its item is in use; “;” starts another bonus.',
      );
    if (reader.done) reader.fail('Add another bonus, or remove the separator.', at);
  }
}

function skillWords(name: string, skills: readonly string[], quoted: boolean) {
  if (name === '*') return 'all skills';
  const [, base, specialty] = /^(.+) \(([^()",;“”]+)\)$/.exec(name) ?? [];
  return !quoted && base && !skills.includes(name) && skills.includes(base)
    ? `${bareName(base, skills, false)} (${specialty})`
    : bareName(name, skills, quoted);
}
/** Several bonuses of the same size share their number, as in "+1 to hit and damage". */
const together = (a: EnchantmentEffect, b: EnchantmentEffect) =>
  a.value === b.value &&
  ((a.target === 'skill' && b.target === 'skill') ||
    [a, b].every(({ target, damageType }) => target.startsWith('weapon_') && !damageType));
function writeBonuses(effects: readonly EnchantmentEffect[], skills: readonly string[]) {
  for (const quoted of [false, true]) {
    const text = phrases(effects, together)
      .map((group) => {
        const [first] = group;
        if (!first) return '';
        const { target, value, damageType } = first;
        if (target === 'armor_divisor')
          return `armor divisor (${value < 0 ? `−${-value}` : value})`;
        if (target === 'weight_reduction_percent')
          return value < 0 ? `${-value}% heavier` : `${value}% lighter`;
        if (target === 'dr' || target === 'db') return `${signed(value)} ${target.toUpperCase()}`;
        if (target === 'skill') {
          const names = group.map((item) => skillWords(item.skillName ?? '', skills, quoted));
          return `${signed(value)} to ${listed(names)}`;
        }
        if (damageType !== undefined)
          return `${signed(value)} ${
            DAMAGE_TYPES.includes(damageType) ? damageType : quote(damageType)
          } damage`;
        return `${signed(value)} ${weaponWords(group.map((item) => item.target))}`;
      })
      .join('; ');
    if (/[\r\n]/.test(text)) return null;
    const back = readLine(text, (reader) => readBonuses(reader, skills));
    if (back.ok && sameRule(back.value, effects)) return text;
  }
  return null;
}
const givesLine = entryLine<readonly EnchantmentEffect[]>({
  id: 'gives',
  label: 'Gives',
  owns: ['effects'],
  repeats: true,
  suggests: ['skills'],
  examples: [
    { text: '+1 to hit and damage', means: 'Helps every attack made with the item.' },
    { text: '+2 fire damage', means: 'Extra damage of its own type.' },
    { text: '+3 DR', means: 'Added to the armor’s own DR. “+1 DB” helps defenses.' },
    { text: '25% lighter; armor divisor (2)', means: 'Two bonuses on one line.' },
  ],
  marks: byClause(
    ({ text }) => cutEnchantment(text),
    (effects) => {
      const { parts, shown } = enchantmentParts(effects);
      return explain([parts], shown);
    },
  ),
  rules: (entry) => phrases((entry.effects as EnchantmentEffect[] | undefined) ?? [], together),
  write: (effects, context) => writeBonuses(effects, context.names.skills),
  read: (text, context) =>
    readLine(text, (reader) => {
      reader.take(/gives\b\s*:?/iy);
      return readBonuses(reader, context.names.skills);
    }),
  fields: (rules) => ({ effects: rules.flat() }),
});

// ------------------------------------------------------------------ levels

const levelLine = entryLine<EnchantmentLevel>({
  id: 'level',
  label: 'Level',
  owns: ['levels'],
  repeats: true,
  suggests: ['skills'],
  examples: [
    { text: '1 gives +1 damage', means: 'What the enchantment adds at level 1.' },
    { text: '2 (Greater) gives +2 damage', means: 'A level with a name of its own.' },
  ],
  marks: oneClause(({ level, label, effects }) => {
    const given = phrases(effects, together).map(enchantmentParts);
    const at = when(String(level), 'level');
    const [first, ...rest] = given.map(({ parts }) => parts);
    return explain(
      [first ? [...first, at] : [what('Nothing', 'gives'), at], ...rest],
      [...(label ? [label] : []), ...given.flatMap(({ shown }) => shown)],
    );
  }),
  rules: (entry) => (entry.levels as EnchantmentLevel[] | undefined) ?? [],
  write: ({ level, label, effects }, context) => {
    const gives = effects.length ? writeBonuses(effects, context.names.skills) : 'nothing';
    if (gives === null || /[\r\n]/.test(label ?? '')) return null;
    const plain = label !== undefined && !/[()"“”\\]|\s\s/.test(label);
    return `${level}${label === undefined ? '' : ` (${plain ? label : quote(label)})`} gives ${gives}`;
  },
  read: (text, context) =>
    readLine(text, (reader: LineReader) => {
      const start = reader.pos;
      const level = Number(reader.take(/(?:level\s+)?(\d+)(?![.,\d])/iy)?.[1] ?? 0);
      if (level < 1 || level > 100)
        reader.fail('Start with a level from 1 to 100, such as “2 gives +2 damage”.', start);
      let label: string | undefined;
      const at = reader.pos;
      if (reader.take(/\(/y)) {
        label =
          reader.quoted() ??
          reader
            .take(/[^()"“”]+/y)?.[0]
            .trim()
            .replace(/\s+/g, ' ');
        if (!label || !reader.take(/\)/y))
          reader.fail('Finish the level’s name, for example (Greater).', at);
        if (label.length > 80) reader.fail('Use at most 80 characters.', at, reader.pos);
      }
      if (!reader.take(/(?::|=)\s*(?:gives\b)?|gives\b\s*:?/iy))
        reader.fail('Say what this level gives, such as “2 gives +2 damage”.');
      const effects = reader.take(/nothing(?=\s*$|\s*\.)/iy)
        ? []
        : readBonuses(reader, context.names.skills);
      return { level, ...(label ? { label: label.trim() } : {}), effects };
    }),
  continues: (text, rules) => {
    const level = Number(/\d+/.exec(text)?.[0]);
    return rules.find((rule) => rule.level === level);
  },
  fields: (rules) => ({ levels: [...rules] }),
  check: ({ level }, entry) =>
    ((entry.levels as EnchantmentLevel[] | undefined) ?? []).filter((item) => item.level === level)
      .length > 1
      ? `Level ${level} is written twice.`
      : null,
});

const stackingLine = repeatLine({
  field: 'stackingPolicy',
  noun: 'enchantments',
  longestKey: 80,
  kinds: ['highest', 'additive'],
  examples: [
    {
      text: 'enchantments with this name, only the highest bonus counts',
      means: 'A second copy does not help. Without this line, copies add up.',
    },
    {
      text: 'ward enchantments, only the highest bonus counts',
      means: 'Every enchantment that names “ward” here shares one bonus.',
    },
  ],
  stored: (entry) => {
    const policy = entry.stackingPolicy as EnchantmentStackingPolicy;
    return policy.kind === 'stack' ? null : policy;
  },
  value: (repeat, ownKey): EnchantmentStackingPolicy =>
    repeat?.kind === 'highest' ? { kind: 'highest', key: repeat.key ?? ownKey } : { kind: 'stack' },
});

export const enchantmentLines: readonly EntryLine[] = [
  fitsLine,
  givesLine,
  levelLine,
  stackingLine,
  tagsLine,
  ...publicationLines,
];
