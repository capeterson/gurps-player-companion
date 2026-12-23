import { HIT_LOCATIONS, locationLabel } from '../../../constants/hitLocations.ts';
import type { ArmorData, TypedArmorDr } from '../../../schemas/inventory.ts';
import { type RuleRead, similarNames } from '../../ruleText.ts';
import { DEFENSES, change } from '../bonusParts.ts';
import {
  type Clause,
  type Part,
  type Written,
  amount,
  byClause,
  clauseOf,
  cutAt,
  explain,
  oneClause,
  trimmed,
  what,
  when,
} from '../clauses.ts';
import { plainLine, refused, understood } from '../common.ts';
import type { EntryFields, EntryLine } from '../contract.ts';
import { exactLine, printable, quoted, readProse, sameName, unquoted } from '../exactLine.ts';

const armorOf = (entry: EntryFields) => (entry.armor ?? null) as ArmorData | null;
const BLANK: ArmorData = {
  locations: [],
  dr: 0,
  typedDr: {},
  flexible: false,
  frontOnly: false,
  backOnly: false,
};
const isBlank = (armor: ArmorData) =>
  armor.dr === 0 &&
  armor.drCrushing == null &&
  Object.values(armor.typedDr ?? {}).every((value) => value == null) &&
  !armor.locations.length &&
  !armor.flexible &&
  !armor.concealable &&
  !armor.frontOnly &&
  !armor.backOnly &&
  armor.db == null &&
  !armor.notes?.trim();
/**
 * Changes part of an item's armor. Writing any armor line makes the item
 * armor; taking the last one away makes it stop being armor. Only the Armor
 * line's own words keep stored armor unused.
 */
function withArmor(entry: EntryFields, written: boolean, part: Partial<ArmorData>): EntryFields {
  const before = armorOf(entry);
  if (!before && !written) return {};
  const armor = { ...BLANK, ...before, ...part };
  return !written && isBlank(armor)
    ? { armor: null, isArmor: false }
    : { armor, isArmor: !before || entry.isArmor === true };
}

// ---------------------------------------------------------------------- DR

type Resistance = Pick<ArmorData, 'dr' | 'drCrushing' | 'typedDr'>;
type DamageKey = keyof TypedArmorDr | 'cr';
/** Damage types in printing order, with the words and book codes that name them. */
const DAMAGE: readonly (readonly [DamageKey, string, ...string[]])[] = [
  ['cut', 'cutting', 'cut'],
  ['imp', 'impaling', 'imp'],
  ['pi_minus', 'small piercing', 'pi-'],
  ['pi', 'ordinary piercing', 'pi', 'medium piercing'],
  ['pi_plus', 'large piercing', 'pi+'],
  ['pi_pp', 'huge piercing', 'pi++'],
  ['burn', 'burning', 'burn', 'fire'],
  ['corr', 'corrosion', 'corr', 'cor'],
  ['tox', 'toxic', 'tox'],
  ['fat', 'fatigue', 'fat'],
  ['cr', 'crushing', 'cr'],
];
const DAMAGE_WORDS = DAMAGE.flatMap(([key, ...words]) => words.map((word) => [word, key] as const));
/** Books mean every size of bullet by "piercing"; the damage codes name one each. */
const ALL_PIERCING = ['pi_minus', 'pi', 'pi_plus', 'pi_pp'] as const;
const ONE_DAMAGE = `(?:${[
  ...DAMAGE_WORDS.map(([word]) => word.replace(/\+/g, '\\+')),
  'all piercing',
  'piercing',
]
  .sort((a, b) => b.length - a.length)
  .join('|')})(?![a-z+-])`;
