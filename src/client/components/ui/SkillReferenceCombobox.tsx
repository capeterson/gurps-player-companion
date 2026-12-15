import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { skillDisplayName, skillReferencesMatch } from '../../../shared/domain/defenseCalc.ts';
import type { LibrarySkillOut } from '../../../shared/schemas/campaignLibrary.ts';
import type { SkillOut } from '../../../shared/schemas/skill.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { PickerCombobox, type PickerInputProps } from './PickerCombobox.tsx';

type CharacterSkill = Pick<SkillOut, 'name' | 'specialization'>;
type CampaignSkill = Pick<
  LibrarySkillOut,
  'name' | 'defaultSpecialization' | 'specializationPolicy'
>;

export interface SkillReferenceOption {
  label: string;
  source: 'campaign' | 'character';
}

/** Campaign definitions replace character entries with the same skill reference. */
export function skillReferenceOptions(
  characterSkills: readonly CharacterSkill[] = [],
  campaignSkills: readonly CampaignSkill[] = [],
): SkillReferenceOption[] {
  const options: SkillReferenceOption[] = [];
  const add = (label: string, source: SkillReferenceOption['source']) => {
    if (label && !options.some((option) => skillReferencesMatch(option.label, label))) {
      options.push({ label, source });
    }
  };
  for (const skill of campaignSkills) {
    add(skillDisplayName(skill.name, skill.defaultSpecialization), 'campaign');
    if (
      skill.specializationPolicy.kind === 'required_catalog' ||
      skill.specializationPolicy.kind === 'optional_catalog'
    ) {
      for (const specialization of skill.specializationPolicy.options) {
        add(skillDisplayName(skill.name, specialization.name), 'campaign');
      }
    }
  }
  for (const skill of characterSkills) {
    add(skillDisplayName(skill.name, skill.specialization), 'character');
  }
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  onPick?: (option: SkillReferenceOption) => void;
  campaignId?: string | null | undefined;
  characterSkills?: readonly CharacterSkill[];
  /** Supply a loaded library directly when the parent already has it. */
  campaignSkills?: readonly CampaignSkill[];
  'aria-label': string;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  inputProps?: PickerInputProps;
  disabled?: boolean;
}

/** A free-text skill reference on the shared picker; any typed reference is kept. */
export function SkillReferenceCombobox({
  value,
  onChange,
  onPick,
  campaignId,
  characterSkills = [],
  campaignSkills,
  'aria-label': ariaLabel,
  placeholder,
  className = '',
  inputClassName = '',
  inputProps,
  disabled = false,
}: Props) {
  // The campaign library is sync-backed; read it from Dexie (AGENTS.md S0).
  const localSkills = useLiveQuery(
    () =>
      campaignId && campaignSkills === undefined
        ? getLocalDb().campaignLibrarySkills.where('campaignId').equals(campaignId).toArray()
        : [],
    [campaignId, campaignSkills === undefined],
  );
  const options = useMemo(
    () => skillReferenceOptions(characterSkills, campaignSkills ?? localSkills ?? []),
    [characterSkills, campaignSkills, localSkills],
  );
  const visibleOptions = useMemo(() => {
    const needle = value.trim().toLocaleLowerCase();
    return needle
      ? options.filter((option) => option.label.toLocaleLowerCase().includes(needle))
      : options;
  }, [options, value]);
  return (
    <PickerCombobox<SkillReferenceOption>
      aria-label={ariaLabel}
      value={value}
      onChange={onChange}
      onPick={(option) => (onPick ? onPick(option) : onChange(option.label))}
      options={visibleOptions}
      getOptionKey={(option) => option.label}
      getOptionText={(option) => option.label}
      renderOption={(option) => option.label}
      placeholder={placeholder}
      className={className}
      inputClassName={inputClassName}
      inputProps={inputProps}
      disabled={disabled}
    />
  );
}
