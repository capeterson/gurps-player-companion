import type { WeaponData, WeaponMode } from '../../../schemas/inventory.ts';
import { unusedRowKey } from '../../rowKey.ts';
import { readAttack, writeAttack } from '../../ruleText.ts';
import { weaponStrengthKind } from '../../weaponDamage.ts';
import { normalizeWeaponData, weaponModes } from '../../weaponModes.ts';
import { plainLine, refused, understood } from '../common.ts';
import type { EntryFields, EntryLine } from '../contract.ts';
import { exactLine, quoted, sameName, unquoted } from '../exactLine.ts';
import { keptNotes, notedForms, readNoted } from '../notes.ts';

const weaponOf = (entry: EntryFields) => (entry.weaponData ?? null) as WeaponData | null;

type StrengthKind = NonNullable<WeaponMode['strengthKind']>;
const DAMAGE_AS: Readonly<Record<StrengthKind, string>> = {
  bow: 'Damage as a bow',
  crossbow: 'Damage as a crossbow',
  natural: 'Damage as a natural weapon',
  ordinary: 'Damage as an ordinary weapon',
};
const impliedKind = ({ strengthKind: _kind, ...mode }: WeaponMode): StrengthKind =>
  weaponStrengthKind(mode);

/** Opens like a part of the attack even when the part itself is written wrongly. */
const STARTS_PART =
  /^\s*(?:(?:(?:min(?:imum)?|weapon)\s+)?ST|acc|range|rof|shots|bulk|rcl|recoil|reach|parry|damage)\s*[:=]?\s*[+−–×x-]?(?:\d|(?:sw|thr|no|C)\b)/i;

/** A shield saved without attacks carries one empty attack named Primary. */
const isPlaceholder = ({ key, name, ranged, ...mode }: WeaponMode) =>
  key === 'primary' &&
  name === 'Primary' &&
  Object.values({ ...mode, ...ranged }).every((value) => value === null || value === undefined);

function attacksOf(entry: EntryFields): readonly WeaponMode[] {
  const weapon = weaponOf(entry);
  if (!weapon) return [];
  const modes = weaponModes(weapon);
  return modes.length === 1 && modes[0] && isPlaceholder(modes[0]) ? [] : modes;
}

