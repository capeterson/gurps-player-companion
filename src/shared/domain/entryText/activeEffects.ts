/** Temporary effects: how long they last, what they give, and how copies combine. */
import type { z } from 'zod';
import type {
  ActiveEffectDefinition,
  activeEffectDuration,
  activeEffectStacking,
} from '../../schemas/activeEffects.ts';
import { sameRule } from '../ruleText.ts';
import { ruleKey } from '../situations.ts';
import { amount, explain, oneClause, what, when } from './clauses.ts';
import { plainLine, publicationLines, refused, tagsLine, understood } from './common.ts';
import { type EntryFields, type EntryLine, entryLine } from './contract.ts';
import {
  type Conditional,
  type LineReader,
  givesLines,
  keepCondition,
  keyWords,
  quote,
  readCondition,
  readLine,
  writeCondition,
} from './effects.ts';

// ---------------------------------------------------------------- duration

type Duration = z.infer<typeof activeEffectDuration>;
const durationText = (duration: Duration) =>
  duration.kind === 'indefinite'
    ? 'until ended'
    : `${duration.amount} ${duration.amount === 1 ? duration.kind.slice(0, -1) : duration.kind}`;
const lastsLine = entryLine<Duration>({
  id: 'lasts',
  label: 'Lasts',
  owns: ['duration'],
  examples: [
    { text: '6 rounds', means: 'Counts down as rounds pass in combat.' },
    { text: '10 minutes', means: 'Ends by itself after that much time; hours work too.' },
    { text: 'until ended', means: 'Stays until someone switches it off.' },
  ],
  marks: oneClause((duration) =>
    explain([
      [
        duration.kind === 'indefinite'
          ? when('ended', 'until')
          : amount(durationText(duration), 'lasts'),
      ],
    ]),
  ),
  rules: (entry) => (entry.duration ? [entry.duration as Duration] : []),
  write: durationText,
  read: (text) => {
    const typed = plainLine(text).toLowerCase();
    if (/^(?:until (?:ended|removed|cancell?ed|switched off)|indefinite(?:ly)?)$/.test(typed))
      return understood({ kind: 'indefinite' });
    const found =
      /^(?:for )?(\d{1,3}(?:,\d{3})+|\d+|an?|one) ?(round|turn|second|sec|minute|min|hour|hr|day)s?$/.exec(
        typed,
      );
    const amount = /^\d/.test(found?.[1] ?? 'a') ? Number(found?.[1]?.replaceAll(',', '')) : 1;
    const unit = found?.[2] ?? '';
    if (/^(?:sec|day)/.test(unit)) {
      const fix = unit === 'day' ? `${amount * 24} hours` : `${amount} rounds`;
      return refused(
        text,
        unit === 'day' ? 'Write days as hours.' : 'Write seconds as rounds; a round is one second.',
        [{ label: `Use ${fix}`, text: fix }],
      );
    }
    if (!found || amount < 1 || amount > 100_000)
      return refused(text, 'Write “6 rounds”, “10 minutes”, “2 hours” or “until ended”.');
    const kind = /^(?:round|turn)/.test(unit)
      ? 'rounds'
      : unit.startsWith('m')
        ? 'minutes'
        : 'hours';
    return understood({ kind, amount });
  },
  fields: ([duration]) => ({ duration: duration ?? { kind: 'indefinite' } }),
});

// ------------------------------------------------------------ capabilities

type Capability = ActiveEffectDefinition['capabilities'][number];
const KINDS = [
  ['sense', 'sense'],
  ['resistance', 'resistance'],
  ['capability', 'ability'],
] as const;

