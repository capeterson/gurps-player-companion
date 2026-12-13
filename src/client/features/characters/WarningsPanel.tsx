import type { ReactNode } from 'react';
import { getWarningLabel } from '../../../shared/domain/warnings.ts';
import { FoldSection } from '../../components/ui/FoldSection.tsx';
import { WarningBanner } from '../../components/ui/WarningBanner.tsx';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFieldFlash } from '../../hooks/useFieldFlash.ts';
import { makeFlashKey } from '../../sync/flashBus.ts';
import { enqueueFieldPatch } from '../../sync/outbox.ts';
import { InventoryAnchorLink } from './InventoryAnchorLink.tsx';
import { SheetAnchorLink } from './SheetAnchorLink.tsx';
import type { SheetTab } from './SheetNavigation.tsx';
import type { EffectAwareCharacterDetail } from './useCharacterDetail.ts';

type WarningCharacter = Pick<EffectAwareCharacterDetail, 'id' | 'warnings' | 'dismissedWarnings'>;
type SheetWarning = WarningCharacter['warnings'][number];

// Unknown codes, like build advisories, belong on Overview until we know what they affect.
function affectsTab(code: string, tab: SheetTab): boolean {
  switch (code) {
    case 'inventory.armor_layer_dx':
      return tab === 'Skills' || tab === 'Combat' || tab === 'Inventory';
    case 'inventory.armor_layers':
    case 'encumbrance.heavy':
    case 'encumbrance.x-heavy':
    case 'encumbrance.over_carry_cap':
      return tab === 'Combat' || tab === 'Inventory';
    default:
      return false;
  }
}

function warningTitle(code: string) {
  const label = getWarningLabel(code);
  const attribute =
    /^(?:attr\.(st|dx|iq|ht)\.(?:below_minimum|very_high)|(hp|fp)\.mod_out_of_range)$/.exec(code);
  const axis = attribute?.[1] ?? attribute?.[2];
  return axis ? (
    <SheetAnchorLink kind="attribute" id={axis.toUpperCase()} className="link link-primary">
      {label}
    </SheetAnchorLink>
  ) : (
    label
  );
}

function warningMessage({ message, inventoryLinks }: SheetWarning): ReactNode {
  if (!inventoryLinks?.length) return message;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { id, start, end } of inventoryLinks) {
    parts.push(
      message.slice(cursor, start),
      <InventoryAnchorLink key={start} itemId={id} className="link link-primary">
        {message.slice(start, end)}
      </InventoryAnchorLink>,
    );
    cursor = end;
  }
  parts.push(message.slice(cursor));
  return parts;
}

export function WarningsPanel({
  character,
  canWrite,
  tab,
}: {
  character: WarningCharacter;
  canWrite: boolean;
  tab: SheetTab;
}) {
  const flashKey = makeFlashKey('character', character.id, 'dismissedWarnings');
  const flash = useFieldFlash(flashKey);
  const overview = tab === 'Overview';
  const warnings = overview
    ? character.warnings
    : character.warnings.filter(({ code }) => affectsTab(code, tab));
  const showDismissed = overview && canWrite && character.dismissedWarnings.length > 0;
  if (!warnings.length && !showDismissed) return null;

  function setDismissed(code: string, dismissed: boolean) {
    const current = new Set(character.dismissedWarnings);
    if (dismissed) current.add(code);
    else current.delete(code);
    void enqueueFieldPatch({
      entityClass: 'character',
      entityId: character.id,
      fieldPath: 'dismissedWarnings',
      attemptedValue: [...current],
      humanName: 'dismissed warnings',
      flashKey,
    });
  }

  const content = (
    <section
      aria-label="Character warnings"
      className={`min-w-0 space-y-2 ${DRAFT_FIELD_CLASS}`}
      data-flashing={flash['data-flashing']}
      data-flash-parity={flash['data-flash-parity']}
    >
      {warnings.length > 0 && (
        <ul className="space-y-2">
          {warnings.map((warning) => (
            <li key={warning.code}>
              <WarningBanner
                compact={!overview}
                severity={warning.severity === 'warn' ? 'warn' : 'info'}
                title={overview && warningTitle(warning.code)}
                onDismiss={canWrite ? () => setDismissed(warning.code, true) : undefined}
              >
                {warningMessage(warning)}
              </WarningBanner>
            </li>
          ))}
        </ul>
      )}
      {showDismissed && (
        <details className="text-xs">
          <summary className="cursor-pointer text-base-content/60">
            {character.dismissedWarnings.length} dismissed
          </summary>
          <ul className="mt-1 space-y-1">
            {character.dismissedWarnings.map((code) => (
              <li key={code} className="flex items-center justify-between gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere] text-base-content/60">
                  {getWarningLabel(code)}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs shrink-0"
                  onClick={() => setDismissed(code, false)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
  return overview ? (
    <FoldSection
      preferenceKey={`${character.id}:warnings`}
      title="Warnings"
      summary={`${warnings.length} active`}
    >
      {content}
    </FoldSection>
  ) : (
    content
  );
}