const attackLine = exactLine<WeaponMode>({
  id: 'attacks',
  label: 'Attack',
  owns: ['weaponData'],
  repeats: true,
  block: true,
  suggests: ['skills'],
  examples: [
    {
      text: 'Swing: sw+1 cut, reach 1, parry 0, ST 10, Broadsword',
      means: 'One way of attacking: its name, damage, reach, parry, least ST and skill.',
    },
    {
      text: 'Shot: thr+2 imp, Acc 3, range ×15/×20 weapon ST, RoF 1, Shots 1(2), ST 11, Bulk −7. Damage as a bow',
      means:
        'A ranged attack. Its damage and range come from the bow\u2019s ST, not the archer\u2019s.',
    },
    {
      text: 'Pommel: thr cr, reach C, parry 0, Broadsword. Only in close combat.',
      means: 'Anything after the full stop is a note for the player.',
    },
  ],
  rules: attacksOf,
  forms: (mode, context) => {
    // Quotes mark a skill the library lacks, which it then accepts on reading.
    const { skill, ...unskilled } = mode;
    // A specialty in brackets belongs to the skill before it.
    const base = skill?.replace(/ \([^()]+\)$/, '') ?? '';
    const foreign =
      skill && !context.names.skills.some((name) => sameName(name, skill) || sameName(name, base));
    const bare = writeAttack(foreign ? unskilled : mode, context.names)?.trimEnd();
    const head =
      bare && foreign ? `${bare}${bare.endsWith(':') ? '' : ','} ${quoted(skill)}` : bare;
    if (!head) return [];
    const kind = weaponStrengthKind(mode);
    return notedForms(
      kind === impliedKind(mode) ? head : `${head}. ${DAMAGE_AS[kind]}`,
      mode.notes,
    );
  },
  shown: ({ key: _key, sourceRow: _row, strengthKind: _kind, notes, ranged, ...mode }) => ({
    ...mode,
    ...ranged,
    kind: weaponStrengthKind({ ...mode, ranged, strengthKind: _kind }),
    notes: notes?.trim() ? notes : null,
  }),
  read: (text, context, stored) => {
    const kinds = Object.entries(DAMAGE_AS) as [StrengthKind, string][];
    const read = readNoted(
      text,
      (head) => {
        const body = head.trimEnd().replace(/\.$/, '');
        const stop = body.lastIndexOf('.');
        const last = stop < 0 ? '' : body.slice(stop + 1);
        const kind = kinds.find(([, words]) => sameName(words, last))?.[0];
        const mode = readAttack(kind ? body.slice(0, stop) : head, context.names, stored);
        return mode.ok ? { ...mode, value: { mode: mode.value, kind: kind ?? null } } : mode;
      },
      (opening) =>
        /^\s*damage as\b/i.test(opening) ||
        STARTS_PART.test(opening) ||
        readAttack(`Notes: ${opening}`, context.names).ok,
    );
    if (!read.ok) return read;
    const { mode, kind } = read.value.value;
    const { notes: _notes, strengthKind, ...rest } = mode;
    const implied = impliedKind(mode);
    // Unwritten means the skill decides, so a stored rule that says otherwise goes.
    const dropped = strengthKind === undefined || (strengthKind ?? implied) !== implied;
    return {
      ...read,
      value: {
        ...rest,
        ...(kind ? { strengthKind: kind } : dropped ? {} : { strengthKind }),
        ...keptNotes(read.value.notes, stored),
      },
    };
  },
  continues: (text, rules) => {
    const typed = /^\s*(?:"((?:[^"\\]|\\.)*)"|([^":]+))\s*:/.exec(text);
    const name = typed?.[1] === undefined ? (typed?.[2] ?? '') : unquoted(typed[1]);
    return rules.find((rule) => sameName(rule.name, name));
  },
  fields: (rules, entry) => {
    const weapon = weaponOf(entry);
    if (!rules.length) {
      if (weapon?.db == null && weapon?.wieldedSide == null) return { weaponData: null };
      const { db, wieldedSide } = weapon;
      return {
        weaponData: {
          db,
          ...(wieldedSide === undefined ? {} : { wieldedSide }),
          alternateModes: [],
        },
      };
    }
    // A removed attack's key is not given to another: saved choices may still name it.
    const reserved = [...attacksOf(entry), ...rules].flatMap(({ key }) => (key ? [key] : []));
    const taken = new Set<string>();
    const modes = rules.map((rule) => {
      const key =
        rule.key && !taken.has(rule.key)
          ? rule.key
          : unusedRowKey(rule.name, [...reserved, ...taken], 40);
      taken.add(key);
      return { ...rule, key };
    });
    return { weaponData: normalizeWeaponData({ alternateModes: [], ...weapon, modes }) };
  },
});

interface Shield {
  readonly db: number | null;
  readonly side: 'left' | 'right' | null;
}
const shieldLine = exactLine<Shield>({
  id: 'shield',
  label: 'Shield',
  owns: [],
  examples: [
    {
      text: 'Defense Bonus 1, held in the left hand',
      means: 'A shield that protects the front and the left side.',
    },
    { text: 'Defense Bonus 2', means: 'A shield, with no side recorded.' },
  ],
  rules: (entry) => {
    const { db = null, wieldedSide: side = null } = weaponOf(entry) ?? {};
    return db === null && side === null ? [] : [{ db, side }];
  },
  forms: ({ db, side }) =>
    db === null ? [] : [`Defense Bonus ${db}${side ? `, held in the ${side} hand` : ''}`],
  read: (text) => {
    const typed =
      /^(?:(?:defense bonus|db)\s*:?\s*)?\+?(\d+)(?:\s*[,;.]?\s*(?:(?:held\s+)?(?:in|on)\s+)?(?:the\s+)?(left|right)(?:\s+(?:hand|arm|side))?)?$/i.exec(
        plainLine(text),
      );
    if (!typed)
      return refused(
        text,
        'Write the Defense Bonus and the hand, such as “Defense Bonus 1, held in the left hand”.',
      );
    const db = Number(typed[1]);
    return db <= 4
      ? understood({ db, side: (typed[2]?.toLowerCase() ?? null) as Shield['side'] })
      : refused(text, 'A shield\u2019s Defense Bonus runs from 0 to 4.');
  },
  fields: ([shield], entry) => {
    const weapon = weaponOf(entry);
    if (!shield && !attacksOf(entry).length) return { weaponData: null };
    return {
      weaponData: {
        alternateModes: [],
        ...weapon,
        db: shield?.db ?? null,
        wieldedSide: shield?.side ?? null,
      },
    };
  },
});

export const attackLines: readonly EntryLine[] = [attackLine, shieldLine];
