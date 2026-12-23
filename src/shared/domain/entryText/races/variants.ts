/**
 * A variant or alternate form, written as what differs from its race:
 *
 *   Fogward Shoalborn, 20 points
 *   As Shoalborn, without Perception +1 or Salt-Squint. Adds Fog Ear 3 [6].
 *   Fog Ear: +3 to Hearing rolls.
 *
 * It is stored as a complete profile. A part listed after "but" or "Adds" is
 * the variant's own; every other part is the race's and changes with it.
 */
import type { LibraryTraitEffect } from '../../../schemas/effects.ts';
import type { RaceOption, RaceProfile, RacialSkill, RacialTrait } from '../../../schemas/race.ts';
import { type RuleFix, type RuleRead, sameRule, similarNames } from '../../ruleText.ts';
import { cutBonuses } from '../bonusParts.ts';
import {
  type Part as Box,
  type Clause,
  type Written,
  amount,
  clauseOf,
  explain,
  trimmed,
  what,
} from '../clauses.ts';
import { extraSeparator, refused, understood } from '../common.ts';
import type { EntryContext, EntryFields, EntryLine, Misfit } from '../contract.ts';
import { readGives, writeGives } from '../effects.ts';
import { exactLine, quoted } from '../exactLine.ts';
import {
  type Piece,
  fold,
  fromOneRow,
  insideQuotes,
  joined,
  numeric,
  onOneRow,
  piece,
  pieces,
  plainQuotes,
  topMatches,
} from '../words.ts';
import { DESCRIPTION_MAX, POINTS, keyed, pointsText, rowsOf, within } from './lines.ts';
import { attributeParts, bonusesOf, skillParts, toldAs, traitParts } from './marks.ts';
import {
  AXES,
  type AttributePart,
  ITEM_SEPARATOR,
  type Omitted,
  type SkillPart,
  type TraitPart,
  attributeText,
  looksLikeAttribute,
  namedAxis,
  readAttribute,
  readSkill,
  readTrait,
  saysRating,
  skillPart,
  skillText,
  traitPart,
  traitText,
} from './parts.ts';
import {
  type Axis,
  FOLLOWED,
  type OptionList,
  type VariantChange,
  followBase,
  labelOf,
  profileOf,
  rewritten,
  samePart,
  unusedKey,
} from './profile.ts';

type Named = { readonly name: string; readonly kind?: 'trait' | 'skill' | undefined };
type Without =
  | { readonly is: 'attribute'; readonly axis: Axis; readonly value?: number | undefined }
  | ({ readonly is: 'part' } & Named)
  | { readonly is: 'feature'; readonly text: string }
  | { readonly is: 'bonus'; readonly effects: readonly LibraryTraitEffect[] }
  | { readonly is: 'features' }
  | { readonly is: 'bonuses' };
type Own = AttributePart | ((TraitPart | SkillPart) & { readonly omits: Omitted });
interface Difference {
  readonly name: string;
  readonly points: number;
  readonly race: string;
  readonly description: string | null;
  readonly without: readonly Without[];
  readonly but: readonly Own[];
  readonly adds: readonly Own[];
  readonly notes: readonly (Named & { readonly text: string })[];
  readonly gives: readonly (Named & { readonly effects: readonly LibraryTraitEffect[] })[];
  readonly features: readonly string[];
  readonly bonuses: readonly LibraryTraitEffect[];
}
interface Hidden {
  readonly option: RaceOption;
  readonly base: RaceProfile;
  readonly race: string;
}
interface Variant {
  readonly said: Difference;
  /** The stored variant this one was printed from, and the race it was compared with. */
  readonly hidden?: Hidden | undefined;
  /** Still exactly what is stored. */
  readonly kept?: true;
}

// ----------------------------------------------------------- stored to said

type Part = RacialTrait | RacialSkill;
const isTrait = (part: Part): part is RacialTrait => 'effects' in part;
const sameLabel = (a: string, b: string) => fold(a) === fold(b);
const shownPart = (part: Part) => (isTrait(part) ? traitPart(part) : skillPart(part));
const has = <T>(items: readonly T[], item: T) => items.some((other) => sameRule(other, item));