const BARE_PIERCING = /(?<!(?:small|large|huge|all|ordinary|medium)\s)\bpiercing\b/;
const EXCEPTION = new RegExp(
  `(?:\\s*[,;]\\s*(?:and\\s+|but\\s+|except\\s+)?|\\s+(?:and|but|except)\\s+)(\\d+)\\s+(?:against|versus|vs\\.?)\\s+(${ONE_DAMAGE}(?:(?:\\s*,\\s*(?:(?:and|or)\\s+)?|\\s+(?:and|or)\\s+)${ONE_DAMAGE})*)`,
  'y',
);
const NEXT_DR = /\s*[,;(]\s*(?:(?:and|but|except)\s+)?(?=\d)|\s+(?:and|but|except)\s+(?=\d)/gi;
/** The general DR, then each exception to it. */
function markDr({ text, read, whole }: Written<Resistance>): readonly Clause[] {
  const general = /^\s*(?:dr\s*)?(\d+)/i.exec(text)?.[1];
  const line = trimmed(text, /^\s*dr\b\s*(?=\d)/i.exec(text)?.[0].length);
  if (general === undefined) return [];
  const starts = [line.start];
  const ends: number[] = [];
  for (const { index, 0: gap } of text.matchAll(NEXT_DR)) {
    ends.push(index);
    starts.push(index + gap.length);
  }
  ends.push(line.end);
  const clauses = starts.map((start, index): Clause => {
    // "4 (2 vs. crushing)" keeps its bracket outside.
    const end =
      (ends[index] ?? line.end) - (/\)\s*$/.exec(text.slice(start, ends[index]))?.[0].length ?? 0);
    const range = { start, end };
    const part = text.slice(start, end);
    if (!index)
      return clauseOf(range, read(part), start, ({ dr }) =>
        explain([[what('DR', 'armor'), amount(dr, 'stops')]]),
      );
    // An exception is read after a general DR, as it is written.
    const before = '0, ';
    return clauseOf(
      range,
      read(before + part),
      start - before.length,
      ({ drCrushing, typedDr }) => {
        const kinds = DAMAGE.filter(([key]) => (key === 'cr' ? drCrushing : typedDr[key]) != null);
        const bullets = ALL_PIERCING.every((item) => kinds.some(([key]) => key === item));
        const words = kinds
          .filter(([key]) => !bullets || key === 'pi' || !ALL_PIERCING.some((item) => item === key))
          .map(([key, name]) => (bullets && key === 'pi' ? 'all piercing' : name));
        const [key] = kinds[0] ?? [];
        const value = key === 'cr' ? drCrushing : key && typedDr[key];
        return explain([
          [
            what('DR', 'armor'),
            amount(value ?? 0, `instead of ${Number(general)}`),
            when(words.join(', '), 'against'),
          ],
        ]);
      },
    );
  });
  // A second mistake inside one exception, such as naming a kind twice, belongs to the whole line.
  return whole.ok && clauses.some(({ problem }) => problem) ? [] : clauses;
}
const drLine = exactLine<Resistance>({
  id: 'dr',
  label: 'DR',
  owns: ['armor', 'isArmor'],
  examples: [
    { text: '3', means: 'Stops 3 points of any damage.' },
    {
      text: '3, 4 against cutting, 1 against crushing',
      means: 'DR 3, except against these kinds of damage.',
    },
  ],
  marks: markDr,
  rules: (entry) => {
    const armor = armorOf(entry);
    return armor ? [{ dr: armor.dr, drCrushing: armor.drCrushing, typedDr: armor.typedDr }] : [];
  },
  forms: ({ dr, drCrushing, typedDr }) => {
    const bullets = typedDr.pi;
    const alike = bullets != null && ALL_PIERCING.every((key) => typedDr[key] === bullets);
    return [
      [
        dr,
        ...DAMAGE.flatMap(([key, word]) => {
          const value = key === 'cr' ? drCrushing : typedDr[key];
          if (value == null) return [];
          if (alike && ALL_PIERCING.some((item) => item === key))
            return key === 'pi' ? [`${value} against all piercing`] : [];
          return [`${value} against ${word}`];
        }),
      ].join(', '),
    ];
  },
  shown: ({ dr, drCrushing, typedDr }) => ({ dr, drCrushing, ...typedDr }),
  read: (text, _context, stored) => {
    // "4 (2 vs. crushing)" says the same as "4, 2 vs. crushing"; every position stays.
    const typed = text
      .toLowerCase()
      .replace(/[−–‐‑]/g, '-')
      .replace(/\(([^()]*)\)/g, ',$1 ');
    const base = /^\s*(?:dr\s*)?(\d+)/.exec(typed);
    if (!base) {
      const partial = /^\s*\d*\s*(?:against|vs)/.test(typed);
      return refused(
        text,
        partial
          ? 'Start with the DR against everything else, such as “0, 4 against cutting”.'
          : 'Write DR as a number, such as “3” or “3, 4 against cutting”.',
      );
    }
    const split = /^\s*\/\s*(\d+)/.exec(typed.slice(base[0].length));
    if (split)
      return refused(text, 'Say what the second DR is against.', [
        {
          label: `${split[1]} against crushing`,
          text: `${base[1]}, ${split[1]} against crushing`,
        },
      ]);
    if (/^\s*\d*\s*(?:against|vs)/.test(typed))
      return refused(
        text,
        'Start with the DR against everything else, such as “0, 4 against cutting”.',
        [{ label: 'No DR against anything else', text: `0, ${text.trim()}` }],
      );
    const found = new Map<DamageKey, number>();
    let at = base[0].length;
    for (;;) {
      EXCEPTION.lastIndex = at;
      const next = EXCEPTION.exec(typed);
      if (!next) break;
      for (const [word] of (next[2] ?? '').matchAll(new RegExp(ONE_DAMAGE, 'g'))) {
        const end = next.index + next[0].length;
        if (word === 'piercing') {
          const start = typed.search(BARE_PIERCING);
          return refused(
            text,
            'Piercing damage comes in four sizes. Say whether this means all of them.',
            ['all piercing', 'ordinary piercing'].map((words) => ({
              label: words === 'all piercing' ? 'All four' : 'Only ordinary piercing (pi)',
              text: words,
            })),
            start,
            start + word.length,
          );
        }
        const keys =
          word === 'all piercing'
            ? ALL_PIERCING
            : DAMAGE_WORDS.flatMap(([name, key]) => (name === word ? [key] : []));
        for (const key of keys) {
          if (found.has(key))
            return refused(text, `DR against ${word} is written twice.`, [], at, end);
          found.set(key, Number(next[1]));
        }
      }
      at = EXCEPTION.lastIndex;
    }
    const rest = /^\s*\.?\s*$/.test(typed.slice(at));
    if (!rest)
      return /^\s*\*/.test(typed.slice(at))
        ? refused(text, 'Write “flexible” on the Armor line instead of the star.', [
            { label: 'Remove the star', text: text.replace('*', '').trim() },
          ])
        : refused(
            text,
            'Write each exception like “4 against cutting”. Body parts go on the Covers line.',
            [],
            at,
          );
    const dr = Number(base[1]);
    if ([dr, ...found.values()].some((value) => value > 1000))
      return refused(text, 'The highest DR is 1,000.');
    const crushing = found.get('cr') ?? (stored?.drCrushing === undefined ? undefined : null);
    const empty = Object.entries(stored?.typedDr ?? {}).filter(([, value]) => value === null);
    found.delete('cr');
    return understood({
      dr,
      ...(crushing === undefined ? {} : { drCrushing: crushing }),
      typedDr: { ...Object.fromEntries(empty), ...Object.fromEntries(found) },
    });
  },
  fields: ([rule], entry) =>
    withArmor(entry, rule !== undefined, {
      dr: 0,
      drCrushing: null,
      typedDr: {},
      ...rule,
    }),
});

