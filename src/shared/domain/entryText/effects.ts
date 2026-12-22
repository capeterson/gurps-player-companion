/**
 * Bonuses as a book words them: "+1 to Dodge, Parry and Block", "+2 DR on the
 * skull", "+1 to hit on attacks using the Broadsword skill when mounted".
 */
import { HIT_LOCATIONS, locationLabel } from '../../constants/hitLocations.ts';
import {
  type EffectTarget,
  type LibraryTraitEffect,
  type TraitEffect,
  type WeaponEffectTarget,
  type WeaponSelector,
  libraryTraitEffect,
} from '../../schemas/effects.ts';
import {
  LOOSE_SPECIALTY,
  type RuleFix,
  type RuleLink,
  type RuleNote,
  type RuleRead,
  sameRule,
  similarNames,
} from '../ruleText.ts';
import { type EntryContext, type EntryLine, entryLine } from './contract.ts';

// ------------------------------------------------------------ reading a line

class Problem extends Error {
  constructor(readonly note: RuleNote) {
    super(note.message);
  }
}
/** Typographic marks as typed ones, position for position. */
const typed = (text: string) =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑–−]/g, '-')
    .toLowerCase();
export const listed = (parts: readonly string[]) =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
export const quote = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;
export const signed = (value: number) => (value < 0 ? `−${-value}` : `+${value}`);

const QUOTED = /"((?:[^"\\]|\\.)*)"|“([^”]*)”/y;
/** What may follow a word of the grammar or a name from the library. */
const AFTER_WORD =
  /\s*(?:$|[,;()]|\/\s*(?:level\b|TL(?!\p{L}))|&)|\s+(?:and|or|per|when|while|if|only|against|vs|versus|on|using|with|skills?|gives|to|at|in|for|from|under|during|after|before|near|everywhere|[+\-−–]\s*\d)(?![\p{L}\p{N}])/iuy;
/** Where a name the library lacks ends, for pointing at it. */
const AFTER_UNKNOWN =
  /\s*(?:$|[,;()]|\/\s*(?:level\b|TL(?!\p{L})))|\s+(?:and|or|per|when|while|if|against|vs|versus|using|skills?|[+\-−–]\s*\d)(?![\p{L}\p{N}])/iuy;
/** A comma or "and" that starts another bonus instead of continuing a list. */
export const NEXT_BONUS = /\s*(?:[,&]\s*(?:and\s+)?|and\s+)(?=[+\-−–]\s*\d|DR\s*\+?\d)/iy;

export interface NameRead {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly quoted: boolean;
}