/** What a stored profile says differently from its race. */
function differences(base: RaceProfile, option: RaceOption, race: string): Difference {
  const without: Without[] = [];
  const but: Own[] = [];
  const adds: Own[] = [];
  const notes: (Named & { text: string })[] = [];
  const gives: (Named & { effects: readonly LibraryTraitEffect[] })[] = [];
  for (const [axis] of AXES) {
    const old = base.attributeModifiers[axis];
    const value = option.attributeModifiers[axis];
    if (old === value) continue;
    if (value === undefined) without.push({ is: 'attribute', axis, value: old });
    else (old === undefined ? adds : but).push({ is: 'attribute', axis, value });
  }
  const everything = [base.traits, option.traits].flat();
  const everySkill = [base.skills, option.skills].flat();
  const named = (part: Part): Named => {
    const name = labelOf(part);
    const other: readonly Part[] = isTrait(part) ? everySkill : everything;
    return other.some((item) => sameLabel(labelOf(item), name))
      ? { name, kind: isTrait(part) ? 'trait' : 'skill' }
      : { name };
  };
  const compare = (old: readonly Part[], own: readonly Part[]) => {
    for (const part of old)
      if (!own.some((item) => sameLabel(labelOf(item), labelOf(part))))
        without.push({ is: 'part', ...named(part) });
    const twin = (part: Part) => old.findIndex((item) => sameLabel(labelOf(item), labelOf(part)));
    // The race's order, then the variant's, so that the same variant always reads the same.
    const ordered = [...own].sort(
      (a, b) =>
        (twin(a) + 1 || Number.POSITIVE_INFINITY) - (twin(b) + 1 || Number.POSITIVE_INFINITY) || 0,
    );
    for (const part of ordered) {
      const before = old.find((item) => sameLabel(labelOf(item), labelOf(part)));
      if (before && samePart(before, part)) continue;
      const omits: ('note' | 'bonuses')[] = [];
      if (part.description) {
        if (part.description !== before?.description)
          notes.push({ ...named(part), text: part.description });
      } else if (before?.description) omits.push('note');
      if (isTrait(part)) {
        const effects = before && isTrait(before) ? before.effects : [];
        if (part.effects.length) {
          if (!sameRule(part.effects, effects))
            gives.push({ ...named(part), effects: part.effects });
        } else if (effects.length) omits.push('bonuses');
      }
      (before ? but : adds).push({ ...shownPart(part), omits });
    }
  };
  compare(base.traits, option.traits);
  compare(base.skills, option.skills);
  const lost = base.features.filter((feature) => !option.features.includes(feature));
  if (lost.length && lost.length === base.features.length) without.push({ is: 'features' });
  else for (const text of lost) without.push({ is: 'feature', text });
  const gone = base.effects.filter((effect) => !has(option.effects, effect));
  if (gone.length && gone.length === base.effects.length) without.push({ is: 'bonuses' });
  else for (const effect of gone) without.push({ is: 'bonus', effects: [effect] });
  return {
    name: option.name,
    points: option.points,
    race,
    description: option.description || null,
    without,
    but,
    adds,
    notes,
    gives,
    features: option.features.filter((feature) => !base.features.includes(feature)),
    bonuses: option.effects.filter((effect) => !has(base.effects, effect)),
  };
}

// ----------------------------------------------------------- said to stored

const names = (named: Named, part: Part) =>
  sameLabel(named.name, labelOf(part)) &&
  (named.kind === undefined || (named.kind === 'trait') === isTrait(part));

