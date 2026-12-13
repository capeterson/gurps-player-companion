import { SheetAnchorLink } from './SheetAnchorLink.tsx';
import { mechanicsUnavailableParts } from './mechanicsUnavailableReason.ts';
import type { EffectAwareCharacterDetail } from './useCharacterDetail.ts';

export function MechanicsUnavailable({
  character,
  linkTraits = false,
}: {
  character: EffectAwareCharacterDetail;
  linkTraits?: boolean;
}) {
  return (
    <p className="alert alert-warning min-w-0" role="alert">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {mechanicsUnavailableParts(character).map((part) => {
          if (typeof part === 'string') return part;
          // The sheet keeps Traits accessible during a hold, but Skills cannot render yet.
          if (!linkTraits || part.kind !== 'trait') return part.name;
          return (
            <SheetAnchorLink key={part.id} kind="trait" id={part.id} className="link">
              {part.name}
            </SheetAnchorLink>
          );
        })}{' '}
        Calculated stats and rolls are paused until their definitions sync. Reconnect to load them;
        a missing library entry may need the GM's attention.
      </span>
    </p>
  );
}
