import { useId, useState } from 'react';
import { skillReferenceDisplayName } from '../../../../shared/domain/defenseCalc.ts';
import { canGainLevel } from '../../../../shared/domain/rollSituations.ts';
import { techniqueBonus } from '../../../../shared/domain/techniqueCalc.ts';
import { formatSigned } from '../../../../shared/format/number.ts';
import type { LibraryTechniqueOut } from '../../../../shared/schemas/campaignLibrary.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import {
  TECHNIQUE_DIFFICULTIES,
  TECHNIQUE_DIFFICULTY_LABELS,
  type TechniqueDifficulty,
  type TechniqueOut,
} from '../../../../shared/schemas/technique.ts';
import { LibraryAutocomplete } from '../../../components/ui/LibraryAutocomplete.tsx';
import { RollLevelChip } from '../../../components/ui/RollLevelChip.tsx';
import { SkillReferenceCombobox } from '../../../components/ui/SkillReferenceCombobox.tsx';
import { Table, TableBody, TableHeader } from '../../../components/ui/Table.tsx';
import { DraftStatus, draftAccentClass } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS } from '../../../hooks/useDraftField.ts';
import { useFlashGroup } from '../../../hooks/useFlashGroup.ts';
import { RollSheet } from './RollSheet.tsx';
import { skillNamed } from './combat/attackLine.ts';
import type { RollRequest } from './rollTypes.ts';
import { type UseAddEntityFormReturn, useAddEntityForm } from './useAddEntityForm.ts';
import { useConfirmedEntityDelete } from './useConfirmedEntityDelete.tsx';
import {
  useEntityDefaultModifierField,
  useEntityEnumField,
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
  useEntityTextField,
} from './useEntityRowPatch.ts';
import { useLibraryFetcher } from './useLibraryFetcher.ts';
import {
  type SheetCreationDraft,
  creationToggleLabel,
  useSheetCreationDraft,
} from './useSheetCreationDraft.ts';

interface AddTechniqueFormProps {
  characterId: string;
  campaignId: string | null;
  characterSkills: CharacterDetail['skills'];
  canWrite: boolean;
  submission: UseAddEntityFormReturn;
  creation: SheetCreationDraft<TechniqueCreationValues>;
  errors: TechniqueCreationErrors;
  setErrors: (errors: TechniqueCreationErrors) => void;
}

type TechniqueCreationValues = {
  name: string;
  defaultSkillName: string;
  difficulty: TechniqueDifficulty;
  points: string;
  /** '' means "defaults at full skill" (0). Blank is the display form of 0. */
  defaultModifier: string;
  libraryTechniqueId: string | null;
  /** The picked library technique's level cap. */
  maxLevel: number | null;
};

const TECHNIQUE_CREATION_DEFAULTS: TechniqueCreationValues = {
  name: '',
  defaultSkillName: '',
  difficulty: 'A',
  points: '1',
  defaultModifier: '',
  libraryTechniqueId: null,
  maxLevel: null,
};

interface TechniqueCreationErrors {
  points: string | null;
  defaultModifier: string | null;
}

const NO_TECHNIQUE_ERRORS: TechniqueCreationErrors = { points: null, defaultModifier: null };

function describeTechniqueDraft(values: TechniqueCreationValues): string {
  const name = values.name.trim();
  return name ? `new technique ${name}` : 'new technique';
}

