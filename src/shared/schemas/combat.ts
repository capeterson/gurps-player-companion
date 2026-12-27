import { z } from 'zod';
import { POSTURES } from '../constants/combat.ts';
import { timestamps, uuid } from './common.ts';
import { maneuverIntent, maneuverSelection } from './maneuver.ts';

export const postureEnum = z.enum(POSTURES);

export const combatStateOut = z.object({
  id: uuid,
  characterId: uuid,
  currentHp: z.number().int(),
  currentFp: z.number().int(),
  conditions: z.array(z.string().min(1).max(80)),
  maneuver: z.string().max(80).nullable(),
  maneuverSelection: maneuverSelection.nullable().optional(),
  /** The current maneuver cannot be shared with this viewer. */
  maneuverWithheld: z.boolean().optional(),
  posture: postureEnum,
  ...timestamps,
});

export const combatStateUpdate = z
  .object({
    currentHp: z.number().int().min(-1000).max(1000),
    currentFp: z.number().int().min(-1000).max(1000),
    conditions: z.array(z.string().min(1).max(80)).max(64),
    maneuver: z.string().trim().max(80).nullable(),
    maneuverSelection: maneuverIntent,
    posture: postureEnum,
  })
  .partial()
  .refine(
    ({ maneuver, maneuverSelection }) => maneuver === undefined || maneuverSelection === undefined,
    {
      message: 'Send a maneuver declaration or legacy text, not both.',
      path: ['maneuverSelection'],
    },
  );

export type CombatStateOut = z.infer<typeof combatStateOut>;
export type CombatStateUpdate = z.infer<typeof combatStateUpdate>;
