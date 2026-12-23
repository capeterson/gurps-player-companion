import { describe, expect, it } from 'bun:test';
import type { CharacterDetail } from '../schemas/character.ts';
import type { SkillOut } from '../schemas/skill.ts';
import {
  type RollSource,
  type SituationSheet,
  leftOn,
  rollChips,
  rollDice,
  rollParts,
  rollSituationsOf,
  rollTotals,
  sheetFor,
  signed,
  since,
  standingOf,
  standingText,
  storedAfter,
  withFlag,
  withNumber,
  withPick,
} from './rollSituations.ts';
import { effect, rules, sheet, skill } from './situationFixture.ts';
import { situationKey, switchSituation } from './situations.ts';

const named = (detail: CharacterDetail, name: string) =>
  detail.skills.find((item) => item.name === name) as SkillOut;
const rollOf = (name: string, rolls: RollSource['rolls'] = 'skill', extra = {}): RollSource => ({
  rolls,
  ...extra,
  from: (detail) => ({
    target: named(detail, name).effectiveLevel,
    skill: named(detail, name),
  }),
});
const said = (of: SituationSheet, source: RollSource, state = leftOn(of)) =>
  rollChips(of, state, source).map(
    ({ label, on, amount, number, steps }) =>
      `${on ? '●' : '○'} ${label}${number === undefined ? '' : ` ${number}`}${steps.map(({ value }) => ` <${signed(value)}>`).join('')}${amount ? ` ${amount}` : ''}`,
  );
/** Presses chips by name, as a player would. */
function press(of: SituationSheet, source: RollSource, ...labels: string[]) {
  let state = leftOn(of);
  for (const label of labels) {
    const chip = rollChips(of, state, source).find((item) => item.label === label);
    if (!chip) throw new Error(`No chip “${label}”`);
    state = chip.press(state);
  }
  return state;
}

describe('one situation, one switch', () => {
  const orin = sheet({
    traits: [
      [
        effect({
          target: 'skill',
          skillName: 'Riding',
          value: 1,
          conditionGroup: 'mounted',
          conditionLabel: 'mounted',
        }),
      ],
      // The same words, stored long ago under another name.
      [
        effect({
          target: 'dodge',
          value: -1,
          conditionGroup: 'on_horse',
          conditionLabel: 'Mounted',
        }),
      ],
    ],
    skills: [skill('Riding', { procedures: rules('mounted: −3 to the roll') })],
  });
  it('joins the same words on a trait and a skill, and counts each change once', () => {
    expect(orin.situations).toEqual([
      {
        group: 'mounted',
        label: 'mounted',
        groups: ['mounted', 'on_horse'],
        active: false,
        sheet: true,
      },
    ]);
    expect(said(orin, rollOf('Riding'))).toEqual(['○ mounted −2']);
    const state = press(orin, rollOf('Riding'), 'mounted');
    expect(rollTotals(orin, state, rollOf('Riding')).target).toBe(8);
    expect(said(orin, rollOf('Riding'), state)).toEqual(['● mounted −2']);
  });
  it.each(['mounted', 'on_horse'])('is on when the sheet stored “%s”', (stored) => {
    const left = sheet({
      traits: [
        [
          effect({
            target: 'dodge',
            value: -1,
            conditionGroup: 'on_horse',
            conditionLabel: 'Mounted',
          }),
        ],
      ],
      on: [stored],
    });
    expect(left.derived.dodge).toBe(7);
    expect(left.situations[0]?.active).toBe(true);
  });
  it('gives the same number left on, pressed, or both', () => {
    const source = rollOf('Riding');
    const pressed = rollTotals(orin, press(orin, source, 'mounted'), source).target;
    const left = sheet({
      traits: [
        [
          effect({
            target: 'skill',
            skillName: 'Riding',
            value: 1,
            conditionGroup: 'mounted',
            conditionLabel: 'mounted',
          }),
        ],
      ],
      skills: [skill('Riding', { procedures: rules('mounted: −3 to the roll') })],
      on: ['mounted'],
    });
    expect(said(left, source)).toEqual(['● mounted −2']);
    expect(rollTotals(left, leftOn(left), source).target).toBe(pressed);
    // Unpressing it in the roll leaves the sheet alone.
    expect(rollTotals(left, withFlag(left, leftOn(left), 'mounted', false), source).target).toBe(
      10,
    );
    expect(named(left, 'Riding').effectiveLevel).toBe(11);
  });
  it('keeps two situations apart when an old group has the name of another', () => {
    const angry = sheet({
      traits: [
        [
          effect({ target: 'st', value: 1, conditionGroup: 'rage', conditionLabel: 'angry' }),
          effect({ target: 'dx', value: 1, conditionGroup: 'rage_2', conditionLabel: 'rage' }),
        ],
      ],
      on: ['rage'],
    });
    expect([angry.derived.effectiveSt, angry.derived.effectiveDx]).toEqual([10, 11]);
  });
});

