import {
  type ManeuverMechanics,
  type ManeuverProcedure,
  type ManeuverVariant,
  maneuverAttack,
  maneuverDefense,
  maneuverProcedure,
  maneuverVariant,
} from '../../schemas/maneuver.ts';
import type { RuleRead } from '../ruleText.ts';
import { type Marker, amount, explain, oneClause, shifted } from './clauses.ts';
import { publicationLines, refused, understood } from './common.ts';
import type { EntryContext, EntryFields, EntryLine, Plain } from './contract.ts';
import { exactLine, proseLine, sameName } from './exactLine.ts';

type Movement = NonNullable<ManeuverMechanics['movement']>;
type Attack = NonNullable<ManeuverMechanics['attack']>;
type Defense = NonNullable<ManeuverMechanics['defense']>;
type Defenses = Omit<Defense, 'retreat'>;
type Kind = NonNullable<Defense['bonus']>['kind'];

export const MANEUVER_MOVEMENT_NAMES = {
  none: 'No movement',
  step: 'Step',
  two_steps: 'Two Steps',
  half: 'Half Move',
  full: 'Full Move',
} as const satisfies Record<Movement['allowance'], string>;
const attackNames = {
  none: 'No attack',
  any: 'Attack',
  melee: 'Melee attack',
  ranged: 'Ranged attack',
  move_and_attack: 'Move and Attack',
  table: 'Resolve at the table',
} as const satisfies Record<Attack['mode'], string>;
const damageNames = {
  all_out_strong: 'All-Out Strong damage',
  committed_strong: 'Committed Strong damage',
  defensive: 'Defensive damage',
} as const satisfies Record<NonNullable<Attack['swingThrustBonus']>, string>;
const defenseNames = { dodge: 'Dodge', parry: 'Parry', block: 'Block' } as const satisfies Record<
  Kind,
  string
>;
const sourceNames = {
  not_attacking_source: 'No defense with the attacking source',
  parry_not_attacking_source: 'No Parry with the attacking source',
  committed_attack: 'Check the attacking source for Committed Attack',
  expanded_move_and_attack: 'Check the attacking source for Expanded Move and Attack',
  table: 'Resolve at the table',
} as const satisfies Record<NonNullable<Defense['source']>, string>;
const find = <K extends string>(choices: Record<K, string>, text: string): K | undefined =>
  (Object.keys(choices) as K[]).find((key) => sameName(choices[key], text));
const signed = (value: number) => (value < 0 ? `−${-value}` : `+${value}`);
const number = (text: string) => Number(text.replace(/[−–]/, '-'));
function parts(text: string) {
  let offset = 0;
  return text.split(';').map((raw) => {
    const start = offset + raw.length - raw.trimStart().length;
    offset += raw.length + 1;
    return { words: raw.trim(), start };
  });
}
const at = (
  text: string,
  part: { words: string; start: number },
  message: string,
  replacements: string[] = [],
) =>
  refused(
    text,
    message,
    replacements.map((replacement) => ({ label: replacement, text: replacement })),
    part.start,
    part.start + part.words.length,
  );

function movementText(rule: Movement) {
  return (
    MANEUVER_MOVEMENT_NAMES[rule.allowance] +
    (rule.forwardOnly === true
      ? '; Forward only'
      : rule.forwardOnly === false
        ? '; Any direction'
        : '')
  );
}
function readMovement(text: string): RuleRead<Movement> {
  const tokens = parts(text);
  const first = tokens[0];
  if (!first) return refused(text, 'Write a movement allowance, such as “Step”.');
  const allowance = find(MANEUVER_MOVEMENT_NAMES, first.words);
  if (!allowance)
    return at(text, first, 'Write No movement, Step, Two Steps, Half Move or Full Move.', [
      'Step',
      'Half Move',
    ]);
  const direction = tokens[1];
  if (tokens[2]) return at(text, tokens[2], 'Write only one direction restriction.');
  if (!direction) return understood({ allowance });
  if (sameName(direction.words, 'Forward only'))
    return understood({ allowance, forwardOnly: true });
  if (sameName(direction.words, 'Any direction'))
    return understood({ allowance, forwardOnly: false });
  return at(text, direction, 'Write Forward only or Any direction.', [
    'Forward only',
    'Any direction',
  ]);
}

