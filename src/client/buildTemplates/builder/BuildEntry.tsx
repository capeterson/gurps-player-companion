/** The way into the builder from the sheet's Points card. */
import { Link } from 'react-router-dom';
import { useDraftSummaries } from '../../drafts/useDraftIndicators.ts';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFieldFlash } from '../../hooks/useFieldFlash.ts';
import { makeFlashKey } from '../../sync/flashBus.ts';
import { BUILD_DRAFT_KIND } from '../drafts/draftScope.ts';

export function BuildEntry({ characterId }: { characterId: string }) {
  const resume = (useDraftSummaries({ characterId, kind: BUILD_DRAFT_KIND })?.length ?? 0) > 0;
  // A refused build pulses here as well as on the values it restores.
  const { flashing: _, ...flash } = useFieldFlash(
    makeFlashKey('character_build_application', characterId, 'entry'),
  );
  return (
    <Link
      to={`/characters/${characterId}/build`}
      className={`btn btn-sm btn-soft self-start ${resume ? 'btn-primary' : ''} ${DRAFT_FIELD_CLASS}`}
      {...flash}
    >
      {resume ? 'Resume build' : 'Build from template'}
    </Link>
  );
}
