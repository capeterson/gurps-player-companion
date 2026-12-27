/**
 * Shared shape for "open the roll sheet for X" requests, passed down
 * from the combat tab to every card and up from RollableRow taps.
 */

import type { DamageDice } from '../../../../shared/constants/damage.ts';
import type { HitLocation } from '../../../../shared/constants/hitLocations.ts';
import type { ManaLevel } from '../../../../shared/constants/magic.ts';
import type { ResolvedRangedRange } from '../../../../shared/domain/rangedRange.ts';
import type { RollNumbers } from '../../../../shared/domain/rollSituations.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import type { SkillAction } from '../../../../shared/schemas/skillProcedures.ts';

export interface RollPreset {
  readonly label: string;
  /** Signed modifier this preset contributes to the roll's target. */
  readonly mod: number;
}

/** Payload turning a RollRequest into a damage roll (NdM+adds, no target). */
export interface DamageRollSpec {
  readonly dice: DamageDice;
  /** When B269 is enabled, retain all pre-conversion adds for situational changes. */
  readonly unconvertedDice?: DamageDice;
  readonly damageType: string | null;
  readonly armorDivisor: string | null;
}

export interface AttackRollSpec {
  readonly ranged: boolean;
  readonly range: ResolvedRangedRange | null;
  readonly accuracy: number;
  readonly canTargetVitals: boolean;
  readonly defaultLocation?: HitLocation;
  /** Final cap after every roll, situation, aim and range adjustment. */
  readonly skillCap?: number;
  readonly preventsAim?: boolean;
}

/** What a roll is made with, worked out from one state of the sheet. */
export interface SheetNumbers extends RollNumbers {
  readonly attack?: AttackRollSpec;
  readonly damage?: DamageRollSpec | null;
  readonly blocked?: string | undefined;
}

export interface RollRequest {
  /** Snapshot of the declaration when this attack, damage or defense was opened. */
  readonly maneuverIdentity?: string | null;
  /** A source outside the live sheet, e.g. incoming attack location, still matches. */
  readonly isCurrent?: () => boolean;
  /** Defense rolls may continue a failed check into the incoming-damage dialog. */
  readonly onIncomingDamage?: () => void;
  /** A successful defense resolves the incoming attack. Keep its result, but do not roll it again. */
  readonly onDefenseSucceeded?: () => void;
  /** The same roll on another state of the sheet, so situations can be offered. */
  readonly from?: (detail: CharacterDetail) => SheetNumbers;
  /** An active defense uses half a skill; it is not a roll of that skill. */
  readonly defense?: true;
  /** What is pressed in an attack stays pressed in the damage roll of the same name. */
  readonly carries?: string;
  readonly action?: SkillAction;
  /** Spell checks apply the ambient mana's failure consequences. */
  readonly spellManaLevel?: ManaLevel;
  readonly label: string;
  /** Ignored when `damage` is present. Null while only a situation gives a level. */
  readonly baseTarget: number | null;
  readonly presets?: readonly RollPreset[];
  readonly attack?: AttackRollSpec;
  /** Present => the sheet rolls damage dice instead of 3d6-vs-target. */
  readonly damage?: DamageRollSpec;
}
