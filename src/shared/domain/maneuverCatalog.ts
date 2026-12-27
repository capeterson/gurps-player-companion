import type { ManeuverMechanics, ManeuverProcedure } from '../schemas/maneuver.ts';
import type { CombatOptionKey } from './combatOptions.ts';

export interface CatalogVariant {
  readonly key: string;
  readonly name: string;
  readonly option?: CombatOptionKey;
  readonly mechanics?: ManeuverMechanics;
  readonly procedure?: string;
}
export interface CatalogManeuver {
  readonly key: string;
  readonly name: string;
  readonly citation: string;
  readonly guidance: string;
  readonly mechanics: ManeuverMechanics;
  readonly option?: CombatOptionKey;
  readonly requiredVariant?: boolean;
  readonly variants?: readonly CatalogVariant[];
}

const step = { allowance: 'step' } as const;
const twoSteps = { allowance: 'two_steps' } as const;
const still = { allowance: 'none' } as const;
const full = { allowance: 'full' } as const;
const noAttack = { mode: 'none' } as const;
const tableAttack = { mode: 'table' } as const;
const noDefense: ManeuverMechanics['defense'] = {
  unavailable: ['dodge', 'parry', 'block'],
  retreat: false,
};

export const MANEUVER_CATALOG: readonly CatalogManeuver[] = [
  {
    key: 'do_nothing',
    name: 'Do Nothing',
    citation: 'B364',
    guidance:
      'Stay in place and take no action. If stunned, resolve recovery at the end of the turn.',
    mechanics: { movement: still, attack: noAttack },
  },
  {
    key: 'move',
    name: 'Move',
    citation: 'B364',
    guidance: 'Move up to your current Move. A continuing forward sprint has separate conditions.',
    mechanics: { movement: full, attack: noAttack },
  },
  {
    key: 'change_posture',
    name: 'Change Posture',
    citation: 'B364, B551',
    guidance:
      'Change posture in place. Rise from lying in stages; some posture transitions can replace a step instead.',
    mechanics: { movement: still, attack: noAttack },
  },
  {
    key: 'aim',
    name: 'Aim',
    citation: 'B364',
    guidance:
      'Track the weapon and the first target. An active defense breaks Aim; injury can require a Will check. Apply earned Acc, bracing and additional aiming time to the subsequent attack.',
    mechanics: { movement: step, attack: noAttack },
  },
  {
    key: 'evaluate',
    name: 'Evaluate',
    citation: 'B364',
    guidance:
      'Study one eligible melee opponent. Track +1 per consecutive turn, up to +3, for an eligible follow-up against that opponent.',
    mechanics: { movement: step, attack: noAttack },
  },
  {
    key: 'attack',
    name: 'Attack',
    citation: 'B365',
    guidance:
      'Attack using a ready weapon or eligible unarmed attack. Check range, reach and any limits on an unbalanced weapon.',
    mechanics: { movement: step, attack: { mode: 'any' } },
  },
  {
    key: 'feint',
    name: 'Feint',
    citation: 'B365',
    guidance:
      'Resolve a contest against a reachable melee opponent. Apply only the latest successful Feint to the eligible follow-up, not the opponent’s defenses against everyone.',
    mechanics: { movement: step, attack: noAttack },
    variants: [
      {
        key: 'beat',
        name: 'Beat',
        option: 'ma_beat',
        procedure:
          'Contest using ST to put an identified defense source out of position. Record the affected source and follow-up window.',
      },
      {
        key: 'ruse',
        name: 'Ruse',
        option: 'ma_ruse',
        procedure:
          'Use the IQ-based version of the attacker’s skill and the applicable DX- or Per-based resistance. Resolve the resulting Feint at the table.',
      },
      {
        key: 'defensive_feint',
        name: 'Defensive Feint',
        option: 'ma_defensive_feint',
        procedure:
          'Resolve the Feint as a defensive setup. A qualifying result penalizes all applicable attack rolls, including a multiple-attack sequence.',
      },
      {
        key: 'ranged_feint',
        name: 'Ranged Feint',
        option: 'ranged_feint',
        procedure:
          'Check the applicable weapon, target awareness and contest under the campaign’s ranged Feint rule.',
      },
    ],
  },
  {
    key: 'all_out_attack',
    name: 'All-Out Attack',
    citation: 'B365',
    guidance:
      'Give up active defenses until your next maneuver. Move up to half Move, forward only, subject to the chosen option.',
    mechanics: {
      movement: { allowance: 'half', forwardOnly: true },
      defense: noDefense,
      attack: tableAttack,
    },
    requiredVariant: true,
    variants: [
      {
        key: 'melee_determined',
        name: 'Melee Determined',
        mechanics: { attack: { mode: 'melee', skillBonus: 4 } },
      },
      {
        key: 'melee_strong',
        name: 'Melee Strong',
        mechanics: { attack: { mode: 'melee', swingThrustBonus: 'all_out_strong' } },
      },
      {
        key: 'melee_double',
        name: 'Melee Double',
        procedure:
          'Make two attacks against the same foe. Use two ready weapons or one that remains ready; apply any off-hand penalty independently.',
      },
      {
        key: 'melee_feint',
        name: 'Melee Feint',
        procedure:
          'Resolve a Feint first, then attack that opponent. This Feint affects the attack in this declaration.',
      },
      {
        key: 'ranged_determined',
        name: 'Ranged Determined',
        mechanics: { attack: { mode: 'ranged', skillBonus: 1 } },
      },
      {
        key: 'suppression_fire',
        name: 'Suppression Fire',
        procedure:
          'Use a weapon with RoF 5 or more. Declare the affected area and resolve suppression under B409–410 rather than rolling this as an ordinary shot.',
      },
      {
        key: 'long',
        name: 'Long',
        option: 'ma_long_attack',
        procedure:
          'Extend an eligible melee attack by one yard. Reduce swing damage by the worse of 2 or 1 per die. Make any movement (up to half Move) before the attack; no active defenses.',
      },
      {
        key: 'slam_determined',
        name: 'Slam — Determined',
        option: 'all_out_slams',
        procedure:
          'Use the published Determined option with a slam, observing All-Out Attack movement rather than the ordinary charging allowance.',
      },
      {
        key: 'slam_strong',
        name: 'Slam — Strong',
        option: 'all_out_slams',
        procedure: 'Resolve the Strong modifier using the slam damage rule.',
      },
      {
        key: 'slam_double',
        name: 'Slam and melee attack',
        option: 'all_out_slams',
        procedure: 'Pair a single slam with the qualifying melee attack; this is not two slams.',
      },
    ],
  },
  {
    key: 'move_and_attack',
    name: 'Move and Attack',
    citation: 'B365–366',
    guidance:
      'Move and make one attack. An ordinary melee attack takes −4 and is capped at 9; a slam is an exception. A ranged attack uses the worse of −2 or Bulk and loses Aim. No Parry or retreat in the standard rule.',
    mechanics: {
      movement: full,
      attack: { mode: 'move_and_attack' },
      defense: { unavailable: ['parry'], retreat: false },
    },
    variants: [
      {
        key: 'slam',
        name: 'Slam',
        procedure:
          'Use the slam procedure instead of applying the ordinary melee penalty and skill cap.',
        mechanics: { attack: tableAttack },
      },
      {
        key: 'expanded',
        name: 'Expanded Move and Attack',
        option: 'ma_move_attack',
        mechanics: {
          defense: { unavailable: [], source: 'expanded_move_and_attack', retreat: false },
          attack: tableAttack,
        },
        procedure:
          'The attacking arm cannot Parry, an attacking shield or cloak cannot Block, and attacking with a body part other than an arm prevents Dodge. No retreat. Resolve any qualifying technique exception separately.',
      },
      {
        key: 'acrobatic',
        name: 'Acrobatic Attack',
        option: 'ma_move_attack',
        mechanics: {
          defense: { unavailable: [], source: 'expanded_move_and_attack', retreat: false },
          attack: tableAttack,
        },
        procedure:
          'Resolve the movement stunt and its attack consequences. Record the Acrobatics result before applying any eligible defense benefit.',
      },
      {
        key: 'flying',
        name: 'Flying Attack',
        option: 'ma_move_attack',
        mechanics: {
          defense: { unavailable: [], source: 'expanded_move_and_attack', retreat: false },
          attack: tableAttack,
        },
        procedure:
          'Use a qualifying flying technique. Resolve its movement, reach, skill and cap exceptions rather than substituting the standard attack calculation.',
      },
    ],
  },
  {
    key: 'all_out_defense',
    name: 'All-Out Defense',
    citation: 'B366',
    guidance: 'Choose a specific form of defense. No offensive action accompanies this maneuver.',
    mechanics: { movement: step, attack: noAttack },
    requiredVariant: true,
    variants: [
      {
        key: 'dodge',
        name: 'Increased Dodge',
        mechanics: {
          movement: { allowance: 'half' },
          defense: { bonus: { kind: 'dodge', amount: 2 } },
        },
      },
      {
        key: 'parry',
        name: 'Increased Parry',
        mechanics: { defense: { bonus: { kind: 'parry', amount: 2 } } },
      },
      {
        key: 'block',
        name: 'Increased Block',
        mechanics: { defense: { bonus: { kind: 'block', amount: 2 } } },
      },
      {
        key: 'double',
        name: 'Double Defense',
        procedure:
          'If the first legal defense fails, choose a different legal defense against the same attack. Check individual Parry sources; this is not permission to repeat the first defense.',
      },
      {
        key: 'mental',
        name: 'Mental Defense',
        option: 'mental_defense',
        procedure:
          'Add +2 to the qualifying mental resistance roll. Do not apply it to a physical active defense.',
      },
    ],
  },
  {
    key: 'concentrate',
    name: 'Concentrate',
    citation: 'B366',
    guidance:
      'Work on a mental task. A qualifying interruption calls for Will−3 before concentration is lost.',
    mechanics: { movement: step, attack: noAttack },
  },
  {
    key: 'ready',
    name: 'Ready',
    citation: 'B366',
    guidance: 'Prepare equipment or handle a physical task. Some actions need more than one Ready.',
    mechanics: { movement: step, attack: noAttack },
  },
  {
    key: 'wait',
    name: 'Wait',
    citation: 'B366, B390',
    guidance:
      'Declare an event and a response. Until it happens, do not move; after it happens, use the response’s limits. Earlier defenses can restrict the conversion.',
    mechanics: { movement: still, attack: noAttack },
  },
  {
    key: 'all_out_concentrate',
    name: 'All-Out Concentrate',
    citation: 'B575',
    option: 'all_out_concentrate',
    guidance:
      'Take a step at most and give up physical active defenses. For an eligible mental task, resolve the +1 and use Will−2 for the applicable interruption check.',
    mechanics: { movement: step, attack: noAttack, defense: noDefense },
  },
  {
    key: 'committed_attack',
    name: 'Committed Attack',
    citation: 'B575–576, MA99–100',
    option: 'committed_attack',
    guidance:
      'Commit to a ready melee attack. Record the choice of step, attacking source and attack option before resolving the surviving defenses.',
    mechanics: {
      movement: step,
      attack: tableAttack,
      defense: { source: 'committed_attack', penalty: -2, retreat: false },
    },
    requiredVariant: true,
    variants: [
      {
        key: 'determined',
        name: 'Determined',
        procedure: 'With one step, add +2 to the eligible ready melee attack.',
      },
      {
        key: 'determined_two_steps',
        name: 'Determined — Two Steps',
        mechanics: { movement: twoSteps },
        procedure:
          'Take two steps instead of one. Add +2 for Determined and subtract 2 for the extra step, for no net skill adjustment.',
      },
      {
        key: 'strong',
        name: 'Strong',
        procedure:
          'With one step, add +1 damage or +1 per two full dice, whichever is better, on an eligible ST-based attack.',
      },
      {
        key: 'strong_two_steps',
        name: 'Strong — Two Steps',
        mechanics: { movement: twoSteps },
        procedure:
          'Take two steps and apply −2 to the eligible ready melee attack. For eligible ST-based damage, add +1 or +1 per two full dice, whichever is better.',
      },
    ],
  },
  {
    key: 'defensive_attack',
    name: 'Defensive Attack',
    citation: 'B576, MA100',
    option: 'defensive_attack',
    guidance:
      'On a qualifying strike, reduce damage by the worse of 2 or 1 per die. A defensive grapple gives the target +1 to defend. With a balanced attack, choose +1 to one eligible Parry or Block; for an unbalanced weapon or a kick, use the specific defending-source rule instead (B576 or MA100).',
    mechanics: { movement: step, attack: tableAttack, defense: { source: 'table' } },
  },
];

