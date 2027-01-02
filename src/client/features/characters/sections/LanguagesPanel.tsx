import { useState } from 'react';
import { racialProfile } from '../../../../shared/domain/race.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import {
  FLUENCY_LABELS,
  FLUENCY_LEVELS,
  type FluencyLevel,
  LANGUAGE_MAX_POINTS,
  LANGUAGE_MIN_IQ,
  LANGUAGE_MIN_POINTS,
  type LanguageOut,
  type NativeAllowance,
  allowsSplitNativeTongue,
  computeLanguagePoints,
  usedNativeAllowance,
} from '../../../../shared/schemas/language.ts';
import { TableHeader } from '../../../components/ui/Table.tsx';
import { draftAccentClass } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS } from '../../../hooks/useDraftField.ts';
import { SheetEntryName } from './CampaignLibraryPicker.tsx';
import { PointEntryRow, PointEntryTable } from './PointEntryTable.tsx';
import { AddButton, CreationDraftActions } from './SheetCreationControls.tsx';
import type { UseAddEntityFormReturn } from './useAddEntityForm.ts';
import {
  useEntityEnumField,
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
} from './useEntityRowPatch.ts';
import type { SheetCreationDraft } from './useSheetCreationDraft.ts';

interface AddLanguageFormProps {
  characterId: string;
  campaignId: string | null;
  canWrite: boolean;
  submission: UseAddEntityFormReturn;
  creation: SheetCreationDraft<LanguageCreationValues>;
  pointsError: string | null;
  setPointsError: (error: string | null) => void;
  /** IQ including racial adjustments. */
  iq: number;
  usedAllowance: Required<NativeAllowance>;
  maySplit: boolean;
}

type LanguageCreationValues = {
  name: string;
  spokenFluency: FluencyLevel;
  writtenFluency: FluencyLevel;
  /**
   * `null` follows the fluency dropdowns; a string is the user's typed
   * override and stops re-seeding it from the fluency pair.
   */
  pointsOverride: string | null;
  /** `null` claims the free allowance whenever a half is at Native. */
  nativeClaim: boolean | null;
  libraryLanguageId: string | null;
};

const LANGUAGE_CREATION_DEFAULTS: LanguageCreationValues = {
  name: '',
  spokenFluency: 'native',
  writtenFluency: 'native',
  pointsOverride: null,
  nativeClaim: null,
  libraryLanguageId: null,
};

function parsePoints(raw: string): number | null {
  const points = Number(raw);
  return raw.trim() !== '' &&
    Number.isInteger(points) &&
    points >= LANGUAGE_MIN_POINTS &&
    points <= LANGUAGE_MAX_POINTS
    ? points
    : null;
}