function AddTechniqueForm({
  characterId,
  campaignId,
  characterSkills,
  canWrite,
  submission,
  creation,
  errors,
  setErrors,
}: AddTechniqueFormProps) {
  const { draft, values, setField, setValues } = creation;
  const { name, defaultSkillName, difficulty, points, defaultModifier } = values;
  const { points: pointsError, defaultModifier: defaultError } = errors;

  const { fetchOptions, allSources, setAllSources } = useLibraryFetcher<LibraryTechniqueOut>(
    'techniques',
    campaignId,
  );
  const { creating, flashProps, submit: submitEntity } = submission;

  async function submit(snapshot: TechniqueCreationValues, attempted: Record<string, unknown>) {
    await submitEntity(attempted, () => {
      // AGENTS.md rule 1: only fields still holding the submitted value
      // reset; an edit or library pick made during the await survives,
      // including its library-derived cap.
      creation.clearSubmitted(snapshot);
      setErrors(NO_TECHNIQUE_ERRORS);
    });
  }

  if (!canWrite) return null;

  return (
    <form
      {...flashProps}
      className={`field-rollback-flash grid grid-cols-2 items-end gap-3 rounded-box border border-base-300 bg-base-200 p-3 sm:grid-cols-4 ${draftAccentClass(draft.dirty)}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!creation.ready || !name.trim() || !defaultSkillName.trim()) return;
        // Never silently substitute 1 for an invalid points draft; block
        // the submit and keep the typed value for correction instead.
        const parsed = Number(points);
        if (points.trim() === '' || !Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
          setErrors({ ...errors, points: 'Points must be an integer between 0 and 100' });
          return;
        }
        // Blank default modifier = defaults at full skill (0).
        let parsedDefault = 0;
        if (defaultModifier.trim() !== '') {
          parsedDefault = Number(defaultModifier);
          if (!Number.isInteger(parsedDefault) || parsedDefault < -99 || parsedDefault > 0) {
            setErrors({
              points: null,
              defaultModifier: 'Default must be 0 or a negative integer (e.g. -6)',
            });
            return;
          }
        }
        setErrors(NO_TECHNIQUE_ERRORS);
        void submit(values, {
          name: name.trim(),
          defaultSkillName: defaultSkillName.trim(),
          difficulty,
          points: parsed,
          defaultModifier: parsedDefault,
          ...(values.maxLevel != null ? { maxLevel: values.maxLevel } : {}),
          characterId,
          ...(values.libraryTechniqueId ? { libraryTechniqueId: values.libraryTechniqueId } : {}),
        });
      }}
    >
      <div className="form-control col-span-2 min-w-0 sm:col-span-4">
        <span className="label-text text-xs" id="add-technique-name-label">
          Technique
        </span>
        {campaignId ? (
          <LibraryAutocomplete<LibraryTechniqueOut>
            value={name}
            onChange={(v) =>
              setValues({
                name: v,
                libraryTechniqueId: null,
                maxLevel: null,
                defaultModifier: '',
              })
            }
            onPick={(opt) =>
              setValues({
                name: opt.name,
                defaultSkillName: opt.defaultSkillName,
                difficulty: opt.difficulty,
                libraryTechniqueId: opt.id,
                // Carry the library technique's default line + level cap
                // onto the row so the roll target starts at the correct
                // penalty and investing points can't exceed its maximum.
                maxLevel: opt.maxLevel ?? null,
                defaultModifier: opt.defaultModifier === 0 ? '' : String(opt.defaultModifier),
              })
            }
            fetchOptions={fetchOptions}
            sourceSelection={
              campaignId && setAllSources ? { allSources, onChange: setAllSources } : undefined
            }
            getOptionKey={(o) => o.id}
            renderOption={(o) => (
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate">{o.name}</span>
                <span className="num text-xs text-base-content/70">
                  {skillReferenceDisplayName(o.defaultSkillName)}/{o.difficulty}
                </span>
              </span>
            )}
            placeholder="e.g. Feint"
            inputProps={{ 'aria-labelledby': 'add-technique-name-label' }}
          />
        ) : (
          <input
            aria-labelledby="add-technique-name-label"
            className="input input-bordered input-sm w-full min-w-0"
            value={name}
            onChange={(e) => setField('name', e.target.value)}
            placeholder="e.g. Feint"
          />
        )}
      </div>
      <div className="form-control col-span-2 min-w-0 sm:col-span-4">
        <span className="label-text text-xs">Defaults from</span>
        <SkillReferenceCombobox
          aria-label="Defaults from"
          value={defaultSkillName}
          onChange={(value) => setField('defaultSkillName', value)}
          campaignId={campaignId}
          characterSkills={characterSkills}
          placeholder="e.g. Broadsword"
        />
      </div>
      <label className="form-control min-w-0">
        <span className="label-text text-xs">Difficulty</span>
        <select
          className="select select-bordered select-sm w-full min-w-0"
          value={difficulty}
          onChange={(e) => setField('difficulty', e.target.value as TechniqueDifficulty)}
        >
          {TECHNIQUE_DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {TECHNIQUE_DIFFICULTY_LABELS[d]}
            </option>
          ))}
        </select>
      </label>
      <label
        className="form-control min-w-0"
        title="The technique's default line below its governing skill (e.g. -6). 0 = full skill."
      >
        <span className="label-text text-xs">Default modifier</span>
        <input
          className="input input-bordered input-sm num w-full min-w-0"
          value={defaultModifier}
          onChange={(e) => {
            setField('defaultModifier', e.target.value);
            setErrors({ ...errors, defaultModifier: null });
          }}
          placeholder="0"
        />
      </label>
      <label className="form-control min-w-0">
        <span className="label-text text-xs">Points</span>
        <input
          className="input input-bordered input-sm num w-full min-w-0"
          value={points}
          onChange={(e) => {
            setField('points', e.target.value);
            setErrors({ ...errors, points: null });
          }}
        />
      </label>
      <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 sm:col-span-4">
        <DraftStatus draft={draft} className="mr-auto" />
        {draft.dirty && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={creation.requestDiscard}>
            Discard draft
          </button>
        )}
        <button
          type="submit"
          className="btn btn-sm btn-primary"
          disabled={creating || !creation.ready}
        >
          {creating ? 'Adding…' : 'Add technique'}
        </button>
      </div>
      {pointsError && <p className="col-span-2 text-error text-xs sm:col-span-4">{pointsError}</p>}
      {defaultError && (
        <p className="col-span-2 text-error text-xs sm:col-span-4">{defaultError}</p>
      )}
    </form>
  );
}

interface TechniqueRowProps {
  character: CharacterDetail;
  technique: TechniqueOut;
  canWrite: boolean;
  onRoll: (req: RollRequest) => void;
}

function TechniqueRow({ character, technique, canWrite, onRoll }: TechniqueRowProps) {
  const characterId = character.id;
  const campaignId = character.campaignId ?? null;
  const characterSkills = character.skills;
  const rowPatch = useEntityRowPatch(
    'character_technique',
    technique.id,
    characterId,
    technique.name,
    { canWrite },
  );

  const nameField = useEntityNameField(rowPatch, technique.name);
  const defaultSkillField = useEntityTextField(
    rowPatch,
    `${technique.name} default skill`,
    'defaultSkillName',
    technique.defaultSkillName,
    (v) => (v.length > 0 ? null : 'default skill cannot be empty'),
  );
  const difficultyField = useEntityEnumField<TechniqueDifficulty>(
    rowPatch,
    `${technique.name} difficulty`,
    'difficulty',
    technique.difficulty,
    TECHNIQUE_DIFFICULTIES,
  );
  const pointsField = useEntityPointsField(rowPatch, technique.name, technique.points, (s) => {
    const n = Number(s);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      throw new Error('non-negative integer only');
    }
    return n;
  });
  const defaultModifierField = useEntityDefaultModifierField(
    rowPatch,
    technique.name,
    technique.defaultModifier ?? 0,
  );
  const saving =
    nameField.isSaving ||
    defaultSkillField.isSaving ||
    difficultyField.isSaving ||
    defaultModifierField.isSaving ||
    pointsField.isSaving;

  const deletion = useConfirmedEntityDelete({
    entityClass: 'character_technique',
    noun: 'technique',
    label: technique.name,
    entity: technique,
    characterId,
  });

  const bonus = techniqueBonus(technique.points, technique.difficulty, technique.maxLevel);
  const defaultSkillDisplayName = skillReferenceDisplayName(technique.defaultSkillName);
  const levelTitle =
    technique.level === null
      ? `Skill "${defaultSkillDisplayName}" not on sheet`
      : `${defaultSkillDisplayName} ${technique.defaultSkillLevel}${
          technique.defaultModifier !== 0
            ? ` ${formatSigned(technique.defaultModifier, { zero: 'plain' })}`
            : ''
        } +${bonus}${technique.maxLevel !== null ? ` (capped at +${technique.maxLevel})` : ''}`;

  const [expanded, setExpanded] = useState(false);
  const editorId = useId();
  const summaryFlash = useFlashGroup([
    nameField.inputProps,
    defaultSkillField.inputProps,
    difficultyField.selectProps,
    defaultModifierField.inputProps,
    pointsField.inputProps,
  ]);
  return (
    <TableBody
      filterValues={{
        name: technique.name,
        basis: defaultSkillDisplayName,
        difficulty: TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty],
        modifier: technique.defaultModifier,
        points: technique.points,
        level: technique.level,
      }}
      aria-label={technique.name}
    >
      <tr className="field-rollback-flash" {...summaryFlash}>
        <td className="min-w-0 whitespace-normal break-words py-3 font-medium">
          {technique.name}
          <span className="mt-1 block text-xs font-normal text-base-content/70 lg:hidden">
            Defaults from {defaultSkillDisplayName}{' '}
            {formatSigned(technique.defaultModifier, { zero: 'plain' })} ·{' '}
            {TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty]}
          </span>
        </td>
        <td className="hidden whitespace-normal break-words text-xs lg:table-cell">
          {defaultSkillDisplayName}
        </td>
        <td className="hidden text-xs lg:table-cell">
          {TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty]}
        </td>
        <td className="num hidden text-right lg:table-cell">
          {formatSigned(technique.defaultModifier, { zero: 'plain' })}
        </td>
        <td className="num px-1 text-right">{technique.points}</td>
        <td className="px-1 text-right">
          <RollLevelChip
            level={technique.level}
            name={technique.name}
            title={levelTitle}
            opensWithoutLevel={canGainLevel(
              character,
              skillNamed(character, technique.defaultSkillName),
            )}
            onRoll={(level) =>
              onRoll({
                label: technique.name,
                baseTarget: level,
                from: (detail) => ({
                  target: detail.techniques.find(({ id }) => id === technique.id)?.level ?? null,
                  skill: skillNamed(detail, technique.defaultSkillName),
                }),
              })
            }
          />
        </td>
        <td className="px-0.5 text-right sm:px-1">
          {canWrite && (
            <button
              type="button"
              className="btn btn-ghost btn-xs min-h-11 px-1 sm:px-2"
              aria-label={`${expanded ? 'Close' : 'Edit'} ${technique.name}`}
              aria-expanded={expanded}
              aria-controls={editorId}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Done' : 'Edit'}
              <span className="inline-flex size-3.5 items-center justify-center">
                {saving && (
                  <span
                    className="loading loading-spinner size-3.5 text-warning"
                    role="status"
                    aria-label="Saving technique"
                  />
                )}
              </span>
            </button>
          )}
        </td>
      </tr>
      {canWrite && (
        <tr hidden={!expanded} id={editorId}>
          <td colSpan={7} className="bg-base-200 p-3 sm:p-4">
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-4">
              <div className="col-span-2 min-w-0">
                <span className="label-eyebrow mb-1 block">Name</span>
                <input
                  aria-label={`${technique.name} name`}
                  className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm w-full min-w-0 font-medium`}
                  {...nameField.inputProps}
                />
              </div>
              <div className="col-span-2 min-w-0">
                <span className="label-eyebrow mb-1 block">Defaults from</span>
                <SkillReferenceCombobox
                  aria-label={`${technique.name} default skill`}
                  value={defaultSkillField.value}
                  onChange={defaultSkillField.setValue}
                  onPick={(option) => {
                    defaultSkillField.setValue(option.label);
                    defaultSkillField.commit();
                  }}
                  campaignId={campaignId}
                  characterSkills={characterSkills}
                  inputClassName={`${DRAFT_FIELD_CLASS} input-bordered`}
                  inputProps={defaultSkillField.inputProps}
                />
              </div>
              <div className="min-w-0">
                <span className="label-eyebrow mb-1 block">Difficulty</span>
                <select
                  aria-label={`${technique.name} difficulty`}
                  className={`${DRAFT_FIELD_CLASS} select select-bordered select-sm w-full min-w-0`}
                  {...difficultyField.selectProps}
                >
                  {TECHNIQUE_DIFFICULTIES.map((d) => (
                    <option key={d} value={d}>
                      {TECHNIQUE_DIFFICULTY_LABELS[d]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <span className="label-eyebrow mb-1 block">Default modifier</span>
                <input
                  aria-label={`${technique.name} default modifier`}
                  className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm num w-full min-w-0 text-center`}
                  {...defaultModifierField.inputProps}
                  title="Default line below the governing skill (0 or negative)"
                />
              </div>
              <div className="min-w-0">
                <span className="label-eyebrow mb-1 block">Points</span>
                <input
                  aria-label={`${technique.name} points`}
                  className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm num w-full min-w-0 text-right`}
                  {...pointsField.inputProps}
                />
              </div>
              <div className="col-span-2 sm:col-span-4">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-error"
                  onClick={deletion.request}
                  aria-label={`Delete technique ${technique.name}`}
                >
                  Delete technique
                </button>
              </div>
            </div>
            <p className="mt-3 break-words text-xs text-base-content/70">{levelTitle}</p>
            {deletion.dialog}
          </td>
        </tr>
      )}
    </TableBody>
  );
}

export function TechniquesPanel({
  character,
  canWrite,
}: { character: CharacterDetail; canWrite: boolean }) {
  return <TechniquesTable key={character.id} character={character} canWrite={canWrite} />;
}

function TechniquesTable({
  character,
  canWrite,
}: { character: CharacterDetail; canWrite: boolean }) {
  const [showAdd, setShowAdd] = useState(false);
  const [creationErrors, setCreationErrors] = useState(NO_TECHNIQUE_ERRORS);
  const addId = useId();
  const submission = useAddEntityForm({
    entityClass: 'character_technique',
    characterId: character.id,
    label: 'technique',
  });
  const creation = useSheetCreationDraft({
    collection: 'technique',
    characterId: character.id,
    campaignId: character.campaignId ?? null,
    enabled: canWrite,
    defaults: TECHNIQUE_CREATION_DEFAULTS,
    describe: describeTechniqueDraft,
    onDiscarded: () => {
      setCreationErrors(NO_TECHNIQUE_ERRORS);
      setShowAdd(false);
    },
  });
  const [rollRequest, setRollRequest] = useState<RollRequest | null>(null);
  const total = character.techniques.reduce((sum, entry) => sum + entry.points, 0);
  return (
    <section className="min-w-0">
      <header
        className="field-rollback-flash flex flex-wrap items-center justify-between gap-2 pb-3"
        {...submission.flashProps}
      >
        <p className="text-xs text-base-content/60">
          {character.techniques.length}{' '}
          {character.techniques.length === 1 ? 'technique' : 'techniques'} ·{' '}
          <span className="num">{total}</span> pts
        </p>
        {canWrite && (
          <button
            type="button"
            className={`btn btn-sm ${showAdd ? 'btn-ghost' : 'btn-primary'}`}
            aria-expanded={showAdd}
            aria-controls={addId}
            onClick={() => setShowAdd((current) => !current)}
          >
            {creationToggleLabel(showAdd, creation.draft.dirty, 'technique')}
          </button>
        )}
      </header>
      <div id={addId} hidden={!showAdd || !canWrite} className="pb-3">
        <AddTechniqueForm
          submission={submission}
          creation={creation}
          errors={creationErrors}
          setErrors={setCreationErrors}
          characterId={character.id}
          campaignId={character.campaignId ?? null}
          canWrite={canWrite}
          characterSkills={character.skills}
        />
      </div>
      {creation.discardDialog}
      {character.techniques.length === 0 ? (
        <p className="pb-4 text-sm text-base-content/60">No techniques yet.</p>
      ) : (
        <div className="border-t border-base-300">
          <Table
            preferenceKey={`${character.id}:techniques`}
            className="table table-sm w-full table-fixed"
            aria-label="Techniques"
          >
            <thead>
              <tr>
                <TableHeader column="name" label="Technique" />
                <TableHeader
                  column="basis"
                  label="Defaults from"
                  className="hidden w-40 lg:table-cell"
                />
                <TableHeader
                  column="difficulty"
                  label="Difficulty"
                  className="hidden w-24 lg:table-cell"
                />
                <TableHeader
                  column="modifier"
                  label="Default"
                  className="hidden w-20 text-right lg:table-cell"
                />
                <TableHeader
                  column="points"
                  label="Points"
                  className="w-14 px-1 text-right sm:w-16"
                />
                <TableHeader
                  column="level"
                  label="Level"
                  className="w-12 px-1 text-right sm:w-16"
                />
                {/* Wide enough for Done plus the reserved saving slot, so the action never spills past the table. */}
                <th scope="col" className="w-16 px-0.5 sm:w-20 sm:px-1">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {character.techniques.map((entry) => (
              <TechniqueRow
                key={entry.id}
                character={character}
                technique={entry}
                canWrite={canWrite}
                onRoll={setRollRequest}
              />
            ))}
          </Table>
        </div>
      )}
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
