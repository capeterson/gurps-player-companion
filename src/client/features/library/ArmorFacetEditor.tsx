import { useEffect, useId, useState } from 'react';
import { parse, stringify } from 'yaml';
import { type ArmorData, armorData } from '../../../shared/schemas/inventory.ts';
import {
  ARMOR_DR_TYPES,
  ArmorCoverageEditor,
  ArmorFacingChoice,
} from '../characters/sections/inventory/ArmorFields.tsx';
import { StructuredFields } from './StructuredFields.tsx';
import { libraryFormError } from './libraryFormErrors.ts';

function overrideSummary(armor: ArmorData) {
  const values: string[] = [];
  for (const [key, label] of ARMOR_DR_TYPES) {
    const value = key === 'cr' ? armor.drCrushing : armor.typedDr[key];
    if (value != null) values.push(`${label} ${value}`);
  }
  return values.join(', ');
}

function readArmor(text: string): { data: ArmorData | null; error: string | null } {
  if (!text.trim()) return { data: null, error: null };
  try {
    return { data: armorData.parse(parse(text)), error: null };
  } catch (cause) {
    return {
      data: null,
      error: libraryFormError(cause, {
        dr: 'DR',
        drCrushing: 'Crushing DR',
        typedDr: 'Damage-type DR',
        locations: 'Coverage',
      }),
    };
  }
}

function readDraft(text: string): unknown {
  try {
    return text.trim() ? parse(text) : null;
  } catch {
    return null;
  }
}