function attackText(rule: Attack) {
  return [
    attackNames[rule.mode],
    rule.skillBonus === undefined ? '' : `${signed(rule.skillBonus)} to skill`,
    rule.swingThrustBonus ? damageNames[rule.swingThrustBonus] : '',
  ]
    .filter(Boolean)
    .join('; ');
}
function readAttack(text: string): RuleRead<Attack> {
  const [first, ...rest] = parts(text);
  if (!first) return refused(text, 'Write an attack allowance, such as “No attack”.');
  const mode = find(attackNames, first.words);
  if (!mode)
    return at(text, first, `Write ${Object.values(attackNames).join(', ')}.`, [
      'No attack',
      'Attack',
    ]);
  const rule: Attack = { mode };
  for (const part of rest) {
    const skill = /^([+−–-]\d+) to skill$/i.exec(part.words)?.[1];
    const damage = find(damageNames, part.words);
    if (skill !== undefined) {
      if (rule.skillBonus !== undefined) return at(text, part, 'Write only one skill adjustment.');
      rule.skillBonus = number(skill);
      if (!maneuverAttack.safeParse(rule).success)
        return at(text, part, 'Use a skill adjustment from −20 to +20.');
    } else if (damage) {
      if (rule.swingThrustBonus !== undefined) return at(text, part, 'Write only one damage rule.');
      rule.swingThrustBonus = damage;
    } else
      return at(
        text,
        part,
        `Write a skill adjustment like “+2 to skill” or one of: ${Object.values(damageNames).join(', ')}.`,
      );
  }
  return understood(rule);
}

function defenseText(rule: Defenses) {
  return [
    rule.unavailable === undefined
      ? ''
      : rule.unavailable.length
        ? `No ${rule.unavailable.map((kind) => defenseNames[kind]).join(', ')}`
        : 'No additional defense bans',
    rule.bonus ? `${signed(rule.bonus.amount)} to ${defenseNames[rule.bonus.kind]}` : '',
    rule.penalty === undefined ? '' : `${signed(rule.penalty)} to all defenses`,
    rule.source ? sourceNames[rule.source] : '',
  ]
    .filter(Boolean)
    .join('; ');
}
function readDefenses(text: string): RuleRead<Defenses> {
  const rule: Defenses = {};
  for (const part of parts(text)) {
    const [, bonus, defense] = /^([+−–-]\d+) to (Dodge|Parry|Block)$/i.exec(part.words) ?? [];
    const kind = defense === undefined ? undefined : find(defenseNames, defense);
    const penalty = /^([+−–-]\d+) to all defenses$/i.exec(part.words)?.[1];
    const source = find(sourceNames, part.words);
    const no = /^No (.+)$/i.exec(part.words)?.[1];
    if (source) {
      if (rule.source) return at(text, part, 'Write only one defense source restriction.');
      rule.source = source;
    } else if (kind !== undefined && bonus !== undefined) {
      if (rule.bonus) return at(text, part, 'Write only one adjustment to a named defense.');
      rule.bonus = { kind, amount: number(bonus) };
      if (!maneuverDefense.safeParse(rule).success)
        return at(text, part, 'Use a defense adjustment from −20 to +20.');
    } else if (penalty !== undefined) {
      if (rule.penalty !== undefined)
        return at(text, part, 'Write only one adjustment to all defenses.');
      rule.penalty = number(penalty);
      if (!maneuverDefense.safeParse(rule).success)
        return at(text, part, 'Use a defense penalty from −20 to 0.');
    } else if (sameName(part.words, 'No additional defense bans')) {
      if (rule.unavailable)
        return at(text, part, 'This contradicts the other defense bans on this line.');
      rule.unavailable = [];
    } else if (no !== undefined) {
      if (rule.unavailable?.length === 0)
        return at(text, part, 'This contradicts “No additional defense bans”.');
      const unavailable = rule.unavailable ?? [];
      for (const word of no.split(/\s*(?:,|\band\b)\s*/i)) {
        const kind = find(defenseNames, word);
        if (!kind)
          return at(text, part, 'Name only the defenses this removes: Dodge, Parry or Block.', [
            'No Parry',
          ]);
        if (unavailable.includes(kind))
          return at(text, part, `List ${defenseNames[kind]} only once.`);
        unavailable.push(kind);
      }
      rule.unavailable = unavailable;
    } else
      return at(
        text,
        part,
        'Name the restriction or adjustment, such as “No Parry” or “−2 to all defenses”.',
      );
  }
  return understood(rule);
}
const readRetreat = (text: string): RuleRead<false> =>
  sameName(text, 'No retreat')
    ? understood(false)
    : refused(text, 'Write “No retreat” to forbid retreat. Otherwise leave this line out.');