describe('every kind of rule can be reached', () => {
  const task = (text: string) => [{ kind: 'task' as const, task: text }];
  it('gives a level to a skill whose only defaults are for a task', () => {
    const physician = sheet({
      skills: [
        skill('Physician', {
          points: 0,
          defaults: [
            {
              kind: 'attribute',
              attribute: 'IQ',
              modifier: -1,
              conditions: task('treating animals'),
            },
            {
              kind: 'attribute',
              attribute: 'IQ',
              modifier: 1,
              conditions: task('dressing wounds'),
            },
            {
              kind: 'attribute',
              attribute: 'IQ',
              modifier: -4,
              conditions: [{ kind: 'character_fact', fact: 'lived_here' }],
            },
          ],
        }),
      ],
    });
    const source = rollOf('Physician');
    expect(rollTotals(physician, leftOn(physician), source).target).toBeNull();
    expect(said(physician, source)).toEqual([
      '○ dressing wounds level 11',
      '○ lived here level 6',
      '○ treating animals level 9',
    ]);
    // Two tasks are never at hand together.
    const state = press(physician, source, 'dressing wounds', 'treating animals');
    expect(said(physician, source, state)).toContain('● treating animals level 9');
    expect(said(physician, source, state)).toContain('○ dressing wounds level 11');
    expect(named(physician, 'Physician').defaultConditionMessages).toBeUndefined();
  });
  it('applies a change of the skill level that waits for the player, everywhere it reaches', () => {
    const wet = sheet({
      skills: [
        skill('Broadsword', { procedures: rules('the deck is wet: −2 to the skill level') }),
      ],
    });
    expect(said(wet, rollOf('Broadsword'))).toEqual(['○ the deck is wet −2']);
    const parry = (detail: CharacterDetail) =>
      Math.floor((named(detail, 'Broadsword').effectiveLevel ?? 0) / 2) + 3;
    expect(standingOf(wet, parry).changes.map(({ change }) => change)).toEqual([-1]);
  });
  it('offers amounts to pick, mildest first, for the roll and the skill level', () => {
    const surgery = sheet({
      skills: [skill('Surgery', { procedures: rules('hurried: −1 to −5 to the roll') })],
    });
    const source = rollOf('Surgery');
    expect(said(surgery, source)).toEqual(['○ hurried −1 to −5']);
    const state = press(surgery, source, 'hurried');
    expect(said(surgery, source, state)).toEqual(['● hurried <−1>']);
    expect(rollTotals(surgery, withPick(state, 'surgery:hurried', -4), source).target).toBe(6);
    const level = sheet({
      skills: [skill('Surgery', { procedures: rules('hurried: −1 to −5 to the skill level') })],
    });
    expect(rollTotals(level, press(level, source, 'hurried'), source).target).toBe(9);
    expect(
      rollTotals(level, withPick(press(level, source, 'hurried'), 'surgery:hurried', -4), source)
        .target,
    ).toBe(6);
  });
  it('asks for a number and starts where it first matters', () => {
    const surgery = sheet({
      skills: [
        skill('Surgery', {
          procedures: rules(
            'always: +1 to the roll for each point of helpers',
            'the target is moving: −1 to the roll when the distance is 6 to 10, −3 when it is 11 or more',
          ),
        }),
      ],
    });
    const source = rollOf('Surgery');
    const state = press(surgery, source, 'helpers', 'the target is moving', 'the distance');
    expect(said(surgery, source, state)).toEqual([
      '● helpers 1 +1',
      '● the target is moving −1',
      '● the distance 6 −1',
    ]);
    expect(rollTotals(surgery, withNumber(state, 'the_distance', 40), source).target).toBe(8);
  });
  it('counts a contest once pressed, and never on a plain roll by itself', () => {
    const wrestling = sheet({
      skills: [
        skill('Wrestling', {
          procedures: rules('always: +2 to the contest', 'the foe is down: +1 to the contest'),
        }),
      ],
    });
    const plain = rollOf('Wrestling');
    expect(said(wrestling, plain)).toEqual(['○ contest +2', '○ the foe is down +1']);
    expect(rollTotals(wrestling, leftOn(wrestling), plain).target).toBe(10);
    const contest = rollOf('Wrestling', 'skill', { contest: true });
    expect(said(wrestling, contest)).toEqual(['○ the foe is down +1', '● Always +2']);
    expect(rollTotals(wrestling, leftOn(wrestling), contest).target).toBe(12);
  });
  it('adds to damage in the damage roll, and only names it in the skill roll', () => {
    const axe = sheet({
      skills: [skill('Axe', { procedures: rules('swung two-handed: +2 to damage') })],
    });
    const damage: RollSource = {
      rolls: 'damage',
      from: (detail) => ({
        target: null,
        damage: { dice: { dice: 1, adds: 1 } },
        skill: named(detail, 'Axe'),
      }),
    };
    expect(said(axe, damage)).toEqual(['○ swung two-handed +2']);
    const state = press(axe, damage, 'swung two-handed');
    expect(rollDice(rollTotals(axe, state, damage))).toEqual({ dice: 1, adds: 3 });
    expect(said(axe, rollOf('Axe'))).toEqual(['○ swung two-handed damage +2']);
    expect(rollTotals(axe, state, rollOf('Axe')).target).toBe(10);
    expect(said(axe, rollOf('Axe', 'attack'))).toEqual([]);
  });
  it('shows a change of the time and never works with it', () => {
    const surgery = sheet({
      skills: [skill('Surgery', { procedures: rules('hurried: −2 to the time') })],
    });
    const source = rollOf('Surgery');
    const state = press(surgery, source, 'hurried');
    expect(said(surgery, source, state)).toEqual(['● hurried time −2']);
    expect(rollTotals(surgery, state, source)).toMatchObject({ target: 10, time: -2 });
  });
  it('lets one alternative release another', () => {
    const shot = sheet({
      skills: [
        skill('Bow', {
          procedures: rules(
            'dusk: −2 to the roll, only one of the light modifiers counts',
            'night: −5 to the roll, only one of the light modifiers counts',
            'unless rested: −1 to the roll',
          ),
        }),
      ],
    });
    const source = rollOf('Bow');
    const state = press(shot, source, 'dusk', 'night', 'unless rested');
    expect(said(shot, source, state)).toEqual(['○ dusk +3', '● night −5', '● unless rested −1']);
    expect(rollTotals(shot, state, source).target).toBe(4);
  });
  it('leaves out what a fact on the sheet rules out', () => {
    const shot = sheet({
      skills: [
        skill('Bow', { procedures: rules('ST is 14 or more, and when braced: +1 to the roll') }),
      ],
    });
    expect(shot.situations).toEqual([]);
    expect(said(shot, rollOf('Bow'))).toEqual([]);
  });
});

