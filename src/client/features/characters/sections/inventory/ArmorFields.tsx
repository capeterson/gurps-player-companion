import { type Dispatch, type SetStateAction, useId } from 'react';
import { HIT_LOCATIONS, locationLabel } from '../../../../../shared/constants/hitLocations.ts';
import { armorCoversLocation } from '../../../../../shared/domain/armorDr.ts';
import type { ArmorData } from '../../../../../shared/schemas/inventory.ts';
import { HitLocationMap } from '../combat/ArmorLocationMap.tsx';

export const ARMOR_DR_TYPES = [
  ['cr', 'Crushing'],
  ['cut', 'Cutting'],
  ['imp', 'Impaling'],
  ['pi', 'Piercing'],
  ['pi_minus', 'Small piercing'],
  ['pi_plus', 'Large piercing'],
  ['pi_pp', 'Huge piercing'],
  ['burn', 'Burning'],
  ['corr', 'Corrosion'],
  ['fat', 'Fatigue'],
  ['tox', 'Toxic'],
] as const;

const RESTRICTIONS = [
  { label: 'Unrestricted', frontOnly: false, backOnly: false },
  { label: 'Front only', frontOnly: true, backOnly: false },
  { label: 'Back only', frontOnly: false, backOnly: true },
];
const VITALS = ['vitals'];
const NONE: readonly string[] = [];

/** A malformed imported pair has no selection until the author explicitly repairs it. */
export function ArmorFacingChoice({
  frontOnly = false,
  backOnly = false,
  onChange,
}: {
  frontOnly: unknown;
  backOnly: unknown;
  onChange: (choice: Pick<ArmorData, 'frontOnly' | 'backOnly'>) => void;
}) {
  const id = useId();
  const conflict = frontOnly === true && backOnly === true;
  return (
    <fieldset className="min-w-0 sm:col-span-2">
      <legend className="label-eyebrow">Facing</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {RESTRICTIONS.map((choice) => (
          <label key={choice.label} className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="radio"
              className="radio radio-sm"
              name={id}
              value={choice.label}
              checked={choice.frontOnly === frontOnly && choice.backOnly === backOnly}
              aria-invalid={conflict}
              aria-describedby={conflict ? `${id}-error` : undefined}
              onChange={() => onChange({ frontOnly: choice.frontOnly, backOnly: choice.backOnly })}
            />
            {choice.label}
          </label>
        ))}
      </div>
      {conflict && (
        <p id={`${id}-error`} role="alert" className="text-error">
          Front only and Back only conflict. Choose one facing or Unrestricted.
        </p>
      )}
    </fieldset>
  );
}

/** Apply changes to the current draft or the latest inventory row, never a stale snapshot. */
export function ArmorCoverageEditor({
  armor,
  onChange,
  custom,
  setCustom,
  showCustom = true,
}: {
  armor: ArmorData;
  onChange: (edit: (current: ArmorData) => ArmorData, done?: () => void) => void;
  custom: string;
  setCustom: Dispatch<SetStateAction<string>>;
  showCustom?: boolean;
}) {
  const { locations, frontOnly, backOnly } = armor;
  const inheritedVitals = !locations.includes('vitals') && armorCoversLocation(armor, 'vitals');
  const customLocations = locations.filter(
    (location, index) =>
      !(HIT_LOCATIONS as readonly string[]).includes(location) &&
      locations.indexOf(location) === index,
  );
  function toggle(location: string) {
    onChange((current) => ({
      ...current,
      locations: current.locations.includes(location)
        ? current.locations.filter((value) => value !== location)
        : [...current.locations, location],
    }));
  }
  function addCustom() {
    const location = custom.trim();
    if (!location) return;
    onChange(
      (current) =>
        current.locations.includes(location)
          ? current
          : { ...current, locations: [...current.locations, location] },
      () => setCustom((draft) => (draft === custom ? '' : draft)),
    );
  }
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="fieldset-legend">Protected locations</legend>
      <ArmorFacingChoice
        frontOnly={frontOnly}
        backOnly={backOnly}
        onChange={(choice) => onChange((current) => ({ ...current, ...choice }))}
      />
      <HitLocationMap
        title="Armor coverage"
        facing={backOnly && !frontOnly ? 'back' : 'front'}
        selected={locations}
        inherited={inheritedVitals ? VITALS : NONE}
        onSelect={toggle}
        ariaFor={(location) =>
          inheritedVitals && location === 'vitals'
            ? `${locationLabel(location)}, covered by torso`
            : locationLabel(location)
        }
      />
      {inheritedVitals && <p className="text-sm text-base-content/70">Torso also covers vitals.</p>}
      {locations.length === 0 && (
        <p className="text-sm text-warning">No protected locations selected.</p>
      )}
      {customLocations.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {customLocations.map((location) => (
            <button
              key={location}
              type="button"
              className="btn btn-sm h-auto max-w-full whitespace-normal wrap-anywhere"
              aria-label={`Remove location ${locationLabel(location)}`}
              onClick={() => toggle(location)}
            >
              {locationLabel(location)} ×
            </button>
          ))}
        </div>
      )}
      <div
        hidden={!showCustom && !custom && customLocations.length === 0}
        className="flex flex-wrap gap-2"
      >
        <input
          className="input input-sm min-w-0 flex-[1_1_10rem]"
          aria-label="Custom armor location"
          maxLength={40}
          value={custom}
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addCustom();
            }
          }}
          placeholder="Custom location"
        />
        <button type="button" className="btn btn-sm" disabled={!custom.trim()} onClick={addCustom}>
          Add location
        </button>
      </div>
    </fieldset>
  );
}