const ruleMark = <T>(caption: string, print: (value: T) => string) =>
  oneClause<T>((value) => explain([[amount(print(value), caption)]]));
function mechanicsField(body: EntryFields, update: Partial<ManeuverMechanics>) {
  const { movement, attack, defense } = {
    ...(body.mechanics as ManeuverMechanics | null),
    ...update,
  };
  return {
    mechanics:
      movement || attack || defense
        ? { ...(movement && { movement }), ...(attack && { attack }), ...(defense && { defense }) }
        : null,
  };
}
function defenseField(body: EntryFields, update: (defense: Defense) => Defense) {
  const { retreat, ...defenses } = update(
    (body.mechanics as ManeuverMechanics | undefined)?.defense ?? {},
  );
  const defense: Defense | undefined =
    retreat === false
      ? { ...defenses, retreat }
      : Object.keys(defenses).length
        ? defenses
        : undefined;
  return mechanicsField(body, { defense });
}
const one = <T>(value: T | undefined): T[] => (value === undefined ? [] : [value]);
const read = <T>(
  parser: (text: string) => RuleRead<T>,
  text: string,
  offset: number,
): RuleRead<T> => {
  const result = parser(text);
  return result.ok ? result : { ok: false, problem: shifted(result.problem, offset) };
};

const movement = exactLine<Movement>({
  id: 'movement',
  label: 'Movement',
  owns: ['mechanics'],
  examples: [
    { text: 'Step', means: 'Movement is limited to a step.' },
    { text: 'Half Move; Forward only', means: 'Only forward movement up to half Move is allowed.' },
  ],
  marks: ruleMark('Movement', movementText),
  rules: (entry) => one((entry.mechanics as ManeuverMechanics | undefined)?.movement),
  forms: (rule) => [movementText(rule)],
  read: readMovement,
  fields: ([value], body) => mechanicsField(body, { movement: value }),
});
const action = exactLine<Attack>({
  id: 'action',
  label: 'Action',
  owns: [],
  examples: [
    { text: 'No attack', means: 'An attack cannot be rolled.' },
    { text: 'Melee attack; +2 to skill', means: 'A melee attack gets +2 to skill.' },
  ],
  marks: ruleMark('Attack', attackText),
  rules: (entry) => one((entry.mechanics as ManeuverMechanics | undefined)?.attack),
  forms: (rule) => [attackText(rule)],
  read: readAttack,
  fields: ([value], body) => mechanicsField(body, { attack: value }),
});
const defenses = exactLine<Defenses>({
  id: 'defenses',
  label: 'Defenses',
  owns: [],
  examples: [
    { text: 'No Parry', means: 'Remove Parry from otherwise legal defenses.' },
    {
      text: 'No Parry, Block; +2 to Dodge',
      means: 'Parry and Block are unavailable; an otherwise legal Dodge gets +2.',
    },
  ],
  marks: ruleMark('Defenses', defenseText),
  rules: (entry) => {
    const defense = (entry.mechanics as ManeuverMechanics | undefined)?.defense;
    if (!defense) return [];
    const { retreat: _retreat, ...rest } = defense;
    return Object.keys(rest).length ? [rest] : [];
  },
  forms: (rule) => [defenseText(rule)],
  read: readDefenses,
  fields: ([value], body) => defenseField(body, ({ retreat }) => ({ ...value, retreat })),
});
const retreat = exactLine<false>({
  id: 'retreat',
  label: 'Retreat',
  owns: [],
  examples: [{ text: 'No retreat', means: 'Retreat is unavailable with this maneuver.' }],
  marks: ruleMark('Retreat', () => 'Unavailable'),
  rules: (entry) => one((entry.mechanics as ManeuverMechanics | undefined)?.defense?.retreat),
  forms: () => ['No retreat'],
  read: readRetreat,
  fields: ([value], body) => defenseField(body, (defense) => ({ ...defense, retreat: value })),
});

const human = (word: string) => word.replaceAll('_', ' ');
const phase = maneuverProcedure.shape.phase.options;
const operation = maneuverProcedure.shape.operation.options;
const relations = maneuverProcedure.shape.relation.unwrap().options;
const targets = maneuverProcedure.shape.target.unwrap().options;
const inputs = maneuverProcedure.shape.inputs.unwrap().element.options;
const option = <T extends string>(list: readonly T[], text: string) =>
  list.find((value) => sameName(human(value), text));
