import { LEAST_POWER } from '../../../constants/magic.ts';
import type { LibraryEnchantmentOut } from '../../../schemas/campaignLibrary.ts';
import type { EnchantmentRef, MagicItemData, PowerstoneData } from '../../../schemas/inventory.ts';
import { canAdoptLibraryEntry } from '../../libraryIdentity.ts';
import { NOT_HERE, type RuleRead, similarNames } from '../../ruleText.ts';
import { enchantmentParts } from '../bonusParts.ts';
import { type Part, amount, beforeNotes, explain, what, when } from '../clauses.ts';
import { plainLine, refused, understood } from '../common.ts';
import { type EntryContext, type EntryLine, entriesNamed } from '../contract.ts';
import { QUOTED, exactLine, quoted, sameName, unquoted } from '../exactLine.ts';
import { keptNotes, notedForms, readNoted } from '../notes.ts';

const shownNotes = (notes: string | null | undefined) => (notes?.trim() ? notes : null);

// -------------------------------------------------------------- powerstone

const POWERSTONE =
  /^(?:(?:holds|stores)\s+)?(?:up to\s+)?(\d+)(?:\s+(?:points?(?: of energy)?|energy))?(?:\s*(?:,|;|\band\b)\s*(?:starts|starting)\s+(?:with\s+(\d+)(?:\s+(?:points?|energy))?|(full|empty)))?$/i;
const powerstoneLine = exactLine<PowerstoneData>({
  id: 'powerstone',
  label: 'Powerstone',
  owns: ['powerstoneData'],
  block: true,
  examples: [
    { text: 'holds up to 7 energy, starts with 5', means: 'Energy a caster can spend, now at 5.' },
    { text: 'holds up to 10 energy', means: 'Starts full.' },
    { text: 'holds up to 5 energy, starts empty', means: 'Has to be charged before use.' },
  ],
  marks: beforeNotes(
    ({ notes }) => notes,
    ({ maxEnergy, currentEnergy }) =>
      explain([
        [
          what('Energy', 'powerstone'),
          amount(maxEnergy, 'holds'),
          amount(currentEnergy, 'starts with'),
        ],
      ]),
  ),
  rules: (entry) => (entry.powerstoneData ? [entry.powerstoneData as PowerstoneData] : []),
  forms: ({ maxEnergy, currentEnergy, notes }) =>
    notedForms(
      `holds up to ${maxEnergy} energy${
        currentEnergy === maxEnergy
          ? ''
          : currentEnergy === 0
            ? ', starts empty'
            : `, starts with ${currentEnergy}`
      }`,
      notes,
    ),
  shown: ({ notes, ...stone }) => ({ ...stone, notes: shownNotes(notes) }),
  read: (text, _context, stored) => {
    const read = readNoted<PowerstoneData>(
      text,
      (head) => {
        const typed = POWERSTONE.exec(plainLine(head));
        if (!typed)
          return refused(
            head,
            'Write how much it holds and starts with, such as “holds up to 7 energy, starts with 5”.',
          );
        const maxEnergy = Number(typed[1]);
        const currentEnergy = typed[2]
          ? Number(typed[2])
          : typed[3]?.toLowerCase() === 'empty'
            ? 0
            : maxEnergy;
        if (maxEnergy < 1 || maxEnergy > 100)
          return refused(head, 'A powerstone holds from 1 to 100 energy.');
        return currentEnergy <= maxEnergy
          ? understood({ maxEnergy, currentEnergy })
          : refused(head, `It cannot start with more than the ${maxEnergy} it holds.`);
      },
      (opening) => /^\s*start(?:s|ing)\s+(?:with\s+\d|full|empty)/i.test(opening),
    );
    return read.ok
      ? { ...read, value: { ...read.value.value, ...keptNotes(read.value.notes, stored) } }
      : read;
  },
  fields: ([stone]) => ({ powerstoneData: stone ?? null }),
});

// ------------------------------------------------------------------- casts