// ------------------------------------------------------------------ covers

/** The body parts armor covers and the side it protects, as the body figure shows them. */
export interface Coverage {
  readonly locations: readonly string[];
  readonly frontOnly: boolean;
  readonly backOnly: boolean;
}
const LIMBS = [
  ['arm', 'arms'],
  ['hand', 'hands'],
  ['leg', 'legs'],
  ['foot', 'feet'],
] as const;
const PARTS: readonly (readonly [string, readonly string[]])[] = [
  ...['skull', 'face', 'neck', 'torso', 'vitals', 'groin'].map((part) => [part, [part]] as const),
  ['eyes', ['eye']],
  ['eye', ['eye']],
  ...LIMBS.flatMap(([one, many]) => [
    [`both ${many}`, [`${one}_left`, `${one}_right`]] as const,
    [many, [`${one}_left`, `${one}_right`]] as const,
    [`left ${one}`, [`${one}_left`]] as const,
    [`right ${one}`, [`${one}_right`]] as const,
  ]),
];
const MEANT: Readonly<Record<string, string>> = {
  head: 'skull, face and eyes',
  chest: 'torso',
  body: 'torso',
  limbs: 'both arms and both legs',
};
const SIDE =
  /(?:^|[\s,;(]+)(?:(?:from\s+)?(?:the\s+)?(front|back)\s+only|only\s+(?:from|on)\s+the\s+(front|back))\)?\s*\.?\s*$/i;

