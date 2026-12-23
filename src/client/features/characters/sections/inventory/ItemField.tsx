import { useId, useState } from 'react';
import {
  formatItemTechLevel,
  parseItemTechLevel,
} from '../../../../../shared/domain/equipmentRatings.ts';
import type { ItemTechLevel } from '../../../../../shared/schemas/equipmentRatings.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import { SkillReferenceCombobox } from '../../../../components/ui/SkillReferenceCombobox.tsx';
import { SuggestionCombobox } from '../../../../components/ui/SuggestionCombobox.tsx';
import { useDraftField } from '../../../../hooks/useDraftField.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { AmmoWeightField } from './AmmoWeightField.tsx';
import { ItemLocationField } from './ItemLocationField.tsx';
import { RangedRangeField } from './RangedRangeField.tsx';
import { readItemPath, readPath, writeItemPath } from './itemMutations.ts';

export interface ItemFieldSpec {
  path: string;
  label: string;
  kind?: 'number' | 'boolean' | 'text' | 'range' | 'location' | 'ammoWeight' | 'techLevel';
  optional?: boolean;
  advanced?: boolean | 'more-only';
  choices?: readonly string[];
  choiceLabels?: Readonly<Record<string, string>>;
  /** Existing values offered by a free-entry combobox. */
  suggestions?: readonly string[];
  emptyChoiceLabel?: string;
}

export function hasFieldValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== false && String(value).trim() !== '';
}

/** Optional fields stay mounted in their original position. Promoting a filled
 * field out of a collapsed disclosure must not remount it or steal input focus. */
export function ItemField({
  item,
  spec,
  more,
  campaignId,
  skillNames = [],
}: {
  item: InventoryItemOut;
  spec: ItemFieldSpec;
  more: boolean;
  campaignId?: string | null | undefined;
  skillNames?: readonly string[];
}) {
  if (spec.kind === 'range')
    return <RangedRangeField item={item} path={spec.path} label={spec.label} />;
  if (spec.kind === 'ammoWeight')
    return <AmmoWeightField item={item} path={spec.path} hidden={!more} />;
  if (spec.kind === 'techLevel')
    return <TechLevelItemField item={item} label={spec.label} hidden={!more} />;
  if (spec.kind === 'location') return <ItemLocationField item={item} label={spec.label} />;
  return (
    <ScalarItemField
      item={item}
      spec={spec}
      more={more}
      campaignId={campaignId}
      skillNames={skillNames}
    />
  );
}

function TechLevelItemField({
  item,
  label,
  hidden,
}: { item: InventoryItemOut; label: string; hidden: boolean }) {
  const id = useId();
  const [validation, setValidation] = useState<string | null>(null);
  const draft = useDraftField<ItemTechLevel | null>({
    name: `${item.name}: ${label}`,
    serverValue: item.techLevel ?? null,
    format: formatItemTechLevel,
    parse: parseItemTechLevel,
    onSave: (value) => writeItemPath(item.id, 'techLevel', value, label),
    enqueueOnCommit: {
      readCommitted: async () =>
        ((await readItemPath(item.id, 'techLevel')) as ItemTechLevel | null | undefined) ?? null,
    },
    flashKey: makeFlashKey('character_inventory', item.id, 'techLevel'),
  });
  const error = validation ?? draft.error;
  return (
    <div hidden={hidden} className="min-w-0">
      <label htmlFor={id} className="flex flex-col gap-1 text-sm">
        <span className="label-eyebrow">{label}</span>
        <input
          {...draft.inputProps}
          id={id}
          className="field-rollback-flash input input-sm input-bordered w-full min-w-0"
          aria-invalid={error != null}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setValidation(null);
            draft.setValue(event.currentTarget.value);
          }}
          onBlur={(event) => {
            try {
              parseItemTechLevel(event.currentTarget.value);
            } catch (issue) {
              setValidation((issue as Error).message);
              return;
            }
            draft.commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setValidation(null);
            draft.inputProps.onKeyDown(event);
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }}
        />
      </label>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

