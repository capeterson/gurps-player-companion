import { useRef } from 'react';
import { HIT_LOCATIONS } from '../../../shared/constants/hitLocations.ts';
import { readCoverage, writeCoverage } from '../../../shared/domain/entryText/items/armor.ts';
import { type ArmorData, armorData } from '../../../shared/schemas/inventory.ts';
import { ArmorCoverageEditor } from '../characters/sections/inventory/ArmorFields.tsx';

const ORDER: Readonly<Record<string, number>> = Object.fromEntries(
  HIT_LOCATIONS.map((location, index) => [location, index]),
);
const NOTHING = armorData.parse({});

/** The body the Covers line describes. Text and figure change each other. */
export function CoverageFigure({
  text,
  onChange,
}: {
  text: string;
  onChange: (text: string) => void;
}) {
  // While the line is half typed the figure keeps showing the last coverage it understood.
  const understood = useRef<ArmorData>(NOTHING);
  const read = readCoverage(text);
  if (read.ok)
    understood.current = { ...NOTHING, ...read.value, locations: [...read.value.locations] };
  else if (!text.trim() && understood.current.locations.length) understood.current = NOTHING;
  return (
    <div className="mx-2 my-2 rounded-box border border-base-300 p-3">
      <ArmorCoverageEditor
        armor={understood.current}
        custom=""
        setCustom={() => {}}
        showCustom={false}
        onChange={(edit) => {
          const next = edit(understood.current);
          const locations = [...next.locations].sort(
            (a, b) => (ORDER[a] ?? HIT_LOCATIONS.length) - (ORDER[b] ?? HIT_LOCATIONS.length),
          );
          understood.current = { ...next, locations };
          onChange(
            writeCoverage({
              locations,
              frontOnly: next.frontOnly ?? false,
              backOnly: next.backOnly ?? false,
            }) ?? '',
          );
        }}
      />
    </div>
  );
}
