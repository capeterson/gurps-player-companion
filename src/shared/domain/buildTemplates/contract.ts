import type {
  BuildAnswersV1,
  BuildReviewV1,
  LibraryBuildTemplateOut,
} from '../../schemas/buildTemplate.ts';
import type {
  LibraryItemOut,
  LibraryLanguageOut,
  LibrarySkillOut,
  LibrarySpellOut,
  LibraryTraitOut,
} from '../../schemas/campaignLibrary.ts';
import type { LanguageCreate } from '../../schemas/language.ts';
import type { LibraryModifierOut, LibrarySourceOut } from '../../schemas/libraryMetadata.ts';
import type { SkillCreate } from '../../schemas/skill.ts';
import type { SpellCreate } from '../../schemas/spell.ts';
import type { TraitCreate } from '../../schemas/trait.ts';
import type { CharacterDetailInput, CharacterDetailInputCharacter } from '../characterDetail.ts';

/** Authorized, same-campaign rows only. Items are pricing dependencies, not buys. */
export interface BuildCatalog {
  readonly sources: readonly LibrarySourceOut[];
  readonly modifiers: readonly LibraryModifierOut[];
  readonly traits: readonly LibraryTraitOut[];
  readonly skills: readonly LibrarySkillOut[];
  readonly spells: readonly LibrarySpellOut[];
  readonly languages: readonly LibraryLanguageOut[];
  readonly items: readonly LibraryItemOut[];
}

export interface BuildEvaluationInput {
  readonly template: LibraryBuildTemplateOut;
  readonly answers: BuildAnswersV1;
  readonly sheet: CharacterDetailInput & {
    character: CharacterDetailInputCharacter & { campaignId: string; earnedPoints: number };
    campaign: NonNullable<CharacterDetailInput['campaign']>;
  };
  readonly catalog: BuildCatalog;
  readonly enforceAttributeCaps: boolean;
  /** Matches direct skill purchases: only a campaign owner grants new GM permissions. */
  readonly isCampaignOwner?: boolean;
  /** False means missing data cannot be interpreted as an empty sheet or library. */
  readonly complete: boolean;
  /** Stable for this application, including recomputation under lock. No random
   * IDs inside the evaluator. Keys are the selected answer ID or fixed node ID. */
  readonly createId: (nodeId: string, answerId?: string) => string;
}

type PurchasedStats = Pick<
  CharacterDetailInputCharacter,
  | 'st'
  | 'dx'
  | 'iq'
  | 'ht'
  | 'hpMod'
  | 'willMod'
  | 'perMod'
  | 'fpMod'
  | 'speedQuarterMod'
  | 'moveMod'
>;
type Purchase = {
  trait: TraitCreate;
  skill: SkillCreate;
  spell: SpellCreate;
  language: LanguageCreate;
};
/** Internal projection only. Update bodies describe the complete retained
 * purchase, including notes. Never accept a projection from an Apply caller. */
export type BuildWrite =
  | { kind: 'stats'; values: Partial<PurchasedStats> }
  | {
      [K in keyof Purchase]: { kind: K; id: string } & (
        | { operation: 'create' | 'update'; value: Purchase[K] }
        | { operation: 'delete' }
      );
    }[keyof Purchase];

export type BuildEvaluation =
  | {
      review: Extract<BuildReviewV1, { state: 'ready' }>;
      writes: readonly [BuildWrite, ...BuildWrite[]];
    }
  | { review: Exclude<BuildReviewV1, { state: 'ready' }>; writes: readonly [] };

/** Pure and deterministic. Recompute all matches, policy and costs on both
 * sides of sync. Only a ready result can produce writes; consent is checked
 * separately on the command bound to that exact review. */
export type EvaluateBuildTemplate = (input: BuildEvaluationInput) => BuildEvaluation;
