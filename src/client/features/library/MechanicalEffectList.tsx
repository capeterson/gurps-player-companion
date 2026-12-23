import type { TraitEffect } from '../../../shared/schemas/effects.ts';
import { effectPreview } from './EffectsEditor.tsx';

export function MechanicalEffectList({ effects }: { effects: readonly TraitEffect[] }) {
  if (!effects.length) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-xs text-base-content/70">
      {effects.map((effect, index) => (
        <li key={`${effect.target}-${index}`}>• {effectPreview(effect)}</li>
      ))}
    </ul>
  );
}