/** Prints coverage, or null when no line can say it. */
export function writeCoverage({ locations, frontOnly, backOnly }: Coverage): string | null {
  if (!locations.length || (frontOnly && backOnly)) return null;
  const parts: string[] = [];
  for (let i = 0; i < locations.length; i++) {
    const location = locations[i] ?? '';
    const pair = PARTS.find(
      ([, keys]) => keys.length === 2 && keys[0] === location && keys[1] === locations[i + 1],
    );
    const known = (HIT_LOCATIONS as readonly string[]).includes(location);
    if (pair) i++;
    parts.push(
      pair?.[0] ??
        (known ? PARTS.find(([, keys]) => keys.length === 1 && keys[0] === location)?.[0] : null) ??
        quoted(location),
    );
  }
  const list = parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  const text = `${list}${frontOnly ? ', front only' : backOnly ? ', back only' : ''}`;
  const back = readCoverage(text);
  return printable(text) && back.ok && back.value.locations.join('\n') === locations.join('\n')
    ? text
    : null;
}
export function readCoverage(text: string): RuleRead<Coverage> {
  const side = SIDE.exec(text);
  const facing = (side?.[1] ?? side?.[2])?.toLowerCase();
  const body = side ? text.slice(0, side.index) : text.replace(/[\s.]+$/, '');
  const locations: string[] = [];
  // Names between commas and "and"; a quoted name may contain either.
  for (const part of body.matchAll(/"((?:[^"\\]|\\.)*)"|\band\b|(?:(?!\band\b)[^,;&"])+|"/gi)) {
    const words = part[0].trim();
    if (!words || /^and$/i.test(words)) continue;
    const start = part.index + part[0].indexOf(words);
    const refuse = (
      message: string,
      fixes: { label: string; text: string }[] = [],
      brief?: string,
    ) => refused(text, message, fixes, start, start + words.length, brief);
    const known = PARTS.find(([name]) => sameName(name, words))?.[1];
    const custom = part[1] === undefined ? undefined : unquoted(part[1]);
    if (custom !== undefined && (!custom.trim() || custom.length > 40))
      return refuse('Name a body part in up to 40 characters.');
    if (custom === undefined && !known) {
      const meant = MEANT[words.toLowerCase()];
      const similar = meant
        ? [meant]
        : similarNames(
            words,
            PARTS.map(([name]) => name),
          );
      return refuse(
        `${words} is not a body part here.`,
        [
          ...similar.map((name) => ({ label: `Use ${name}`, text: name })),
          ...(words.includes('"') ? [] : [{ label: `Keep “${words}”`, text: quoted(words) }]),
        ],
        'Not a body part',
      );
    }
    for (const location of custom === undefined ? (known ?? []) : [custom]) {
      if (locations.includes(location)) return refuse(`${words} is covered twice.`);
      locations.push(location);
    }
  }
  return locations.length
    ? understood({ locations, frontOnly: facing === 'front', backOnly: facing === 'back' })
    : refused(text, 'Name the body parts it covers, such as “torso and both arms”.');
}

const coversLine = exactLine<Coverage>({
  id: 'covers',
  label: 'Covers',
  owns: [],
  examples: [
    { text: 'torso, groin and both arms', means: 'The body parts it protects.' },
    { text: 'torso, front only', means: 'A breastplate: no help against attacks from behind.' },
    { text: 'left leg and "tail"', means: 'Quotes name a body part of your own.' },
  ],
  marks: oneClause(({ locations, frontOnly, backOnly }) =>
    explain([
      [
        {
          is: 'what',
          items: locations.map((place) => ({
            text: (HIT_LOCATIONS as readonly string[]).includes(place)
              ? locationLabel(place)
              : place,
          })),
          caption: 'covered',
        },
        ...(frontOnly ? [when('front only', 'side')] : backOnly ? [when('back only', 'side')] : []),
      ],
    ]),
  ),
  rules: (entry) => {
    const { locations, frontOnly = false, backOnly = false } = armorOf(entry) ?? BLANK;
    return locations.length || frontOnly || backOnly ? [{ locations, frontOnly, backOnly }] : [];
  },
  forms: (coverage) => {
    const text = writeCoverage(coverage);
    return text === null ? [] : [text];
  },
  read: readCoverage,
  fields: ([coverage], entry) =>
    withArmor(entry, coverage !== undefined, {
      frontOnly: false,
      backOnly: false,
      ...coverage,
      locations: [...(coverage?.locations ?? [])],
    }),
});

// ------------------------------------------------------------- other facts