/** Visual coverage and complete typed fields share the same armor draft. */
export function ArmorFacetEditor({
  text,
  onChange,
  onValidityChange,
}: {
  text: string;
  onChange: (text: string) => void;
  onValidityChange?: (valid: boolean) => void;
}) {
  const [initial] = useState(() => readArmor(text));
  const armorDrErrorId = `armor-dr-error-${useId()}`;
  const [advanced, setAdvanced] = useState(Boolean(initial.error));
  const [error, setError] = useState(initial.error ?? '');
  const [custom, setCustom] = useState('');
  const [data, setData] = useState<ArmorData | null>(initial.data);
  const [draft, setDraft] = useState<unknown>(() => readDraft(text));

  function update(next: ArmorData | null) {
    setData(next);
    setDraft(next);
    setError('');
    onChange(next ? stringify(next) : '');
  }

  function updateDraft(next: unknown) {
    setDraft(next);
    const result = armorData.nullable().safeParse(next);
    setError(result.success ? '' : libraryFormError(result.error));
    if (result.success) setData(result.data);
    onChange(next == null ? '' : stringify(next));
  }

  function toggleAdvanced() {
    if (advanced) {
      const result = readArmor(text);
      if (result.error) {
        setError(result.error);
        return;
      }
      setData(result.data);
      setError('');
      setAdvanced(false);
      return;
    }
    setAdvanced(true);
    setDraft(readDraft(text));
  }

  const summary = data && !advanced ? overrideSummary(data) : '';
  const facingConflict = Boolean(data?.frontOnly && data.backOnly);
  useEffect(() => {
    onValidityChange?.(
      !error && !facingConflict && (data === null || armorData.safeParse(data).success),
    );
  }, [data, error, facingConflict, onValidityChange]);
  function numericError(value: number, label: string): string | null {
    if (!Number.isInteger(value)) return `${label} must be a whole number.`;
    if (value < 0 || value > 1000) return `${label} must be between 0 and 1000.`;
    return null;
  }
  return (
    <fieldset className="fieldset min-w-0 space-y-3 rounded-box border border-base-300 p-3">
      <legend className="fieldset-legend">Armor protection</legend>
      <button type="button" className="btn btn-sm w-fit" onClick={toggleAdvanced}>
        {advanced ? 'Visual armor fields' : 'All armor fields'}
      </button>
      {advanced ? (
        <StructuredFields
          schema={armorData.nullable()}
          value={draft}
          label="Armor data"
          path="armor"
          onChange={updateDraft}
          renderField={({ path }) => {
            if (path === 'armor.backOnly') return null;
            if (path !== 'armor.frontOnly') return undefined;
            const row = draft as Record<string, unknown>;
            return (
              <ArmorFacingChoice
                frontOnly={row.frontOnly}
                backOnly={row.backOnly}
                onChange={(choice) => updateDraft({ ...row, ...choice })}
              />
            );
          }}
        />
      ) : (
        <>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="checkbox checkbox-sm"
              checked={data !== null}
              onChange={(event) => update(event.target.checked ? armorData.parse({}) : null)}
            />
            <span>Armor item</span>
          </label>
          {data && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="form-control">
                  <span className="label-text">Damage resistance (DR)</span>
                  <input
                    aria-label="Damage resistance (DR)"
                    aria-invalid={Boolean(numericError(data.dr, 'DR'))}
                    aria-describedby={numericError(data.dr, 'DR') ? armorDrErrorId : undefined}
                    type="number"
                    min={0}
                    max={1000}
                    className="input input-sm input-bordered w-full"
                    value={data.dr}
                    onChange={(event) => update({ ...data, dr: Number(event.target.value) })}
                  />
                  {numericError(data.dr, 'DR') && (
                    <span id={armorDrErrorId} className="label text-error" role="alert">
                      {numericError(data.dr, 'DR')}
                    </span>
                  )}
                </label>
                <label className="form-control">
                  <span className="label-text">Defense Bonus</span>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    className="input input-sm input-bordered w-full"
                    aria-label="Defense Bonus"
                    value={data.db ?? ''}
                    placeholder="No armor DB"
                    onChange={(event) =>
                      update({
                        ...data,
                        db: event.target.value === '' ? null : Number(event.target.value),
                      })
                    }
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-3">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm"
                    checked={data.flexible}
                    onChange={(event) => update({ ...data, flexible: event.target.checked })}
                  />
                  <span>Flexible armor</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm"
                    checked={data.concealable ?? false}
                    onChange={(event) => update({ ...data, concealable: event.target.checked })}
                  />
                  <span>Concealable inner layer (B286)</span>
                </label>
              </div>
              <ArmorCoverageEditor
                armor={data}
                custom={custom}
                setCustom={setCustom}
                onChange={(edit, done) => {
                  update(edit(data));
                  done?.();
                }}
              />
              <details className="group/overrides">
                <summary className="cursor-pointer font-medium">
                  <span>Damage-type DR overrides</span>
                  {summary && (
                    <span className="text-base-content/70 group-open/overrides:hidden">
                      {' · '}
                      {summary}
                    </span>
                  )}
                </summary>
                <div className="grid gap-2 pt-3 sm:grid-cols-2">
                  {ARMOR_DR_TYPES.map(([key, label]) => {
                    const value = key === 'cr' ? data.drCrushing : data.typedDr[key];
                    return (
                      <label key={key} className="form-control">
                        <span className="label-text">
                          {label} DR{key === 'cr' ? ' override' : ''}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={1000}
                          aria-invalid={
                            value != null && Boolean(numericError(value, `${label} DR`))
                          }
                          className="input input-sm input-bordered w-full"
                          value={value ?? ''}
                          placeholder={`Use base DR (${data.dr})`}
                          onChange={(event) => {
                            const next =
                              event.target.value === '' ? null : Number(event.target.value);
                            update(
                              key === 'cr'
                                ? { ...data, drCrushing: next }
                                : { ...data, typedDr: { ...data.typedDr, [key]: next } },
                            );
                          }}
                        />
                        {value != null && numericError(value, `${label} DR`) && (
                          <span className="label text-error" role="alert">
                            {numericError(value, `${label} DR`)}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </details>
              <label className="form-control">
                <span className="label-text">Armor notes</span>
                <textarea
                  className="textarea textarea-bordered w-full"
                  rows={2}
                  value={data.notes ?? ''}
                  onChange={(event) => update({ ...data, notes: event.target.value || null })}
                />
              </label>
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-error break-words">
          {error}
        </p>
      )}
    </fieldset>
  );
}