function capabilityText(rule: Capability, quoted: boolean) {
  const free = (value: string) =>
    !quoted &&
    value === value.trim().replace(/\s+/g, ' ') &&
    !/[",;“”\\]|\.$|\b(?:only|when|while|if)\b/i.test(value)
      ? value
      : quote(value);
  const { type, range, notes } = rule.parameters ?? {};
  return [
    `${KINDS.find(([kind]) => kind === rule.kind)?.[1]}: ${free(rule.label)}`,
    ...(type ? [`type ${free(type)}`] : []),
    ...(range === undefined ? [] : [`within ${range} ${range === 1 ? 'yard' : 'yards'}`]),
    ...(notes ? [`note ${quote(notes)}`] : []),
  ]
    .join(', ')
    .concat(writeCondition(rule, quoted));
}
function readCapability(reader: LineReader): Capability {
  const start = reader.pos;
  const word = reader.take(/(sense|resistance|ability|capability)\s*:/iy)?.[1]?.toLowerCase();
  if (!word)
    reader.fail(
      'Say what kind it is: “sense: …”, “resistance: …” or “ability: …”.',
      start,
      reader.end,
      KINDS.map(([, name]) => ({
        label: `A${name === 'ability' ? 'n' : ''} ${name}`,
        text: `${name}: ${reader.rest}`,
      })),
    );
  const words = (what: string) => {
    const kept = reader.quoted();
    if (kept !== undefined) return kept;
    const found = reader.take(/[^",;“”]+?(?=\s*(?:$|[",;“”])|\s+(?:only|when|while|if)\b)/iy);
    return found?.[0].trim().replace(/\s+/g, ' ') ?? reader.fail(`Write ${what} here.`);
  };
  const label = words('what it grants');
  if (label.length > 160) reader.fail('Use at most 160 characters.', start);
  const parameters: { type?: string; range?: number; notes?: string } = {};
  while (!reader.peek(/,?\s*(?:only|when|while|if)\b/iy) && reader.take(/,/y)) {
    const at = reader.pos;
    const kind = reader.take(/(type|range|within|note)\b\s*:?/iy)?.[1]?.toLowerCase();
    const field = kind === 'type' ? 'type' : kind === 'note' ? 'notes' : 'range';
    if (!kind) reader.fail('After a comma, write “type …”, “within 10 yards” or “note "…"”.', at);
    if (parameters[field] !== undefined) reader.fail('This is already written.', at);
    if (field === 'type') {
      parameters.type = words('the type');
      if (parameters.type.length > 80) reader.fail('Use at most 80 characters.', at, reader.pos);
    } else if (field === 'notes') {
      const notes = reader.quoted();
      if (notes === undefined)
        reader.fail('Put the note in quotes.', reader.pos, reader.end, [
          { label: 'Add quotes', text: quote(reader.rest.trim()) },
        ]);
      if (notes.length > 1000) reader.fail('Use at most 1000 characters.', at, reader.pos);
      parameters.notes = notes;
    } else {
      const amount = reader.take(
        /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?:\s*(?:yards?|yds?)\b)?(?=\s*(?:$|,|when\b|while\b|if\b|only\b))/iy,
      );
      const range = Number((amount?.[1] ?? 'x').replaceAll(',', ''));
      if (!(range <= 10_000))
        reader.fail('Write a range in yards, up to 10000, such as “within 10 yards”.', at);
      parameters.range = range;
    }
  }
  const condition = readCondition(reader);
  if (!reader.done) reader.fail('This isn’t part of what it grants. Put one ability on each line.');
  return {
    kind: KINDS.find(([kind, name]) => name === word || kind === word)?.[0] ?? 'capability',
    key: ruleKey(label, 80),
    label,
    ...(Object.keys(parameters).length ? { parameters } : {}),
    ...condition,
  } as Capability;
}
/** Puts back the key, and details that are present but empty. */
function keepCapability(read: Capability, stored: Capability): Capability {
  const empty = Object.entries(stored.parameters ?? {}).filter(([, value]) => value === '');
  const bare = stored.parameters && !Object.keys(stored.parameters).length;
  const parameters = { ...Object.fromEntries(empty), ...read.parameters };
  return keepCondition(
    {
      ...read,
      ...(read.label.toLowerCase() === stored.label.toLowerCase() ? { key: stored.key } : {}),
      ...(bare || Object.keys(parameters).length ? { parameters } : {}),
    },
    [stored],
  );
}
const grantsLine = entryLine<Capability>({
  id: 'grants',
  label: 'Grants',
  owns: ['capabilities'],
  repeats: true,
  examples: [
    { text: 'sense: Dark Vision', means: 'Something the character can perceive for now.' },
    {
      text: 'resistance: Sheltered from cold, note "The GM decides what counts."',
      means: 'A protection the table applies; no number changes by itself.',
    },
    {
      text: 'ability: Walk on Water, within 10 yards when at sea',
      means: 'A range, and a situation the player switches on.',
    },
  ],
  marks: oneClause(({ kind, label, parameters = {}, conditionLabel, conditionGroup }) => {
    const { type, range, notes } = parameters;
    const situation = conditionLabel ?? conditionGroup?.replaceAll('_', ' ');
    return explain(
      [
        [
          what(label, KINDS.find(([value]) => value === kind)?.[1] ?? 'ability'),
          ...(situation ? [when(situation, 'when')] : []),
        ],
      ],
      [
        ...(type ? [`type ${type}`] : []),
        ...(range === undefined ? [] : [`${range} ${range === 1 ? 'yard' : 'yards'}`]),
        ...(notes ? [notes] : []),
      ],
    );
  }),
  rules: (entry) => (entry.capabilities as Capability[] | undefined) ?? [],
  write: (rule) => {
    if (rule.conditionLabel !== undefined && !rule.conditionGroup) return null;
    for (const quoted of [false, true]) {
      const text = capabilityText(rule, quoted);
      const back = readLine(text, readCapability);
      if (!/[\r\n]/.test(text) && back.ok && sameRule(keepCapability(back.value, rule), rule))
        return text;
    }
    return null;
  },
  read: (text, _context, stored) => {
    const read = readLine(text, readCapability);
    return read.ok && stored ? { ...read, value: keepCapability(read.value, stored) } : read;
  },
  continues: (text, rules) => {
    const read = readLine(text, readCapability);
    return read.ok
      ? rules.find((rule) => rule.label.toLowerCase() === read.value.label.toLowerCase())
      : undefined;
  },
  fields: (rules, entry) => {
    const stored = [
      ...((entry.effects as Conditional[] | undefined) ?? []),
      ...((entry.capabilities as Conditional[] | undefined) ?? []),
    ];
    return { capabilities: rules.map((rule) => keepCondition(rule, stored)) };
  },
});

