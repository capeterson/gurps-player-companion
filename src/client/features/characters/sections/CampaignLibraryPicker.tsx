import type { ComponentProps, ReactNode } from 'react';
import { skillReferenceDisplayName } from '../../../../shared/domain/defenseCalc.ts';
import { LibraryAutocomplete } from '../../../components/ui/LibraryAutocomplete.tsx';
import type { LocalLibraryEntry } from '../../../db/dexie.ts';
import { pricingDisplayValue } from '../../library/pricingDisplay.ts';
import { useLibraryFetcher } from './useLibraryFetcher.ts';

const NAME_FIELDS = {
  skills: { label: 'Skill', id: 'add-skill-name-label', placeholder: 'e.g. Broadsword' },
  traits: { label: 'Trait name', id: 'add-trait-name-label', placeholder: 'e.g. Combat Reflexes' },
  languages: { label: 'Language', id: 'add-language-name-label', placeholder: 'e.g. Latin' },
  techniques: { label: 'Technique', id: 'add-technique-name-label', placeholder: 'e.g. Feint' },
  spells: { label: 'Spell', id: 'add-spell-name-label', placeholder: 'e.g. Light' },
} as const;

type NameSection = keyof typeof NAME_FIELDS;
type PickerSection = NameSection | 'items' | 'activeEffects';

function entryOption(name: ReactNode, detail?: ReactNode) {
  return (
    <span className="flex items-baseline justify-between gap-2">
      <span className="truncate">{name}</span>
      {detail != null && <span className="num text-xs text-base-content/70">{detail}</span>}
    </span>
  );
}

const renderOption: { [K in PickerSection]: (entry: LocalLibraryEntry<K>) => ReactNode } = {
  skills: (entry) => {
    const tl =
      entry.techLevelPolicy?.kind === 'required'
        ? ' / TL'
        : entry.techLevel != null
          ? ` / TL${entry.techLevel}`
          : '';
    return entryOption(`${entry.name}${tl}`, `${entry.attribute}/${entry.difficulty}`);
  },
  traits: (entry) => {
    const points = pricingDisplayValue(entry.calculation, 'points', entry.basePoints);
    return entryOption(
      <>
        {entry.name}
        <span className="ml-1 text-xs uppercase tracking-wider text-muted">
          {entry.kind.replace('_', ' ')}
        </span>
      </>,
      `${entry.sourceLocator ?? ''} · ${points == null ? 'Calculated' : `${points} pts`}`,
    );
  },
  languages: (entry) => (
    <span className="flex items-baseline justify-between gap-2">
      <span className="truncate">{entry.name}</span>
      {entry.isSignLanguage && <span className="text-xs text-base-content/70">sign</span>}
    </span>
  ),
  techniques: (entry) =>
    entryOption(
      entry.name,
      `${skillReferenceDisplayName(entry.defaultSkillName)}/${entry.difficulty}`,
    ),
  spells: (entry) => entryOption(entry.name, `${entry.college ?? '—'} · IQ/${entry.difficulty}`),
  items: (entry) => {
    const weight = pricingDisplayValue(entry.calculation, 'weightLbs', entry.weightLbs);
    const cost = pricingDisplayValue(entry.calculation, 'cost', entry.cost);
    return (
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{entry.name}</span>
        <span className="text-xs text-base-content/60">
          {entry.category} · {weight ?? 'Calculated'} lb · {cost ?? 'Calculated cost'}
        </span>
      </div>
    );
  },
  activeEffects: (entry) => entry.name,
};

type CampaignPickerProps<K extends PickerSection> = Pick<
  ComponentProps<typeof LibraryAutocomplete<LocalLibraryEntry<K>>>,
  'value' | 'onChange' | 'onPick' | 'aria-label' | 'inputProps' | 'placeholder'
> & {
  section: K;
  campaignId: string | null;
};

/** A section determines the query, row type, edition switch and option summary together. */
export function CampaignLibraryPicker<K extends PickerSection>({
  section,
  campaignId,
  ...props
}: CampaignPickerProps<K>) {
  const { fetchOptions, allSources, setAllSources } = useLibraryFetcher(section, campaignId);
  return (
    <LibraryAutocomplete<LocalLibraryEntry<K>>
      {...props}
      fetchOptions={fetchOptions}
      getOptionKey={(entry) => entry.id}
      sourceSelection={campaignId ? { allSources, onChange: setAllSources } : undefined}
      renderOption={renderOption[section]}
    />
  );
}

/** Unattached sheets have a plain name input. Only a library edit may clear linked rules. */
export function SheetEntryName<K extends NameSection>({
  errorId,
  onStandaloneChange,
  ...props
}: Pick<CampaignPickerProps<K>, 'section' | 'campaignId' | 'value' | 'onChange' | 'onPick'> & {
  errorId?: string | undefined;
  onStandaloneChange?: (name: string) => void;
}) {
  const field = NAME_FIELDS[props.section];
  const compact = props.section === 'skills' || props.section === 'traits';
  const inputProps = {
    'aria-labelledby': field.id,
    ...(compact ? { 'aria-invalid': Boolean(errorId) } : {}),
    ...(errorId ? { 'aria-describedby': errorId } : {}),
  };
  return (
    <>
      <span className="label-text text-xs" id={field.id}>
        {field.label}
      </span>
      {props.campaignId ? (
        <CampaignLibraryPicker {...props} inputProps={inputProps} placeholder={field.placeholder} />
      ) : (
        <input
          {...inputProps}
          className={`input input-bordered input-sm${compact ? '' : ' w-full min-w-0'}`}
          value={props.value}
          onChange={(event) => (onStandaloneChange ?? props.onChange)(event.target.value)}
          placeholder={field.placeholder}
        />
      )}
    </>
  );
}