function procedureText(rule: ManeuverProcedure): string | null {
  if (/[\r\n]/.test(rule.guidance)) return null;
  return `${[
    `${human(rule.phase)}: ${human(rule.operation)}`,
    rule.relation ? `Order ${human(rule.relation)}` : '',
    rule.target ? `Target ${human(rule.target)}` : '',
    rule.inputs?.length ? `Inputs ${rule.inputs.map(human).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ')} — ${rule.guidance}`;
}
function readProcedure(text: string): RuleRead<ManeuverProcedure> {
  const split = text.indexOf(' — ');
  if (split < 0)
    return refused(
      text,
      'Write the timing and action, then a dash and instructions, such as “Action: resolve — Check the lantern.”',
    );
  const [head, ...rest] = parts(text.slice(0, split));
  const heading = `Start with ${phase.join(', ')} and a colon.`;
  if (!head) return refused(text, heading);
  const [timing, verb, extra] = head.words.split(':');
  const when = timing && option(phase, timing);
  if (!when || verb === undefined) return at(text, head, heading);
  const action = option(operation, verb);
  if (!action || extra !== undefined)
    return at(text, head, `After the timing, write ${operation.join(', ')}.`);
  const guidance = text.slice(split + 3).trim();
  if (!guidance || guidance.length > 1000)
    return at(
      text,
      { words: guidance, start: split + 3 },
      'Write instructions in 1–1,000 characters.',
    );
  const rule: ManeuverProcedure = { phase: when, operation: action, guidance };
  for (const part of rest) {
    const [label, ...words] = part.words.split(/\s+/);
    const value = words.join(' ');
    switch (label?.toLowerCase()) {
      case 'order': {
        if (rule.relation) return at(text, part, 'Write only one order.');
        const picked = option(relations, value);
        if (!picked)
          return at(text, part, `Write Order followed by ${relations.map(human).join(', ')}.`);
        rule.relation = picked;
        break;
      }
      case 'target': {
        if (rule.target) return at(text, part, 'Write only one target.');
        const picked = option(targets, value);
        if (!picked) return at(text, part, `Write Target followed by ${targets.join(', ')}.`);
        rule.target = picked;
        break;
      }
      case 'inputs': {
        if (rule.inputs) return at(text, part, 'Write only one list of inputs.');
        const picked = value.split(',').map((word) => option(inputs, word));
        if (!picked.every((item) => item !== undefined) || picked.length > 12)
          return at(text, part, `List up to 12 inputs from: ${inputs.join(', ')}.`);
        rule.inputs = picked;
        break;
      }
      default:
        return at(text, part, 'Write Order, Target or Inputs before the instructions.');
    }
  }
  return understood(rule);
}
const procedureExample = {
  text: 'action: resolve; Target chosen; Inputs target, range — Compare the two positions.',
  means: 'Ask the table to compare the positions for the chosen target.',
};
const procedure = exactLine<ManeuverProcedure>({
  id: 'procedure',
  label: 'Procedure',
  owns: ['procedures'],
  repeats: true,
  examples: [procedureExample],
  marks: { plain: 'Instructions are shown to players; the app does not execute them.' },
  rules: (entry) => (entry.procedures as ManeuverProcedure[] | null) ?? [],
  forms: (rule) => one(procedureText(rule) ?? undefined),
  read: readProcedure,
  fields: (rules) => ({ procedures: rules.length ? rules : null }),
});

export const maneuverVariantKeyFromName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
const detail = /^(Movement|Action|Defenses|Retreat|Procedure):\s*/i;
function variantText(rule: ManeuverVariant): string | null {
  const { movement, attack, defense } = rule.mechanics ?? {};
  const rows = [
    rule.key === maneuverVariantKeyFromName(rule.name) ? rule.name : `${rule.name} [${rule.key}]`,
  ];
  if (movement) rows.push(`Movement: ${movementText(movement)}`);
  if (attack) rows.push(`Action: ${attackText(attack)}`);
  if (defense) {
    const text = defenseText(defense);
    if (text) rows.push(`Defenses: ${text}`);
    if (defense.retreat === false) rows.push('Retreat: No retreat');
  }
  for (const ruleStep of rule.procedures ?? []) {
    const step = procedureText(ruleStep);
    if (step === null) return null;
    rows.push(`Procedure: ${step}`);
  }
  return rows.join('\n');
}
function readVariant(
  text: string,
  _context: EntryContext,
  stored?: ManeuverVariant,
): RuleRead<ManeuverVariant> {
  const [first = '', ...rows] = text.split('\n');
  const named = /^(.*?)\s+\[([a-z][a-z0-9_]*)\]$/.exec(first);
  const name = (named?.[1] ?? first).trim();
  const key = named?.[2] ?? stored?.key ?? maneuverVariantKeyFromName(name);
  if (!maneuverVariant.safeParse({ key, name }).success)
    return at(
      text,
      { words: first, start: 0 },
      'Give the variant a name of 1–80 characters and, if needed, a key such as [lantern_guard].',
    );
  const mechanics: ManeuverMechanics = {};
  const procedures: ManeuverProcedure[] = [];
  const seen = new Set<string>();
  let offset = first.length + 1;
  for (const row of rows) {
    const match = detail.exec(row);
    const label = match?.[1]?.toLowerCase();
    const part = { words: row, start: offset };
    const start = offset + (match?.[0].length ?? 0);
    const words = text.slice(start, offset + row.length);
    offset += row.length + 1;
    if (!label)
      return at(
        text,
        part,
        'Start this row with Movement, Action, Defenses, Retreat or Procedure, then a colon.',
      );
    if (label !== 'procedure' && seen.has(label))
      return at(text, part, `Write only one ${label} row in this variant.`);
    seen.add(label);
    if (label === 'movement') {
      const value = read(readMovement, words, start);
      if (!value.ok) return value;
      mechanics.movement = value.value;
    } else if (label === 'action') {
      const value = read(readAttack, words, start);
      if (!value.ok) return value;
      mechanics.attack = value.value;
    } else if (label === 'defenses') {
      const value = read(readDefenses, words, start);
      if (!value.ok) return value;
      mechanics.defense = { ...mechanics.defense, ...value.value };
    } else if (label === 'retreat') {
      const value = read(readRetreat, words, start);
      if (!value.ok) return value;
      mechanics.defense = { ...mechanics.defense, retreat: value.value };
    } else {
      const value = read(readProcedure, words, start);
      if (!value.ok) return value;
      if (procedures.length >= 16)
        return at(text, part, 'Use up to 16 procedure rows in each variant.');
      procedures.push(value.value);
    }
  }
  return understood({
    key,
    name,
    ...(Object.keys(mechanics).length ? { mechanics } : {}),
    ...(procedures.length ? { procedures } : {}),
  });
}
const variantMarks: Marker<ManeuverVariant> = ({ text, whole }) => {
  if (!whole.ok) return [];
  const rule = whole.value.mechanics;
  return Array.from(text.matchAll(/^(Movement|Action|Defenses|Retreat):[^\S\n]*(.*)$/gim)).flatMap(
    (match) => {
      const [full, label, words] = match;
      if (label === undefined || words === undefined) return [];
      const key = label.toLowerCase();
      const value =
        key === 'movement'
          ? rule?.movement && movementText(rule.movement)
          : key === 'action'
            ? rule?.attack && attackText(rule.attack)
            : key === 'defenses'
              ? rule?.defense && defenseText(rule.defense)
              : rule?.defense?.retreat === false && 'Unavailable';
      return value
        ? [
            {
              start: match.index + full.length - words.length,
              end: match.index + full.length,
              breakdown: explain([[amount(value, label)]]),
            },
          ]
        : [];
    },
  );
};
const variant = exactLine<ManeuverVariant>({
  id: 'variant',
  label: 'Variant',
  owns: ['variants'],
  repeats: true,
  block: true,
  examples: [
    {
      text: 'Guarded step\nMovement: Step\nDefenses: No Parry',
      means: 'A choice that limits movement to one step and removes Parry.',
    },
  ],
  marks: variantMarks,
  rules: (entry) => (entry.variants as ManeuverVariant[] | null) ?? [],
  forms: (rule) => one(variantText(rule) ?? undefined),
  read: readVariant,
  fields: (rules) => ({ variants: rules.length ? rules : null }),
  check: (rule, entry, text) =>
    (entry.variants as ManeuverVariant[] | undefined)?.filter(({ key }) => key === rule.key)
      .length === 1
      ? null
      : {
          message: 'Use a distinct name or key for each variant.',
          end: text.split('\n')[0]?.length ?? 0,
        },
});

const advisory: Plain = {
  plain: 'Eligibility is guidance for the table; the app does not infer a restriction from prose.',
};
export const maneuverLines: readonly EntryLine[] = [
  movement,
  action,
  defenses,
  retreat,
  proseLine({
    id: 'eligibility',
    label: 'Eligibility',
    field: 'eligibility',
    max: 1000,
    marks: advisory,
    examples: [
      {
        text: 'Carry a lit lantern.',
        means: 'The table checks the lantern before allowing this choice.',
      },
    ],
  }),
  procedure,
  variant,
  ...publicationLines,
];