// ------------------------------------------------------- repeats of an effect

const REPEAT_RULES = [
  [
    'highest',
    'only the highest bonus counts',
    /(?:only\s+)?the\s+(?:highest|best)(?:\s+(?:bonus|one))?\s+(?:counts|applies)$/i,
  ],
  [
    'additive',
    'bonuses add up',
    /(?:(?:the|all)\s+)*(?:bonuses\s+|they\s+)?(?:all\s+)?(?:add\s+(?:up|together)|stack)$/i,
  ],
  [
    'replace',
    'the newest replaces the others',
    /(?:only\s+)?the\s+(?:newest|latest|most\s+recent)(?:\s+one)?\s+(?:replaces(?:\s+the\s+(?:others?|rest))?|counts|applies)$/i,
  ],
] as const;
export interface Repeat {
  readonly kind: (typeof REPEAT_RULES)[number][0];
  /** Everything with this key combines by the rule; null is this entry's own name. */
  readonly key: string | null;
  /** The entry's name when the key comes from it. */
  readonly own?: string;
}
/** "With other: Beacon Ward effects, only the highest bonus counts". */
export function repeatLine(options: {
  readonly field: string;
  readonly noun: 'effects' | 'enchantments';
  readonly longestKey: number;
  readonly kinds: readonly Repeat['kind'][];
  readonly examples: EntryLine['examples'];
  /** The stored rule, or null when it is what an unwritten line means. */
  readonly stored: (entry: EntryFields, ownKey: string) => Repeat | null;
  readonly value: (repeat: Repeat | undefined, ownKey: string) => unknown;
  readonly absent?: true;
}): EntryLine {
  const { field, noun, longestKey, stored, value } = options;
  const ownKey = (entry: EntryFields) => ruleKey(String(entry.name ?? ''), longestKey);
  const fields = (rules: readonly Repeat[], entry: EntryFields) => ({
    [field]: value(rules[0], ownKey(entry)),
  });
  const choices = REPEAT_RULES.filter(([kind]) => options.kinds.includes(kind));
  const read = (text: string): Repeat | string => {
    const typed = text
      .trim()
      .replace(/"(?:[^"\\]|\\.)*"|\s+/g, (part) => (part.trim() ? part : ' '))
      .replace(/\s*\.$/, '');
    const found = choices.find(([, , words]) => words.test(typed));
    if (!found) return `End with ${choices.map(([, words]) => `“${words}”`).join(' or ')}.`;
    const kind = found[0];
    const who = typed.replace(found[2], '').replace(/[\s,:;]+$/, '');
    if (
      !who ||
      /^(?:with )?(?:other )?(?:effects|enchantments) (?:with|of) (?:this|the same) name$/i.test(
        who,
      )
    )
      return { kind, key: null };
    const family = new RegExp(
      `^(?:with )?(?:any )?(?:other )?(.+) ${noun.slice(0, -1)}s?$`,
      'i',
    ).exec(who)?.[1];
    if (!family) return `Say which ${noun}, such as “Beacon Ward ${noun}, ${found[1]}”.`;
    const kept = /^"((?:[^"\\]|\\.)*)"$/.exec(family)?.[1]?.replace(/\\(.)/g, '$1').trim();
    if (kept === undefined && /["“”]/.test(family)) return 'Close the quotes around the name.';
    if (kept !== undefined && (!kept || kept.length > longestKey))
      return `Use a name of at most ${longestKey} characters.`;
    return { kind, key: kept ?? ruleKey(family, longestKey) };
  };
  return entryLine<Repeat>({
    id: 'repeats',
    label: 'With other',
    owns: [field],
    examples: options.examples,
    marks: oneClause(({ kind, key, own }) =>
      explain([
        [
          what(key === null ? 'this name' : (own ?? key.replaceAll('_', ' ')), noun),
          when(
            { highest: 'the highest', additive: 'all of them', replace: 'the newest' }[kind],
            'counts',
          ),
        ],
      ]),
    ),
    rules: (entry) => {
      if (entry[field] == null) return [];
      const repeat = stored(entry, ownKey(entry));
      if (!repeat) return [];
      return [repeat.key === ownKey(entry) ? { ...repeat, own: String(entry.name) } : repeat];
    },
    write: ({ kind, key, own }) => {
      const rule = choices.find(([value]) => value === kind)?.[1];
      if (key === null) return `${noun} with this name, ${rule}`;
      for (const family of [...(own ? [own] : []), keyWords(key, longestKey), quote(key)]) {
        const text = `${family} ${noun}, ${rule}`;
        const back = read(text);
        if (!/[\r\n]/.test(text) && sameRule(back, { kind, key })) return text;
      }
      return null;
    },
    read: (text) => {
      const repeat = read(text);
      return typeof repeat === 'string' ? refused(text, repeat) : understood(repeat);
    },
    fields,
    ...(options.absent ? { absent: (entry: EntryFields) => fields([], entry) } : {}),
  });
}

