import type { CalculationDefinitionV1 } from '../../schemas/calculation.ts';
import type { TraitModifier, TraitVariant } from '../../schemas/trait.ts';
import { type RuleRead, sameRule } from '../ruleText.ts';
import { amount, byClause, cutAt, explain, trimmed, what, when } from './clauses.ts';
import { extraSeparator, refused, understood } from './common.ts';
import type { EntryFields, EntryLine } from './contract.ts';
import { exactLine, quoted } from './exactLine.ts';
import {
  type ModifierCost,
  calculationOf,
  costForms,
  costOf,
  costParts,
  readCost,
  wrongSign,
} from './modifierCost.ts';
import {
  fold,
  fromOneRow,
  insideQuotes,
  numeric,
  onOneRow,
  pieces,
  plainQuotes,
  signed,
  topMatches,
} from './words.ts';

/** Splits "Tough Skin ×0.5: only against cutting" at its first colon outside quotes. */
export function headAndNote(text: string) {
  const colon = topMatches(text, /:/)[0]?.index;
  if (colon === undefined) return { head: text, note: null, noteAt: text.length };
  const note = fromOneRow(text.slice(colon + 1));
  return { head: text.slice(0, colon), note: note || null, noteAt: colon + 1 };
}
/** Where an explanation after a colon starts, or the end of the text. */
export const noteFrom = (text: string) =>
  topMatches(plainQuotes(text), /:/)[0]?.index ?? text.length;
export const withNote = (head: string, note: string | null | undefined): string | null => {
  if (!note) return head;
  const row = onOneRow(note);
  return row === null ? null : `${head}: ${row}`;
};
/**
 * Items printed one to a line when they carry a note, and together otherwise,
 * so that their order never changes.
 */
export function grouped<T>(items: readonly T[], noted: (item: T) => boolean): T[][] {
  const lines: T[][] = [];
  let open: T[] | undefined;
  for (const item of items) {
    if (noted(item)) {
      lines.push([item]);
      open = undefined;
    } else if (open) open.push(item);
    else {
      open = [item];
      lines.push(open);
    }
  }
  return lines;
}

// ----------------------------------------------------------------- options

const TIMES = /\s*[×x*]\s*(\d+(?:\.\d+)?)$/i;
const PLUS = /\s*([+\-−–]\s*\d+)\s*(?:points?|pts?)$/i;
const SAME_COST = /\s*\(same cost\)$/i;
const PLAIN_OPTION = /^[\p{L}\p{N}](?:[^",;:\\]*[^",;:\\\d×*])?$/u;
function optionText(option: TraitVariant, quote: boolean): string {
  const { name, pointCostMultiplier: times, pointCostDelta: plus } = option;
  const price = [
    ...(times === undefined ? [] : [`×${times}`]),
    ...(plus === undefined ? [] : [`${signed(plus)} ${Math.abs(plus) === 1 ? 'point' : 'points'}`]),
  ];
  return [
    quote || !PLAIN_OPTION.test(name) ? quoted(name) : name,
    ...(price.length ? price : ['(same cost)']),
  ].join(' ');
}
const OPTION_HELP =
  'Write what the option changes, such as “Extraordinary Luck +15 points” or “Tough Skin ×0.5”.';