export const maneuverByKey = new Map(MANEUVER_CATALOG.map((item) => [item.key, item]));

interface CatalogProcedure extends ManeuverProcedure {
  readonly option: CombatOptionKey;
  readonly variants?: readonly string[];
  readonly martialArtsOnly?: true;
}
const action = (
  option: CombatOptionKey,
  operation: CatalogProcedure['operation'],
  guidance: string,
): CatalogProcedure => ({ option, phase: 'action', operation, guidance });
const defense = (option: CombatOptionKey, guidance: string): CatalogProcedure => ({
  option,
  phase: 'defense',
  operation: 'defend',
  guidance,
});

const giantStep = action(
  'giant_step',
  'spend',
  'Before or after the attack, spend 1 FP to take one additional Step on a qualifying Attack or Defensive Attack. This does not turn a Step into unrestricted movement. Resolve any source-specific effort mishap at the table.',
);
const flurry = action(
  'flurry',
  'spend',
  'Choose an eligible melee Rapid Strike. Spend 1 FP for each individual strike whose Rapid Strike penalty you halve (normally −6 to −3; with Weapon Master or Trained by a Master, −3 to −1). Do not combine with another offensive extra effort on that strike.',
);

export const DEFENSE_PROCEDURES = [
  defense(
    'feverish_defense',
    'Spend 1 FP before rolling one otherwise legal active defense to add +2 to that roll. It can stack with Increased Defense; it cannot grant an unavailable defense and does not apply to Committed Attack.',
  ),
  defense(
    'restricted_firearm_dodge',
    'Before the qualifying attack, confirm the shooter and the required Dodge declaration. Check the allowed maneuver and any earlier Acrobatics or Dodge and Drop choice. Without the required declaration, do not roll this firearm Dodge.',
  ),
  defense(
    'ma_active_defenses',
    'Use the actual attack, number of earlier defenses, weapon or limb, and room to retreat. Resolve the specific defense or Riposte procedure (MA121–125); it does not restore unrelated defenses.',
  ),
  defense(
    'rapid_recovery',
    'Spend 1 FP before Parrying to allow one Parry with an eligible unbalanced attacking weapon, including after Move and Attack. Apply other defense limits; this does not allow retreat.',
  ),
] as const;

