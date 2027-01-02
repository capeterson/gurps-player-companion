import { useState } from 'react';
import { skillReferenceDisplayName } from '../../../../shared/domain/defenseCalc.ts';
import { canGainLevel } from '../../../../shared/domain/rollSituations.ts';
import { techniqueBonus } from '../../../../shared/domain/techniqueCalc.ts';
import { formatSigned } from '../../../../shared/format/number.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import {
  TECHNIQUE_DIFFICULTIES,
  TECHNIQUE_DIFFICULTY_LABELS,
  type TechniqueDifficulty,
  type TechniqueOut,
} from '../../../../shared/schemas/technique.ts';
import { RollLevelChip } from '../../../components/ui/RollLevelChip.tsx';
import { SkillReferenceCombobox } from '../../../components/ui/SkillReferenceCombobox.tsx';
import { TableHeader } from '../../../components/ui/Table.tsx';
import { draftAccentClass } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS } from '../../../hooks/useDraftField.ts';
import { SheetEntryName } from './CampaignLibraryPicker.tsx';
import { PointEntryRow, PointEntryTable } from './PointEntryTable.tsx';
import { RollSheet } from './RollSheet.tsx';
import { AddButton, CreationDraftActions } from './SheetCreationControls.tsx';
import { skillNamed } from './combat/attackLine.ts';
import type { RollRequest } from './rollTypes.ts';
import type { UseAddEntityFormReturn } from './useAddEntityForm.ts';
import {
  useEntityDefaultModifierField,
  useEntityEnumField,
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
  useEntityTextField,
} from './useEntityRowPatch.ts';
import type { SheetCreationDraft } from './useSheetCreationDraft.ts';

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
        <SheetEntryName
          section="techniques"
          campaignId={campaignId}
          onStandaloneChange={(next) => setField('name', next)}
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
        />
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
        <CreationDraftActions creation={creation} />
        <AddButton creating={creating} ready={creation.ready} label="Add technique" />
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

  return (
    <PointEntryRow
      collection="technique"
      characterId={characterId}
      entity={technique}
      canWrite={canWrite}
      nameField={nameField}
      pointsField={pointsField}
      fields={[defaultSkillField, difficultyField, defaultModifierField]}
      note={<p className="mt-3 break-words text-xs text-base-content/70">{levelTitle}</p>}
      filterValues={{
        name: technique.name,
        basis: defaultSkillDisplayName,
        difficulty: TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty],
        modifier: technique.defaultModifier,
        points: technique.points,
        level: technique.level,
      }}
      summary={
        <>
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
        </>
      }
    >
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
    </PointEntryRow>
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
  const [creationErrors, setCreationErrors] = useState(NO_TECHNIQUE_ERRORS);
  const [rollRequest, setRollRequest] = useState<RollRequest | null>(null);
  return (
    <section className="min-w-0">
      <PointEntryTable
        collection="technique"
        character={character}
        canWrite={canWrite}
        defaults={TECHNIQUE_CREATION_DEFAULTS}
        onDiscarded={() => setCreationErrors(NO_TECHNIQUE_ERRORS)}
        renderForm={(creation, submission) => (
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
        )}
        columns={
          <>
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
          </>
        }
      >
        {character.techniques.map((entry) => (
          <TechniqueRow
            key={entry.id}
            character={character}
            technique={entry}
            canWrite={canWrite}
            onRoll={setRollRequest}
          />
        ))}
      </PointEntryTable>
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
