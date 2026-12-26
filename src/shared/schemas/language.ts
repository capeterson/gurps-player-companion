import { z } from 'zod';
import { patchOf, timestamps, uuid } from './common.ts';

/**
 * Spoken / written fluency levels (Basic Set p. 23-24).
 *
 * `'n/a'` covers sign languages and other tongues that have no written
 * form at all — distinct from `'none'` ("this character can't read it"),
 * which is a statement about the character rather than the language.
 */
export const FLUENCY_LEVELS = ['none', 'broken', 'accented', 'native', 'n/a'] as const;
export const fluencyLevel = z.enum(FLUENCY_LEVELS);
export type FluencyLevel = z.infer<typeof fluencyLevel>;

/** Human labels for the fluency dropdowns. */
export const FLUENCY_LABELS: Record<FluencyLevel, string> = {
  none: 'None',
  broken: 'Broken',
  accented: 'Accented',
  native: 'Native',
  'n/a': 'N/A',
};

/**
 * Point cost of each half of a language: the book's 0/2/4/6 comprehension
 * costs split evenly between speech (or signing) and literacy (B24). A sign
 * language has only the first half; its written fluency is `'n/a'`.
 */
export const SPOKEN_POINTS: Record<FluencyLevel, number> = {
  none: 0,
  broken: 1,
  accented: 2,
  native: 3,
  'n/a': 0,
};
export const WRITTEN_POINTS: Record<FluencyLevel, number> = SPOKEN_POINTS;

/** The free native tongue, deducted once per half (B23). */
export const NATIVE_ALLOWANCE_PER_HALF = 3;
/** Below this IQ there is no free native tongue and no language learning (B23). */
export const LANGUAGE_MIN_IQ = 6;
/** A native speaker who understands nothing: both free halves, unused. */
export const LANGUAGE_MIN_POINTS = -6;
export const LANGUAGE_MAX_POINTS = 100;

/** B25 allows signed and written native halves on separate rows only with
 * Deafness or Mute, whether personal or part of the permanent racial profile. */
export function allowsSplitNativeTongue(traits: readonly { kind: string; name: string }[]) {
  return traits.some((t) => t.kind === 'disadvantage' && /\b(deafness|mute)\b/i.test(t.name));
}

/** Which halves of the free native allowance a language entry claims. */
export interface NativeAllowance {
  spoken?: boolean;
  written?: boolean;
}

/**
 * Point cost of a spoken/written fluency pair, less any claimed native
 * allowance. Illiteracy in the native tongue is therefore −3. The UI seeds
 * the `points` input from this, but the stored value is always whatever the
 * player put in the field — house rules and saved prices win.
 */
export function computeLanguagePoints(
  spoken: FluencyLevel,
  written: FluencyLevel,
  native: NativeAllowance = {},
): number {
  const half = (level: FluencyLevel, points: number, claimed: boolean | undefined) =>
    points - (claimed && level !== 'n/a' ? NATIVE_ALLOWANCE_PER_HALF : 0);
  return (
    half(spoken, SPOKEN_POINTS[spoken], native.spoken) +
    half(written, WRITTEN_POINTS[written], native.written)
  );
}

/**
 * Halves of the native allowance that saved entries have already used: those
 * priced below their list cost. A sign language uses only the first half, so a
 * written language can still claim the second with Deafness or Mute (B25).
 */
export function usedNativeAllowance(
  languages: readonly {
    spokenFluency: FluencyLevel;
    writtenFluency: FluencyLevel;
    points: number;
  }[],
): Required<NativeAllowance> {
  const used = { spoken: false, written: false };
  for (const language of languages) {
    const { spokenFluency, writtenFluency } = language;
    const discount = computeLanguagePoints(spokenFluency, writtenFluency) - language.points;
    if (discount >= 2 * NATIVE_ALLOWANCE_PER_HALF) return { spoken: true, written: true };
    if (discount < NATIVE_ALLOWANCE_PER_HALF) continue;
    // Two discounted rows consume both halves, even when a regular language
    // also has paid spoken proficiency that obscures its written discount.
    if (used.spoken || used.written) return { spoken: true, written: true };
    if (writtenFluency === 'n/a' || spokenFluency !== 'none') used.spoken = true;
    else used.written = true;
  }
  return used;
}

export const languageOut = z.object({
  id: uuid,
  characterId: uuid,
  name: z.string().min(1).max(160),
  spokenFluency: fluencyLevel,
  writtenFluency: fluencyLevel,
  points: z.number().int().min(LANGUAGE_MIN_POINTS).max(LANGUAGE_MAX_POINTS),
  notes: z.string().max(20_000).nullable(),
  libraryLanguageId: uuid.nullable(),
  ...timestamps,
});

export const languageCreate = z.object({
  name: z.string().min(1).max(160).trim(),
  spokenFluency: fluencyLevel.default('none'),
  writtenFluency: fluencyLevel.default('none'),
  points: z.number().int().min(LANGUAGE_MIN_POINTS).max(LANGUAGE_MAX_POINTS).default(0),
  notes: z.string().max(20_000).nullable().optional(),
  libraryLanguageId: uuid.nullable().optional(),
});

export const languageUpdate = patchOf(languageCreate);

export type LanguageOut = z.infer<typeof languageOut>;
export type LanguageCreate = z.infer<typeof languageCreate>;
export type LanguageUpdate = z.infer<typeof languageUpdate>;