function ScalarItemField({
  item,
  spec,
  more,
  campaignId,
  skillNames,
}: {
  item: InventoryItemOut;
  spec: ItemFieldSpec;
  more: boolean;
  campaignId?: string | null | undefined;
  skillNames: readonly string[];
}) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const draft = useDraftField<unknown>({
    name: `${item.name}: ${spec.label}`,
    serverValue: readPath(item, spec.path),
    format: (value) => (value == null ? '' : String(value)),
    parse: (raw) => {
      if (spec.kind === 'boolean') return raw === 'true';
      if (raw.trim() === '' && spec.optional) return null;
      if (spec.kind !== 'number') return raw.trim();
      if (raw.trim() === '' || !Number.isFinite(Number(raw))) throw new Error('Enter a number');
      return Number(raw);
    },
    onSave: (value) => writeItemPath(item.id, spec.path, value, spec.label),
    enqueueOnCommit: { readCommitted: () => readItemPath(item.id, spec.path) },
    scopeKey: `character_inventory:${item.id}:${spec.path}`,
    flashKey: makeFlashKey('character_inventory', item.id, spec.path.split('.')[0] as string),
  });
  const visible =
    !spec.advanced ||
    more ||
    (spec.advanced !== 'more-only' &&
      (focused ||
        draft.flashing ||
        hasFieldValue(spec.kind === 'boolean' ? draft.value === 'true' : draft.value)));
  const className = 'field-rollback-flash input input-sm input-bordered w-full min-w-0';
  const common = {
    ...draft.inputProps,
    id,
    onFocus: () => setFocused(true),
    onBlur: () => {
      draft.commit();
      setFocused(false);
    },
    'aria-invalid': draft.error != null,
    'aria-describedby': draft.error ? `${id}-error` : undefined,
  };

  return (
    <div hidden={!visible} className="min-w-0">
      {spec.kind === 'boolean' ? (
        <label htmlFor={id} className="flex min-h-9 items-center gap-2 text-sm">
          <input
            {...common}
            type="checkbox"
            checked={draft.value === 'true'}
            className="field-rollback-flash checkbox checkbox-sm"
            onChange={(event) => {
              draft.setValue(String(event.target.checked));
              draft.commit();
            }}
          />
          {spec.label}
        </label>
      ) : (
        <label htmlFor={id} className="flex flex-col gap-1 text-sm">
          <span className="label-eyebrow">{spec.label}</span>
          {spec.choices ? (
            <select
              {...common}
              className="field-rollback-flash select select-sm select-bordered w-full"
              onChange={(event) => {
                draft.setValue(event.target.value);
                draft.commit();
              }}
            >
              {spec.optional && (
                <option value="">{spec.emptyChoiceLabel ?? 'Not specified'}</option>
              )}
              {spec.choices.map((choice) => (
                <option key={choice} value={choice}>
                  {spec.choiceLabels?.[choice] ?? choice.charAt(0).toUpperCase() + choice.slice(1)}
                </option>
              ))}
            </select>
          ) : spec.path === 'weaponData.skill' ||
            (spec.path.startsWith('weaponData.') && spec.path.endsWith('.skill')) ? (
            <SkillReferenceCombobox
              aria-label={spec.label}
              value={draft.value}
              onChange={draft.setValue}
              onPick={(option) => {
                draft.setValue(option.label);
                draft.commit();
              }}
              campaignId={campaignId}
              characterSkills={skillNames.map((name) => ({ name, specialization: null }))}
              inputClassName="field-rollback-flash"
              inputProps={common}
            />
          ) : spec.suggestions ? (
            <SuggestionCombobox
              aria-label={spec.label}
              value={draft.value}
              onChange={draft.setValue}
              options={spec.suggestions}
              inputClassName="field-rollback-flash"
              inputProps={{
                ...common,
                onKeyDown: (event) => {
                  if (event.key === 'Enter') draft.commit();
                },
              }}
            />
          ) : (
            <input
              {...common}
              className={className}
              inputMode={spec.kind === 'number' ? 'decimal' : undefined}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          )}
        </label>
      )}
      {draft.error && (
        <p id={`${id}-error`} className="text-xs text-error mt-1">
          {draft.error}
        </p>
      )}
    </div>
  );
}