/** Steps through one line. Patterns are sticky, and spaces before them are skipped. */
export class LineReader {
  pos = 0;
  readonly links: RuleLink[] = [];
  private readonly body: string;
  constructor(readonly text: string) {
    this.body = text.replace(/[\s.]+$/, '');
  }
  get end() {
    return this.body.length;
  }
  get done() {
    this.space();
    return this.pos >= this.end;
  }
  get rest() {
    return this.body.slice(this.pos);
  }
  space() {
    while (this.pos < this.end && /\s/.test(this.body[this.pos] ?? '')) this.pos++;
  }
  private match(pattern: RegExp, at: number) {
    pattern.lastIndex = at;
    return pattern.exec(this.body);
  }
  peek(pattern: RegExp) {
    this.space();
    return this.match(pattern, this.pos);
  }
  take(pattern: RegExp) {
    const found = this.peek(pattern);
    if (found) this.pos = pattern.lastIndex;
    return found;
  }
  fail(message: string, start = this.pos, end = this.end, fixes: readonly RuleFix[] = []): never {
    throw new Problem({ start: Math.min(start, end), end, message, fixes });
  }
  /** Text in double quotes, exactly as written. */
  quoted(): string | undefined {
    const start = this.pos;
    const found = this.take(QUOTED);
    if (!found) return undefined;
    const value = found[2] ?? (found[1] ?? '').replace(/\\(.)/g, '$1');
    if (!value.trim()) this.fail('Write something between the quotes.', start, this.pos);
    return value;
  }
  /** Takes a word of the grammar only where it stands alone. */
  word(pattern: RegExp) {
    const found = this.peek(pattern);
    if (!found || !this.match(AFTER_WORD, pattern.lastIndex)) return null;
    this.pos += found[0].length;
    return found;
  }
  /** The longest of these names that stands here, preferring the exact spelling. */
  known(names: readonly string[]): string | undefined {
    this.space();
    const rest = typed(this.rest);
    let best: string | undefined;
    for (const name of names) {
      if (!name || (best && name.length < best.length) || !rest.startsWith(typed(name))) continue;
      if (best?.length === name.length && !this.rest.startsWith(name)) continue;
      if (this.match(AFTER_WORD, this.pos + name.length)) best = name;
    }
    return best;
  }
  /** A quoted name, one of `names`, or a problem that points at the unknown one. */
  name(names: readonly string[], what: string): NameRead {
    this.space();
    const start = this.pos;
    const kept = this.quoted();
    if (kept !== undefined) return { name: kept, start, end: this.pos, quoted: true };
    const known = this.known(names);
    if (known !== undefined) {
      this.pos += known.length;
      return { name: known, start, end: this.pos, quoted: false };
    }
    let end = start;
    while (end < this.end && !this.match(AFTER_UNKNOWN, end)) end++;
    const words = this.body.slice(start, end);
    if (!words) this.fail(`Write ${what} here.`, start, Math.max(start, this.end));
    const skill = what === 'a skill';
    return this.fail(
      `${words} is not ${what} in this library${
        skill ? ', or anything else a bonus can change. Put other benefits in the description' : ''
      }.`,
      start,
      end,
      [
        ...similarNames(words, names).map((name) => ({ label: `Use ${name}`, text: name })),
        ...(/["“”]/.test(words)
          ? []
          : [
              {
                label: skill ? `It is a skill: “${words}”` : `Keep “${words}”`,
                text: quote(words),
              },
            ]),
      ],
    );
  }
  /** "+2" or "−1", as a whole number the rules accept. */
  amount(): number {
    this.space();
    const start = this.pos;
    const found = this.take(/([+\-−–])\s*(\d+)/y);
    if (!found) {
      const bare = this.peek(/\d+/y);
      return this.fail(
        'Start with a bonus or penalty, such as “+1 to Dodge” or “−2 to DX”.',
        start,
        bare ? start + bare[0].length : this.end,
        bare ? [{ label: `Use +${bare[0]}`, text: `+${bare[0]}` }] : [],
      );
    }
    const unit = this.match(/[.,]?\d|\s*[%×]|[dx]\b/iy, this.pos);
    if (unit) this.fail('A bonus is a whole number, such as +1.', start, this.pos + unit[0].length);
    const value = Number(found[2]);
    if (value > 100) this.fail('A bonus runs from −100 to +100.', start, this.pos);
    return value === 0 || found[1] === '+' ? value : -value;
  }
  /** Moves past "," or "and" inside a list; refuses "or". */
  another(): boolean {
    if (this.peek(NEXT_BONUS)) return false;
    const start = this.pos;
    if (this.take(/or\b/iy))
      this.fail('A bonus applies to everything listed. Use “and”.', start, this.pos, [
        { label: 'Use “and”', text: 'and' },
      ]);
    if (!this.take(/,\s*(?:and\b|&)?|and\b|&/iy)) return false;
    if (this.done) this.fail('Add another, or remove the separator.', start);
    return true;
  }
}
export function readLine<T>(text: string, body: (reader: LineReader) => T): RuleRead<T> {
  const reader = new LineReader(text);
  try {
    const value = body(reader);
    return { ok: true, value, links: reader.links };
  } catch (cause) {
    if (cause instanceof Problem) return { ok: false, problem: cause.note };
    throw cause;
  }
}

// ----------------------------------------------------------- generated keys

const hash = (text: string) => {
  let value = 0x811c9dc5;
  for (const char of text) value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return value.toString(36).padStart(6, '0').slice(-6);
};
/**
 * The stored key behind a printed name: "Beacon Ward" is beacon_ward. Words a
 * plain key cannot tell apart, such as "HP < 5" and "HP > 5", stay different.
 */
export function ruleKey(name: string, max: number): string {
  const text = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‐‑–−]/g, '-')
    .toLowerCase()
    .trim();
  const key = text
    .replace(/['‘’]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const exact = !/[^a-z0-9\s.,'‘’()/:;!?"“”_-]|(?:^|\s)-\s*\d/.test(text);
  if (key && exact && key.length <= max) return key;
  return `${key.slice(0, max - 7).replace(/_+$/, '') || 'x'}_${hash(text)}`;
}
/** A generated key as words, or the key itself in quotes when words would lose something. */
export const keyWords = (key: string, max: number) => {
  const words = key.replaceAll('_', ' ');
  return ruleKey(words, max) === key ? words : quote(key);
};

// ---------------------------------------------------------------- situations

export interface Conditional {
  readonly conditionGroup?: string | undefined;
  readonly conditionLabel?: string | undefined;
}
const groupOf = (label: string) => {
  const key = ruleKey(label, 40);
  return /^[a-z]/.test(key) ? key : ruleKey(`when ${label}`, 40);
};
/** What a stored situation is called; an older one without a label shows its group. */
const situation = ({ conditionGroup, conditionLabel }: Conditional) =>
  conditionLabel ?? conditionGroup?.replace(/_+/g, ' ').trim();

export function writeCondition(rule: Conditional, quoted: boolean): string {
  const label = situation(rule);
  if (label === undefined) return '';
  const plain =
    !quoted &&
    label === label.trim().replace(/\s+/g, ' ') &&
    !/[",;“”\\]|\.$|(?:\bper\s+|\/\s*)level\b|(?:and|&)\s+(?:[+\-−–]\s*\d|DR\s*\+?\d)/i.test(label);
  return ` when ${plain ? label : quote(label)}`;
}
/** "when mounted", or "against fear" on its own. The situation runs to the end of its bonus. */
export function readCondition(reader: LineReader): Conditional {
  const opened = reader.take(/,?\s*(?:only\s+)?(?:when|while|if)(?![\p{L}\p{N}])/iuy);
  if (!opened && !reader.peek(/(?:against|vs|versus)(?![\p{L}\p{N}])/iuy)) return {};
  reader.space();
  const start = reader.pos;
  let label = reader.quoted();
  if (label === undefined) {
    let end = start;
    while (end < reader.end && reader.text[end] !== ';') {
      NEXT_BONUS.lastIndex = end;
      if (NEXT_BONUS.test(reader.text) && !/[\p{L}\p{N}]/u.test(reader.text[end] ?? '')) break;
      end++;
    }
    label = reader.text.slice(start, end).trim().replace(/\s+/g, ' ');
    if (!label) reader.fail('Say when it applies, such as “when mounted”.', start, end);
    const level = /(?:\s+per\s+|\s*\/\s*)level\b/i.exec(reader.text.slice(start, end));
    if (level)
      reader.fail(
        'Write “per level” before “when”.',
        start + level.index,
        start + level.index + level[0].length,
      );
    if (/[,"“”\\]/.test(label))
      reader.fail(
        'Is this all one situation? Put it in quotes, or start a new bonus after “;”.',
        start,
        end,
        [{ label: 'Keep it as one situation', text: quote(label) }],
      );
    reader.pos = end;
  }
  if (label.length > 120)
    reader.fail('Describe the situation in at most 120 characters.', start, reader.pos);
  return { conditionGroup: groupOf(label), conditionLabel: label };
}
/** Keeps the stored group of a situation, and never lets two situations share one. */
export function keepCondition<T extends Conditional>(rule: T, stored: readonly Conditional[]): T {
  const label = rule.conditionLabel;
  if (label === undefined) return rule;
  const has = stored.filter((item) => item.conditionGroup !== undefined);
  if (
    has.some((item) => item.conditionGroup === rule.conditionGroup && item.conditionLabel === label)
  )
    return rule;
  const same =
    has.find((item) => situation(item) === label) ??
    has.find((item) => groupOf(situation(item) ?? '') === groupOf(label));
  if (same) {
    const { conditionLabel: _label, ...rest } = rule;
    return {
      ...rest,
      conditionGroup: same.conditionGroup,
      ...(same.conditionLabel === undefined && situation(same) === label
        ? {}
        : { conditionLabel: label }),
    } as T;
  }
  let group = rule.conditionGroup ?? groupOf(label);
  for (let n = 2; has.some((item) => item.conditionGroup === group); n++)
    group = `${groupOf(label).slice(0, 36)}_${n}`;
  return { ...rule, conditionGroup: group };
}

// ------------------------------------------------------------------- skills

/** The library names a bonus can mention. */
type Names = Pick<EntryContext['names'], 'skills' | 'items'>;

interface SkillRef {
  readonly skillName: string;
  readonly skillSpecialty?: string | undefined;
}
/** A name a line can carry as it is. Any other is quoted, so a line never needs its library. */
export const bareName = (name: string, names: readonly string[], quoted: boolean) =>
  quoted || !names.includes(name) || /["“”\\;]/.test(name) || name !== name.trim()
    ? quote(name)
    : name;
function skillText(
  { skillName, skillSpecialty }: SkillRef,
  names: Names,
  quoted: boolean,
  every: string,
) {
  const name = skillName === '*' ? every : bareName(skillName, names.skills, quoted);
  if (skillSpecialty === undefined) return name;
  if (skillSpecialty === '*') return `${name} (any)`;
  const plain =
    !quoted &&
    skillSpecialty === skillSpecialty.trim() &&
    !/[()",;“”\\]|\b(?:and|or)\b/i.test(skillSpecialty) &&
    !LOOSE_SPECIALTY.test(skillSpecialty);
  return `${name} (${plain ? skillSpecialty : quote(skillSpecialty)})`;
}
export function readSkill(reader: LineReader, names: readonly string[]): SkillRef {
  if (reader.word(/(?:all|any|every)\s+skills?/iy))
    return { skillName: '*', ...readSpecialty(reader) };
  const read = reader.name(names, 'a skill');
  const at = reader.pos;
  if (!read.quoted && reader.take(/\/TL[\d^]+/iy))
    reader.fail('A bonus covers the skill at every tech level.', at, reader.pos, [
      { label: 'Use any tech level', text: '' },
    ]);
  if (!read.quoted) reader.take(/\/TL\b/iy);
  if (names.includes(read.name))
    reader.links.push({ kind: 'skill', name: read.name, start: read.start, end: read.end });
  return { skillName: read.name, ...readSpecialty(reader) };
}
function readSpecialty(reader: LineReader): { skillSpecialty?: string } {
  const start = reader.pos;
  if (!reader.take(/\(/y)) return {};
  const quoted = reader.quoted();
  const value = quoted ?? (reader.take(/[^()",;“”]+/y)?.[0] ?? '').trim();
  if (!value || !reader.take(/\)/y))
    reader.fail('Finish the specialty, for example (Pistol).', start);
  if (quoted === undefined && /\b(?:and|or)\b/i.test(value))
    reader.fail(
      'Write one specialty at a time, such as Guns (Pistol) and Guns (Rifle).',
      start,
      reader.pos,
      [{ label: `“${value}” is one specialty`, text: ` (${quote(value)})` }],
    );
  if (quoted !== undefined) return { skillSpecialty: value };
  if (/^any$/i.test(value)) return { skillSpecialty: '*' };
  if (LOOSE_SPECIALTY.test(value))
    reader.fail('Write (any) or the name of one specialty.', start, reader.pos, [
      { label: 'Any specialty', text: ' (any)' },
      { label: `“${value}” is one specialty`, text: ` (${quote(value)})` },
    ]);
  return { skillSpecialty: value };
}

// ------------------------------------------------------- what a bonus is for

const OWN_TARGETS: readonly (readonly [EffectTarget, string, RegExp])[] = [
  ['st', 'ST', /ST|strength/iy],
  ['dx', 'DX', /DX|dexterity/iy],
  ['iq', 'IQ', /IQ|intelligence/iy],
  ['ht', 'HT', /HT|health/iy],
  ['hp', 'HP', /HP|hit\s+points/iy],
  ['fp', 'FP', /FP|fatigue\s+points/iy],
  ['will', 'Will', /will/iy],
  ['per', 'Perception', /perception|per/iy],
  ['basic_speed', 'Basic Speed', /basic\s+speed/iy],
  ['basic_move', 'Basic Move', /basic\s+move/iy],
  ['dodge', 'Dodge', /dodge/iy],
  ['parry', 'Parry', /parry/iy],
  ['block', 'Block', /block/iy],
  ['fright_check', 'Fright Checks', /fright\s+checks?/iy],
  ['damage_thrust', 'thrust damage', /thrust(?:ing)?(?:\s+damage)?/iy],
  ['damage_swing', 'swing damage', /swing(?:ing)?(?:\s+damage)?/iy],
  ['dr', 'DR', /DR|damage\s+resistance/iy],
];
export const WEAPON_WORDS: readonly (readonly [WeaponEffectTarget, string, RegExp])[] = [
  ['weapon_attack', 'to hit', /hit|attack\s+rolls?/iy],
  ['weapon_damage', 'damage', /damage/iy],
  ['weapon_accuracy', 'to Accuracy', /acc(?:uracy)?/iy],
  ['weapon_parry', 'to Parry', /parry/iy],
  ['weapon_block', 'to Block', /block/iy],
];
/** "to hit, damage and Accuracy": only the first of a list needs its "to". */
export const weaponWords = (targets: readonly string[]) =>
  listed(
    targets.map((target, index) => {
      const words = WEAPON_WORDS.find(([value]) => value === target)?.[1] ?? '';
      return index ? words.replace(/^to /, '') : words;
    }),
  );
const LOOSE_WORDS = [
  ['speed', 'Basic Speed'],
  ['move', 'Basic Move'],
] as const;

type Part =
  | { readonly kind: 'own'; readonly target: EffectTarget }
  | { readonly kind: 'weapon'; readonly target: WeaponEffectTarget }
  | ({ readonly kind: 'skill' } & SkillRef);

function readParts(reader: LineReader, skills: readonly string[]): Part[] {
  const start = reader.pos;
  if (reader.word(/(?:all\s+)?active\s+defen[sc]es/iy))
    return (['dodge', 'parry', 'block'] as const).map((target) => ({ kind: 'own', target }));
  const longer = reader.known(skills)?.length ?? 0;
  for (const [target, , pattern] of OWN_TARGETS) {
    const found = reader.word(pattern);
    if (found && found[0].length >= longer) return [{ kind: 'own', target }];
    reader.pos = start;
  }
  reader.space();
  const at = reader.pos;
  for (const [target, , pattern] of WEAPON_WORDS) {
    const found = reader.word(pattern);
    if (found && found[0].length >= longer) return [{ kind: 'weapon', target }];
    reader.pos = at;
  }
  if (!longer)
    for (const [word, name] of LOOSE_WORDS)
      if (reader.word(new RegExp(word, 'iy')))
        reader.fail(`Write ${name}.`, at, reader.pos, [{ label: `Use ${name}`, text: name }]);
  if (!longer) reader.take(/the\s+/iy);
  const skill = readSkill(reader, skills);
  reader.take(/skill\b/iy);
  return [{ kind: 'skill', ...skill }];
}

const PAIRS: Readonly<Record<string, string>> = {
  arms: 'arm',
  hands: 'hand',
  legs: 'leg',
  feet: 'foot',
};
const LOCATION_WORDS = new Map<string, readonly string[]>([
  ...HIT_LOCATIONS.flatMap((location) =>
    [locationLabel(location).toLowerCase(), location, location.replace('_', ' ')].map(
      (words) => [words, [location]] as const,
    ),
  ),
  ...Object.entries(PAIRS).map(
    ([words, part]) => [words, [`${part}_left`, `${part}_right`]] as const,
  ),
]);
const LOCATION_NAMES = [...LOCATION_WORDS.keys()];
function readLocations(reader: LineReader): string[] {
  const locations: string[] = [];
  do {
    reader.take(/the\s+/iy);
    const start = reader.pos;
    const kept = reader.quoted();
    const known = kept === undefined ? reader.known(LOCATION_NAMES) : undefined;
    if (kept !== undefined) locations.push(kept);
    else if (known !== undefined) {
      reader.pos += known.length;
      locations.push(...(LOCATION_WORDS.get(known) ?? []));
    } else {
      const words =
        reader.peek(/[^,;"“”]+?(?=\s*(?:$|[,;"“”])|\s+(?:and|or|per|when|against)\b)/iy)?.[0] ?? '';
      reader.fail(
        'Write a hit location such as “skull”, “torso” or “left arm”.',
        start,
        start + words.length,
        words
          ? [
              ...similarNames(words, LOCATION_NAMES).map((name) => ({
                label: `Use ${name}`,
                text: name,
              })),
              { label: `Keep “${words}”`, text: quote(words) },
            ]
          : [],
      );
    }
  } while (reader.another());
  return locations;
}

const SCOPE_HELP =
  'such as “on attacks using the Broadsword skill” or “on attacks with the item Broadsword”';
interface Scope {
  readonly selector: WeaponSelector;
  /** The wording names attacks, so it cannot be about a Parry or Block. */
  readonly attacks: boolean;
}
function readScope(reader: LineReader, names: Names): Scope | null {
  if (!reader.peek(/(?:on|using|with|of)\s/iy)) return null;
  const start = reader.pos;
  let modeName: string | undefined;
  let attacks = false;
  if (reader.take(/on\s+(?:(?:all|any)\s+)?attacks\b/iy)) attacks = true;
  else if (
    reader.take(/on\s+/iy) &&
    !reader.peek(/the\s+item\b|any\s+(?:weapon|shield)\s+named\b/iy)
  ) {
    reader.take(/the\s+/iy);
    modeName = reader.quoted();
    if (modeName === undefined)
      modeName = reader.take(/[^",;()“”]+?(?=\s+attacks?\b)/iy)?.[0].trim();
    if (!modeName || !reader.take(/attacks?\b/iy))
      reader.fail(`Say which attacks, ${SCOPE_HELP}.`, start);
    attacks = true;
  }
  const from = reader.pos;
  const preposition = reader.take(/(?:using|with|of)\s+/iy);
  const mode = modeName === undefined ? {} : { modeName };
  if (reader.take(/the\s+item\s+/iy))
    return {
      attacks,
      selector: {
        kind: 'library_item',
        libraryItemName: reader.name(names.items, 'an item').name,
        ...mode,
      },
    };
  if (reader.take(/any\s+(?:weapon|shield)\s+named\s+/iy))
    return {
      attacks,
      selector: {
        kind: 'weapon_name',
        weaponName: reader.name(names.items, 'a weapon').name,
        ...mode,
      },
    };
  if (!preposition && !(attacks === false && reader.pos > start))
    reader.fail(`Say which weapons, ${SCOPE_HELP}.`, start);
  const every = reader.peek(/any\s+skill\b/iy);
  if (!every && !reader.known(names.skills)) reader.take(/the\s+/iy);
  const at = reader.pos;
  const known = reader.known([...names.skills, ...names.items]);
  // Without its noun, "Broadsword" could be the skill or the item.
  const itemOnly = known && !names.skills.includes(known);
  const skill = itemOnly ? null : readSkill(reader, names.skills);
  if (!every && !(skill && reader.take(/skill\b/iy))) {
    const name = reader.text.slice(at, itemOnly ? at + known.length : reader.pos).trim();
    reader.fail(
      `Is ${name} the skill or the item?`,
      from,
      itemOnly ? at + known.length : reader.pos,
      [
        ...(itemOnly ? [] : [{ label: 'The skill', text: ` using the ${name} skill` }]),
        ...(names.items.includes(name)
          ? [{ label: 'The item', text: ` with the item ${name}` }]
          : []),
      ],
    );
  }
  return { attacks, selector: { kind: 'weapon_skill', ...(skill as SkillRef), ...mode } };
}

// ------------------------------------------------------------- whole bonuses

interface Bonus {
  readonly effects: readonly LibraryTraitEffect[];
  readonly start: number;
  readonly end: number;
  /** Where a closing "per level" or "when …" starts; `end` when there is none. */
  readonly tail: number;
  readonly perLevel: boolean;
  readonly conditional: boolean;
}
const PER_LEVEL = /(?:\/|per\b|for\s+(?:each|every)\b)\s*level\b/iy;

function readBonus(reader: LineReader, names: Names): Bonus {
  reader.space();
  const start = reader.pos;
  let perLevel = false;
  const level = () => {
    const at = reader.pos;
    if (!reader.take(PER_LEVEL)) return;
    if (perLevel) reader.fail('“Per level” is already written.', at, reader.pos);
    perLevel = true;
  };
  // Books also print "DR 2".
  const printed = reader.take(
    /(?:DR|damage\s+resistance)\s*\+?\s*(\d{1,3})(?![\d.,%×]*\d|[dx%])/iy,
  );
  let value = Number(printed?.[1]);
  const parts: Part[] = [];
  if (printed) {
    if (value > 100) reader.fail('A bonus runs from −100 to +100.', start, reader.pos);
    parts.push({ kind: 'own', target: 'dr' });
  } else {
    value = reader.amount();
    level();
    reader.take(/to\b/iy);
    do {
      reader.take(/to\b/iy);
      parts.push(...readParts(reader, names.skills));
    } while (!reader.peek(/,\s*(?:only\s+)?(?:when|while|if)\b/iy) && reader.another());
  }
  let tail = reader.done ? reader.end : reader.pos;
  level();
  const only = parts.length === 1 ? parts[0] : undefined;
  let locations: string[] = [];
  let scope: Scope | null = null;
  const scopeAt = reader.pos;
  if (only?.kind === 'own' && only.target === 'dr') {
    if (!reader.word(/everywhere/iy) && reader.take(/(?:on|at|to|for)\s+/iy))
      locations = readLocations(reader);
  } else scope = readScope(reader, names);
  if (locations.length || scope) tail = reader.done ? reader.end : reader.pos;
  level();
  const condition = readCondition(reader);

  const effects = parts.flatMap((part): LibraryTraitEffect[] => {
    const shared = { value, scaling: perLevel ? 'per_level' : 'flat', ...condition } as const;
    if (scope) {
      const target =
        part.kind === 'weapon'
          ? part.target
          : part.kind === 'own' && part.target === 'parry'
            ? 'weapon_parry'
            : part.kind === 'own' && part.target === 'block'
              ? 'weapon_block'
              : reader.fail(
                  'Only hitting, damage, Accuracy, Parry and Block depend on the weapon.',
                  scopeAt,
                  tail,
                );
      if ((target === 'weapon_parry' || target === 'weapon_block') && scope.attacks)
        reader.fail(
          'A Parry or Block isn’t an attack. Write “to Parry using the Broadsword skill”.',
          scopeAt,
          tail,
        );
      return [{ target, ...shared, weaponSelector: scope.selector } as LibraryTraitEffect];
    }
    if (part.kind === 'weapon')
      reader.fail(
        part.target === 'weapon_damage'
          ? `Say which attacks, ${SCOPE_HELP}. For every ST-based attack, write “thrust damage and swing damage”.`
          : `Say which attacks, ${SCOPE_HELP}.`,
        start,
        tail,
      );
    if (part.kind === 'skill') {
      const { kind: _kind, ...skill } = part;
      return [{ target: 'skill', ...shared, ...skill } as LibraryTraitEffect];
    }
    const own = { target: (part as Extract<Part, { kind: 'own' }>).target, ...shared };
    return (
      locations.length ? locations.map((hitLocation) => ({ ...own, hitLocation })) : [own]
    ) as LibraryTraitEffect[];
  });
  const checked = effects.map((effect) => {
    const result = libraryTraitEffect.safeParse(effect);
    return result.success
      ? result.data
      : reader.fail(
          result.error.issues[0]?.message ?? 'This bonus is not valid.',
          start,
          reader.pos,
        );
  });
  return {
    effects: checked,
    start,
    end: reader.pos,
    tail,
    perLevel,
    conditional: condition.conditionGroup !== undefined,
  };
}

function readBonuses(
  reader: LineReader,
  library: Names,
  stored: readonly TraitEffect[],
): LibraryTraitEffect[] {
  reader.take(/gives\b\s*:?/iy);
  const names = {
    skills: [
      ...library.skills,
      ...stored.flatMap(({ skillName, weaponSelector }) => [
        ...(skillName && skillName !== '*' ? [skillName] : []),
        ...(weaponSelector?.kind === 'weapon_skill' && weaponSelector.skillName !== '*'
          ? [weaponSelector.skillName]
          : []),
      ]),
    ],
    items: [
      ...library.items,
      ...stored.flatMap(({ weaponSelector }) =>
        weaponSelector?.kind === 'library_item'
          ? [weaponSelector.libraryItemName]
          : weaponSelector?.kind === 'weapon_name'
            ? [weaponSelector.weaponName]
            : [],
      ),
    ],
  };
  const effects: LibraryTraitEffect[] = [];
  let before: Bonus | undefined;
  for (;;) {
    const bonus = readBonus(reader, names);
    // "+1 to ST and +1 to HT when angry" does not say whether the ST waits for anger.
    if (
      before &&
      ((bonus.conditional && !before.conditional) ||
        (bonus.perLevel &&
          !before.perLevel &&
          /level/i.test(reader.text.slice(bonus.tail, bonus.end))))
    ) {
      const first = reader.text.slice(before.start, before.end).trim();
      const second = reader.text.slice(bonus.start, bonus.end).trim();
      const tail = reader.text.slice(bonus.tail, bonus.end).trim().replace(/^,\s*/, '');
      const both = before.conditional || before.perLevel ? [] : [`${first} ${tail}; ${second}`];
      reader.fail(
        `Does “${tail}” belong to both bonuses, or only the last?`,
        before.start,
        bonus.end,
        [
          ...both.map((text) => ({ label: 'Both', text })),
          { label: 'Only the last', text: `${first}; ${second}` },
        ],
      );
    }
    effects.push(...bonus.effects);
    if (reader.done) return effects;
    const at = reader.pos;
    if (reader.take(/;\s*(?:and\b)?/iy)) before = undefined;
    else if (reader.take(NEXT_BONUS)) before = bonus;
    else {
      const rest = reader.rest;
      reader.fail(
        'This isn’t part of a bonus. A situation starts with “when”, and “;” starts another bonus.',
        at,
        reader.end,
        /^\p{L}[^,;"]*$/u.test(rest) && !/^(?:and|or|per|on|using|with|of)\b/i.test(rest)
          ? [{ label: `Only when ${rest}`, text: `when ${rest}` }]
          : [],
      );
    }
    if (reader.done) reader.fail('Add another bonus, or remove the separator.', at);
  }
}

/** Puts back the ids and keys the words stand for. */
function keepDetails(
  effect: LibraryTraitEffect,
  stored: readonly (Conditional & Pick<Partial<TraitEffect>, 'weaponSelector'>)[],
): LibraryTraitEffect {
  const kept = keepCondition(effect, stored);
  const selector = kept.weaponSelector;
  if (!selector) return kept;
  const hidden = { libraryItemId: undefined, modeKey: undefined };
  const olds = stored.flatMap(({ weaponSelector }) => (weaponSelector ? [weaponSelector] : []));
  const item =
    selector.kind === 'library_item' && !selector.libraryItemId
      ? olds.find(
          (old) =>
            old.kind === 'library_item' &&
            old.libraryItemId &&
            typed(old.libraryItemName) === typed(selector.libraryItemName),
        )
      : undefined;
  const mode =
    selector.modeName && !selector.modeKey
      ? olds.find(
          (old) => old.modeKey && sameRule({ ...old, ...hidden }, { ...selector, ...hidden }),
        )
      : undefined;
  if (!item && !mode) return kept;
  return {
    ...kept,
    weaponSelector: {
      ...selector,
      ...(item?.kind === 'library_item' ? { libraryItemId: item.libraryItemId } : {}),
      ...(mode ? { modeKey: mode.modeKey } : {}),
    } as WeaponSelector,
  };
}

/** Bonuses that one phrase can carry: the same amount, situation and weapons. */
function together(a: TraitEffect, b: TraitEffect): boolean {
  const family = ({ target, hitLocation }: TraitEffect) =>
    target === 'dr'
      ? hitLocation === undefined
        ? 'dr'
        : 'located'
      : target === 'weapon_parry' || target === 'weapon_block'
        ? 'defense'
        : target.startsWith('weapon_')
          ? 'attack'
          : 'own';
  return (
    family(a) === family(b) &&
    family(a) !== 'dr' &&
    a.value === b.value &&
    (a.scaling ?? 'flat') === (b.scaling ?? 'flat') &&
    a.conditionGroup === b.conditionGroup &&
    a.conditionLabel === b.conditionLabel &&
    sameRule(a.weaponSelector, b.weaponSelector)
  );
}
export function phrases<T>(effects: readonly T[], joins: (a: T, b: T) => boolean): T[][] {
  const groups: T[][] = [];
  for (const effect of effects) {
    const last = groups.at(-1);
    if (last?.[0] !== undefined && joins(last[0], effect)) last.push(effect);
    else groups.push([effect]);
  }
  return groups;
}

function scopeText(selector: WeaponSelector, names: Names, quoted: boolean, attacks: boolean) {
  const { modeName } = selector;
  const mode =
    modeName === undefined
      ? ''
      : !quoted && !/[",;()“”\\]|\s\s|\battacks?\b|^the\s/i.test(modeName)
        ? modeName
        : quote(modeName);
  const on = !attacks ? '' : mode ? ` on the ${mode} attack` : ' on attacks';
  if (selector.kind === 'weapon_skill')
    return `${on} using ${
      selector.skillName === '*'
        ? skillText(selector, names, quoted, 'any skill')
        : `the ${skillText(selector, names, quoted, '')} skill`
    }`;
  const of = mode ? 'of' : 'with';
  return selector.kind === 'library_item'
    ? `${on} ${of} the item ${bareName(selector.libraryItemName, names.items, quoted)}`
    : `${on} ${of} any weapon named ${bareName(
        selector.kind === 'weapon_name' ? selector.weaponName : '',
        names.items,
        quoted,
      )}`;
}
function phraseText(group: readonly TraitEffect[], names: Names, quoted: boolean): string {
  const [first] = group;
  if (!first) return '';
  const targets = group.map((effect) => effect.target);
  let what: string;
  if (first.target === 'dr') {
    const places = group.flatMap(({ hitLocation }) =>
      hitLocation === undefined
        ? []
        : [
            (HIT_LOCATIONS as readonly string[]).includes(hitLocation)
              ? locationLabel(hitLocation).toLowerCase()
              : quote(hitLocation),
          ],
    );
    what = places.length ? `DR on the ${listed(places)}` : 'DR';
  } else if (first.weaponSelector) {
    const attacks = first.target !== 'weapon_parry' && first.target !== 'weapon_block';
    what = `${weaponWords(targets)}${scopeText(first.weaponSelector, names, quoted, attacks)}`;
  } else
    what = `to ${listed(
      group.map((effect) =>
        effect.target === 'skill'
          ? skillText(effect as SkillRef, names, quoted, 'all skills')
          : (OWN_TARGETS.find(([target]) => target === effect.target)?.[1] ?? ''),
      ),
    )}`;
  return `${signed(first.value)} ${what}${
    first.scaling === 'per_level' ? ' per level' : ''
  }${writeCondition(first, quoted)}`;
}

function writeBonuses(effects: readonly TraitEffect[], names: Names): string | null {
  if (
    !effects.length ||
    effects.some(
      ({ weaponSelector: selector }) =>
        selector?.kind === 'inventory_item' || (selector?.modeKey && !selector.modeName),
    )
  )
    return null;
  const wanted = effects.map((effect) => ({ ...effect, scaling: effect.scaling ?? 'flat' }));
  for (const quoted of [false, true]) {
    const text = phrases(effects, together)
      .map((group) => phraseText(group, names, quoted))
      .join('; ');
    if (/[\r\n]/.test(text)) return null;
    // Read without the stored names, so the line also stands on its own.
    const back = readLine(text, (reader) => readBonuses(reader, names, []));
    if (
      back.ok &&
      sameRule(
        back.value.map((effect) => keepDetails(effect, effects)),
        wanted,
      )
    )
      return text;
  }
  return null;
}
/** A list of bonuses on one line, or null when a line cannot say them exactly. */
export const writeGives = (effects: readonly TraitEffect[], context: EntryContext) =>
  writeBonuses(effects, context.names);
/** Reads a list of bonuses. `stored` keeps situation groups, item ids and attack keys. */
export function readGives(
  text: string,
  context: EntryContext,
  stored: readonly LibraryTraitEffect[] = [],
): RuleRead<LibraryTraitEffect[]> {
  const read = readLine(text, (reader) => readBonuses(reader, context.names, stored));
  if (!read.ok || !stored.length) return read;
  return writeGives(stored, context) === text.trim()
    ? { ...read, value: [...stored] }
    : { ...read, value: read.value.map((effect) => keepDetails(effect, stored)) };
}

const givesLine = entryLine<readonly LibraryTraitEffect[]>({
  id: 'gives',
  label: 'Gives',
  owns: ['effects'],
  repeats: true,
  suggests: ['skills', 'items'],
  examples: [
    { text: '+1 to Dodge, Parry and Block', means: 'One bonus to each thing listed.' },
    { text: '+1 to Thaumatology per level', means: 'Grows with the level of the trait.' },
    {
      text: '+1 to hit on attacks using the Broadsword skill',
      means: 'Helps every weapon used with that skill; “with the item Broadsword” is one weapon.',
    },
    {
      text: '+2 DR on the skull when facing the undead',
      means: 'Protects one place, and only while the player switches that situation on.',
    },
  ],
  rules: (entry) => phrases((entry.effects as LibraryTraitEffect[] | undefined) ?? [], together),
  write: writeGives,
  read: readGives,
  continues: (text, rules) => {
    const words = (line: string) =>
      typed(line)
        .replace(/["“”]|^[^\d]*\d+/g, '')
        .trim();
    return rules.find(
      (rule) => words(writeBonuses(rule, { skills: [], items: [] }) ?? '') === words(text),
    );
  },
  fields: (rules, entry) => {
    const stored = [
      ...((entry.effects as LibraryTraitEffect[] | undefined) ?? []),
      ...((entry.capabilities as Conditional[] | undefined) ?? []),
    ];
    return { effects: rules.flat().map((effect) => keepDetails(effect, stored)) };
  },
});

/** "Gives" lines shared by traits, skills, races and active effects. */
export const givesLines: readonly EntryLine[] = [givesLine];