describe('what a situation changes on the sheet', () => {
  it('finds it through an attribute, and through rounding that hides it alone', () => {
    const orin = sheet({
      traits: [
        [effect({ target: 'dx', value: 1, conditionGroup: 'a', conditionLabel: 'on open water' })],
        [
          effect({
            target: 'skill',
            skillName: 'Axe',
            value: 1,
            conditionGroup: 'b',
            conditionLabel: 'calm',
          }),
        ],
        [effect({ target: 'iq', value: 1, conditionGroup: 'c', conditionLabel: 'at a desk' })],
      ],
      skills: [skill('Axe')],
    });
    const parry = (detail: CharacterDetail) =>
      Math.floor((named(detail, 'Axe').effectiveLevel ?? 0) / 2) + 3;
    // Skill 10 to 11 leaves Parry at 8; both together make it 9.
    expect(
      standingOf(orin, parry).changes.map(({ situation, change }) => [situation.label, change]),
    ).toEqual([
      ['calm', 0],
      ['on open water', 0],
    ]);
    expect(standingText(orin, ({ derived }) => derived.effectiveDx)).toBe('10; 11 on open water');
    expect(standingText(orin, ({ derived }) => derived.effectiveHt)).toBe('10');
  });
  it('says what the ones left on add up to', () => {
    const orin = sheet({
      traits: [
        [effect({ target: 'dodge', value: 2, conditionGroup: 'a', conditionLabel: 'braced' })],
        [effect({ target: 'dodge', value: -1, conditionGroup: 'b', conditionLabel: 'mounted' })],
      ],
      on: ['braced', 'mounted'],
    });
    const dodge = ({ derived }: CharacterDetail) => derived.dodge;
    expect(standingOf(orin, dodge)).toMatchObject({
      added: 1,
      changes: [{ change: 2 }, { change: -1 }],
    });
  });
  it('switches one, and its alternatives off, without losing names it does not know', () => {
    const situations = [
      {
        group: 'mounted',
        label: 'mounted',
        groups: ['mounted', 'horse'],
        active: true,
        sheet: true,
      },
      { group: 'afoot', label: 'afoot', groups: ['afoot'], active: false, sheet: true },
    ];
    expect(switchSituation(['horse', 'other'], situations, 'mounted', false)).toEqual(['other']);
    expect(switchSituation(['horse'], situations, 'afoot', true, new Set(['mounted']))).toEqual([
      'afoot',
    ]);
  });
});

