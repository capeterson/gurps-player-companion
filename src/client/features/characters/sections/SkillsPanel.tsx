import { useEffect, useId, useRef, useState } from 'react';
import {
  SKILL_ATTRIBUTES,
  SKILL_DIFFICULTIES,
  type SkillAttribute,
  type SkillDifficulty,
} from '../../../../shared/constants/skills.ts';
import { skillDisplayName } from '../../../../shared/domain/defenseCalc.ts';
import { skillPurchaseMechanics } from '../../../../shared/domain/libraryPurchaseMechanics.ts';
import {
  type ResolvedLibrarySkillSpecialization,
  effectiveSpecializationPolicy,
  initialLibrarySkillSpecialization,
  librarySkillCopyNotes,
  resolveLibrarySkillSpecialization,
} from '../../../../shared/domain/librarySkillSpecializations.ts';
import { canGainLevel } from '../../../../shared/domain/rollSituations.ts';
import type { LibrarySkillOut } from '../../../../shared/schemas/campaignLibrary.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import type { SkillOut } from '../../../../shared/schemas/skill.ts';
import { Markdown } from '../../../components/markdown/Markdown.tsx';
import { AppIcon } from '../../../components/ui/AppIcon.tsx';
import { InfoTooltip } from '../../../components/ui/InfoTooltip.tsx';
import { RollLevelChip } from '../../../components/ui/RollLevelChip.tsx';
import { TableBody } from '../../../components/ui/Table.tsx';
import { draftAccentClass } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from '../../../hooks/useDraftField.ts';
import { SheetEntryName } from './CampaignLibraryPicker.tsx';
import { LibraryMechanicsNote } from './LibraryMechanicsNote.tsx';
import { type EntryDisclosure, RankedEntryTable } from './RankedEntryTable.tsx';
import { RollSheet } from './RollSheet.tsx';
import { AddButton, CreationDraftActions } from './SheetCreationControls.tsx';
import { ProseActionPreview } from './SkillActionDetails.tsx';
import { SkillPointsBreakdown } from './SkillPointsBreakdown.tsx';
import { ModifierBreakdownContent, skillEffectsForRow } from './combat/weaponEffectView.tsx';
import { type IntCheck, checkInt } from './creationValidation.ts';
import { ENTRY_EDIT_BUTTON_CLASS, ENTRY_NAME_BUTTON_CLASS } from './entryRowControls.ts';
import type { RollRequest } from './rollTypes.ts';
import {
  type SkillSort,
  readSkillTablePreferences,
  saveSkillTablePreferences,
} from './skillTablePreferences.ts';
import { useAddEntityForm } from './useAddEntityForm.ts';
import { useConfirmedEntityDelete } from './useConfirmedEntityDelete.tsx';
import {
  useEntityEnumField,
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
} from './useEntityRowPatch.ts';
import type { SheetCreationDraft } from './useSheetCreationDraft.ts';
import {
  compareOptionalLevel,
  compareTableText,
  useSortableCharacterRows,
} from './useSortableCharacterRows.tsx';

interface AddSkillFormProps {
  characterId: string;
  campaignId: string | null;
  canWrite: boolean;
  creation: SheetCreationDraft<SkillCreationValues>;
}

type SkillCreationValues = {
  name: string;
  attribute: SkillAttribute;
  difficulty: SkillDifficulty;
  points: string;
  picked: LibrarySkillOut | null;
  specialization: string;
  techLevel: string;
};

const SKILL_CREATION_DEFAULTS: SkillCreationValues = {
  name: '',
  attribute: 'DX',
  difficulty: 'A',
  points: '1',
  picked: null,
  specialization: '',
  techLevel: '',
};

interface SkillSnapshot {
  name: string;
  nameRaw: string;
  attribute: SkillAttribute;
  difficulty: SkillDifficulty;
  points: number;
  pointsRaw: string;
  picked: LibrarySkillOut | null;
  specialization: string;
  techLevel: number | null;
  techLevelRaw: string;
  nameVersion: number;
}