function readOption(text: string, start: number, end: number): RuleRead<TraitVariant> {
  let rest = text.slice(start, end);
  const plus = PLUS.exec(rest);
  if (plus) rest = rest.slice(0, plus.index);
  const times = TIMES.exec(rest);
  if (times) rest = rest.slice(0, times.index);
  const free = !plus && !times ? SAME_COST.exec(rest) : null;
  if (free) rest = rest.slice(0, free.index);
  const name = insideQuotes(rest) ?? rest.trim();
  if (!name || (!plus && !times && !free)) {
    const total = /\s(\d+)(\s*(?:points?|pts?))$/i.exec(rest);
    return total && start + total.index > start
      ? refused(
          text,
          'Write how much this adds to the trait’s own cost, with a plus or minus sign.',
          [{ label: `Adds ${total[1]} points`, text: ` +${total[1]}${total[2]}` }],
          start + total.index,
          end,
        )
      : refused(
          text,
          OPTION_HELP,
          /[+\-−–]\s*\d+$/.test(name)
            ? [{ label: 'In points', text: `${rest.trim()} points` }]
            : name && !/\d\s*(?:%|\])?$/.test(name)
              ? [{ label: 'It costs the same', text: `${rest.trim()} (same cost)` }]
              : [],
          start,
          end,
        );
  }
  if (rest.includes('"') && !insideQuotes(rest)) return refused(text, OPTION_HELP, [], start, end);
  const pointCostMultiplier = times ? Number(times[1]) : undefined;
  const pointCostDelta = plus ? numeric(plus[1] ?? '') : undefined;
  if (pointCostMultiplier !== undefined && (pointCostMultiplier < 0.05 || pointCostMultiplier > 20))
    return refused(text, 'An option multiplies the cost by 0.05 to 20.', [], start, end);
  if (pointCostDelta !== undefined && Math.abs(pointCostDelta) > 1000)
    return refused(text, 'An option changes the cost by at most 1000 points.', [], start, end);
  if (name.length > 80) return refused(text, 'Keep the name to 80 characters.', [], start, end);
  return understood({
    name,
    ...(pointCostMultiplier === undefined ? {} : { pointCostMultiplier }),
    ...(pointCostDelta === undefined ? {} : { pointCostDelta: pointCostDelta || 0 }),
  });
}
const optionsLine = exactLine<readonly TraitVariant[]>({
  id: 'options',
  label: 'Options',
  owns: ['variants'],
  repeats: true,
  examples: [
    {
      text: 'Extraordinary Luck +15 points, Ridiculous Luck +45 points',
      means: 'A player may take one of these. The points are added to the trait’s own cost.',
    },
    {
      text: 'Tough Skin ×0.5: Protects only against cutting and piercing damage.',
      means: 'Halves the cost. An option with an explanation has a line to itself.',
    },
  ],
  marks: byClause(
    ({ text }) => cutAt(text.slice(0, noteFrom(text)), /[,;]/),
    (options) =>
      explain(
        options.map(({ name, pointCostMultiplier: times, pointCostDelta: plus }) => [
          what(name, 'option'),
          ...(times === undefined ? [] : [amount(`×${times}`, 'cost')]),
          ...(plus === undefined ? [] : [amount(signed(plus), 'points')]),
          ...(times === undefined && plus === undefined ? [amount('same', 'cost')] : []),
        ]),
      ),
  ),
  rules: (entry) =>
    grouped((entry.variants as readonly TraitVariant[] | undefined) ?? [], (option) =>
      Boolean(option.description),
    ),
  forms: (options) =>
    [false, true].flatMap((quote) => {
      const text = withNote(
        options.map((option) => optionText(option, quote)).join(', '),
        options[0]?.description,
      );
      return text === null ? [] : [text];
    }),
  read: (written) => {
    const text = plainQuotes(written).trimEnd();
    const { head, note, noteAt } = headAndNote(text);
    const list = head.replace(/[\s.]+$/, '');
    const options: TraitVariant[] = [];
    for (const part of pieces(list, /[,;]/)) {
      if (!part.text) return extraSeparator(written, part);
      const read = readOption(text, part.start, part.end);
      if (!read.ok) return read;
      if (options.some(({ name }) => fold(name) === fold(read.value.name)))
        return refused(written, `${read.value.name} is listed twice.`, [], part.start, part.end);
      options.push(read.value);
    }
    if (note === null) return understood(options);
    if (options.length > 1)
      return refused(written, 'Give an option with an explanation its own line.', [], noteAt);
    if (note.length > 2000)
      return refused(written, 'Keep the explanation to 2,000 characters.', [], noteAt + 2000);
    return understood(options.map((option) => ({ ...option, description: note })));
  },
  fields: (rules) => ({ variants: rules.flat() }),
});

// --------------------------------------------- enhancements and limitations

type Offered = Omit<TraitModifier, 'pricingResolution'>;
type Category = Offered['category'];
interface Offer {
  readonly name: string;
  readonly cost: ModifierCost | null;
  readonly group?: string | undefined;
  readonly description?: string | undefined;
  readonly calculation?: CalculationDefinitionV1 | undefined;
}
const offerOf = ({
  name,
  group,
  description,
  calculation,
  costType,
  costValue,
}: Offered): Offer => {
  const cost = calculation
    ? costOf(calculation)
    : ({ costType, cost: { kind: 'fixed', value: costValue } } as const);
  return {
    name,
    group: group || undefined,
    description: description || undefined,
    calculation,
    cost: cost?.costType === costType ? cost : null,
  };
};
const GROUP = /,\s*group\s+((?:"(?:[^"\\]|\\.)*")|[^",;:]+)$/i;
const offersOf = (entry: EntryFields) =>
  (entry.availableModifiers as readonly Offered[] | undefined) ?? [];
