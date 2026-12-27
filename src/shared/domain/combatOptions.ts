export type CombatOptionSource = 'revised' | 'martial_arts';
export type CombatOptionGroup =
  | 'Revised maneuvers'
  | 'Ranged options'
  | 'Combat extra effort'
  | 'Martial Arts';

export interface CombatOption {
  readonly label: string;
  readonly group: CombatOptionGroup;
  readonly sources: Readonly<Partial<Record<CombatOptionSource, string>>>;
}

/** A stored choice names one rules source, not a toggle for the entire book. */
export const COMBAT_OPTIONS = {
  all_out_slams: {
    label: 'All-Out Attack with Slams',
    group: 'Revised maneuvers',
    sources: { revised: 'B575', martial_arts: 'MA98' },
  },
  all_out_concentrate: {
    label: 'All-Out Concentrate',
    group: 'Revised maneuvers',
    sources: { revised: 'B575' },
  },
  mental_defense: {
    label: 'All-Out Defense: Mental Defense',
    group: 'Revised maneuvers',
    sources: { revised: 'B575' },
  },
  committed_attack: {
    label: 'Committed Attack',
    group: 'Revised maneuvers',
    sources: { revised: 'B575–576', martial_arts: 'MA99–100' },
  },
  defensive_attack: {
    label: 'Defensive Attack',
    group: 'Revised maneuvers',
    sources: { revised: 'B576', martial_arts: 'MA100' },
  },
  close_contact: {
    label: 'Close-Contact Shots',
    group: 'Ranged options',
    sources: { revised: 'B576' },
  },
  restricted_firearm_dodge: {
    label: 'Restricted Dodge Against Firearms',
    group: 'Ranged options',
    sources: { revised: 'B577' },
  },
  ranged_feint: {
    label: 'Ranged Feint',
    group: 'Ranged options',
    sources: { revised: 'B577', martial_arts: 'MA121' },
  },
  prediction_shot: {
    label: 'Prediction Shot',
    group: 'Ranged options',
    sources: { revised: 'B577' },
  },
  ranged_rapid_strike: {
    label: 'Ranged Rapid Strike',
    group: 'Ranged options',
    sources: { revised: 'B577' },
  },
  flurry: { label: 'Flurry of Blows', group: 'Combat extra effort', sources: { revised: 'B357' } },
  feverish_defense: {
    label: 'Feverish Defense',
    group: 'Combat extra effort',
    sources: { revised: 'B357' },
  },
  mighty_blows: {
    label: 'Mighty Blows',
    group: 'Combat extra effort',
    sources: { revised: 'B357' },
  },
  giant_step: {
    label: 'Giant Step',
    group: 'Combat extra effort',
    sources: { revised: 'B571', martial_arts: 'MA131' },
  },
  great_lunge: {
    label: 'Great Lunge',
    group: 'Combat extra effort',
    sources: { revised: 'B571', martial_arts: 'MA131' },
  },
  heroic_charge: {
    label: 'Heroic Charge',
    group: 'Combat extra effort',
    sources: { revised: 'B571', martial_arts: 'MA131' },
  },
  rapid_recovery: {
    label: 'Rapid Recovery',
    group: 'Combat extra effort',
    sources: { revised: 'B571', martial_arts: 'MA131' },
  },
  ma_aim: { label: 'Expanded Aim', group: 'Martial Arts', sources: { martial_arts: 'MA97' } },
  ma_long_attack: {
    label: 'All-Out Attack: Long',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA97–98' },
  },
  ma_attack: { label: 'Expanded Attack', group: 'Martial Arts', sources: { martial_arts: 'MA98' } },
  ma_posture: {
    label: 'Acrobatic posture changes',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA98–99' },
  },
  ma_evaluate: {
    label: 'Expanded Evaluate',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA100' },
  },
  ma_beat: { label: 'Beat', group: 'Martial Arts', sources: { martial_arts: 'MA100–101' } },
  ma_ruse: { label: 'Ruse', group: 'Martial Arts', sources: { martial_arts: 'MA101' } },
  ma_defensive_feint: {
    label: 'Defensive Feint',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA101' },
  },
  ma_feint_observation: {
    label: 'Spotting and other skills for feints',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA101' },
  },
  ma_ready: {
    label: 'Expanded Ready',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA101–104' },
  },
  ma_move: {
    label: 'Acrobatic movement',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA105–107' },
  },
  ma_move_attack: {
    label: 'Expanded Move and Attack',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA107' },
  },
  ma_stop_hit: { label: 'Stop Hit', group: 'Martial Arts', sources: { martial_arts: 'MA108' } },
  ma_cascading_waits: {
    label: 'Cascading Waits',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA108' },
  },
  ma_active_defenses: {
    label: 'Expanded active defenses',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA121–125' },
  },
  ma_multiple_attacks: {
    label: 'Expanded multiple attacks',
    group: 'Martial Arts',
    sources: { martial_arts: 'MA126–128' },
  },
} as const satisfies Record<string, CombatOption>;

export type CombatOptionKey = keyof typeof COMBAT_OPTIONS;
export type CombatOptions = Partial<Record<CombatOptionKey, CombatOptionSource>>;
export const combatOptionKeys = Object.keys(COMBAT_OPTIONS) as [
  CombatOptionKey,
  ...CombatOptionKey[],
];

export function combatOptionCitation(key: CombatOptionKey, source: CombatOptionSource) {
  const option: CombatOption = COMBAT_OPTIONS[key];
  return option.sources[source];
}