interface ArmorFacts {
  readonly used: boolean;
  readonly flexible: boolean;
  readonly concealable: boolean;
  readonly db: number | null;
}
const UNUSED = 'not used as armor';
const factsLine = exactLine<ArmorFacts>({
  id: 'armor',
  label: 'Armor',
  owns: [],
  examples: [
    {
      text: 'flexible, can be hidden under clothing',
      means: 'Mail or cloth: blows can bruise through it, and it can be worn under other armor.',
    },
    { text: 'Defense Bonus 1', means: 'Adds 1 to every active defense while worn.' },
  ],
  marks: byClause(
    ({ text }) => cutAt(text, /\s*[,;]\s*(?:and\s+)?|\s+and\s+/i),
    ({ used, flexible, concealable, db }) => {
      const rows: Part[][] = [
        ...(used ? [] : [[what('Armor', 'item'), when('never', 'used')]]),
        ...(flexible ? [[what('Armor', 'item'), when('other armor', 'under')]] : []),
        ...(concealable ? [[what('Armor', 'item'), when('clothing', 'under')]] : []),
        ...(db === null ? [] : [[DEFENSES, change(db)]]),
      ];
      return rows.length ? explain(rows) : null;
    },
  ),
  rules: (entry) => {
    const armor = armorOf(entry);
    // An item marked as armor with no armor recorded has nothing to print.
    if (!armor)
      return entry.isArmor === true
        ? [{ used: true, flexible: false, concealable: false, db: null }]
        : [];
    const facts = {
      used: entry.isArmor === true,
      flexible: armor.flexible,
      concealable: armor.concealable === true,
      db: armor.db ?? null,
    };
    return !facts.used || facts.flexible || facts.concealable || facts.db !== null ? [facts] : [];
  },
  forms: ({ used, flexible, concealable, db }) => {
    const parts = [
      ...(used ? [] : [UNUSED]),
      ...(flexible ? ['flexible'] : []),
      ...(concealable ? ['can be hidden under clothing'] : []),
      ...(db === null ? [] : [`Defense Bonus ${db}`]),
    ];
    return parts.length ? [parts.join(', ')] : [];
  },
  read: (text) => {
    const facts = { used: true, flexible: false, concealable: false, db: null as number | null };
    const seen = new Set<string>();
    for (const part of plainLine(text)
      .toLowerCase()
      .split(/\s*[,;]\s*(?:and\s+)?|\s+and\s+/)) {
      const bonus = /^(?:defense bonus|db)\s*\+?([0-5])$/.exec(part);
      const fact = bonus
        ? 'db'
        : part === 'flexible'
          ? 'flexible'
          : /^(?:concealable|can be (?:hidden|concealed|worn) under clothing)$/.test(part)
            ? 'concealable'
            : part === UNUSED
              ? 'used'
              : null;
      if (!fact)
        return refused(
          text,
          'Write “flexible”, “can be hidden under clothing” or “Defense Bonus 1”, separated by commas.',
        );
      if (seen.has(fact)) return refused(text, `“${part}” is written twice.`);
      seen.add(fact);
      if (bonus) facts.db = Number(bonus[1]);
      else Object.assign(facts, { [fact]: fact !== 'used' });
    }
    return understood(facts);
  },
  fields: ([facts], entry) => {
    const stored = armorOf(entry)?.concealable;
    const changed = withArmor(entry, facts !== undefined, {
      flexible: facts?.flexible ?? false,
      ...(facts?.concealable || stored !== undefined
        ? { concealable: facts?.concealable ?? false }
        : {}),
      db: facts?.db ?? null,
    });
    return changed.armor ? { ...changed, isArmor: facts?.used ?? true } : changed;
  },
});

const armorNotesLine = exactLine<string>({
  id: 'armorNotes',
  label: 'Armor notes',
  owns: [],
  block: true,
  examples: [
    {
      text: 'Stiff when frozen.',
      means: 'Shown to players beside the armor. It changes no rolls.',
    },
  ],
  marks: { plain: 'Shown beside the armor. It changes no rolls.' },
  rules: (entry) => {
    const notes = armorOf(entry)?.notes;
    return notes?.trim() ? [notes] : [];
  },
  forms: (notes) => (printable(notes.trim()) ? [notes.trim()] : []),
  shown: (notes) => notes.trim(),
  read: (text) => readProse(text, 2000),
  fields: ([notes], entry) => withArmor(entry, notes !== undefined, { notes: notes ?? null }),
});

export const armorLines: readonly EntryLine[] = [drLine, coversLine, factsLine, armorNotesLine];
