import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { getWarningLabel } from '../../../shared/domain/warnings.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { FoldSection } from '../../components/ui/FoldSection.tsx';
import { WarningBanner } from '../../components/ui/WarningBanner.tsx';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFieldFlash } from '../../hooks/useFieldFlash.ts';
import { useToasts } from '../../lib/toast.tsx';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { makeFlashKey } from '../../sync/flashBus.ts';
import { enqueueFieldPatch } from '../../sync/outbox.ts';
import { InventoryAnchorLink } from './InventoryAnchorLink.tsx';
import { SheetAnchorLink } from './SheetAnchorLink.tsx';
import type { SheetTab } from './SheetNavigation.tsx';
import { usePermanentlyDismissedWarnings } from './permanentlyDismissedWarnings.ts';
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
  phone,
}: {
  character: WarningCharacter;
  canWrite: boolean;
  tab: SheetTab;
  /** Show an icon that expands into the section, instead of the section itself. */
  phone: boolean;
}) {
  const flashKey = makeFlashKey('character', character.id, 'dismissedWarnings');
  const flash = useFieldFlash(flashKey);
  const toasts = useToasts();
  const { codes: permanentlyDismissed, setPermanentlyDismissed } = usePermanentlyDismissedWarnings(
    readUserIdFromToken(),
    character.id,
  );
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  // The icon and the section heading replace each other; keep focus on whichever remains.
  const toggle = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const dismissedSummary = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after the swap that `expanded` causes.
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggle.current?.focus({ preventScroll: true });
  }, [expanded]);

  const overview = tab === 'Overview';
  const warnings = character.warnings.filter(
    ({ code }) => !permanentlyDismissed.has(code) && (overview || affectsTab(code, tab)),
  );
  const dismissed =
    overview && canWrite
      ? character.dismissedWarnings.filter((code) => !permanentlyDismissed.has(code))
      : [];
  if (!warnings.length && !dismissed.length) return null;

  function setPhoneExpanded(next: boolean) {
    toggled.current = true;
    setExpanded(next);
  }

  function dismissPermanently(code: string) {
    const label = getWarningLabel(code);
    if (!setPermanentlyDismissed(code, true)) {
      toasts.push(`Couldn't permanently dismiss “${label}” — browser storage is unavailable`, {
        kind: 'error',
      });
      return;
    }
    toasts.push(`Permanently dismissed “${label}”`, {
      kind: 'success',
      durationMs: 15_000,
      action: {
        label: 'Undo',
        onClick: () => {
          if (setPermanentlyDismissed(code, false)) return;
          toasts.push(`Couldn't restore “${label}” — browser storage is unavailable`, {
            kind: 'error',
          });
        },
      },
    });
    // The pressed button left with its row; continue from the nearest remaining control.
    requestAnimationFrame(() => (dismissedSummary.current ?? toggle.current)?.focus());
  }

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

  if (phone && !expanded) {
    const summary = [
      warnings.length > 0 && `${warnings.length} active`,
      dismissed.length > 0 && `${dismissed.length} dismissed`,
    ]
      .filter(Boolean)
      .join(', ');
    const tone = warnings.some(({ severity }) => severity === 'warn')
      ? 'text-warning'
      : warnings.length > 0
        ? 'text-info'
        : 'text-muted';
    return (
      <button
        ref={toggle}
        type="button"
        className={`btn btn-ghost btn-sm min-h-11 min-w-11 shrink-0 gap-1 px-2 ${tone} ${DRAFT_FIELD_CLASS}`}
        aria-label={`Warnings: ${summary}`}
        aria-expanded={false}
        data-flashing={flash['data-flashing']}
        data-flash-parity={flash['data-flash-parity']}
        onClick={() => setPhoneExpanded(true)}
      >
        <AppIcon name="warning" />
        {warnings.length > 0 && <span className="num text-base-content">{warnings.length}</span>}
      </button>
    );
  }

  const content = (
    <section
      aria-label="Character warnings"
      className={`w-full min-w-0 space-y-2 ${DRAFT_FIELD_CLASS}`}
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
      {dismissed.length > 0 && (
        <details className="text-xs">
          <summary ref={dismissedSummary} className="cursor-pointer text-base-content/60">
            {dismissed.length} dismissed
          </summary>
          <ul className="mt-1 space-y-1">
            {dismissed.map((code) => (
              <li key={code} className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="min-w-0 [overflow-wrap:anywhere] text-base-content/60">
                  {getWarningLabel(code)}
                </span>
                <span className="ml-auto flex shrink-0 gap-2">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setDismissed(code, false)}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => dismissPermanently(code)}
                  >
                    Permanently dismiss
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
  if (phone) {
    return (
      <section className="card fold-section w-full min-w-0">
        <h2 className="fold-band">
          <button
            ref={toggle}
            type="button"
            className="fold-heading w-full"
            aria-expanded={true}
            aria-controls={bodyId}
            onClick={() => setPhoneExpanded(false)}
          >
            <span aria-hidden="true" className="text-muted">
              <AppIcon name="chevronDown" size={16} />
            </span>
            <span className="label-eyebrow">Warnings</span>
          </button>
        </h2>
        <div id={bodyId} className="fold-body">
          {content}
        </div>
      </section>
    );
  }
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