const SPELL_QUOTED = new RegExp(`^${QUOTED}`);
const AT_SKILL = /(?<=[\s,"])(?:at|with)\s+(?:skill|power)\s*(?:[-−]\s*)?(\d+)(?![\d.])/i;
function castsHead(head: string, context: EntryContext): RuleRead<MagicItemData> {
  const line = head.trim().replace(/^casts\s+/i, '');
  const named = SPELL_QUOTED.exec(line)?.[0] ?? '';
  const level = AT_SKILL.exec(line.slice(named.length));
  const at = named.length + (level?.index ?? 0);
  const words = line.slice(0, at).trim().replace(/,$/, '').trimEnd();
  const after = line.slice(at + (level?.[0].length ?? 0)).trim();
  const literal = named !== '' && words === named;
  if (!level || (words.includes('"') && !literal) || !/^(?:[,;]|\.?$)/.test(after))
    return refused(
      head,
      'Write the spell and the skill it is cast at, such as “Fireball at skill 15”.',
    );
  const skill = level[1] ?? '';
  const rest = after.slice(1).trim();
  const spellName = literal ? unquoted(words.slice(1, -1)).trim() : words.trim();
  const start = head.indexOf(words);
  const problem = (
    message: string,
    fixes: { label: string; text: string }[] = [],
    brief?: string,
  ) => refused(head, message, fixes, start, start + words.length, brief);
  if (!spellName) return problem('Name the spell.');
  const known = context.names.spells.find((name) => sameName(name, spellName));
  if (!literal && !known)
    return problem(
      `${spellName} is not a spell in this library.`,
      [
        ...similarNames(spellName, context.names.spells).map((name) => ({
          label: `Use ${name}`,
          text: name,
        })),
        { label: `Keep “${spellName}”`, text: quoted(spellName) },
      ],
      NOT_HERE,
    );
  if (Number(skill) > 40) return refused(head, 'The highest skill is 40.');
  let mode: MagicItemData['mode'] = 'powered';
  let energyCost: number | undefined;
  for (const part of rest ? plainLine(rest).split(/\s*[,;]\s*(?:and\s+)?|\s+and\s+/) : []) {
    const energy =
      /^cost(?:s|ing)?\s+(?:(\d{1,2})|no)(?:\s+(?:energy|fp))?$/i.exec(part) ??
      /^(\d{1,2})\s+(?:energy|fp)$/i.exec(part);
    if (/^always on$/i.test(part) && mode === 'powered') mode = 'continuous';
    else if (energy && energyCost === undefined) energyCost = Number(energy[1] ?? 0);
    else
      return refused(
        head,
        'After the skill, write “always on” or what a casting costs, such as “costing 2 energy”.',
        [],
        head.lastIndexOf(rest),
      );
  }
  return understood({
    spellName: literal ? spellName : (known ?? spellName),
    spellSkillLevel: Number(skill),
    mode,
    ...(energyCost === undefined ? {} : { energyCost }),
  });
}
const castsLine = exactLine<MagicItemData>({
  id: 'casts',
  label: 'Casts',
  owns: ['magicItemData'],
  block: true,
  suggests: ['spells'],
  examples: [
    {
      text: 'Fireball at skill 16, costing 2 energy',
      means: 'The user pays 2 energy and rolls against 16, the item\u2019s Power.',
    },
    { text: 'Light at skill 15, always on', means: 'Works while worn, at no cost.' },
    {
      text: 'Fireball at skill 20',
      means: 'With no cost recorded, the player enters it at each casting.',
    },
  ],
  marks: beforeNotes(
    ({ notes }) => notes,
    ({ spellName, spellSkillLevel, mode, energyCost }) =>
      explain([
        [
          what(spellName, 'spell', { section: 'spells', name: spellName }),
          amount(spellSkillLevel, 'skill'),
          ...(energyCost == null ? [] : [amount(energyCost, 'energy')]),
          ...(mode === 'continuous' ? [when('always', 'on')] : []),
        ],
      ]),
  ),
  rules: (entry) => (entry.magicItemData ? [entry.magicItemData as MagicItemData] : []),
  forms: ({ spellName, spellSkillLevel, mode, energyCost, notes }) =>
    [spellName, quoted(spellName)].flatMap((name) =>
      notedForms(
        `${name} at skill ${spellSkillLevel}${mode === 'continuous' ? ', always on' : ''}${
          energyCost == null ? '' : `, costing ${energyCost} energy`
        }`,
        notes,
      ),
    ),
  shown: ({ notes, ...item }) => ({ ...item, notes: shownNotes(notes) }),
  read: (text, context, stored) => {
    const read = readNoted(
      text,
      (head) => castsHead(head, context),
      (opening) => /^\s*(?:always on|cost(?:s|ing)?\s+(?:\d|no\b))/i.test(opening),
    );
    if (!read.ok) return read;
    const { value } = read.value;
    const spellName =
      stored && sameName(stored.spellName, value.spellName) ? stored.spellName : value.spellName;
    return {
      ...read,
      value: { ...value, spellName, ...keptNotes(read.value.notes, stored) },
    };
  },
  fields: ([item]) => ({ magicItemData: item ?? null }),
});

// ---------------------------------------------------------- enchanted with

type Definition = Pick<
  LibraryEnchantmentOut,
  | 'id'
  | 'name'
  | 'source'
  | 'sourceId'
  | 'preferredEdition'
  | 'revision'
  | 'applicability'
  | 'effects'
  | 'levels'
  | 'stackingPolicy'
>;
/** Usable enchantments with the name that picks exactly one: plain, or with its book. */
function definitionsNamed(
  context: EntryContext,
  name: string,
): readonly { readonly label: string | null; readonly definition: Definition }[] {
  const all = (
    entriesNamed(context, 'enchantments', name) as unknown as (Definition &
      Parameters<typeof canAdoptLibraryEntry>[0])[]
  ).filter(canAdoptLibraryEntry);
  const preferred = all.filter((item) => item.preferredEdition);
  const plain = all.length === 1 ? all[0] : preferred.length === 1 ? preferred[0] : undefined;
  return all.map((definition) => {
    const book = context.sources.find((source) => source.id === definition.sourceId)?.abbreviation;
    return {
      definition,
      label: definition === plain ? definition.name : book ? `${definition.name} (${book})` : null,
    };
  });
}
const linkTo = (definition: Definition): EnchantmentRef => ({
  spellName: definition.name,
  definitionId: definition.id,
  definitionRevision: definition.revision >= 0 ? definition.revision : null,
  definitionSource: definition.source,
  mechanics: {
    applicability: definition.applicability,
    effects: definition.effects,
    levels: definition.levels,
    stackingPolicy: definition.stackingPolicy,
  },
});
const isLinked = (ref: EnchantmentRef) => ref.definitionId != null;

/** The enchantment name at the start of a line, and where the rest begins. */
function nameAt(head: string, names: readonly string[]) {
  const from = head.length - head.trimStart().length;
  const literal = new RegExp(QUOTED, 'y');
  literal.lastIndex = from;
  const found = literal.exec(head);
  if (found)
    return {
      name: unquoted(found[0].slice(1, -1)).trim(),
      literal: true,
      from,
      to: literal.lastIndex,
    };
  const rest = head.slice(from).toLowerCase();
  let known = 0;
  for (const name of names)
    if (
      name.length > known &&
      rest.startsWith(name.toLowerCase()) &&
      /^\s*(?:$|[,;.(]|\+?\d)/.test(rest.slice(name.length))
    )
      known = name.length;
  if (!known) known = (/^[^,;(+]*/.exec(rest)?.[0] ?? '').trimEnd().length;
  const book = /^\s*\([^()]*\)/.exec(head.slice(from + known))?.[0].length ?? 0;
  const to = from + known + book;
  return { name: head.slice(from, from + known), literal: false, from, to };
}

function enchantmentHead(
  head: string,
  context: EntryContext,
  stored: EnchantmentRef | undefined,
): RuleRead<EnchantmentRef> {
  const { name, literal, from, to } = nameAt(head, [
    ...context.names.enchantments,
    ...(stored ? [stored.spellName] : []),
  ]);
  const problem = (
    message: string,
    fixes: { label: string; text: string }[] = [],
    brief?: string,
  ) => refused(head, message, fixes, from, to, brief);
  if (!name) return problem('Name the enchantment.');
  const written = head.slice(from, to).trim();
  const choices = definitionsNamed(context, name);
  const chosen = choices.find(({ label }) => label !== null && sameName(label, written));
  const same = stored && sameName(stored.spellName, name) ? stored : undefined;
  // The stored link stands while the text still names it, even when its definition is gone.
  const held =
    same &&
    isLinked(same) &&
    !literal &&
    (chosen
      ? chosen.definition.id === same.definitionId
      : sameName(written, name) &&
        !choices.some(({ definition }) => definition.id !== same.definitionId));
  let base: EnchantmentRef;
  if (literal) {
    if (!same)
      return problem(
        `${name} is not attached from this library. Add it under Enchantments, then write it without quotes.`,
      );
    base = isLinked(same)
      ? { ...same, definitionId: null, definitionRevision: null, definitionSource: null }
      : same;
  } else if (held) base = same;
  else if (chosen) base = linkTo(chosen.definition);
  else if (choices.length)
    return problem(
      `Several books define ${name}. Write which one.`,
      choices.flatMap(({ label }) => (label ? [{ label: `Use ${label}`, text: label }] : [])),
    );
  else
    return problem(
      context.names.enchantments.some((item) => sameName(item, name))
        ? `${name} cannot be used yet. Finish its library entry first.`
        : `${name} is not an enchantment in this library.`,
      similarNames(name, context.names.enchantments).map((item) => ({
        label: `Use ${item}`,
        text: item,
      })),
      context.names.enchantments.some((item) => sameName(item, name)) ? undefined : NOT_HERE,
    );

  const seen: { level?: number; spellLevel?: number; category?: string } = {};
  let at = to;
  const rest = (pattern: RegExp) => {
    const found = pattern.exec(head.slice(at));
    if (found) at += found[0].length;
    return found;
  };
  // "Puissance +2" is how books write level 2.
  const plus = rest(/^\s*\+?(\d+)(?=\s*(?:$|[,;.]))/);
  if (plus) seen.level = Number(plus[1]);
  while (!/^[\s.]*$/.test(head.slice(at))) {
    const start = at;
    const part = rest(
      new RegExp(
        `^\\s*[,;]\\s*(?:(?:at\\s+)?level\\s+(\\d+)|(?:(?:with|at)\\s+)?(?:item\\s+)?(?:power|(?:casting\\s+)?skill)\\s*[-−]?\\s*(\\d+)|labell?ed\\s+(${QUOTED}))(?=\\s*(?:$|[,;.]))`,
        'i',
      ),
    );
    const [field, value] = part?.[1]
      ? (['level', Number(part[1])] as const)
      : part?.[2]
        ? (['spellLevel', Number(part[2])] as const)
        : (['category', unquoted((part?.[3] ?? '""').slice(1, -1))] as const);
    if (!part || Object.hasOwn(seen, field))
      return refused(
        head,
        'After the name, write its level and Power, such as “Puissance, level 2, Power 17”.',
        [],
        start,
      );
    Object.assign(seen, { [field]: value });
  }
  if (seen.level !== undefined && (seen.level < 1 || seen.level > 100))
    return refused(head, 'Levels run from 1 to 100.');
  if ((seen.spellLevel ?? 0) > 40) return refused(head, 'The highest Power is 40.');
  if ((seen.category?.length ?? 0) > 80) return refused(head, 'Keep the label to 80 characters.');
  // A level the definition lacks would do nothing. One stored that way is left alone.
  const levels = isLinked(base) ? (base.mechanics?.levels ?? []).map(({ level }) => level) : [];
  if (
    levels.length &&
    !(seen.level !== undefined && levels.includes(seen.level)) &&
    !(held && (same.level ?? undefined) === seen.level)
  )
    return refused(
      head,
      `Write which level of ${base.spellName}: ${levels.join(', ')}.`,
      levels.slice(0, 3).map((level) => ({
        label: `Level ${level}`,
        text: `${head.slice(from, to)}, level ${level}${
          seen.spellLevel === undefined ? '' : `, Power ${seen.spellLevel}`
        }`,
      })),
    );
  const { level: _level, spellLevel: _power, category: _category, ...hidden } = base;
  // A value left unrecorded keeps the way it was stored, null or missing.
  const blank = Object.fromEntries(
    (['level', 'spellLevel', 'category'] as const).flatMap((key) =>
      same && (same[key] === null || same[key] === '') ? [[key, same[key]]] : [],
    ),
  );
  return understood({ ...hidden, ...blank, ...seen });
}

/** "To hit +1", for what is only listed. */
const inWords = (parts: readonly Part[]) =>
  parts
    .map((part) =>
      part.is === 'word'
        ? part.text
        : `${part.items.map(({ text }) => text).join(', ')}${
            part.is === 'amount' && !/^(?:bonus|penalty)$/.test(part.caption)
              ? ` ${part.caption}`
              : ''
          }`,
    )
    .join(' ');
const enchantedLine = exactLine<EnchantmentRef>({
  id: 'enchantments',
  label: 'Enchanted with',
  owns: ['enchantments'],
  repeats: true,
  block: true,
  suggests: ['enchantments'],
  overStored: true,
  examples: [
    {
      text: 'Puissance, level 2, Power 17',
      means: 'Level 2 of the library\u2019s Puissance. It works while Power is at least 15.',
    },
    {
      text: 'Accuracy +1, Power 15',
      means: 'Level 1. Power is the lower of the maker\u2019s Enchant and spell skills.',
    },
  ],
  marks: beforeNotes(
    ({ notes }) => notes,
    (ref) => {
      const { spellName: name, level, spellLevel, category, mechanics, definitionId } = ref;
      const given = [
        ...(mechanics?.effects ?? []),
        ...(mechanics?.levels.find((item) => item.level === level)?.effects ?? []),
      ].map((effect) => enchantmentParts([effect]));
      // A name that no library entry stands behind does nothing.
      if (!isLinked(ref) && !given.length) return null;
      // Without enough Power nothing it gives counts, whatever is worn or wielded.
      const weak = spellLevel == null || spellLevel < LEAST_POWER;
      return explain(
        [
          [
            what(name, 'enchantment', {
              section: 'enchantments',
              name,
              id: definitionId ?? undefined,
            }),
            ...(level == null ? [] : [amount(level, 'level')]),
            ...(spellLevel == null ? [] : [amount(spellLevel, 'Power')]),
            ...(weak ? [when(`Power ${LEAST_POWER}+`, 'needs')] : []),
          ],
          ...(weak ? [] : given.map(({ parts }) => parts)),
        ],
        [
          ...(category ? [category] : []),
          ...(weak ? given.map(({ parts }) => inWords(parts)) : []),
          ...given.flatMap(({ shown }) => shown),
        ],
      );
    },
  ),
  rules: (entry) => (entry.enchantments ?? []) as readonly EnchantmentRef[],
  forms: (ref, context) => {
    const named = isLinked(ref)
      ? definitionsNamed(context, ref.spellName).find(
          ({ definition }) => definition.id === ref.definitionId,
        )
      : undefined;
    // Quotes mark an enchantment that no library entry stands behind.
    const name = isLinked(ref) ? (named?.label ?? ref.spellName) : quoted(ref.spellName);
    return notedForms(
      `${name}${ref.level == null ? '' : `, level ${ref.level}`}${
        ref.spellLevel == null ? '' : `, Power ${ref.spellLevel}`
      }${ref.category ? `, labelled ${quoted(ref.category)}` : ''}`,
      ref.notes,
    );
  },
  shown: ({ spellName, definitionId, level, spellLevel, category, notes }) => ({
    spellName,
    definitionId,
    level,
    spellLevel,
    category: category || null,
    notes: shownNotes(notes),
  }),
  read: (text, context, stored) => {
    const read = readNoted(
      text,
      (head) => enchantmentHead(head, context, stored),
      (opening) => /^\s*(?:(?:item\s+)?power|level|labell?ed)\s*["\d]/i.test(opening),
    );
    if (!read.ok) return read;
    const { notes: _notes, ...ref } = read.value.value;
    return { ...read, value: { ...ref, ...keptNotes(read.value.notes, stored) } };
  },
  continues: (text, rules) => {
    const { name } = nameAt(
      text,
      rules.map((rule) => rule.spellName),
    );
    return rules.find((rule) => sameName(rule.spellName, name));
  },
  fields: (rules) => ({ enchantments: [...rules] }),
});

export const magicLines: readonly EntryLine[] = [powerstoneLine, castsLine, enchantedLine];