/** The complete profile behind the differences. What they cannot place is left for `check`. */
function complete(
  { said, hidden }: Variant,
  base: RaceProfile,
): Omit<RaceOption, 'key'> & { readonly key?: string } {
  const attributeModifiers = { ...base.attributeModifiers };
  for (const item of said.without)
    if (item.is === 'attribute') delete attributeModifiers[item.axis];
  const own = [...said.but, ...said.adds];
  for (const item of own) if (item.is === 'attribute') attributeModifiers[item.axis] = item.value;

  const parts = <T extends Part>(list: readonly T[], stored: readonly T[], is: Own['is']): T[] => {
    const left = list.filter(
      (part) => !said.without.some((item) => item.is === 'part' && names(item, part)),
    );
    const mine = own.flatMap((item) => (item.is === is && item.is !== 'attribute' ? [item] : []));
    const label = (item: TraitPart | SkillPart) =>
      labelOf({ specialization: null, ...item } as unknown as Part);
    const result: (Omit<T, 'key'> & { key?: string })[] = left
      .filter((part) => !mine.some((item) => sameLabel(label(item), labelOf(part))))
      .map((part) => ({ ...part }));
    for (const item of mine) {
      const { omits, is: _is, ...shown } = item;
      const from = left.find((part) => sameLabel(labelOf(part), label(item)));
      result.push({
        ...(from ?? {
          description: null,
          ...(is === 'trait' ? { effects: [] } : {}),
        }),
        ...shown,
        ...(omits.includes('note') ? { description: null } : {}),
        ...(omits.includes('bonuses') ? { effects: [] } : {}),
      } as unknown as T);
    }
    const noted = result.map((part) => {
      const note = said.notes.find((item) => names(item, part as unknown as Part));
      const bonus =
        is === 'trait'
          ? said.gives.find((item) => names(item, part as unknown as Part))
          : undefined;
      const next = {
        ...part,
        ...(note ? { description: note.text } : {}),
        ...(bonus ? { effects: [...bonus.effects] } : {}),
      };
      const before = stored.find((item) => sameLabel(labelOf(item), labelOf(next as unknown as T)));
      // A part of the variant's own keeps its key, and all of itself while it says the same.
      if (!before) {
        const { key, ...rest } = next;
        return key === undefined ? rest : next;
      }
      return samePart(before, next) ? before : { ...next, key: before.key };
    });
    const place = (part: { key?: string | undefined }) => {
      const at = stored.findIndex((item) => item.key === part.key);
      return at < 0 ? stored.length : at;
    };
    return keyed(noted as never, stored).sort((a, b) => place(a) - place(b)) as T[];
  };
  const listOf = <T>(
    items: readonly T[],
    all: boolean,
    gone: readonly T[],
    added: readonly T[],
    old: readonly T[] | undefined,
    stored: readonly T[] | undefined,
  ): T[] => {
    const now = old ? rewritten(old, items) : () => undefined;
    const dropped = gone.map((item) => now(item) ?? item);
    const list = [...(all ? [] : items.filter((item) => !has(dropped, item))), ...added];
    const place = (item: T) => {
      const at = stored?.findIndex((other) => sameRule(other, item)) ?? -1;
      return at < 0 ? (stored?.length ?? 0) : at;
    };
    return list.sort((a, b) => place(a) - place(b));
  };
  return {
    ...(hidden ? { key: hidden.option.key } : {}),
    name: said.name,
    description: said.description ?? (hidden?.option.description === '' ? '' : null),
    points: said.points,
    attributeModifiers,
    traits: parts(base.traits, hidden?.option.traits ?? [], 'trait'),
    skills: parts(base.skills, hidden?.option.skills ?? [], 'skill'),
    features: listOf(
      base.features,
      said.without.some(({ is }) => is === 'features'),
      said.without.flatMap((item) => (item.is === 'feature' ? [item.text] : [])),
      said.features,
      hidden?.base.features,
      hidden?.option.features,
    ),
    effects: listOf(
      base.effects,
      said.without.some(({ is }) => is === 'bonuses'),
      said.without.flatMap((item) => (item.is === 'bonus' ? [...item.effects] : [])),
      said.bonuses,
      hidden?.base.effects,
      hidden?.option.effects,
    ),
  };
}
/** Whether the differences lead back to the stored profile, apart from order and hidden keys. */
function faithful({ said, hidden }: Variant): boolean {
  if (!hidden) return true;
  const unique = (parts: readonly Part[]) =>
    new Set(parts.map((part) => fold(labelOf(part)))).size === parts.length;
  const { base, option } = hidden;
  if (![base.traits, base.skills, option.traits, option.skills].every(unique)) return false;
  // Compared as a new variant, so that nothing leans on what the text leaves out.
  const back = complete({ said }, base);
  const alike = <T>(a: readonly T[], b: readonly T[], same: (a: T, b: T) => boolean) => {
    const rest = [...b];
    for (const item of a) {
      const at = rest.findIndex((other) => same(item, other));
      if (at < 0) return false;
      rest.splice(at, 1);
    }
    return !rest.length;
  };
  return (
    sameRule(back.attributeModifiers, option.attributeModifiers) &&
    alike<Part>(back.traits, option.traits, samePart) &&
    alike<Part>(back.skills, option.skills, samePart) &&
    alike(back.features, option.features, sameRule) &&
    alike(back.effects, option.effects, sameRule)
  );
}

// ----------------------------------------------------------------- printing