function AddLanguageForm({
  characterId,
  campaignId,
  canWrite,
  submission,
  creation,
  pointsError,
  setPointsError,
  iq,
  usedAllowance,
  maySplit,
}: AddLanguageFormProps) {
  const { draft, values, setField, setValues } = creation;
  const { name, spokenFluency: spoken, writtenFluency: written, pointsOverride } = values;

  const open = {
    spoken: !usedAllowance.spoken && spoken !== 'n/a',
    written: !usedAllowance.written && written !== 'n/a',
  };
  const canClaim =
    iq >= LANGUAGE_MIN_IQ &&
    (open.spoken || open.written) &&
    (maySplit || (!usedAllowance.spoken && !usedAllowance.written));
  const claimed = canClaim && (values.nativeClaim ?? (spoken === 'native' || written === 'native'));
  const suggestedPoints = computeLanguagePoints(spoken, written, claimed ? open : undefined);
  // An empty override means "follow the fluency dropdowns" again.
  const points =
    pointsOverride === null || pointsOverride === '' ? String(suggestedPoints) : pointsOverride;

  const { creating, flashProps, submit: submitEntity } = submission;

  async function submit(snapshot: LanguageCreationValues, attempted: Record<string, unknown>) {
    await submitEntity(attempted, () => {
      // AGENTS.md rule 1: only fields still holding the submitted value
      // reset; an edit or library pick made during the await survives.
      creation.clearSubmitted(snapshot);
      setPointsError(null);
    });
  }

  if (!canWrite) return null;

  return (
    <form
      {...flashProps}
      className={`field-rollback-flash grid grid-cols-2 items-end gap-3 rounded-box border border-base-300 bg-base-200 p-3 sm:grid-cols-4 ${draftAccentClass(draft.dirty)}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!creation.ready || !name.trim()) return;
        // Never silently substitute the auto-suggested points for a
        // value the user actually typed: an invalid draft blocks the
        // submit (and stays in the box for correction) instead of
        // durably saving something they never entered.
        const hasOverride = pointsOverride !== null && pointsOverride.trim() !== '';
        const parsed = hasOverride ? parsePoints(pointsOverride) : suggestedPoints;
        if (parsed === null) {
          setPointsError(
            `Points must be an integer between ${LANGUAGE_MIN_POINTS} and ${LANGUAGE_MAX_POINTS}`,
          );
          return;
        }
        setPointsError(null);
        void submit(values, {
          name: name.trim(),
          spokenFluency: spoken,
          writtenFluency: written,
          points: parsed,
          characterId,
          ...(values.libraryLanguageId ? { libraryLanguageId: values.libraryLanguageId } : {}),
        });
      }}
    >
      <div className="form-control col-span-2 min-w-0 sm:col-span-4">
        <SheetEntryName
          section="languages"
          campaignId={campaignId}
          onStandaloneChange={(next) => setField('name', next)}
          value={name}
          onChange={(v) => setValues({ name: v, libraryLanguageId: null })}
          onPick={(opt) =>
            setValues({
              name: opt.name,
              libraryLanguageId: opt.id,
              // A sign language has no written form at all — 'n/a' rather
              // than 'none', which would read as "can't read it".
              ...(opt.isSignLanguage ? { writtenFluency: 'n/a' as const } : {}),
            })
          }
        />
      </div>
      <label className="form-control min-w-0">
        <span className="label-text text-xs">Spoken</span>
        <select
          className="select select-bordered select-sm w-full min-w-0"
          value={spoken}
          onChange={(e) => setField('spokenFluency', e.target.value as FluencyLevel)}
        >
          {FLUENCY_LEVELS.map((f) => (
            <option key={f} value={f}>
              {FLUENCY_LABELS[f]}
            </option>
          ))}
        </select>
      </label>
      <label className="form-control min-w-0">
        <span className="label-text text-xs">Written</span>
        <select
          className="select select-bordered select-sm w-full min-w-0"
          value={written}
          onChange={(e) => setField('writtenFluency', e.target.value as FluencyLevel)}
        >
          {FLUENCY_LEVELS.map((f) => (
            <option key={f} value={f}>
              {FLUENCY_LABELS[f]}
            </option>
          ))}
        </select>
      </label>
      <label className="form-control min-w-0">
        <span className="label-text text-xs">Points</span>
        <input
          className="input input-bordered input-sm num w-full min-w-0"
          value={points}
          onChange={(e) => {
            setField('pointsOverride', e.target.value);
            setPointsError(null);
          }}
        />
      </label>
      {canClaim && (
        <label className="label col-span-2 min-h-11 cursor-pointer justify-start gap-2 whitespace-normal sm:col-span-4">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={claimed}
            onChange={(e) => {
              setField('nativeClaim', e.target.checked);
              setPointsError(null);
            }}
          />
          <span className="text-sm">Free native language (B23)</span>
        </label>
      )}
      {iq < LANGUAGE_MIN_IQ && (
        <p className="col-span-2 text-xs sm:col-span-4">
          IQ {LANGUAGE_MIN_IQ} is needed for a native or new language (B23).
        </p>
      )}
      <div className="col-span-2 flex flex-wrap items-center justify-end gap-2 sm:col-span-4">
        <CreationDraftActions creation={creation} />
        <AddButton creating={creating} ready={creation.ready} label="Add language" />
      </div>
      {pointsError && <p className="col-span-2 text-error text-xs sm:col-span-4">{pointsError}</p>}
    </form>
  );
}

interface LanguageRowProps {
  characterId: string;
  language: LanguageOut;
  canWrite: boolean;
}

function LanguageRow({ characterId, language, canWrite }: LanguageRowProps) {
  const rowPatch = useEntityRowPatch(
    'character_language',
    language.id,
    characterId,
    language.name,
    { canWrite },
  );

  const nameField = useEntityNameField(rowPatch, language.name);
  const spokenField = useEntityEnumField<FluencyLevel>(
    rowPatch,
    `${language.name} spoken fluency`,
    'spokenFluency',
    language.spokenFluency,
    FLUENCY_LEVELS,
  );
  const writtenField = useEntityEnumField<FluencyLevel>(
    rowPatch,
    `${language.name} written fluency`,
    'writtenFluency',
    language.writtenFluency,
    FLUENCY_LEVELS,
  );
  const pointsField = useEntityPointsField(rowPatch, language.name, language.points, (s) => {
    const n = parsePoints(s);
    if (n === null) {
      throw new Error(`whole number from ${LANGUAGE_MIN_POINTS} to ${LANGUAGE_MAX_POINTS} only`);
    }
    return n;
  });
  return (
    <PointEntryRow
      collection="language"
      characterId={characterId}
      entity={language}
      canWrite={canWrite}
      nameField={nameField}
      pointsField={pointsField}
      fields={[spokenField, writtenField]}
      filterValues={{
        name: language.name,
        spoken: FLUENCY_LABELS[language.spokenFluency],
        written: FLUENCY_LABELS[language.writtenFluency],
        points: language.points,
      }}
      summary={
        <>
          <td className="min-w-0 whitespace-normal break-words py-3 font-medium">
            {language.name}
            <span className="mt-1 block text-xs font-normal text-base-content/70 sm:hidden">
              Spoken: {FLUENCY_LABELS[language.spokenFluency]} · Written:{' '}
              {FLUENCY_LABELS[language.writtenFluency]}
            </span>
          </td>
          <td className="hidden text-xs sm:table-cell">{FLUENCY_LABELS[language.spokenFluency]}</td>
          <td className="hidden text-xs sm:table-cell">
            {FLUENCY_LABELS[language.writtenFluency]}
          </td>
          <td className="num px-1 text-right">{language.points}</td>
        </>
      }
    >
      <div className="min-w-0">
        <span className="label-eyebrow mb-1 block">Spoken</span>
        <select
          aria-label={`${language.name} spoken fluency`}
          className={`${DRAFT_FIELD_CLASS} select select-bordered select-sm w-full min-w-0`}
          {...spokenField.selectProps}
        >
          {FLUENCY_LEVELS.map((f) => (
            <option key={f} value={f}>
              {FLUENCY_LABELS[f]}
            </option>
          ))}
        </select>
      </div>
      <div className="min-w-0">
        <span className="label-eyebrow mb-1 block">Written</span>
        <select
          aria-label={`${language.name} written fluency`}
          className={`${DRAFT_FIELD_CLASS} select select-bordered select-sm w-full min-w-0`}
          {...writtenField.selectProps}
        >
          {FLUENCY_LEVELS.map((f) => (
            <option key={f} value={f}>
              {FLUENCY_LABELS[f]}
            </option>
          ))}
        </select>
      </div>
    </PointEntryRow>
  );
}

export function LanguagesPanel({
  character,
  canWrite,
}: { character: CharacterDetail; canWrite: boolean }) {
  return <LanguagesTable key={character.id} character={character} canWrite={canWrite} />;
}

function LanguagesTable({
  character,
  canWrite,
}: { character: CharacterDetail; canWrite: boolean }) {
  const [pointsError, setPointsError] = useState<string | null>(null);
  const race = racialProfile(character.race);
  return (
    <section className="min-w-0">
      <PointEntryTable
        collection="language"
        character={character}
        canWrite={canWrite}
        defaults={LANGUAGE_CREATION_DEFAULTS}
        onDiscarded={() => setPointsError(null)}
        renderForm={(creation, submission) => (
          <AddLanguageForm
            submission={submission}
            creation={creation}
            pointsError={pointsError}
            setPointsError={setPointsError}
            iq={character.iq + (race.attributeModifiers.iq ?? 0)}
            maySplit={
              allowsSplitNativeTongue(character.traits) || allowsSplitNativeTongue(race.traits)
            }
            usedAllowance={usedNativeAllowance(character.languages)}
            characterId={character.id}
            campaignId={character.campaignId ?? null}
            canWrite={canWrite}
          />
        )}
        columns={
          <>
            <TableHeader column="spoken" label="Spoken" className="hidden w-24 sm:table-cell" />
            <TableHeader column="written" label="Written" className="hidden w-24 sm:table-cell" />
          </>
        }
      >
        {character.languages.map((entry) => (
          <LanguageRow
            key={entry.id}
            characterId={character.id}
            language={entry}
            canWrite={canWrite}
          />
        ))}
      </PointEntryTable>
    </section>
  );
}
