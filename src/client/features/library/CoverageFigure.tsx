import { useEffect, useRef } from 'react';
import { HIT_LOCATIONS, locationLabel } from '../../../shared/constants/hitLocations.ts';
import { armorCoversLocation } from '../../../shared/domain/armorDr.ts';
import { readCoverage, writeCoverage } from '../../../shared/domain/entryText/items/armor.ts';
import { type ArmorData, armorData } from '../../../shared/schemas/inventory.ts';
import { HitLocationMap } from '../characters/sections/combat/ArmorLocationMap.tsx';
import { ArmorFacingChoice } from '../characters/sections/inventory/ArmorFields.tsx';

const ORDER: Readonly<Record<string, number>> = Object.fromEntries(
  HIT_LOCATIONS.map((location, index) => [location, index]),
);
const NOTHING = armorData.parse({});
const VITALS = ['vitals'];

/** The body the Covers line describes. Text and figure change each other. */
export function CoverageFigure({
  text,
  onChange,
}: {
  text: string;
  onChange: (text: string) => void;
}) {
  const figure = useRef<HTMLDivElement>(null);
  // The line stays in view: only as much of the figure as fits below it is revealed.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const box = figure.current?.getBoundingClientRect();
      const line = figure.current?.parentElement?.closest('.library-line')?.getBoundingClientRect();
      if (!box || !line) return;
      const workspace = figure.current?.closest('.library-page');
      const bar = workspace?.querySelector('.library-entry-bar, .library-controls:not([hidden])');
      const viewport = window.visualViewport;
      const top = Math.max(viewport?.offsetTop ?? 0, bar?.getBoundingClientRect().bottom ?? 0);
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const hidden = box.bottom + FIGURE_MARGIN - bottom;
      const room = line.top - top - FIGURE_MARGIN;
      if (hidden > 0 && room > 0) window.scrollBy(0, Math.min(hidden, room));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  // While the line is half typed the figure keeps showing the last coverage it understood.
  const understood = useRef<ArmorData>(NOTHING);
  const read = readCoverage(text);
  if (read.ok)
    understood.current = { ...NOTHING, ...read.value, locations: [...read.value.locations] };
  else if (!text.trim() && understood.current.locations.length) understood.current = NOTHING;
  const armor = understood.current;
  const { locations, frontOnly, backOnly } = armor;
  const impliesVitals = !locations.includes('vitals') && armorCoversLocation(armor, 'vitals');

  function change(patch: Partial<ArmorData>) {
    const next = { ...armor, ...patch };
    understood.current = next;
    onChange(
      writeCoverage({
        locations: [...next.locations].sort(
          (a, b) => (ORDER[a] ?? HIT_LOCATIONS.length) - (ORDER[b] ?? HIT_LOCATIONS.length),
        ),
        frontOnly: next.frontOnly ?? false,
        backOnly: next.backOnly ?? false,
      }) ?? '',
    );
  }
  return (
    <div ref={figure} className="order-2 my-2 w-full max-w-md basis-full">
      <HitLocationMap
        title="Armor coverage"
        facing={backOnly && !frontOnly ? 'back' : 'front'}
        selected={locations}
        inherited={impliesVitals ? VITALS : []}
        custom={locations.filter((location) => !(location in ORDER))}
        onSelect={(location) =>
          change({
            locations: locations.includes(location)
              ? locations.filter((item) => item !== location)
              : [...locations, location],
          })
        }
        ariaFor={(location) =>
          impliesVitals && location === 'vitals'
            ? `${locationLabel(location)}, covered by torso`
            : locationLabel(location)
        }
      />
      <ArmorFacingChoice frontOnly={frontOnly} backOnly={backOnly} onChange={change} />
      {impliesVitals && (
        <p className="text-sm text-base-content/75">Covering the torso also covers the vitals.</p>
      )}
    </div>
  );
}
const FIGURE_MARGIN = 12;
