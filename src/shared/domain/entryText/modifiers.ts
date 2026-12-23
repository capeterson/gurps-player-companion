import { TRAIT_KINDS, type TraitKind } from '../../constants/traits.ts';
import type { CalculationDefinitionV1, RuleReference } from '../../schemas/calculation.ts';
import type { LibraryModifierCreate } from '../../schemas/libraryMetadata.ts';
import { referenceKey } from '../calculation.ts';
import { canAdoptLibraryEntry, canonicalLibraryKey } from '../libraryIdentity.ts';
import { type PricedDefinition, definitionReference } from '../libraryPricing.ts';
import { NOT_HERE, type RuleRead, sameRule, similarNames } from '../ruleText.ts';
import {
  MOST_PROBLEMS,
  type Part,
  type Range,
  type Written,
  byClause,
  cutAt,
  explain,
  oneClause,
  what,
  when,
} from './clauses.ts';
import {
  bookLabel,
  extraSeparator,
  publicationLines,
  refused,
  tagsLine,
  understood,
} from './common.ts';
import type { EntryContext, EntryFields, EntryLine } from './contract.ts';
import { exactLine, proseLine, quoted } from './exactLine.ts';
import {
  type CostType,
  type ModifierCost,
  calculationOf,
  costForms,
  costOf,
  costParts,
  readCost,
  wrongSign,
} from './modifierCost.ts';
import {
  type Piece,
  fold,
  fromOneRow,
  insideQuotes,
  onOneRow,
  pieces,
  plainQuotes,
} from './words.ts';

export const MODIFIER_KINDS = [
  ['limitation', 'Limitation'],
  ['enhancement', 'Enhancement'],
] as const;
type Category = (typeof MODIFIER_KINDS)[number][0];
const typeLine = exactLine<Category>({
  id: 'category',
  label: 'Type',
  owns: ['category'],
  required: 'Limitation',
  examples: [
    { text: 'Limitation', means: 'Makes a trait less useful and usually cheaper.' },
    { text: 'Enhancement', means: 'Makes a trait better and usually dearer.' },
  ],
  marks: { plain: 'A heading. The sign of the cost decides what is charged.' },
  rules: (entry) => [entry.category as Category],
  forms: (category) => MODIFIER_KINDS.filter(([kind]) => kind === category).map(([, word]) => word),
  read: (text) => {
    const found = MODIFIER_KINDS.find(
      ([, word]) => fold(word) === fold(text.replace(/[\s.]+$/, '')),
    );
    return found ? understood(found[0]) : refused(text, 'Write “Limitation” or “Enhancement”.');
  },
  fields: ([category]) => ({ category }),
  // The server prices every modifier that can be added to a character.
  check: (_category, entry) =>
    entry.calculation == null && canAdoptLibraryEntry(entry)
      ? {
          message:
            'Add a Cost line, such as “−20%”. If the cost is not settled, write “needs review” under Access.',
          missing: true,
        }
      : null,
});

interface StoredCost {
  readonly shown: ModifierCost | null;
  readonly calculation: CalculationDefinitionV1;
}
const costLine = exactLine<StoredCost>({
  id: 'cost',
  label: 'Cost',
  owns: ['costType', 'calculation'],
  examples: [
    { text: '−20%', means: 'Lowers the cost of the trait by a fifth.' },
    { text: '−5% per level, up to level 4', means: 'The player picks a level from 1 to 4.' },
    { text: '+5 points', means: 'Adds the same amount to every trait.' },
    { text: 'Hearing −10%, Vision −20%', means: 'The player picks one of these.' },
  ],
  marks: oneClause(({ shown }) => shown && explain(costParts(shown))),
  rules: (entry) => {
    const calculation = entry.calculation as CalculationDefinitionV1 | null | undefined;
    if (calculation == null) return [];
    const shown = costOf(calculation);
    const costType = (entry.costType as CostType | undefined) ?? 'percent';
    return [{ calculation, shown: shown?.costType === costType ? shown : null }];
  },
  forms: ({ shown }) => (shown ? costForms(shown) : []),
  shown: ({ shown }) => shown,
  read: (text, _context, stored) => {
    const read = readCost(text);
    return read.ok
      ? understood({
          shown: read.value,
          calculation: calculationOf(read.value, stored?.calculation),
        })
      : read;
  },
  fields: ([cost]) =>
    cost
      ? { costType: cost.shown?.costType, calculation: cost.calculation }
      : { calculation: null },
  check: (cost, entry, text, stored) =>
    stored && stored.category === entry.category && sameRule(stored.calculation, cost.calculation)
      ? null
      : wrongSign(cost.shown, entry.category as Category, text),
});

// -------------------------------------------------------------- applies to

