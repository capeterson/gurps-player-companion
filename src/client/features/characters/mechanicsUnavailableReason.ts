import type { UnavailableMechanics } from './joinCharacterMechanics.ts';
import type { EffectAwareCharacterDetail } from './useCharacterDetail.ts';

/** Local calculation blockers, with the owned entry names rather than source IDs. */
export function mechanicsUnavailableReason(character: EffectAwareCharacterDetail): string {
  return mechanicsUnavailableParts(character)
    .map((part) => (typeof part === 'string' ? part : part.name))
    .join('');
}

export function mechanicsUnavailableParts(character: EffectAwareCharacterDetail) {
  const parts: (string | UnavailableMechanics)[] = [];
  if (character.libraryEffectsKnown === false) {
    const entries = character.unavailableMechanics;
    parts.push('Linked rules are unavailable');
    if (entries?.length) {
      for (const [index, entry] of entries.entries()) {
        parts.push(`${index ? ', ' : ' for '}${entry.kind} “`, entry, '”');
      }
    }
    parts.push('.');
  }
  if (character.houseRulesKnown === false) {
    if (parts.length) parts.push(' ');
    parts.push('Campaign house rules are unavailable.');
  }
  return parts;
}