const RESERVED =
  /["“”,;:\\[\]¶]|^(?:as|adds?|gives|description|features?|the|its)\b|\s(?:and|or|but|without|adds|gives)\b|^\W|\W$(?<!\))|\.\s/i;
const nameText = (name: string, quote: boolean) =>
  quote || RESERVED.test(name) || looksLikeAttribute(name) ? quoted(name) : name;
const namedText = ({ name, kind }: Named, quote: boolean) =>
  `${kind ? `the ${kind} ` : ''}${nameText(name, quote)}`;
const ownText = (item: Own, quote: boolean) => {
  if (item.is === 'attribute') return attributeText(item.axis, item.value);
  const more = item.omits.map((omit) => `, no ${omit}`).join('');
  return item.is === 'trait' ? traitText(item, quote, more) : skillText(item, quote, more);
};
function variantText(said: Difference, context: EntryContext, quote: boolean): string | null {
  const parts: (string | null)[] = said.without.map((item) => {
    switch (item.is) {
      case 'attribute':
        return item.value === undefined
          ? (AXES.find(([axis]) => axis === item.axis)?.[1] ?? null)
          : attributeText(item.axis, item.value);
      case 'part':
        return namedText(item, quote);
      case 'features':
        return 'its features';
      case 'bonuses':
        return 'its bonuses';
      case 'feature': {
        const row = onOneRow(item.text);
        return row === null ? null : `the feature ${quoted(row)}`;
      }
      case 'bonus': {
        const text = writeGives(item.effects, context);
        return text === null ? null : `the bonus ${quoted(text)}`;
      }
    }
  });
  const list = (items: readonly Own[]) => items.map((item) => ownText(item, quote)).join(', ');
  const rows: (string | null)[] = [
    `${/["“”\\\n]/.test(said.name) || quote ? quoted(said.name) : said.name}, ${pointsText(said.points)}`,
  ];
  const labelled = (label: string, text: string) => {
    const row = onOneRow(text);
    return row === null ? null : `${label}: ${row}`;
  };
  if (said.description) rows.push(labelled('Description', said.description));
  rows.push(
    parts.includes(null)
      ? null
      : `As ${/["“”,;:\\[\]]|\s(?:without|but|adds)\b|\W$/i.test(said.race) || quote ? quoted(said.race) : said.race}${
          parts.length ? `, without ${joined(parts as string[], 'or')}` : ''
        }${said.but.length ? `, but ${list(said.but)}` : ''}.${
          said.adds.length ? ` Adds ${list(said.adds)}.` : ''
        }`,
  );
  for (const note of said.notes) rows.push(labelled(namedText(note, quote), note.text));
  for (const item of said.gives) {
    const text = writeGives(item.effects, context);
    rows.push(text === null ? null : `${namedText(item, quote)} gives ${text}`);
  }
  for (const feature of said.features) rows.push(labelled('Feature', feature));
  if (said.bonuses.length) {
    const text = writeGives(said.bonuses, context);
    rows.push(text === null ? null : `Gives ${text}`);
  }
  return rows.includes(null) ? null : rows.join('\n');
}

// ------------------------------------------------------------------ reading

const NAME_SEPARATOR = /\s*[,;]\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+/i;
function readNamed(text: string, start: number): Named | null {
  const said = /^the\s+(trait|skill)\s+/i.exec(text);
  const name = text.slice(said?.[0].length ?? 0).trim();
  const kept = insideQuotes(name);
  if (!name || (!kept && name.includes('"')) || start < 0) return null;
  return {
    name: kept ?? name,
    ...(said ? { kind: /^t/i.test(said[1] ?? '') ? ('trait' as const) : ('skill' as const) } : {}),
  };
}
const shift = (at: Piece, by: number): Piece => ({
  text: at.text,
  start: at.start + by,
  end: at.end + by,
});

function readWithout(text: string, at: Piece, context: EntryContext): RuleRead<Without> {
  if (/^(?:its|the|all(?:\s+its)?)\s+features$/i.test(at.text))
    return understood({ is: 'features' });
  if (/^(?:its|the|all(?:\s+its)?)\s+bonuses$/i.test(at.text)) return understood({ is: 'bonuses' });
  const literal = /^(?:the\s+)?(feature|bonus)\s+(".*")$/i.exec(at.text);
  const inner = literal && insideQuotes(literal[2] ?? '');
  if (literal && inner) {
    if (/^f/i.test(literal[1] ?? '')) return understood({ is: 'feature', text: fromOneRow(inner) });
    const read = readGives(inner, context);
    return read.ok
      ? understood({ is: 'bonus', effects: read.value })
      : refused(text, read.problem.message, [], at.start, at.end);
  }
  const attribute = readAttribute(text, at);
  if (attribute) return attribute;
  const axis = namedAxis(at.text);
  if (axis) return understood({ is: 'attribute', axis });
  // The level and points of a trait are the race's to say.
  const bare = at.text.replace(/\s*\[[^\][]*\]$/, '');
  const named = readNamed(bare, at.start);
  return named
    ? understood({ is: 'part', ...named })
    : refused(text, 'Name what this variant lacks, such as “Night Vision”.', [], at.start, at.end);
}
function readOwn(text: string, at: Piece, context: EntryContext): RuleRead<Own> {
  const attribute = readAttribute(text, at);
  if (attribute) return attribute;
  const said = /^the\s+(trait|skill)\s+/i.exec(at.text);
  const from = said?.[0].length ?? 0;
  const inner = { text: at.text.slice(from), start: at.start + from, end: at.end };
  const typed = inner.text.replace(/\s*(?:\d+\s*)?(?:\(.*)?\[.*$/s, '').trim();
  const isKnown = (names: readonly string[]) => names.some((name) => fold(name) === fold(typed));
  const skill = isKnown(context.names.skills);
  if (!said && !saysRating(inner) && skill && isKnown(context.names.traits))
    return refused(
      text,
      `${typed} is both a trait and a skill. Which one?`,
      ['trait', 'skill'].map((kind) => ({
        label: `The ${kind}`,
        text: `the ${kind} ${inner.text}`,
      })),
      at.start,
      at.end,
    );
  const isSkill = said ? /^s/i.test(said[1] ?? '') : saysRating(inner) || skill;
  const read = isSkill ? readSkill(text, inner, context) : readTrait(text, inner, context);
  return read.ok ? understood({ ...read.value.part, omits: read.value.omits }) : read;
}
const SENTENCE_PARTS = /[.,;]?\s+(?:and\s+)?(?:(?:without|adds?)|but(?:\s+with)?)\b:?\s*/i;
/** "As Shoalborn, without …, but …. Adds …." */
function readSentence(text: string, row: Piece, context: EntryContext) {
  const body = row.text.replace(/[\s.]+$/, '');
  const marks = topMatches(body, SENTENCE_PARTS);
  const parts = { race: '', without: [] as Without[], but: [] as Own[], adds: [] as Own[] };
  const race = piece(body, 2, marks[0]?.index ?? body.length);
  parts.race = insideQuotes(race.text) ?? race.text;
  if (!parts.race) return refused(text, 'Name the race after “As”.', [], row.start, row.end);
  const seen = new Set<string>();
  for (const [index, mark] of marks.entries()) {
    const word = /without|add|but/i.exec(mark[0])?.[0].toLowerCase() as 'without' | 'add' | 'but';
    const start = mark.index + mark[0].length;
    const at = piece(body, start, marks[index + 1]?.index ?? body.length);
    if (seen.has(word) || !at.text)
      return refused(
        text,
        at.text
          ? `Write everything after one “${word === 'add' ? 'Adds' : word}”.`
          : 'Finish this list.',
        [],
        row.start + mark.index,
        row.start + at.end,
      );
    seen.add(word);
    const items = pieces(at.text, word === 'without' ? NAME_SEPARATOR : ITEM_SEPARATOR);
    for (const item of items) {
      const place = shift(item, row.start + at.start);
      if (!place.text) return extraSeparator(text, place);
      if (word === 'without') {
        const read = readWithout(text, place, context);
        if (!read.ok) return read;
        parts.without.push(read.value);
      } else {
        const read = readOwn(text, place, context);
        if (!read.ok) return read;
        parts[word === 'add' ? 'adds' : 'but'].push(read.value);
      }
    }
  }
  return understood(parts);
}
function readVariant(
  written: string,
  context: EntryContext,
  stored: Variant | undefined,
): RuleRead<Variant> {
  const text = plainQuotes(written);
  const [head, ...rows] = rowsOf(text);
  const title = /^("(?:[^"\\]|\\.)*"|[^"]*?)\s*[,;]\s*([^,;"]+)$/.exec(head?.text ?? '');
  const price = POINTS.exec((title?.[2] ?? '').replace(/^\[(.*)\]$/, '$1').replace(/[\s.]+$/, ''));
  const name = title?.[1] ? (insideQuotes(title[1]) ?? title[1].trim()) : '';
  if (!head || !name || !price)
    return refused(
      written,
      'Start with a name and what it costs, such as “High Elf, 40 points”.',
      [],
      head?.start,
      head?.end,
    );
  const points = numeric(price[1] ?? '') || 0;
  if (points < -5000 || points > 10_000)
    return refused(
      written,
      'A variant costs from −5000 to 10000 points.',
      [],
      head.start,
      head.end,
    );
  let description: string | null = null;
  let sentence: { race: string; without: Without[]; but: Own[]; adds: Own[] } | undefined;
  const notes: (Named & { text: string })[] = [];
  const gives: (Named & { effects: readonly LibraryTraitEffect[] })[] = [];
  const features: string[] = [];
  const bonuses: LibraryTraitEffect[] = [];
  const links = [];
  for (const row of rows) {
    const again = () => refused(written, 'This is already written above.', [], row.start, row.end);
    const colon = topMatches(row.text, /:/)[0]?.index;
    const gift = topMatches(row.text, /(?:^|\s+)gives\s+/i)[0];
    if (/^as\s/i.test(row.text)) {
      if (sentence) return again();
      const read = readSentence(text, row, context);
      if (!read.ok) return read;
      sentence = read.value;
    } else if (gift && (colon === undefined || gift.index < colon)) {
      const named = gift.index ? readNamed(row.text.slice(0, gift.index), row.start) : null;
      if (gift.index && !named)
        return refused(written, 'Start with the name of the trait.', [], row.start, row.end);
      const before = named
        ? stored?.hidden?.option.traits.find((trait) => names(named, trait))?.effects
        : stored?.hidden?.option.effects;
      const start = gift.index + gift[0].length;
      const read = within(readGives(row.text.slice(start), context, before), row.start + start);
      if (!read.ok) return read;
      links.push(...read.links);
      if (!named) bonuses.push(...read.value);
      else if (gives.some((item) => sameLabel(item.name, named.name) && item.kind === named.kind))
        return again();
      else gives.push({ ...named, effects: read.value });
    } else if (colon !== undefined) {
      const label = row.text.slice(0, colon).trim();
      const said = fromOneRow(row.text.slice(colon + 1));
      if (!said) return refused(written, 'Finish this row.', [], row.start, row.end);
      if (/^features?$/i.test(label)) {
        if (features.includes(said)) return again();
        features.push(said);
        continue;
      }
      if (said.length > DESCRIPTION_MAX)
        return refused(written, 'Keep this to 4,000 characters.', [], row.start, row.end);
      if (/^description$/i.test(label)) {
        if (description !== null) return again();
        description = said;
        continue;
      }
      const named = readNamed(label.replace(/\s*\[[^\][]*\]$/, ''), row.start);
      if (!named)
        return refused(
          written,
          'Start with “Description”, “Feature”, or the name of a trait or skill.',
          [],
          row.start,
          row.end,
        );
      if (notes.some((item) => sameLabel(item.name, named.name) && item.kind === named.kind))
        return again();
      notes.push({ ...named, text: said });
    } else
      return refused(
        written,
        'Start a row with “As …”, “Description:”, “Feature:”, “Gives …”, or a trait’s name and a colon.',
        [],
        row.start,
        row.end,
      );
  }
  if (!sentence)
    return refused(
      written,
      'Say which race this starts from, such as “As Elf, without Night Vision.”',
      [],
      head.end,
      head.end,
    );
  return {
    ok: true,
    links,
    value: {
      said: { name, points, description, ...sentence, notes, gives, features, bonuses },
      hidden: stored?.hidden,
    },
  };
}

// ------------------------------------------------------------------ marking

const withoutParts = (item: Without): readonly Box[] => {
  switch (item.is) {
    case 'attribute':
      if (item.value !== undefined && item.axis !== 'sizeModifier')
        return [
          ...(attributeParts({ axis: item.axis, value: item.value })?.parts.slice(0, 1) ?? []),
          amount(attributeText(item.axis, item.value).replace(/^.* /, ''), 'removed'),
        ];
      return [what(AXES.find(([axis]) => axis === item.axis)?.[1] ?? '', 'removed')];
    case 'part':
      return [
        what(item.name, 'removed', {
          section: item.kind === 'skill' ? 'skills' : 'traits',
          name: item.name,
        }),
      ];
    case 'bonus':
      return [...(bonusesOf(item.effects, false)[0]?.parts ?? []), what('Bonus', 'removed')];
    case 'bonuses':
      return [what('All bonuses', 'removed')];
    default:
      return [];
  }
};
const ownParts = (item: Own) =>
  item.is === 'attribute'
    ? attributeParts(item)
    : item.is === 'trait'
      ? traitParts(item)
      : skillParts(item);
/** Each row of a variant is marked by its own rule, and a sentence by its parts. */
function markVariant(
  { text, context, stored }: Written<Variant>,
  list: OptionList,
): readonly Clause[] {
  const plain = plainQuotes(text);
  const [head, ...rows] = rowsOf(plain);
  if (!head) return [];
  const clauses: Clause[] = [];
  const title = trimmed(plain.slice(0, head.end));
  clauses.push(
    clauseOf(
      title,
      readVariant(`${plain.slice(title.start, title.end)}\nAs X.`, context, undefined),
      title.start,
      ({ said: { name, points } }) =>
        // A form costs what its race costs, whatever its own line says.
        list === 'forms'
          ? explain([[what(name, 'form')]], [pointsText(points)])
          : explain([
              [what(name, 'variant'), amount(points < 0 ? `−${-points}` : points, 'points')],
            ]),
    ),
  );
  for (const row of rows) {
    if (/^as\s/i.test(row.text)) {
      const body = row.text.replace(/[\s.]+$/, '');
      const marks = topMatches(body, SENTENCE_PARTS);
      const raceEnd = marks[0]?.index ?? body.length;
      const at = (from: number, to: number): Piece => {
        const part = piece(body, from, to);
        return { ...part, start: part.start + row.start, end: part.end + row.start };
      };
      const race = at(0, raceEnd);
      clauses.push(
        clauseOf(
          race,
          readSentence(race.text, { ...race, start: 0, end: race.text.length }, context),
          race.start,
          (said) => explain([[what(said.race, 'race', { section: 'races', name: said.race })]]),
        ),
      );
      marks.forEach((mark, index) => {
        const from = mark.index + (/^[.,;]?\s*/.exec(mark[0])?.[0].length ?? 0);
        const part = at(from, marks[index + 1]?.index ?? body.length);
        // Read after a race, as it is written.
        const before = 'As X ';
        const line = before + part.text;
        const read = readSentence(line, { text: line, start: 0, end: line.length }, context);
        clauses.push(
          clauseOf(part, read, part.start - before.length, ({ without, but, adds }) => {
            const told = toldAs([...but, ...adds].map(ownParts));
            const gone = without.map(withoutParts).filter((parts) => parts.length);
            return gone.length
              ? explain(
                  [...gone, ...(told?.rows ?? []).map(({ parts = [] }) => parts)],
                  told?.shown,
                )
              : told;
          }),
        );
      });
      continue;
    }
    const gift = topMatches(row.text, /(?:^|\s+)gives\s+/i)[0];
    const colon = topMatches(row.text, /:/)[0]?.index;
    if (!gift || (colon !== undefined && colon < gift.index)) continue;
    const start = gift.index + gift[0].length;
    const before = [
      ...(stored?.hidden?.option.effects ?? []),
      ...(stored?.hidden?.option.traits.flatMap(({ effects }) => effects) ?? []),
    ];
    if (gift.index) {
      // A trait's name governs everything after it.
      const line = trimmed(plain.slice(0, row.end), row.start);
      const named = readNamed(row.text.slice(0, gift.index), row.start);
      clauses.push(
        clauseOf(
          line,
          readGives(plain.slice(row.start + start, line.end), context, before),
          row.start + start,
          (effects) => {
            const { rows: given = [], shown } = toldAs(bonusesOf(effects, true)) ?? {};
            const name = named?.name ?? '';
            return explain(
              [
                [what(name, 'trait', { section: 'traits', name })],
                ...given.map(({ parts = [] }) => parts),
              ],
              shown,
            );
          },
        ),
      );
      continue;
    }
    for (const range of cutBonuses(row.text))
      clauses.push(
        clauseOf(
          { start: range.start + row.start, end: range.end + row.start },
          readGives(row.text.slice(range.start, range.end), context, before),
          range.start + row.start,
          (effects) => toldAs(bonusesOf(effects, false)),
        ),
      );
  }
  return clauses;
}

// ----------------------------------------------------------------- checking

/** Why the differences do not fit the race as it is now written. */
function misfit(
  variant: Variant,
  entry: EntryFields,
  text: string,
  list: OptionList,
): Misfit | string | null {
  const { said, hidden, kept } = variant;
  if (entry.kind === 'lens') return 'A lens changes a race, so it has no variants or forms.';
  if (kept) return null;
  const at = (words: string, after: string, message: string, fixes: readonly RuleFix[] = []) => {
    const from = Math.max(0, text.toLowerCase().indexOf(after.toLowerCase()));
    const start = text.toLowerCase().indexOf(words.toLowerCase(), from);
    return start < 0 ? { message } : { message, start, end: start + words.length, fixes };
  };
  const race = String(entry.name);
  if (!sameLabel(said.race, race) && !(hidden && sameLabel(said.race, hidden.race)))
    return at(said.race, 'As ', `A variant starts from its own race. Write “As ${race}”.`, [
      { label: `Use ${race}`, text: race },
    ]);
  const base = profileOf(entry);
  const parts: readonly Part[] = [...base.traits, ...base.skills];
  const before: readonly Part[] = hidden ? [...hidden.base.traits, ...hidden.base.skills] : [];
  const seen = new Set<string>();
  for (const item of said.without) {
    if (item.is === 'attribute') {
      const value = base.attributeModifiers[item.axis];
      const old = hidden?.base.attributeModifiers[item.axis];
      const [, name = ''] = AXES.find(([axis]) => axis === item.axis) ?? [];
      if (value === undefined && old === undefined)
        return at(name, 'without', `${race} has no change to ${name}.`);
      if (item.value !== undefined && item.value !== value && item.value !== old)
        return at(
          attributeText(item.axis, item.value),
          'without',
          `${race} has ${attributeText(item.axis, value ?? old ?? 0)}.`,
          [{ label: 'Use it', text: attributeText(item.axis, value ?? old ?? 0) }],
        );
    } else if (item.is === 'part') {
      const found = parts.filter((part) => names(item, part));
      if (found.length > 1)
        return at(
          item.name,
          'without',
          found.every(isTrait) || !found.some(isTrait)
            ? `${race} has more than one ${item.name}.`
            : `${race} has both a trait and a skill called ${item.name}. Write “the trait ${item.name}” or “the skill ${item.name}”.`,
        );
      if (!found.length && !before.some((part) => names(item, part)))
        return at(
          item.name,
          'without',
          `${race} has no ${item.name}.`,
          similarNames(item.name, parts.map(labelOf)).map((name) => ({
            label: `Use ${name}`,
            text: name,
          })),
        );
      const key = `${item.kind ?? ''} ${fold(item.name)}`;
      if (seen.has(key)) return at(item.name, 'without', `${item.name} is listed twice.`);
      seen.add(key);
    } else if (item.is === 'feature') {
      if (!base.features.includes(item.text) && !hidden?.base.features.includes(item.text))
        return at('the feature', 'without', `${race} has no feature worded like this.`);
    } else if (item.is === 'bonus') {
      const known = [...base.effects, ...(hidden?.base.effects ?? [])];
      if (!item.effects.every((effect) => has(known, effect)))
        return at('the bonus', 'without', `${race} does not give this bonus.`);
    }
  }
  const lacks = (item: Own) =>
    said.without.some((other) =>
      item.is === 'attribute'
        ? other.is === 'attribute' && other.axis === item.axis
        : other.is === 'part' && names(other, ownPart(item)),
    );
  const mine = new Set<string>();
  for (const [word, items] of [
    ['but', said.but],
    ['Adds', said.adds],
  ] as const)
    for (const item of items) {
      const label =
        item.is === 'attribute' ? attributeText(item.axis, item.value) : labelOf(ownPart(item));
      const inRace = (profile: RaceProfile | undefined) =>
        item.is === 'attribute'
          ? profile?.attributeModifiers[item.axis] !== undefined
          : Boolean(
              (item.is === 'trait' ? profile?.traits : profile?.skills)?.some((part) =>
                sameLabel(labelOf(part), label),
              ),
            );
      const key = item.is === 'attribute' ? item.axis : `${item.is} ${fold(label)}`;
      const shown = item.is === 'attribute' ? label : item.name;
      if (mine.has(key)) return at(shown, word, `${label} is listed twice.`);
      mine.add(key);
      // The race may have gained or lost the part in this same edit.
      if (word === 'but' && !inRace(base) && !inRace(hidden?.base))
        return at(shown, word, `${race} has no ${shown} to change. Write it after “Adds”.`);
      if (word === 'Adds' && inRace(base) && !lacks(item) && !(hidden && !inRace(hidden.base)))
        return at(
          shown,
          word,
          `${race} already has ${shown}. Write what is different after “but”.`,
        );
    }
  const own = complete(variant, base);
  const ownParts: readonly Part[] = [...own.traits, ...own.skills];
  for (const item of [...said.notes, ...said.gives]) {
    const found = ownParts.filter((part) => names(item, part));
    if (found.length === 1 && ('text' in item || (found[0] && isTrait(found[0])))) continue;
    return at(
      item.name,
      '\n',
      found.length > 1
        ? `${said.name} has both a trait and a skill called ${item.name}. Write “the trait ${item.name}” or “the skill ${item.name}”.`
        : found.length
          ? 'Only a trait gives bonuses.'
          : `${said.name} has no ${item.name}. List it after “Adds” first.`,
      found.length
        ? []
        : similarNames(item.name, ownParts.map(labelOf)).map((name) => ({
            label: `Use ${name}`,
            text: name,
          })),
    );
  }
  const alike = (entry[list] as readonly RaceOption[]).filter((option) =>
    sameLabel(option.name, said.name),
  );
  return alike.length > 1 ? at(said.name, '', `Two are called ${said.name}.`) : null;
}
const ownPart = (item: TraitPart | SkillPart): Part =>
  (item.is === 'trait' ? { ...item, effects: [] } : item) as unknown as Part;

// -------------------------------------------------------------------- lines

const optionLine = (options: {
  id: OptionList;
  label: string;
  examples: EntryLine['examples'];
}): EntryLine =>
  exactLine<Variant>({
    id: options.id,
    label: options.label,
    owns: [options.id],
    repeats: true,
    block: true,
    follows: FOLLOWED,
    suggests: ['traits', 'skills'],
    examples: options.examples,
    marks: (written) => markVariant(written, options.id),
    rules: (entry) => {
      const base = profileOf(entry);
      const race = String(entry.name);
      return ((entry[options.id] as readonly RaceOption[] | undefined) ?? []).map((option) => ({
        said: differences(base, option, race),
        hidden: { option, base, race },
        kept: true,
      }));
    },
    forms: (variant, context) =>
      faithful(variant)
        ? [false, true].flatMap((quote) => variantText(variant.said, context, quote) ?? [])
        : [],
    shown: ({ said }) => said,
    read: readVariant,
    continues: (text, rules) => {
      const name =
        plainQuotes(text)
          .split('\n')[0]
          ?.replace(/\s*[,;][^,;]*$/, '') ?? '';
      const typed = insideQuotes(name) ?? name;
      return rules.find(({ said }) => sameLabel(said.name, typed));
    },
    fields: (variants, entry) => {
      const base = profileOf(entry);
      const used = variants.flatMap(({ hidden }) => (hidden ? [hidden.option.key] : []));
      return {
        [options.id]: variants.map((variant): RaceOption => {
          if (variant.kept && variant.hidden)
            return followBase(variant.hidden.base, base, variant.hidden.option);
          const option = complete(variant, base);
          const key = option.key ?? unusedKey(option.name, used);
          used.push(key);
          return { ...option, key };
        }),
      };
    },
    check: (variant, entry, text) => misfit(variant, entry, text, options.id),
  });

export const optionLines: readonly EntryLine[] = [
  optionLine({
    id: 'variants',
    label: 'Variant',
    examples: [
      {
        text: 'High Elf, 40 points\nAs Elf, without Night Vision. Adds IQ +1, Magery 0 [5].',
        means:
          'Another version of the race, written as what differs. It follows changes to the race.',
      },
      {
        text: 'Snow Elf, 25 points\nAs Elf, but Night Vision 5 [5].\nFeature: White hair.',
        means: '“but” changes something the race already has. More rows add explanations.',
      },
    ],
  }),
  optionLine({
    id: 'forms',
    label: 'Form',
    examples: [
      {
        text: 'Wolf form, 0 points\nAs Elf, without its features. Adds ST +2, Sharp Teeth [1].',
        means: 'A shape the same character can take. It costs nothing beyond the race.',
      },
    ],
  }),
];

/** One value of a variant as its line prints it, for showing what a base edit changed. */
export function changeText(
  change: VariantChange,
  context: EntryContext,
): { readonly before: string | null; readonly after: string | null } {
  const say = (value: VariantChange['before']): string | null => {
    if (value === undefined) return null;
    if (change.part === 'attribute') return attributeText(change.axis, value as number);
    if (change.part === 'trait') return traitText(traitPart(value as RacialTrait), false);
    if (change.part === 'skill') return skillText(skillPart(value as RacialSkill), false);
    if (change.part === 'feature') return value as string;
    return writeGives([value as LibraryTraitEffect], context);
  };
  return { before: say(change.before), after: say(change.after) };
}