const offerLine = (options: {
  category: Category;
  label: string;
  owns: readonly string[];
  examples: EntryLine['examples'];
}): EntryLine =>
  exactLine<Offer>({
    id: options.category,
    label: options.label,
    owns: options.owns,
    repeats: true,
    suggests: ['modifiers'],
    examples: options.examples,
    marks: byClause(
      ({ text }) => [trimmed(text.slice(0, noteFrom(text)))],
      ({ name, cost, group }) => {
        const [first = [], ...rest] = cost ? costParts(cost) : [];
        const oneOf = group === undefined ? [] : [when(group, 'one of')];
        const title = what(name, 'modifier');
        return cost?.cost.kind === 'choice'
          ? explain([[title, ...oneOf], first, ...rest])
          : explain([[title, ...first, ...oneOf]]);
      },
    ),
    rules: (entry) =>
      offersOf(entry)
        .filter(({ category }) => category === options.category)
        .map(offerOf),
    forms: ({ name, cost, group, description }) =>
      !cost
        ? []
        : [name, quoted(name)].flatMap((title) =>
            costForms(cost).flatMap((price) => {
              const text = withNote(
                `${title}, ${price}${
                  group === undefined
                    ? ''
                    : `, group ${/[",;:\\]|^\s|\s$/.test(group) ? quoted(group) : group}`
                }`,
                description,
              );
              return text === null ? [] : [text];
            }),
          ),
    shown: ({ calculation: _calculation, ...shown }) => shown,
    read: (written, _context, stored) => {
      const text = plainQuotes(written).trimEnd();
      const { head, note, noteAt } = headAndNote(text);
      const list = head.replace(/[\s.]+$/, '');
      const comma = topMatches(list, /[,;]/)[0]?.index;
      if (comma === undefined)
        return refused(
          written,
          'Write a name, a comma and the cost, such as “Accessibility, −20%”.',
          [],
          0,
          list.length,
        );
      const title = list.slice(0, comma);
      const name = insideQuotes(title) ?? title.trim();
      if (!name || name.length > 160 || (name.includes('"') && !insideQuotes(title)))
        return refused(written, 'Start with a name of at most 160 characters.', [], 0, comma);
      const group = GROUP.exec(list);
      const read = readCost(list.slice(comma + 1, group?.index ?? list.length));
      if (!read.ok) {
        const { start, end, ...problem } = read.problem;
        return {
          ok: false,
          problem: { ...problem, start: start + comma + 1, end: end + comma + 1 },
        };
      }
      const cost = read.value;
      const groupName = group?.[1] && (insideQuotes(group[1]) ?? group[1].trim());
      if (groupName && groupName.length > 80)
        return refused(written, 'Keep the group to 80 characters.', [], group?.index);
      if (note && note.length > 20_000)
        return refused(written, 'Keep the explanation to 20,000 characters.', [], noteAt + 20_000);
      const keeps = stored?.calculation ?? (cost.cost.kind === 'fixed' ? undefined : null);
      return understood({
        name,
        cost,
        ...(groupName ? { group: groupName } : {}),
        ...(note ? { description: note } : {}),
        ...(keeps === undefined ? {} : { calculation: calculationOf(cost, keeps) }),
      });
    },
    continues: (text, rules) => {
      const name = fold(text.split(/[,;]/)[0] ?? '').replace(/^"|"$/g, '');
      return rules.find((rule) => fold(rule.name) === name);
    },
    fields: (rules, entry) => {
      const before = offersOf(entry);
      const own = before.filter(({ category }) => category === options.category);
      const used = new Set<Offered>();
      const next = rules.map((rule): Offered => {
        // An unchanged offer is handed back whole, with everything its line leaves out.
        const same = own.find(
          (offer) => !used.has(offer) && offer.name === rule.name && sameRule(offerOf(offer), rule),
        );
        if (same) {
          used.add(same);
          return same;
        }
        const { cost, calculation, ...shown } = rule;
        return {
          ...shown,
          category: options.category,
          costType: cost?.costType ?? 'percent',
          costValue: cost?.cost.kind === 'fixed' ? cost.cost.value : 0,
          ...(calculation ? { calculation } : {}),
        };
      });
      // Enhancements and limitations share one list; each keeps its places in it.
      const merged = before.flatMap((offer) => {
        if (offer.category !== options.category) return [offer];
        const item = next.shift();
        return item ? [item] : [];
      });
      return { availableModifiers: [...merged, ...next] };
    },
    // A group's choices share a heading, though some raise the cost, such as self-control numbers.
    check: (rule, _entry, text, stored) =>
      rule.group !== undefined ||
      offersOf(stored ?? {}).some(
        (offer) => offer.category === options.category && sameRule(offerOf(offer), rule),
      )
        ? null
        : wrongSign(rule.cost, options.category, text),
  });
/** Named variants of a trait, and the enhancements and limitations it offers. */
export const traitOptionLines: readonly EntryLine[] = [
  optionsLine,
  offerLine({
    category: 'enhancement',
    label: 'Enhancement',
    owns: ['availableModifiers'],
    examples: [
      {
        text: 'Reliable, +5% per level, up to level 10',
        means: 'A player may add this to the trait and picks how many levels.',
      },
    ],
  }),
  offerLine({
    category: 'limitation',
    label: 'Limitation',
    owns: [],
    examples: [
      {
        text: 'Mitigator, −60%: Works only while a daily medicine is taken.',
        means: 'A name, its cost, and an explanation after the colon.',
      },
      {
        text: 'Resist on 12, +0%, group self-control',
        means: 'A player can take only one modifier of a group.',
      },
    ],
  }),
];
