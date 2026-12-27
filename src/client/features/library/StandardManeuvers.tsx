import { type CombatOptions, combatOptionCitation } from '../../../shared/domain/combatOptions.ts';
import { MANEUVER_MOVEMENT_NAMES } from '../../../shared/domain/entryText/maneuvers.ts';
import { type CatalogVariant, MANEUVER_CATALOG } from '../../../shared/domain/maneuverCatalog.ts';
import { catalogOptionAvailable, maneuverProcedures } from '../../../shared/domain/maneuvers.ts';
import type { ManeuverMechanics, ManeuverProcedure } from '../../../shared/schemas/maneuver.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';

export const STANDARD_MANEUVERS = 'Standard';

interface StandardManeuver {
  id: string;
  name: string;
  source: string;
  description: string;
  mechanics: ManeuverMechanics;
  variants?: readonly CatalogVariant[] | undefined;
  procedures: ManeuverProcedure[];
}

export function standardManeuvers(options: CombatOptions | undefined): StandardManeuver[] {
  return MANEUVER_CATALOG.flatMap((maneuver) => {
    const source = maneuver.option ? options?.[maneuver.option] : undefined;
    if (!catalogOptionAvailable(maneuver, options)) return [];
    return [
      {
        id: `standard:${maneuver.key}`,
        name: maneuver.name,
        source:
          maneuver.option && source
            ? (combatOptionCitation(maneuver.option, source) ?? maneuver.citation)
            : maneuver.citation,
        description: maneuver.guidance,
        mechanics: maneuver.mechanics,
        variants: maneuver.variants?.filter((variant) => catalogOptionAvailable(variant, options)),
        procedures: maneuverProcedures(maneuver.key, options).map(
          ({ option: _option, optionLabel, citation, ...procedure }) => ({
            ...procedure,
            guidance: `${optionLabel} (${citation}): ${procedure.guidance}`,
          }),
        ),
      },
    ];
  });
}

export function StandardManeuverGroup({
  rows,
  openId,
  folded,
  onFold,
  onOpen,
  campaignNames,
}: {
  rows: readonly StandardManeuver[];
  openId: string | null;
  folded: boolean | null;
  onFold: () => void;
  onOpen: (id: string) => void;
  campaignNames: ReadonlySet<string>;
}) {
  return (
    <section aria-label={STANDARD_MANEUVERS}>
      <h3 className="library-group-heading">
        {folded === null ? (
          <span className="flex min-h-9 items-center text-sm font-semibold">
            {STANDARD_MANEUVERS}
          </span>
        ) : (
          <button
            type="button"
            className="flex min-h-9 w-full items-center gap-2 text-left"
            aria-expanded={!folded}
            onClick={onFold}
          >
            <AppIcon name={folded ? 'chevronRight' : 'chevronDown'} size={14} />
            <span className="text-sm font-semibold">{STANDARD_MANEUVERS}</span>
            {folded && <span className="num text-sm">{rows.length}</span>}
          </button>
        )}
      </h3>
      {!folded && (
        <ul>
          {rows.map((row) => {
            const open = row.id === openId;
            const movement = row.mechanics.movement;
            const collision = campaignNames.has(row.name.toLocaleLowerCase());
            const summary = collision
              ? row.source
              : movement
                ? MANEUVER_MOVEMENT_NAMES[movement.allowance]
                : '';
            return (
              <li
                key={row.id}
                id={`library-entry-${row.id}`}
                className={`library-entry-row relative flex min-w-0 items-center gap-2 border-b border-base-300/60 px-3 py-1.5 last:border-b-0 ${open ? 'bg-primary/10' : 'hover:bg-base-200'}`}
              >
                <button
                  type="button"
                  aria-label={collision ? `${row.name} (Standard, ${row.source})` : row.name}
                  aria-current={open || undefined}
                  aria-describedby={summary ? `library-summary-${row.id}` : undefined}
                  className="min-h-8 min-w-0 flex-1 text-left after:absolute after:inset-0"
                  onClick={() => onOpen(row.id)}
                >
                  <span className="block font-medium [overflow-wrap:anywhere]">{row.name}</span>
                  {summary && (
                    <small
                      id={`library-summary-${row.id}`}
                      className="block text-sm text-base-content/75 [overflow-wrap:anywhere]"
                    >
                      {summary}
                    </small>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