it('adds up: the parts named under an attack always make its total', () => {
  const orin = sheet({
    traits: [
      [effect({ target: 'dx', value: 1, conditionGroup: 'a', conditionLabel: 'haste' })],
      [
        effect({
          target: 'skill',
          skillName: 'Axe',
          value: 2,
          conditionGroup: 'b',
          conditionLabel: 'facing the undead',
        }),
      ],
    ],
    skills: [skill('Axe', { procedures: rules('mounted: −2 to the roll') })],
    on: ['haste'],
  });
  const source = rollOf('Axe', 'attack');
  const state = press(orin, source, 'mounted', 'facing the undead');
  const { base, parts } = rollParts(orin, state, source, rollChips(orin, state, source));
  expect(base).toBe(10);
  expect(parts.map(({ label, value }) => `${label} ${signed(value)}`).sort()).toEqual([
    'facing the undead +2',
    'haste +1',
    'mounted −2',
  ]);
  expect(parts.reduce((sum, { value }) => sum + value, base ?? 0)).toBe(
    rollTotals(orin, state, source).target as number,
  );
});
it('counts from the level a situation gives, wherever its chip stands', () => {
  const physician = sheet({
    traits: [
      [
        effect({
          target: 'skill',
          skillName: 'Physician',
          value: 1,
          conditionGroup: 'zeal',
          conditionLabel: 'zeal',
        }),
      ],
    ],
    skills: [
      skill('Physician', {
        points: 0,
        defaults: [
          {
            kind: 'attribute',
            attribute: 'IQ',
            modifier: -2,
            conditions: [{ kind: 'task', task: 'treating animals' }],
          },
        ],
        procedures: rules('mounted: −2 to the roll'),
      }),
    ],
  });
  const source = rollOf('Physician', 'attack');
  const state = press(physician, source, 'treating animals', 'zeal', 'mounted');
  expect(rollTotals(physician, state, source).target).toBe(7);
  const { base, parts } = rollParts(physician, state, source, rollChips(physician, state, source));
  expect(base).toBe(8);
  expect(parts.map(({ label, value }) => `${label} ${signed(value)}`).sort()).toEqual([
    'mounted −2',
    'zeal +1',
  ]);
});