function fixedPickedTechLevel(skill: LibrarySkillOut | null): number | null {
  if (!skill) return null;
  if (skill.techLevelPolicy?.kind === 'fixed') return skill.techLevelPolicy.techLevel;
  return skill.techLevelPolicy == null ? skill.techLevel : null;
}

function AddSkillForm({ characterId, campaignId, canWrite, creation }: AddSkillFormProps) {
  const { draft, values, setField, setValues } = creation;
  const { name, attribute, difficulty, points, picked, specialization, techLevel } = values;
  const [attempted, setAttempted] = useState(false);
  // A discarded or fully reverted draft also clears its validation prompts.
  useEffect(() => {
    if (!draft.dirty) setAttempted(false);
  }, [draft.dirty]);
  const formRef = useRef<HTMLFormElement>(null);
  const pointsInput = useRef<HTMLInputElement>(null);
  const tlInput = useRef<HTMLInputElement>(null);
  const nameErrorId = useId();
  const pointsErrorId = useId();
  const tlErrorId = useId();
  const pickedPolicy = picked
    ? effectiveSpecializationPolicy(picked.specializationPolicy, picked.defaultSpecialization)
    : null;
  const nameVersion = useRef(0);
  const editName = (value: string) => {
    nameVersion.current++;
    setValues({ name: value, picked: null, specialization: '', techLevel: '' });
  };

  const {
    creating,
    submit: submitEntity,
    reject,
    flashProps,
  } = useAddEntityForm({
    entityClass: 'character_skill',
    characterId,
    label: `skill "${skillDisplayName(name, specialization)}"`,
  });

  async function submit(snap: SkillSnapshot) {
    if (snap.picked && snap.picked.campaignId !== campaignId) {
      reject('Campaign changed — select a skill from the current campaign library');
      return;
    }
    let resolved: ResolvedLibrarySkillSpecialization = {
      specialization: snap.specialization.trim() || null,
      description: null,
      prerequisites: null,
      prerequisiteRules: null,
      defaults: null,
    };
    if (snap.picked) {
      try {
        resolved = resolveLibrarySkillSpecialization(snap.picked, snap.specialization);
      } catch (error) {
        reject((error as Error).message);
        return;
      }
    }
    await submitEntity(
      {
        name: snap.name,
        attribute: snap.attribute,
        difficulty: snap.difficulty,
        points: snap.points,
        characterId,
        librarySkillId: snap.picked?.id ?? null,
        defaults: resolved.defaults,
        specialization: resolved.specialization,
        techLevel: snap.techLevel,
        notes: librarySkillCopyNotes(snap.picked?.source, resolved),
      },
      () => {
        // Per AGENTS.md (rule 1: never silently discard user edits): only
        // clear fields whose live value still matches the snapshot we
        // submitted. The name/library-pick group also resets only when no
        // name, pick or specialization edit happened during the await.
        if (nameVersion.current === snap.nameVersion) {
          creation.clearSubmitted({
            name: snap.nameRaw,
            attribute: snap.attribute,
            difficulty: snap.difficulty,
            picked: snap.picked,
            specialization: snap.specialization,
            techLevel: snap.techLevelRaw,
          });
        }
        creation.clearSubmitted({ points: snap.pointsRaw });
      },
      snap.picked ? skillPurchaseMechanics(snap.picked, resolved) : null,
    );
  }

  const fixedTl = fixedPickedTechLevel(picked);
  const pointsCheck = checkInt(points, 0, 1000, 'Enter points (0 for none).');
  const tlCheck: IntCheck | null =
    fixedTl != null || techLevel.trim() === ''
      ? null
      : checkInt(techLevel, 0, 12, 'Enter a tech level.');
  const nameMissing = !name.trim();
  const pointsError =
    'error' in pointsCheck && (attempted || points.trim() !== '') ? pointsCheck.error : null;
  const tlError = tlCheck && 'error' in tlCheck ? tlCheck.error : null;

  if (!canWrite) return null;

  return (
    <form
      ref={formRef}
      {...flashProps}
      className={`field-rollback-flash flex flex-wrap items-end gap-2 p-3 bg-base-100/40 border border-base-300 rounded ${draftAccentClass(draft.dirty)}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (creating || !creation.ready) return;
        if (nameMissing || 'error' in pointsCheck || tlError) {
          setAttempted(true);
          const target = nameMissing
            ? formRef.current?.querySelector<HTMLElement>(
                '[aria-labelledby="add-skill-name-label"]',
              )
            : 'error' in pointsCheck
              ? pointsInput.current
              : tlInput.current;
          target?.focus();
          return;
        }
        setAttempted(false);
        void submit({
          name: name.trim(),
          nameRaw: name,
          attribute,
          difficulty,
          points: (pointsCheck as { value: number }).value,
          pointsRaw: points,
          picked,
          specialization,
          techLevel: fixedTl ?? (tlCheck ? (tlCheck as { value: number }).value : null),
          techLevelRaw: techLevel,
          nameVersion: nameVersion.current,
        });
      }}
    >
      <div className="form-control flex-1 basis-40 min-w-0">
        <SheetEntryName
          section="skills"
          campaignId={campaignId}
          errorId={attempted && nameMissing ? nameErrorId : undefined}
          value={name}
          onChange={editName}
          onPick={(opt) => {
            nameVersion.current++;
            setValues({
              name: opt.name,
              attribute: opt.attribute as SkillAttribute,
              difficulty: opt.difficulty as SkillDifficulty,
              picked: opt,
              specialization: initialLibrarySkillSpecialization(opt) ?? '',
              techLevel: fixedPickedTechLevel(opt)?.toString() ?? '',
            });
          }}
        />
        {attempted && nameMissing && (
          <span id={nameErrorId} role="alert" className="text-error text-xs">
            Enter a skill name.
          </span>
        )}
        {picked && (
          <span className="min-w-0 break-words text-xs text-base-content/70">
            {skillDisplayName(picked.name, specialization)}
            {picked.techLevelPolicy?.kind === 'required'
              ? ' / TL'
              : picked.techLevel != null
                ? ` / TL${picked.techLevel}`
                : ''}
          </span>
        )}
      </div>
      {pickedPolicy?.kind === 'required_catalog' || pickedPolicy?.kind === 'optional_catalog' ? (
        <label className="form-control min-w-36">
          <span className="label-text text-xs">Specialization</span>
          <select
            aria-label="Specialization"
            className="select select-bordered select-sm"
            value={specialization}
            onChange={(event) => {
              setField('specialization', event.target.value);
              nameVersion.current++;
            }}
          >
            {pickedPolicy.kind === 'optional_catalog' && <option value="">None</option>}
            {pickedPolicy.options.map((option) => (
              <option key={option.name} value={option.name}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      ) : pickedPolicy?.kind === 'required_freeform' ||
        pickedPolicy?.kind === 'optional_freeform' ? (
        <label className="form-control min-w-36">
          <span className="label-text text-xs">Specialization</span>
          <input
            aria-label="Specialization"
            className="input input-bordered input-sm"
            value={specialization}
            maxLength={160}
            required={pickedPolicy.kind === 'required_freeform'}
            onChange={(event) => {
              setField('specialization', event.target.value);
              nameVersion.current++;
            }}
          />
        </label>
      ) : null}
      {picked?.techLevelPolicy?.kind === 'required' && (
        <label className="form-control w-20">
          <span className="label-text text-xs">TL *</span>
          <input
            aria-label="Skill Tech Level"
            ref={tlInput}
            aria-invalid={tlError !== null}
            aria-describedby={tlError ? tlErrorId : undefined}
            className="input input-bordered input-sm num"
            type="number"
            min={0}
            max={12}
            required
            value={techLevel}
            onChange={(event) => setField('techLevel', event.target.value)}
          />
          {tlError && (
            <span id={tlErrorId} role="alert" className="text-error text-xs">
              {tlError}
            </span>
          )}
        </label>
      )}
      <label className="form-control">
        <span className="label-text text-xs">Attr</span>
        <select
          className="select select-bordered select-sm"
          value={attribute}
          onChange={(e) => setField('attribute', e.target.value as SkillAttribute)}
        >
          {SKILL_ATTRIBUTES.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      <label className="form-control">
        <span className="label-text text-xs">Diff</span>
        <select
          className="select select-bordered select-sm"
          value={difficulty}
          onChange={(e) => setField('difficulty', e.target.value as SkillDifficulty)}
        >
          {SKILL_DIFFICULTIES.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <div className="form-control w-20">
        <label className="form-control">
          <span className="label-text text-xs">Pts</span>
          <input
            ref={pointsInput}
            className="input input-bordered input-sm num"
            value={points}
            inputMode="numeric"
            aria-invalid={pointsError !== null}
            aria-describedby={pointsError ? pointsErrorId : undefined}
            onChange={(e) => setField('points', e.target.value)}
          />
        </label>
        {pointsError && (
          <span id={pointsErrorId} role="alert" className="text-error text-xs">
            {pointsError}
          </span>
        )}
      </div>
      <div className="flex basis-full flex-wrap items-center justify-end gap-2">
        <CreationDraftActions creation={creation} />
        <AddButton
          creating={creating}
          ready={
            creation.ready &&
            !(
              (pickedPolicy?.kind === 'required_catalog' ||
                pickedPolicy?.kind === 'required_freeform') &&
              !specialization.trim()
            ) &&
            !(picked?.techLevelPolicy?.kind === 'required' && !techLevel.trim())
          }
        />
      </div>
    </form>
  );
}

interface SkillRowProps extends EntryDisclosure {
  characterId: string;
  skill: SkillOut;
  canWrite: boolean;
  onRoll: (req: RollRequest) => void;
  effects: CharacterDetail['effects'];
  /** Without a level, but a situation would give one. */
  gainsLevel: boolean;
}

function SkillModifierTooltip({
  displayName,
  baseValue,
  effects,
  finalValue,
}: {
  displayName: string;
  baseValue: number | null;
  effects: CharacterDetail['effects'];
  finalValue: number | null;
}) {
  if (effects.length === 0) return null;
  // Amber is for a boost that will end: a situation that is on, or a timed effect.
  const raised = effects.some(
    ({ value, conditionGroup, sourceKind }) =>
      value > 0 && (conditionGroup !== undefined || sourceKind === 'active_effect'),
  );
  return (
    <InfoTooltip
      ariaLabel={`View ${displayName} modifiers`}
      side="bottom"
      triggerClassName={`num shrink-0 cursor-help rounded border px-1 text-[10px] transition-colors focus-visible:outline-2 focus-visible:outline-primary ${raised ? 'border-warning text-warning hover:bg-warning/10' : 'border-base-content/20 text-muted hover:text-base-content'}`}
      content={
        <div>
          <div className="label-eyebrow mb-2">{displayName} modifiers</div>
          <ModifierBreakdownContent
            baseLabel="Base skill"
            baseValue={baseValue ?? '—'}
            globalEffects={effects}
            finalValue={finalValue ?? '—'}
          />
        </div>
      }
    >
      <span aria-hidden="true">✦</span>
    </InfoTooltip>
  );
}

function SkillConfiguredDetails({
  skill,
  displayName,
  gainsLevel,
  onRoll,
}: {
  skill: SkillOut;
  gainsLevel: boolean;
  displayName: string;
  onRoll: (req: RollRequest) => void;
}) {
  return (
    <>
      <LibraryMechanicsNote mechanics={skill.libraryMechanics} />
      {skill.procedures && (
        <div className="space-y-2">
          {skill.procedures.actions.length > 0 && <h4 className="label-eyebrow">Actions</h4>}
          {skill.procedures.actions.map((action) => (
            <div key={action.id} className="rounded border border-base-300 p-2">
              <p>{action.label}</p>
              <p className="text-xs">{action.sourceText}</p>
              {skill.actionTargets?.[action.id] != null ||
              (gainsLevel && action.roll?.basis === 'skill') ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    onRoll({
                      label: `${displayName}: ${action.label}`,
                      baseTarget: skill.actionTargets?.[action.id] ?? null,
                      action,
                      from: (detail) => {
                        const rolled = detail.skills.find(({ id }) => id === skill.id);
                        return {
                          target: rolled?.actionTargets?.[action.id] ?? null,
                          skill: rolled,
                        };
                      },
                    })
                  }
                >
                  Preview {action.label}
                </button>
              ) : (
                <>
                  <p className="text-xs">
                    Prose-only or roll basis unavailable. {action.roll?.notes}
                  </p>
                  <ProseActionPreview action={action} context={skill.procedureContext ?? {}} />
                </>
              )}
            </div>
          ))}
          {skill.procedures.benefits.map((benefit) => (
            <p className="text-xs" key={benefit.id}>
              {skill.benefitStatus?.find((candidate) => candidate.id === benefit.id)?.unlocked
                ? 'Active'
                : 'Locked'}
              : {benefit.label} — {benefit.sourceText}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

function SkillRow({
  characterId,
  skill,
  canWrite,
  mode,
  onMode,
  onRoll,
  effects,
  gainsLevel,
}: SkillRowProps) {
  const displayName = skillDisplayName(skill.name, skill.specialization);
  const bonusEffects = skillEffectsForRow(effects, skill.name, skill.specialization);
  const modifierTooltip = (
    <SkillModifierTooltip
      displayName={displayName}
      baseValue={skill.level}
      effects={bonusEffects}
      finalValue={skill.effectiveLevel}
    />
  );
  // Race-granted skills are projections without a stored row to read or patch.
  const rowPatch = useEntityRowPatch('character_skill', skill.id, characterId, displayName, {
    canWrite,
    projected: skill.raceGranted === true,
  });

  const nameField = useEntityNameField(rowPatch, skill.name);
  const pointsField = useEntityPointsField(rowPatch, displayName, skill.points, (s) => {
    const n = s.trim() === '' ? Number.NaN : Number(s);
    if (!Number.isInteger(n) || n < 0 || n > 1000) {
      throw new Error('whole number from 0 to 1000');
    }
    return n;
  });
  const attributeField = useEntityEnumField(
    rowPatch,
    `${displayName} attribute`,
    'attribute',
    skill.attribute,
    SKILL_ATTRIBUTES,
  );
  const difficultyField = useEntityEnumField(
    rowPatch,
    `${displayName} difficulty`,
    'difficulty',
    skill.difficulty,
    SKILL_DIFFICULTIES,
  );
  const specializationField = useDraftField<string | null>({
    name: `${displayName} specialization`,
    serverValue: skill.specialization,
    format: (value) => value ?? '',
    parse: (value) => value.trim() || null,
    ...rowPatch.draftOptions<string | null>('specialization'),
  });
  const notesField = useDraftField<string | null>({
    name: `${displayName} description and notes`,
    serverValue: skill.notes,
    format: (value) => value ?? '',
    parse: (value) => value.trim() || null,
    ...rowPatch.draftOptions<string | null>('notes'),
  });
  const techLevelField = useDraftField<number | null>({
    name: `${displayName} tech level`,
    serverValue: skill.techLevel,
    format: (value) => (value == null ? '' : String(value)),
    parse: (value) => {
      if (!value.trim()) return null;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 12) {
        throw new Error('whole number from 0 to 12');
      }
      return parsed;
    },
    ...rowPatch.draftOptions<number | null>('techLevel'),
  });
  const hasConfiguredRules = Boolean(skill.libraryMechanics || skill.procedures);
  const hasAdvancedDetails = hasConfiguredRules || skill.techLevel != null;
  const hasDetails = Boolean(skill.notes) || hasConfiguredRules || skill.raceGranted === true;
  const expanded = mode === 'details' ? hasDetails : mode === 'edit' && canWrite;
  const nameLabel = `${displayName}${skill.techLevel != null ? ` / TL${skill.techLevel}` : ''}`;

  const deletion = useConfirmedEntityDelete({
    entityClass: 'character_skill',
    noun: 'skill',
    label: displayName,
    entity: skill,
    characterId,
  });

  return (
    <TableBody
      filterValues={{
        name: displayName,
        basis: `${skill.attribute}/${skill.difficulty}`,
        points: skill.points,
        level: skill.effectiveLevel ?? skill.level,
      }}
      aria-label={displayName}
    >
      <tr
        id={`skill-${skill.id}`}
        className={`${expanded ? 'bg-primary/5 ' : ''}scroll-mt-24 target:!bg-primary/20 target:outline target:outline-2 target:outline-primary`}
      >
        <td className="min-w-0 py-2">
          <div className="flex min-w-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                {hasDetails ? (
                  <button
                    type="button"
                    className={ENTRY_NAME_BUTTON_CLASS}
                    onClick={() => onMode(mode === 'details' ? 'closed' : 'details')}
                    aria-expanded={mode === 'details'}
                    aria-label={`View ${nameLabel}`}
                  >
                    {nameLabel}
                  </button>
                ) : (
                  <span className="min-w-0 break-words font-medium">{nameLabel}</span>
                )}
                {modifierTooltip}
              </span>
              <span className="mt-0.5 block text-xs text-muted sm:hidden">
                {skill.attribute}/{skill.difficulty}
              </span>
              {skill.prerequisiteStatus && skill.prerequisiteStatus !== 'met' && (
                <span className="block break-words text-xs text-warning">
                  {skill.prerequisiteStatus === 'unknown' ? 'Check prerequisites' : 'Unmet'}:{' '}
                  {skill.prerequisiteMessages?.join('; ')}
                </span>
              )}
              {skill.defaultConditionMessages?.length ? (
                <span className="block break-words text-xs text-base-content/70">
                  Defaults: {skill.defaultConditionMessages.join('; ')}
                </span>
              ) : null}
            </div>
            {canWrite && (
              <button
                type="button"
                className={ENTRY_EDIT_BUTTON_CLASS}
                onClick={() => onMode(mode === 'edit' ? 'closed' : 'edit')}
                aria-expanded={mode === 'edit'}
                aria-label={`Edit ${displayName}`}
              >
                <AppIcon name="edit" size={16} />
              </button>
            )}
          </div>
        </td>
        <td className="w-0 overflow-hidden p-0 text-center text-xs text-base-content/70 sm:w-auto sm:px-3">
          <span className="hidden sm:inline">
            {skill.attribute}/{skill.difficulty}
          </span>
        </td>
        <td className="num w-11 text-right text-xs text-base-content/70 sm:w-14">
          {!skill.raceGranted && skill.points}
          {((skill.racialTrainingPoints ?? 0) > 0 || skill.raceGranted) && (
            <span className="block text-xs">{skill.racialTrainingPoints ?? 0} race</span>
          )}
        </td>
        <td className="w-12 text-right sm:w-16">
          <RollLevelChip
            level={skill.effectiveLevel ?? skill.level}
            name={displayName}
            title={
              skill.points + (skill.racialTrainingPoints ?? 0) <= 0
                ? skill.defaults == null
                  ? 'Defaults unknown — add the skill definition'
                  : skill.defaults.length === 0
                    ? 'This skill has no default'
                    : 'Best available declared default (B173)'
                : skill.effectiveLevel != null &&
                    skill.level != null &&
                    skill.effectiveLevel !== skill.level
                  ? `Base ${skill.level} + ${skill.effectiveLevel - skill.level} from trait effects`
                  : undefined
            }
            opensWithoutLevel={gainsLevel}
            onRoll={(level) =>
              onRoll({
                label: displayName,
                baseTarget: level,
                from: (detail) => {
                  const rolled = detail.skills.find(({ id }) => id === skill.id);
                  return { target: rolled?.effectiveLevel ?? rolled?.level ?? null, skill: rolled };
                },
              })
            }
          />
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={4} className="border-b border-base-300 bg-base-200 p-0">
            {mode === 'edit' ? (
              <div className="space-y-3 px-3 py-4 md:px-14 md:py-5">
                <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_7rem_6rem_5rem] md:gap-3">
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">Name</legend>
                    <input
                      aria-label={`${displayName} name`}
                      className={`${DRAFT_FIELD_CLASS} input input-sm w-full`}
                      {...nameField.inputProps}
                    />
                  </fieldset>
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">Specialization</legend>
                    <input
                      aria-label={`${displayName} specialization`}
                      placeholder="None"
                      className={`${DRAFT_FIELD_CLASS} input input-sm w-full`}
                      {...specializationField.inputProps}
                    />
                  </fieldset>
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">Attribute</legend>
                    <select
                      aria-label={`${displayName} attribute`}
                      className={`${DRAFT_FIELD_CLASS} select select-sm w-full`}
                      {...attributeField.selectProps}
                    >
                      {SKILL_ATTRIBUTES.map((attribute) => (
                        <option key={attribute}>{attribute}</option>
                      ))}
                    </select>
                  </fieldset>
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">Difficulty</legend>
                    <select
                      aria-label={`${displayName} difficulty`}
                      className={`${DRAFT_FIELD_CLASS} select select-sm w-full`}
                      {...difficultyField.selectProps}
                    >
                      {SKILL_DIFFICULTIES.map((difficulty) => (
                        <option key={difficulty}>{difficulty}</option>
                      ))}
                    </select>
                  </fieldset>
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">
                      {skill.racialTrainingPoints ? 'Personal points' : 'Points'}
                    </legend>
                    <InfoTooltip
                      scrollable
                      side="bottom"
                      containerClassName="w-full"
                      contentClassName="w-80"
                      content={
                        <SkillPointsBreakdown
                          characterId={characterId}
                          skillId={skill.id}
                          draftPoints={pointsField.value}
                        />
                      }
                      renderTrigger={(descriptionId) => (
                        <input
                          aria-label={`${displayName} points`}
                          aria-describedby={descriptionId}
                          className={`${DRAFT_FIELD_CLASS} input input-sm num w-full text-right`}
                          inputMode="numeric"
                          {...pointsField.inputProps}
                        />
                      )}
                    />
                  </fieldset>
                </div>
                <fieldset className="fieldset min-w-0 p-0">
                  <legend className="fieldset-legend text-xs">Description &amp; notes</legend>
                  <textarea
                    aria-label={`${displayName} description and notes`}
                    className={`${DRAFT_FIELD_CLASS} textarea textarea-sm min-h-20 w-full`}
                    value={notesField.value}
                    onChange={(event) => notesField.setValue(event.target.value)}
                    onBlur={notesField.inputProps.onBlur}
                    onKeyDown={notesField.inputProps.onKeyDown}
                    data-flashing={notesField.inputProps['data-flashing']}
                    data-flash-parity={notesField.inputProps['data-flash-parity']}
                  />
                </fieldset>
                {hasAdvancedDetails && (
                  <details className="border-t border-base-300 pt-1">
                    <summary className="cursor-pointer py-2 text-xs text-base-content/70">
                      Source &amp; rules
                    </summary>
                    <div className="space-y-3 pb-2">
                      {skill.techLevel != null && (
                        <fieldset className="fieldset w-24 p-0">
                          <legend className="fieldset-legend text-xs">Tech level</legend>
                          <input
                            aria-label={`${displayName} tech level`}
                            className={`${DRAFT_FIELD_CLASS} input input-sm num w-full`}
                            inputMode="numeric"
                            {...techLevelField.inputProps}
                          />
                        </fieldset>
                      )}
                      <SkillConfiguredDetails
                        skill={skill}
                        displayName={displayName}
                        gainsLevel={gainsLevel}
                        onRoll={onRoll}
                      />
                    </div>
                  </details>
                )}
                <footer className="flex items-center justify-between gap-3 border-t border-base-300 pt-3">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm text-error"
                    onClick={deletion.request}
                  >
                    Delete skill
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => onMode('closed')}>
                    Done
                  </button>
                </footer>
                {deletion.dialog}
              </div>
            ) : (
              <div className="space-y-3 px-3 py-4 text-sm md:px-14 md:py-5">
                {skill.raceGranted && (
                  <p>Included in your race. Change this purchase through Race in Overview.</p>
                )}
                {skill.notes && <Markdown source={skill.notes} />}
                {hasConfiguredRules && (
                  <SkillConfiguredDetails
                    skill={skill}
                    displayName={displayName}
                    gainsLevel={gainsLevel}
                    onRoll={onRoll}
                  />
                )}
              </div>
            )}
          </td>
        </tr>
      )}
    </TableBody>
  );
}

function skillFilterValues(skill: SkillOut) {
  return {
    name: skillDisplayName(skill.name, skill.specialization),
    basis: `${skill.attribute}/${skill.difficulty}`,
    points: skill.points,
    level: skill.effectiveLevel ?? skill.level,
  };
}

export function SkillsPanel({
  character,
  canWrite,
  hideHeading = false,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  /** Set when a FoldSection already supplies the heading; standalone usage keeps its own. */
  hideHeading?: boolean;
}) {
  return (
    <SkillsTable
      key={character.id}
      character={character}
      canWrite={canWrite}
      hideHeading={hideHeading}
    />
  );
}

function SkillsTable({
  character,
  canWrite,
  hideHeading,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  hideHeading: boolean;
}) {
  // Hosted once here (not per row) so every roll-target tap in the
  // table opens the SAME sheet instance instead of each row owning its
  // own dialog state.
  const [rollRequest, setRollRequest] = useState<RollRequest | null>(null);
  const [query, setQuery] = useState('');
  const table = useSortableCharacterRows<SkillOut, SkillSort>({
    rows: character.skills,
    characterId: character.id,
    query,
    readPreferences: readSkillTablePreferences,
    savePreferences: saveSkillTablePreferences,
    comparators: {
      name: (left, right) =>
        compareTableText(
          skillDisplayName(left.name, left.specialization),
          skillDisplayName(right.name, right.specialization),
        ),
      basis: (left, right) =>
        compareTableText(
          `${left.attribute}/${left.difficulty}`,
          `${right.attribute}/${right.difficulty}`,
        ),
      points: (left, right) => left.points - right.points,
      level: (left, right) =>
        compareOptionalLevel(
          left.effectiveLevel ?? left.level,
          right.effectiveLevel ?? right.level,
        ),
    },
    matchesSearch: (skill, normalizedQuery) =>
      [
        skillDisplayName(skill.name, skill.specialization),
        skill.attribute,
        skill.difficulty,
        skill.notes ?? '',
        skill.prerequisiteMessages?.join(' ') ?? '',
        skill.defaultConditionMessages?.join(' ') ?? '',
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(normalizedQuery),
  });

  return (
    <section className={hideHeading ? 'min-w-0' : 'card p-0'}>
      <RankedEntryTable
        collection="skill"
        character={character}
        canWrite={canWrite}
        hideHeading={hideHeading}
        defaults={SKILL_CREATION_DEFAULTS}
        renderForm={(creation) => (
          <AddSkillForm
            characterId={character.id}
            campaignId={character.campaignId ?? null}
            canWrite={canWrite}
            creation={creation}
          />
        )}
        query={query}
        onQuery={setQuery}
        ordering={table}
        filterRows={character.skills.map(skillFilterValues)}
        searchRows={table.visibleRows.map(skillFilterValues)}
      >
        {(disclosure) =>
          table.visibleRows.map((skill) => (
            <SkillRow
              key={skill.id}
              characterId={character.id}
              skill={skill}
              canWrite={canWrite && !skill.raceGranted}
              {...disclosure(skill.id)}
              onRoll={setRollRequest}
              effects={character.effects}
              gainsLevel={canGainLevel(character, skill)}
            />
          ))
        }
      </RankedEntryTable>

      {rollRequest && (
        <RollSheet
          request={rollRequest}
          character={character}
          onClose={() => setRollRequest(null)}
        />
      )}
    </section>
  );
}