type Stacking = z.infer<typeof activeEffectStacking>;
const stackingLine = repeatLine({
  field: 'stacking',
  noun: 'effects',
  longestKey: 120,
  kinds: ['highest', 'additive', 'replace'],
  examples: [
    {
      text: 'effects with this name, bonuses add up',
      means: 'Two uses count twice. Without this line only the highest counts.',
    },
    {
      text: 'ward spell effects, only the highest bonus counts',
      means: 'Every effect that names “ward spell” here shares one bonus.',
    },
    {
      text: 'effects with this name, the newest replaces the others',
      means: 'Using it again starts it over.',
    },
  ],
  stored: (entry, ownKey) => {
    const stacking = entry.stacking as Stacking;
    return stacking.kind === 'highest' && stacking.key === ownKey ? null : stacking;
  },
  value: (repeat, ownKey): Stacking => ({
    kind: repeat?.kind ?? 'highest',
    key: repeat?.key ?? ownKey,
  }),
  absent: true,
});

export const activeEffectLines: readonly EntryLine[] = [
  lastsLine,
  // A temporary effect has no level of its own.
  ...givesLines.map((line) => ({
    ...line,
    examples: line.examples.filter(({ text }) => !text.includes('per level')),
  })),
  grantsLine,
  stackingLine,
  tagsLine,
  ...publicationLines,
];