describe('what is switched on the sheet after an attack', () => {
  const rider = (on: string[]) =>
    sheet({
      skills: [
        skill('Axe', {
          procedures: rules(
            'mounted: −2 to the roll',
            'unless mounted: +1 to the roll',
            'braced: +1 to the roll',
          ),
        }),
      ],
      on,
    });
  const carriedOver = (then: string[], pressed: string[], now: string[]) => {
    const before = rider(then);
    const state = press(before, rollOf('Axe'), ...pressed);
    return [...since(rider(now), state, leftOn(before).on).on].sort();
  };
  it('counts for the roll that follows, beside what was only said in the attack', () => {
    expect(carriedOver([], ['braced'], ['mounted'])).toEqual(['braced', 'mounted']);
    expect(carriedOver(['mounted'], ['braced'], [])).toEqual(['braced']);
    expect(carriedOver(['mounted'], ['mounted'], ['mounted'])).toEqual([]);
  });
  it('releases the alternative said in the attack', () => {
    expect(carriedOver([], ['unless mounted'], ['mounted'])).toEqual(['mounted']);
  });
});

it('releases alternatives by what the player answers, not by what the sheet settles', () => {
  const shot = sheet({
    skills: [
      skill('Bow', {
        procedures: rules(
          'ST is 5 or more, and when dusk: −2 to the roll, only one of the light modifiers counts',
          'ST is 5 or more, and when night: −5 to the roll, only one of the light modifiers counts',
        ),
      }),
      skill('Axe', {
        procedures: rules(
          'braced, and when close: +1 to the roll, only one of the stance modifiers counts',
          'braced, and when far: +3 to the roll, only one of the stance modifiers counts',
        ),
      }),
    ],
  });
  const bow = press(shot, rollOf('Bow'), 'dusk', 'night');
  expect([...bow.on]).toEqual(['night']);
  expect(rollTotals(shot, bow, rollOf('Bow')).target).toBe(5);
  // What both wait for stays on.
  const axe = press(shot, rollOf('Axe'), 'braced', 'close', 'far');
  expect([...axe.on].sort()).toEqual(['braced', 'far']);
  expect(rollTotals(shot, axe, rollOf('Axe')).target).toBe(13);
});

it('offers a change of the skill level only where the sheet can be worked out again', () => {
  const whole = sheet({
    skills: [
      skill('Axe', {
        procedures: rules('wet: −2 to the skill level', 'mounted: −1 to the roll'),
      }),
    ],
  });
  const { rebuild: _rebuild, ...still } = whole;
  expect(said(whole, rollOf('Axe'))).toEqual(['○ wet −2', '○ mounted −1']);
  expect(said(still, rollOf('Axe'))).toEqual(['○ mounted −1']);
});

it('says which chips change the time, wherever their amount is shown', () => {
  const surgery = sheet({
    skills: [
      skill('Surgery', {
        procedures: rules(
          'hurried: −1 to −5 to the time',
          'by candlelight: +10 to the time',
          'mounted: −2 to the roll',
        ),
      }),
    ],
  });
  const source = rollOf('Surgery');
  const timed = (...labels: string[]) => {
    const state = press(surgery, source, ...labels);
    return rollChips(surgery, state, source).flatMap(({ label, time }) => (time ? [label] : []));
  };
  expect(timed()).toEqual([]);
  expect(timed('hurried', 'mounted')).toEqual(['hurried']);
  expect(timed('hurried', 'by candlelight').sort()).toEqual(['by candlelight', 'hurried']);
});