type Applicability = LibraryModifierCreate['applicability'];
type Applies = Pick<Applicability, 'universal' | 'traitKinds' | 'traitTags' | 'traits'>;
const KIND_WORDS: Readonly<Record<TraitKind, readonly [one: string, all: string]>> = {
  advantage: ['advantage', 'advantages'],
  disadvantage: ['disadvantage', 'disadvantages'],
  perk: ['perk', 'perks'],
  quirk: ['quirk', 'quirks'],
  language: ['language', 'languages'],
  cultural_familiarity: ['cultural familiarity', 'cultural familiarities'],
};
const NO_BOOK = 'no book';
const bookOf = (sourceId: unknown, context: EntryContext): string | null => {
  if (!sourceId) return NO_BOOK;
  const book = context.sources.find((source) => source.id === sourceId);
  return book ? bookLabel(book, context) : null;
};
interface Named {
  readonly name: string;
  readonly kind: string;
  readonly book: string | null;
  readonly reference: RuleReference;
}
/** Every way to name a trait, shortest first: alone, by its book, by its type. */
const labelsOf = ({ name, kind, book }: Named) => {
  const one = KIND_WORDS[kind as TraitKind]?.[0];
  return [
    name,
    ...(book ? [`${name} from ${book}`] : []),
    ...(one ? [`the ${one} ${name}`, ...(book ? [`the ${one} ${name} from ${book}`] : [])] : []),
  ];
};
interface NamedTraits {
  readonly byLabel: ReadonlyMap<string, readonly Named[]>;
  /** By reference, with and without the trait's type. */
  readonly byKey: ReadonlyMap<string, Named>;
  /** What an unknown name may have meant. */
  readonly offered: readonly string[];
}
interface KnownTraits {
  readonly named: NamedTraits;
  /** What it was worked out from. A batch of entries adds to its library as it is read. */
  readonly entries: readonly EntryFields[];
  readonly sources: EntryContext['sources'];
}
const libraries = new WeakMap<EntryContext, KnownTraits>();
/** A library's traits by everything they can be called, worked out once for each library. */
function namedTraits(context: EntryContext): NamedTraits {
  const entries = context.entries('traits');
  const { sources } = context;
  const known = libraries.get(context);
  if (known?.entries === entries && known.sources === sources) return known.named;
  const byLabel = new Map<string, Named[]>();
  const byKey = new Map<string, Named>();
  for (const entry of entries) {
    const trait: Named = {
      name: String(entry.name),
      kind: String(entry.kind),
      book: bookOf(entry.sourceId, context),
      reference: definitionReference('traits', entry as unknown as PricedDefinition),
    };
    for (const label of new Set(labelsOf(trait).map(fold))) {
      const same = byLabel.get(label);
      if (same) same.push(trait);
      else byLabel.set(label, [trait]);
    }
    const { kind: _kind, ...bare } = trait.reference;
    for (const key of [referenceKey(trait.reference), referenceKey(bare)])
      if (!byKey.has(key)) byKey.set(key, trait);
  }
  const named = {
    byLabel,
    byKey,
    offered: [...context.names.traits, ...Object.values(KIND_WORDS).map(([, all]) => all)],
  };
  libraries.set(context, { named, entries, sources });
  return named;
}
const RESERVED = new Set(
  ['all traits', ...Object.values(KIND_WORDS).map(([, all]) => all)].map(fold),
);
const plainPart = (label: string) => !/[",;\\]/.test(label) && !/^traits? tagged\s/i.test(label);
function traitText(reference: RuleReference, context: EntryContext, traits: NamedTraits) {
  if (reference.section !== 'traits') return null;
  const found = traits.byKey.get(referenceKey(reference));
  const label =
    found &&
    labelsOf(found).find(
      (text) =>
        plainPart(text) &&
        !RESERVED.has(fold(text)) &&
        traits.byLabel.get(fold(text))?.length === 1,
    );
  if (label) return label;
  // A trait this library lacks is named by its key, which is its name in small letters.
  const book = bookOf(reference.sourceId, context);
  if (!book) return null;
  const { kind } = reference;
  const one = kind === undefined ? '' : KIND_WORDS[kind as TraitKind]?.[0];
  if (one === undefined) return null;
  return `${one ? `the ${one} ` : ''}${quoted(reference.key)}${
    reference.sourceId ? ` from ${book}` : ''
  }`;
}
const QUOTED_TRAIT = /^(?:the\s+([a-z ]+?)\s+)?("(?:[^"\\]|\\.)*")(?:\s+from\s+(.+))?$/i;
function readTrait(
  text: string,
  part: Piece,
  context: EntryContext,
  traits: NamedTraits,
): RuleRead<RuleReference> {
  const fail = (
    message: string,
    fixes: readonly { label: string; text: string }[] = [],
    brief?: string,
  ) => refused(text, message, fixes, part.start, part.end, brief);
  const literal = QUOTED_TRAIT.exec(part.text);
  if (literal) {
    const kind = TRAIT_KINDS.find((item) => fold(KIND_WORDS[item][0]) === fold(literal[1] ?? ''));
    const book = literal[3];
    const source = context.sources.find(
      (item) => book && fold(bookLabel(item, context) ?? '') === fold(book),
    );
    const key = insideQuotes(literal[2] ?? '');
    if (!key || (literal[1] && !kind)) return fail('Write the name of a trait in the quotes.');
    if (book && fold(book) !== NO_BOOK && !source)
      return fail(`No book here is abbreviated ${book}.`);
    // A name with a comma in it is quoted too.
    const known = (traits.byLabel.get(fold(key)) ?? []).filter(
      ({ name, reference }) =>
        fold(name) === fold(key) &&
        (!book || (reference.sourceId ?? null) === (source?.id ?? null)) &&
        (!kind || reference.kind === kind),
    );
    if (known.length === 1 && known[0]) return understood(known[0].reference);
    return understood({
      section: 'traits',
      key: canonicalLibraryKey(key),
      sourceId: source?.id ?? null,
      ...(kind ? { kind } : {}),
    });
  }
  const found = traits.byLabel.get(fold(part.text)) ?? [];
  if (found.length === 1 && found[0]) return understood(found[0].reference);
  if (found.length)
    return fail(
      `This library has several traits called ${part.text}. Which one?`,
      found.flatMap((trait) => {
        const label = traitText(trait.reference, context, traits);
        return label ? [{ label, text: label }] : [];
      }),
      'Which one?',
    );
  return fail(
    `${part.text} is not a trait in this library.`,
    [
      ...similarNames(part.text, traits.offered).map((name) => ({
        label: `Use ${name}`,
        text: name,
      })),
      ...(part.text.includes('"')
        ? []
        : [{ label: `Traits tagged ${part.text}`, text: `traits tagged ${part.text}` }]),
    ],
    NOT_HERE,
  );
}
const appliesOf = (entry: EntryFields): Applies => {
  const stored = entry.applicability as Partial<Applicability> | null | undefined;
  return {
    universal: stored?.universal ?? false,
    traitKinds: stored?.traitKinds ?? [],
    traitTags: stored?.traitTags ?? [],
    traits: stored?.traits ?? [],
  };
};
function appliedTo(
  { universal, traitKinds, traitTags, traits }: Applies,
  context?: EntryContext,
): readonly Part[] {
  const known = context && traits.length ? namedTraits(context).byKey : null;
  return [
    ...(universal ? [what('All', 'traits')] : []),
    ...traitKinds.map((kind) => what(KIND_WORDS[kind][1], 'traits')),
    ...traitTags.map((tag) => what(tag, 'traits tagged')),
    ...traits.map((reference) => {
      const { kind: _kind, ...bare } = reference;
      const name = known?.get(referenceKey(bare))?.name ?? reference.key.replaceAll('_', ' ');
      return what(name, 'trait', { section: 'traits', name });
    }),
  ];
}
/** "advantages and perks" lists two; a trait may also have "and" in its name. */
function* cutApplies({ text, read }: Written<Applies>): Iterable<Range> {
  for (const range of cutAt(text, /[,;]/)) {
    const part = text.slice(range.start, range.end);
    const items = cutAt(part, /\s+(?:and|or)\s+/i, /^(?:and|or)\s+/i);
    const alone = read(part);
    const several = alone.ok
      ? appliedTo(alone.value).length > 1
      : items.slice(0, MOST_PROBLEMS).some(({ start, end }) => read(part.slice(start, end)).ok);
    if (several)
      for (const { start, end } of items)
        yield { start: start + range.start, end: end + range.start };
    else yield range;
  }
}
const appliesLine = exactLine<Applies>({
  id: 'applies',
  label: 'Applies to',
  owns: ['applicability'],
  suggests: ['traits'],
  examples: [
    { text: 'all traits', means: 'Offered for every trait.' },
    { text: 'advantages, perks', means: 'Offered for every trait of these types.' },
    { text: 'traits tagged beacon', means: 'Offered for every trait with this tag.' },
    { text: 'Magery', means: 'Offered for this one trait.' },
  ],
  marks: byClause(cutApplies, (applies, { context }) =>
    explain(appliedTo(applies, context).map((part) => [part])),
  ),
  rules: (entry) => {
    const applies = appliesOf(entry);
    return applies.universal ||
      applies.traitKinds.length ||
      applies.traitTags.length ||
      applies.traits.length
      ? [applies]
      : [];
  },
  forms: ({ universal, traitKinds, traitTags, traits }, context) => {
    const named = traits.map((reference) => traitText(reference, context, namedTraits(context)));
    if (named.some((name) => name === null)) return [];
    return [
      [
        ...(universal ? ['all traits'] : []),
        ...traitKinds.map((kind) => KIND_WORDS[kind][1]),
        ...traitTags.map(
          (tag) =>
            `traits tagged ${/[",;\\]|\s(?:and|or)\s|^\s|\s$/i.test(tag) ? quoted(tag) : tag}`,
        ),
        ...named,
      ].join(', '),
    ];
  },
  shown: ({ traits, ...rest }) => ({
    ...rest,
    traits: traits.map(({ kind: _kind, ...ref }) => ref),
  }),
  read: (written, context, stored) => {
    const text = plainQuotes(written).replace(/[\s.]+$/, '');
    const library = namedTraits(context);
    const applies = {
      universal: false,
      traitKinds: [] as TraitKind[],
      traitTags: [] as string[],
      traits: [] as RuleReference[],
    };
    const add = (part: Piece): RuleRead<never> | null => {
      const words = fold(part.text);
      const kind = TRAIT_KINDS.find(
        (item) => KIND_WORDS[item][1] === words.replace(/^(?:all|any) /, ''),
      );
      const tag = /^(?:traits?\s+)?tagged\s+(.+)$/i.exec(part.text)?.[1];
      if (/^(?:all|any)\s+traits?$/.test(words)) applies.universal = true;
      else if (kind) {
        if (!applies.traitKinds.includes(kind)) applies.traitKinds.push(kind);
      } else if (tag) applies.traitTags.push(insideQuotes(tag) ?? tag.trim());
      else {
        const read = readTrait(written, part, context, library);
        if (!read.ok) return read;
        // The same trait keeps its stored reference, which may leave its type out.
        const { kind: _kind, ...bare } = read.value;
        const key = referenceKey(bare);
        const kept = stored?.traits.find(
          (reference) =>
            referenceKey(reference) === referenceKey(read.value) || referenceKey(reference) === key,
        );
        applies.traits.push(kept ?? read.value);
      }
      return null;
    };
    for (const part of pieces(text, /[,;]/)) {
      if (!part.text) return extraSeparator(written, part);
      const problem = add(part);
      if (!problem) continue;
      // "advantages and perks" lists two; a trait may also have "and" in its name.
      const split = pieces(part.text, /\s+(?:and|or)\s+|^(?:and|or)\s+/i).filter(
        (item) => item.text,
      );
      if (split.length < 2 && split[0]?.text === part.text) return problem;
      for (const item of split) {
        const inner = add({
          text: item.text,
          start: item.start + part.start,
          end: item.end + part.start,
        });
        if (inner) return inner;
      }
    }
    return understood(applies);
  },
  fields: ([applies], entry) => ({
    applicability: {
      ...appliesOf({}),
      ...applies,
      ...('advisory' in ((entry.applicability as object | null | undefined) ?? {})
        ? { advisory: (entry.applicability as Applicability).advisory }
        : {}),
    },
  }),
  absent: () => ({ applicability: appliesOf({}) }),
});
/** Wording about where a modifier fits that nothing checks. */
const adviceLine = exactLine<string>({
  id: 'advice',
  label: 'Advice',
  owns: [],
  examples: [
    {
      text: 'Only for abilities others can see.',
      means: 'Shown when a player picks the modifier. Nothing enforces it.',
    },
  ],
  marks: { plain: 'Shown when a player picks the modifier. Nothing enforces it.' },
  rules: (entry) => {
    const { advisory } = (entry.applicability as Partial<Applicability> | undefined) ?? {};
    return advisory?.trim() ? [advisory] : [];
  },
  forms: (advice) => [onOneRow(advice)].filter((text) => text !== null),
  read: (text) =>
    text.trim().length > 2000
      ? refused(text, 'Keep this to 2,000 characters.', [], 2000)
      : understood(fromOneRow(text)),
  fields: ([advisory], entry) => ({
    applicability: {
      ...appliesOf(entry),
      advisory: advisory ?? null,
    },
  }),
});

export const modifierLines: readonly EntryLine[] = [
  typeLine,
  costLine,
  appliesLine,
  adviceLine,
  proseLine({
    id: 'group',
    label: 'Exclusive group',
    field: 'group',
    max: 80,
    isName: true,
    examples: [
      { text: 'range', means: 'A trait can take only one modifier of the group “range”.' },
    ],
    marks: oneClause((group) => explain([[when(group, 'one of')]])),
  }),
  tagsLine,
  ...publicationLines,
];