/** Optional overlays are procedures of the maneuver they modify, not declarations. */
export const MANEUVER_PROCEDURES: Readonly<Record<string, readonly CatalogProcedure[]>> = {
  aim: [
    action(
      'ma_aim',
      'choose',
      'Apply the expanded aiming conditions for the actual shooter, weapon and target.',
    ),
  ],
  attack: [
    action(
      'ma_attack',
      'choose',
      'Check whether the chosen technique allows a regular Attack and record any source-specific limits.',
    ),
    action(
      'close_contact',
      'attack',
      'Select the contact and position case; determine the allowed bonus and what defenses the target actually has.',
    ),
    action(
      'prediction_shot',
      'attack',
      'Use the optional skill trade-off against the eligible target’s Dodge only.',
    ),
    action(
      'ranged_rapid_strike',
      'attack',
      'Resolve separately penalized shots under the ranged multiple-attack limits; do not combine this substitution with Dual-Weapon Attack.',
    ),
    flurry,
    action(
      'mighty_blows',
      'spend',
      'Before one eligible basic Attack roll, spend 1 FP to add +2 damage or +1 per die, whichever is better. Do not combine with another offensive extra effort on that strike, or use it on All-Out, Move and Attack, Committed, or Defensive Attack.',
    ),
    giantStep,
    action(
      'great_lunge',
      'move',
      'Spend 1 FP on the qualifying melee attack to extend its Reach by one yard. Resolve the selected source’s reach and damage limits before rolling.',
    ),
    action(
      'ma_multiple_attacks',
      'attack',
      'Determine attack slots and substitutions before rolling. Keep sequential attacks separate from a simultaneous Dual-Weapon Attack.',
    ),
  ],
  all_out_attack: [
    {
      ...action(
        'close_contact',
        'attack',
        'For a qualifying pistol shot in contact, the Ranged Determined bonus is +4 instead of +1. Confirm weapon, relative position and contact before rolling. Do not add normal Aim; check the rule’s braced-hold exception and the target’s permitted defenses.',
      ),
      variants: ['ranged_determined'],
    },
    { ...flurry, variants: ['melee_double'] },
  ],
  defensive_attack: [giantStep],
  change_posture: [
    action(
      'ma_posture',
      'roll',
      'Check the starting posture; resolve the appropriate Acrobatics roll before treating the transition as complete.',
    ),
  ],
  evaluate: [
    action(
      'ma_evaluate',
      'resolve',
      'Use the observed opponent’s identity for the optional dealings with Feints or Deceptive Attacks. Resolve any non-combat skill use separately.',
    ),
  ],
  feint: [
    action(
      'ma_feint_observation',
      'contest',
      'Resolve whether the opponent spots the Feint and whether a specified non-combat skill may replace the usual roll.',
    ),
  ],
  ready: [
    action(
      'ma_ready',
      'ready',
      'Check the current and intended grips; changing to or from a defensive or reversed grip depends on the weapon and reach.',
    ),
    action(
      'ma_ready',
      'roll',
      'Resolve quick sheathing or multiple or unusual Fast-Draw attempts with the actual hand, posture and weapon placements.',
    ),
    action(
      'ma_ready',
      'contest',
      'When draw order matters, resolve the contest before choosing the surviving attack or defense.',
    ),
    action(
      'ma_ready',
      'ready',
      'Check distance, posture and skills before quick-readying a nearby weapon or switching weapon skills.',
    ),
  ],
  move: [
    action(
      'ma_move',
      'move',
      'Choose the traversal: slide, evade, skid, spin, swing, tic-tac, tumble, vault or dive. Resolve its terrain, required movement remaining and roll before continuing.',
    ),
    defense(
      'ma_move',
      'Against a charge, determine whether the obstacle, Parry or attempt to hold the foe at bay applies.',
    ),
  ],
  move_and_attack: [
    action(
      'heroic_charge',
      'spend',
      'Spend 1 FP on the eligible Move and Attack to avoid its usual attack penalty and skill cap. Confirm the selected source’s eligible attack and defense limits before rolling. This does not restore Parry or retreat.',
    ),
  ],
  wait: [
    {
      option: 'committed_attack',
      martialArtsOnly: true,
      phase: 'trigger',
      operation: 'convert',
      guidance:
        'When the MA108 extension applies, resolve the conversion to Committed Attack at the table. The sheet records only the standard Wait responses.',
    },
    {
      option: 'defensive_attack',
      martialArtsOnly: true,
      phase: 'trigger',
      operation: 'convert',
      guidance:
        'When the MA108 extension applies, resolve the conversion to Defensive Attack at the table. The sheet records only the standard Wait responses.',
    },
    {
      option: 'ma_stop_hit',
      phase: 'trigger',
      operation: 'contest',
      guidance:
        'Resolve both attacks and compare the required results before applying their defense consequences.',
    },
    {
      option: 'ma_cascading_waits',
      phase: 'trigger',
      operation: 'contest',
      guidance:
        'When more than one Wait qualifies, resolve which reaction takes priority from the circumstances before converting either declaration.',
    },
  ],
};