it('ends one of two situations stored under one older name, and leaves the other on', () => {
  const orin = sheet({
    traits: [
      [
        effect({ target: 'st', value: 1, conditionGroup: 'rage', conditionLabel: 'angry' }),
        effect({ target: 'dx', value: 1, conditionGroup: 'rage', conditionLabel: 'cornered' }),
      ],
    ],
    on: ['rage'],
  });
  expect(storedAfter(orin, ['rage', 'other'], 'angry', false)).toEqual(['other', 'cornered']);
  expect(storedAfter(orin, ['rage'], 'rage', false)).toEqual([]);
  expect(storedAfter(orin, [], 'rage', true)).toEqual(['angry', 'cornered']);
});

it('leaves out of a printed level what the skill itself changes in the roll', () => {
  const orin = sheet({
    traits: [
      ['mounted', 'rested'].map((label) =>
        effect({
          target: 'skill',
          skillName: 'Riding',
          value: 1,
          conditionGroup: label,
          conditionLabel: label,
        }),
      ),
    ],
    skills: [skill('Riding', { procedures: rules('mounted: −3 to the roll') })],
  });
  const level = (detail: CharacterDetail) => named(detail, 'Riding').effectiveLevel;
  const except = rollSituationsOf(named(orin, 'Riding'));
  expect(standingText(orin, level, { except })).toBe('10; 11 rested');
});

it('prints at most so many situations, each from one more calculation', () => {
  let builds = 0;
  const { rebuild, ...still } = sheet({
    traits: ['a', 'b', 'c', 'd'].map((key) => [
      effect({ target: 'dodge', value: 1, conditionGroup: key, conditionLabel: key }),
    ]),
  });
  const counted: SituationSheet = {
    ...still,
    rebuild: (state) => {
      builds++;
      return rebuild?.(state) as CharacterDetail;
    },
  };
  const dodge = ({ derived }: CharacterDetail) => derived.dodge;
  expect(standingText(counted, dodge, { most: 3 })).toBe('8; 9 a; 9 b; 9 c');
  expect(standingText(counted, ({ derived }) => derived.effectiveSt, { most: 3 })).toBe('10');
  expect(builds).toBe(3);
});

it('keeps its calculations through a loss of HP, and still reads the HP of now', () => {
  let builds = 0;
  const { rebuild, ...still } = sheet({
    traits: [[effect({ target: 'dodge', value: 1, conditionGroup: 'a', conditionLabel: 'a' })]],
  });
  const calculate = (state: Parameters<NonNullable<typeof rebuild>>[0]) => {
    builds++;
    return rebuild?.(state) as CharacterDetail;
  };
  const hp = (currentHp: number): SituationSheet => ({
    ...still,
    rebuild: calculate,
    combat: { currentHp } as CharacterDetail['combat'],
  });
  const dodge = ({ derived, combat }: CharacterDetail) =>
    (combat?.currentHp ?? 0) < 4 ? Math.ceil(derived.dodge / 2) : derived.dodge;
  const gives = (of: SituationSheet) => standingOf(of, dodge).changes.map((item) => item.gives);
  expect(gives(hp(10))).toEqual([9]);
  const once = builds;
  expect(gives(hp(3))).toEqual([5]);
  expect(builds).toBe(once);
});

it('builds each state of the sheet once', () => {
  let builds = 0;
  const base = sheet({
    traits: ['a', 'b', 'c', 'd'].map((key) => [
      effect({ target: 'dodge', value: 1, conditionGroup: key, conditionLabel: key }),
    ]),
  });
  const counted: SituationSheet = {
    ...base,
    rebuild: (state) => {
      builds++;
      return base.rebuild?.(state) as CharacterDetail;
    },
  };
  standingOf(counted, ({ derived }) => derived.effectiveHt);
  const once = builds;
  standingOf(counted, ({ derived }) => derived.dodge);
  standingOf(counted, ({ derived }) => derived.effectiveHt);
  expect(builds).toBe(once);
  expect(once).toBeLessThanOrEqual(9);
  expect(sheetFor(counted, leftOn(counted))).toBe(counted);
});
it('keeps generated names within what a sheet can store', () => {
  for (const label of ['12 men or more', '雪', 'x'.repeat(200), 'Mounted'])
    expect(situationKey(label)).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
});
