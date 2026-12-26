import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { locationLabel } from '../../../../shared/constants/hitLocations.ts';
import { traitPurchaseMechanics } from '../../../../shared/domain/libraryPurchaseMechanics.ts';
import { computeTraitCost } from '../../../../shared/domain/traitCost.ts';
import { formatSigned } from '../../../../shared/format/number.ts';
import type { PricingResolution } from '../../../../shared/schemas/calculation.ts';
import type { LibraryTraitOut } from '../../../../shared/schemas/campaignLibrary.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { type TraitEffect, traitEffect } from '../../../../shared/schemas/effects.ts';
import {
  CULTURAL_FAMILIARITY_POINTS,
  type CultureOrigin,
} from '../../../../shared/schemas/trait.ts';
import type { TraitModifier as AppliedTraitModifier } from '../../../../shared/schemas/trait.ts';
import type { TraitOut, TraitVariant } from '../../../../shared/schemas/trait.ts';
import { Markdown } from '../../../components/markdown/Markdown.tsx';
import { RichTextEditor } from '../../../components/markdown/RichTextEditor.tsx';
import { AppIcon } from '../../../components/ui/AppIcon.tsx';
import { FoldSection } from '../../../components/ui/FoldSection.tsx';
import { LibraryAutocomplete } from '../../../components/ui/LibraryAutocomplete.tsx';
import {
  LibraryModifierPicker,
  applyModifierToggle,
} from '../../../components/ui/LibraryModifierPicker.tsx';
import { Table, TableBody } from '../../../components/ui/Table.tsx';
import { DraftStatus, draftAccentClass } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from '../../../hooks/useDraftField.ts';
import { useCampaignHouseRules } from '../../campaigns/useCampaignHouseRules.ts';
import { EffectsEditor, effectPreview } from '../../library/EffectsEditor.tsx';
import { PricingResolver } from '../../library/PricingResolver.tsx';
import { RepriceEntry } from '../../library/RepriceEntry.tsx';
import { pricingDisplayValue } from '../../library/pricingDisplay.ts';
import { LibraryMechanicsNote } from './LibraryMechanicsNote.tsx';
import { ENTRY_EDIT_BUTTON_CLASS, ENTRY_NAME_BUTTON_CLASS } from './entryRowControls.ts';
import {
  type TraitSort,
  readTraitTablePreferences,
  saveTraitTablePreferences,
} from './traitTablePreferences.ts';
import { useAddEntityForm } from './useAddEntityForm.ts';
import { useConfirmedEntityDelete } from './useConfirmedEntityDelete.tsx';
import {
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
} from './useEntityRowPatch.ts';
import { useLibraryFetcher } from './useLibraryFetcher.ts';
import {
  type SheetCreationDraft,
  creationToggleLabel,
  useSheetCreationDraft,
} from './useSheetCreationDraft.ts';
import {
  SortableHeader,
  compareOptionalLevel,
  compareTableText,
  useSortableCharacterRows,
} from './useSortableCharacterRows.tsx';

const TRAIT_KINDS = [
  'advantage',
  'disadvantage',
  'perk',
  'quirk',
  'language',
  'cultural_familiarity',
] as const;

type TraitKind = (typeof TRAIT_KINDS)[number];

function traitKindLabel(kind: TraitKind): string {
  return kind.replaceAll('_', ' ');
}

function traitFilterValues(trait: TraitOut) {
  return {
    name: trait.name,
    kind: traitKindLabel(trait.kind),
    points: trait.points,
    level: trait.level,
  };
}

/**
 * Kinds the add form may create. `language` was moved out of
 * character_traits in migration 0028 (first-class character_languages
 * owns fluency/cost now), so creating a legacy language trait today
 * produces a row that never renders anywhere. The enum stays writable
 * for old clients; this only stops the current UI offering it.
 */
const CREATABLE_TRAIT_KINDS: readonly TraitKind[] = TRAIT_KINDS.filter((k) => k !== 'language');

interface AddTraitFormProps {
  characterId: string;
  campaignId: string | null;
  canWrite: boolean;
  creation: SheetCreationDraft<TraitCreationValues>;
}

type TraitCreationValues = {
  name: string;
  kind: TraitKind;
  points: string;
  /** Library entry id (for the FK) and the full entry (for the modifier picker). */
  pickedLibraryId: string | null;
  pickedTrait: LibraryTraitOut | null;
  selectedModifiers: string[];
  /** Level input draft (string for tolerance to mid-edit blank value). */
  levelDraft: string;
  /** Selected variant name; null = base form. */
  variantName: string | null;
  pricing: PricingResolution | null;
  resolvedModifiers: AppliedTraitModifier[];
};

const TRAIT_CREATION_DEFAULTS: TraitCreationValues = {
  name: '',
  kind: 'advantage',
  points: '0',
  pickedLibraryId: null,
  pickedTrait: null,
  selectedModifiers: [],
  levelDraft: '',
  variantName: null,
  pricing: null,
  resolvedModifiers: [],
};

function describeTraitDraft(values: TraitCreationValues): string {
  const name = values.name.trim();
  return name ? `new trait ${name}` : 'new trait';
}

interface TraitSnapshot {
  pricingResolution: PricingResolution | null;
  resolvedModifiers: AppliedTraitModifier[];
  name: string;
  nameRaw: string;
  kind: TraitKind;
  points: number;
  pointsRaw: string;
  /** Trait level (when the library entry has pointsPerLevel). */
  level: number | null;
  levelRaw: string;
  /** Selected library variant name, or null for the base form. */
  variantName: string | null;
  libraryTraitId: string | null;
  /** When non-empty, list of selected library modifier names to write into trait.modifiers. */
  selectedModifierNames: readonly string[];
  /** Snapshot of the picked trait's catalogue entry (for resolving modifier metadata at create time). */
  pickedTrait: LibraryTraitOut | null;
  draftVersion: number;
}

/**
 * Combine basePoints + level*pointsPerLevel + variant adjustment + modifier
 * percent/flat into a final cost.  Mirrors computeLeveledTraitCost in
 * shared/domain/modifierMath.ts but uses the UI's `computeTraitCost`
 * (Math.ceil rounding) for consistency with the existing modifier picker.
 */
function previewLeveledCost(
  basePoints: number,
  pointsPerLevel: number | null | undefined,
  level: number | null,
  variant: TraitVariant | null,
  selectedModifiers: ReadonlyArray<{ costType: 'percent' | 'flat'; costValue: number }>,
  limitationCapPercent: number,
): number {
  const leveled = basePoints + (pointsPerLevel ?? 0) * (level ?? 0);
  let withVariant = leveled;
  if (variant?.pointCostMultiplier !== undefined) {
    withVariant =
      leveled >= 0
        ? Math.ceil(leveled * variant.pointCostMultiplier)
        : Math.floor(leveled * variant.pointCostMultiplier);
  }
  if (variant?.pointCostDelta !== undefined) withVariant += variant.pointCostDelta;
  return computeTraitCost(withVariant, selectedModifiers, limitationCapPercent);
}

type IntCheck = { value: number } | { error: string };

/** Whole-number draft check that never reads blank or junk as 0. */
function checkInt(raw: string, min: number, max: number, blank: string): IntCheck {
  const text = raw.trim();
  if (text === '') return { error: blank };
  const n = Number(text);
  if (!Number.isInteger(n)) return { error: 'Enter a whole number.' };
  if (n < min || n > max) return { error: `Must be between ${min} and ${max}.` };
  return { value: n };
}

function AddTraitForm({ characterId, campaignId, canWrite, creation }: AddTraitFormProps) {
  const { draft, values, setField, setValues } = creation;
  const {
    name,
    kind,
    points,
    pickedLibraryId,
    pickedTrait,
    selectedModifiers,
    levelDraft,
    variantName,
    pricing,
    resolvedModifiers,
  } = values;
  const [resolverOpen, setResolverOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  // A discarded or fully reverted draft also clears its validation prompts.
  useEffect(() => {
    if (!draft.dirty) {
      setAttempted(false);
      setResolverOpen(false);
    }
  }, [draft.dirty]);
  const formRef = useRef<HTMLFormElement>(null);
  const levelInput = useRef<HTMLInputElement>(null);
  const pointsInput = useRef<HTMLInputElement>(null);
  const nameError = useId();
  const levelErrorId = useId();
  const pointsErrorId = useId();
  // The picked library entry is dropped whenever the user types past the
  // prefilled name.
  const draftVersion = useRef(0);
  const editName = (value: string) => {
    draftVersion.current++;
    setResolverOpen(false);
    setValues({
      name: value,
      pricing: null,
      resolvedModifiers: [],
      pickedLibraryId: null,
      pickedTrait: null,
      selectedModifiers: [],
      levelDraft: '',
      variantName: null,
    });
  };

  const { limitationCapPercent } = useCampaignHouseRules(campaignId);
  const { fetchOptions, allSources, setAllSources } = useLibraryFetcher<LibraryTraitOut>(
    'traits',
    campaignId,
  );
  const {
    creating,
    submit: submitEntity,
    reject,
    flashProps,
  } = useAddEntityForm({
    entityClass: 'character_trait',
    characterId,
    label: 'trait',
  });

  const isLeveled = pickedTrait?.pointsPerLevel != null;
  const hasVariants = (pickedTrait?.variants?.length ?? 0) > 0;
  const levelMax = pickedTrait?.maxLevel ?? 99;
  const levelCheck: IntCheck | null = isLeveled
    ? checkInt(levelDraft, 0, levelMax, 'Enter a level (0 or more).')
    : null;
  // Only previews a cost while the draft is invalid; submission is blocked in that case.
  const parsedLevel = levelCheck && 'value' in levelCheck ? levelCheck.value : 0;
  const selectedVariant: TraitVariant | null =
    pickedTrait?.variants?.find((v) => v.name === variantName) ?? null;

  // Live cost preview when the picker is open: re-derives points from
  // level + variant + selected modifier names, so the form's `points`
  // field stays in sync with what the user is toggling.
  const computedPoints =
    pickedTrait !== null
      ? previewLeveledCost(
          pricing?.outputs.points ?? pickedTrait.basePoints,
          pricing ? null : (pickedTrait.pointsPerLevel ?? null),
          isLeveled ? parsedLevel : null,
          selectedVariant,
          [
            ...pickedTrait.availableModifiers.filter((m) => selectedModifiers.includes(m.name)),
            ...resolvedModifiers,
          ],
          limitationCapPercent,
        )
      : null;

  const usePreview =
    computedPoints !== null &&
    (pricing !== null ||
      resolvedModifiers.length > 0 ||
      selectedModifiers.length > 0 ||
      isLeveled ||
      selectedVariant !== null);
  // A culture's price depends on the character, not the library entry, so it
  // stays editable unless the entry computes it.
  const isCulture = kind === 'cultural_familiarity';
  const livePoints = isCulture && !usePreview ? null : computedPoints;
  const pointsCheck: IntCheck = usePreview
    ? checkInt(String(livePoints), -1000, 1000, 'Enter points (0 for none).')
    : checkInt(points, -1000, 1000, 'Enter points (0 for none).');
  const nameMissing = !name.trim();
  const levelError =
    levelCheck && 'error' in levelCheck && (attempted || levelDraft.trim() !== '')
      ? levelCheck.error
      : null;
  const pointsError =
    'error' in pointsCheck && (attempted || usePreview || points.trim() !== '')
      ? pointsCheck.error
      : null;

  async function submit(snap: TraitSnapshot) {
    if (snap.pickedTrait && snap.pickedTrait.campaignId !== campaignId) {
      reject('Campaign changed — select a trait from the current campaign library');
      return;
    }
    const modifiers =
      snap.pickedTrait !== null
        ? snap.pickedTrait.availableModifiers.filter((m) =>
            snap.selectedModifierNames.includes(m.name),
          )
        : [];
    await submitEntity(
      {
        name: snap.name,
        kind: snap.kind,
        points: snap.points,
        characterId,
        ...(snap.level !== null ? { level: snap.level } : {}),
        ...(snap.variantName !== null ? { variantName: snap.variantName } : {}),
        ...(snap.libraryTraitId ? { libraryTraitId: snap.libraryTraitId } : {}),
        pricingResolution: snap.pricingResolution,
        modifiers: [...modifiers, ...snap.resolvedModifiers],
      },
      () => {
        // A library pick and its name, level, variant, modifiers, pricing and
        // points form one draft. Any edit after submit preserves the entire
        // draft; otherwise each field resets only while it still holds the
        // submitted value.
        if (draftVersion.current === snap.draftVersion) {
          creation.clearSubmitted({
            name: snap.nameRaw,
            kind: snap.kind,
            points: snap.pointsRaw,
            pickedLibraryId: snap.libraryTraitId,
            pickedTrait: snap.pickedTrait,
            selectedModifiers: [...snap.selectedModifierNames],
            levelDraft: snap.levelRaw,
            variantName: snap.variantName,
            pricing: snap.pricingResolution,
            resolvedModifiers: snap.resolvedModifiers,
          });
        }
      },
      snap.pickedTrait && snap.libraryTraitId
        ? traitPurchaseMechanics(snap.pickedTrait, snap.libraryTraitId)
        : null,
    );
  }

  if (!canWrite) return null;

  return (
    <form
      ref={formRef}
      {...flashProps}
      className={`field-rollback-flash flex flex-col gap-2 p-3 bg-base-100/40 border border-base-300 rounded ${draftAccentClass(draft.dirty)}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (creating || !creation.ready) return;
        if (pickedTrait?.calculation && !pricing && !nameMissing) {
          setResolverOpen(true);
          return;
        }
        const levelBad = levelCheck !== null && 'error' in levelCheck;
        if (nameMissing || levelBad || 'error' in pointsCheck) {
          setAttempted(true);
          const target = nameMissing
            ? formRef.current?.querySelector<HTMLElement>(
                '[aria-labelledby="add-trait-name-label"]',
              )
            : levelBad
              ? levelInput.current
              : pointsInput.current;
          target?.focus();
          return;
        }
        setAttempted(false);
        // When the modifier picker is active, prefer the live cost
        // preview over whatever's in the points input — the user's
        // intent is "what the picker says" once they've toggled
        // anything.  If they haven't (livePoints === pickedTrait.basePoints
        // and selectedModifiers is empty), the field still works.
        const submittedPoints = (pointsCheck as { value: number }).value;
        void submit({
          name: name.trim(),
          nameRaw: name,
          kind,
          points: submittedPoints,
          pointsRaw: points,
          level: levelCheck ? (levelCheck as { value: number }).value : null,
          levelRaw: levelDraft,
          variantName,
          libraryTraitId: pickedLibraryId,
          selectedModifierNames: selectedModifiers,
          pickedTrait,
          pricingResolution: pricing,
          resolvedModifiers,
          draftVersion: draftVersion.current,
        });
      }}
    >
      {resolverOpen && pickedTrait && campaignId && (
        <PricingResolver
          campaignId={campaignId}
          section="traits"
          entry={pickedTrait}
          initial={pricing}
          initialModifiers={resolvedModifiers}
          variant={selectedVariant}
          onCancel={() => setResolverOpen(false)}
          onResolve={(resolution, modifiers) => {
            draftVersion.current++;
            setValues({
              pricing: resolution,
              resolvedModifiers: modifiers,
              ...(typeof resolution.inputs.level === 'number'
                ? { levelDraft: String(resolution.inputs.level) }
                : {}),
            });
            setResolverOpen(false);
          }}
        />
      )}
      {pricing && (
        <button type="button" className="btn btn-sm" onClick={() => setResolverOpen(true)}>
          Change pricing choices
        </button>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="form-control flex-1 min-w-[10rem]">
          <span className="label-text text-xs" id="add-trait-name-label">
            Trait name
          </span>
          {campaignId ? (
            <LibraryAutocomplete<LibraryTraitOut>
              value={name}
              onChange={editName}
              onPick={(opt) => {
                draftVersion.current++;
                setResolverOpen(true);
                setValues({
                  name: opt.name,
                  kind: opt.kind,
                  points: String(opt.basePoints),
                  pickedLibraryId: opt.id,
                  pickedTrait: opt,
                  pricing: null,
                  resolvedModifiers: [],
                  selectedModifiers: [],
                  // Default level to 1 for leveled traits (most useful starting
                  // value); leave blank otherwise so the input stays out of the way.
                  levelDraft: opt.pointsPerLevel != null ? '1' : '',
                  variantName: null,
                });
              }}
              fetchOptions={fetchOptions}
              sourceSelection={
                campaignId && setAllSources ? { allSources, onChange: setAllSources } : undefined
              }
              getOptionKey={(o) => o.id}
              renderOption={(o) => (
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate">
                    {o.name}
                    <span className="ml-1 text-xs uppercase tracking-wider text-muted">
                      {o.kind.replace('_', ' ')}
                    </span>
                  </span>
                  <span className="num text-xs text-base-content/70">
                    {o.sourceLocator ?? ''} ·{' '}
                    {pricingDisplayValue(o.calculation, 'points', o.basePoints) == null
                      ? 'Calculated'
                      : `${pricingDisplayValue(o.calculation, 'points', o.basePoints)} pts`}
                  </span>
                </span>
              )}
              placeholder="e.g. Combat Reflexes"
              inputProps={{
                'aria-labelledby': 'add-trait-name-label',
                'aria-invalid': attempted && nameMissing,
                ...(attempted && nameMissing ? { 'aria-describedby': nameError } : {}),
              }}
            />
          ) : (
            <input
              aria-labelledby="add-trait-name-label"
              aria-invalid={attempted && nameMissing}
              aria-describedby={attempted && nameMissing ? nameError : undefined}
              className="input input-bordered input-sm"
              value={name}
              onChange={(e) => editName(e.target.value)}
              placeholder="e.g. Combat Reflexes"
            />
          )}
          {attempted && nameMissing && (
            <span id={nameError} role="alert" className="text-error text-xs">
              Enter a trait name.
            </span>
          )}
        </div>
        <label className="form-control">
          <span className="label-text text-xs">Kind</span>
          <select
            className="select select-bordered select-sm"
            value={kind}
            onChange={(e) => {
              draftVersion.current++;
              setField('kind', e.target.value as TraitKind);
            }}
          >
            {CREATABLE_TRAIT_KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        {isLeveled && !pricing && (
          <label className="form-control w-20">
            <span
              className="label-text text-xs"
              title={
                pickedTrait?.maxLevel != null
                  ? `Leveled trait — max ${pickedTrait.maxLevel} (${pickedTrait.pointsPerLevel} pts/level)`
                  : `Leveled trait (${pickedTrait?.pointsPerLevel} pts/level)`
              }
            >
              Level
            </span>
            <input
              ref={levelInput}
              type="number"
              min="0"
              max={levelMax}
              className="input input-bordered input-sm num"
              aria-invalid={levelError !== null}
              aria-describedby={levelError ? levelErrorId : undefined}
              value={levelDraft}
              onChange={(e) => {
                draftVersion.current++;
                setField('levelDraft', e.target.value);
              }}
              aria-label="Trait level"
            />
            {levelError && (
              <span id={levelErrorId} role="alert" className="text-error text-xs">
                {levelError}
              </span>
            )}
          </label>
        )}
        {isCulture && livePoints === null && (
          <label className="form-control">
            <span className="label-text text-xs">Culture</span>
            <select
              className="select select-bordered select-sm"
              value={
                Object.entries(CULTURAL_FAMILIARITY_POINTS).find(
                  ([, cost]) => String(cost) === points.trim(),
                )?.[0] ?? ''
              }
              onChange={(e) => {
                draftVersion.current++;
                setField(
                  'points',
                  String(CULTURAL_FAMILIARITY_POINTS[e.target.value as CultureOrigin]),
                );
              }}
            >
              <option value="" disabled>
                Custom
              </option>
              <option value="home">Home (0)</option>
              <option value="same_species">Same species (1)</option>
              <option value="other_species">Other species (2)</option>
            </select>
          </label>
        )}
        <div className="form-control w-20">
          <label className="form-control">
            <span className="label-text text-xs">Pts</span>
            <input
              ref={pointsInput}
              aria-invalid={pointsError !== null}
              aria-describedby={pointsError ? pointsErrorId : undefined}
              className="input input-bordered input-sm num"
              value={livePoints !== null ? String(livePoints) : points}
              readOnly={livePoints !== null}
              onChange={(e) => {
                draftVersion.current++;
                setField('points', e.target.value);
              }}
              title={
                livePoints !== null
                  ? 'Computed from base + level + variant + modifiers. Edit those inputs to change.'
                  : 'Free-form point cost.'
              }
            />
          </label>
          {pointsError && (
            <span id={pointsErrorId} role="alert" className="text-error text-xs">
              {pointsError}
            </span>
          )}
        </div>
        <button
          type="submit"
          className="btn btn-sm btn-primary"
          disabled={creating || !creation.ready}
        >
          {creating ? 'Adding…' : 'Add'}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <DraftStatus draft={draft} className="mr-auto" />
        {draft.dirty && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={creation.requestDiscard}>
            Discard draft
          </button>
        )}
      </div>
      {hasVariants && pickedTrait !== null && (
        <label className="form-control">
          <span className="label-text text-xs">Variant</span>
          <select
            className="select select-bordered select-sm"
            value={variantName ?? ''}
            onChange={(e) => {
              draftVersion.current++;
              setField('variantName', e.target.value || null);
            }}
          >
            <option value="">(base form)</option>
            {pickedTrait.variants.map((v) => {
              const adj: string[] = [];
              if (v.pointCostMultiplier !== undefined) {
                adj.push(`×${v.pointCostMultiplier}`);
              }
              if (v.pointCostDelta !== undefined) {
                adj.push(`${formatSigned(v.pointCostDelta)} pts`);
              }
              const adjStr = adj.length > 0 ? ` (${adj.join(', ')})` : '';
              return (
                <option key={v.name} value={v.name}>
                  {v.name}
                  {adjStr}
                </option>
              );
            })}
          </select>
          {selectedVariant?.description && (
            <Markdown
              source={selectedVariant.description}
              className="mt-1 text-xs text-dim leading-snug"
            />
          )}
        </label>
      )}
      {pickedTrait !== null &&
        pickedTrait.availableModifiers.length > 0 &&
        !pricing &&
        !pickedTrait.calculation && (
          <LibraryModifierPicker
            basePoints={
              // Show base+level+variant cost so modifier percentages preview
              // against the right starting figure.
              previewLeveledCost(
                pickedTrait.basePoints,
                pickedTrait.pointsPerLevel ?? null,
                isLeveled ? parsedLevel : null,
                selectedVariant,
                [],
                limitationCapPercent,
              )
            }
            limitationCapPercent={limitationCapPercent}
            available={pickedTrait.availableModifiers}
            selectedNames={selectedModifiers}
            onToggle={(modName) => {
              draftVersion.current++;
              setField('selectedModifiers', [
                ...applyModifierToggle(pickedTrait.availableModifiers, selectedModifiers, modName),
              ]);
            }}
          />
        )}
    </form>
  );
}

type TraitRowMode = 'closed' | 'details' | 'edit';

interface TraitRowProps {
  characterId: string;
  campaignId: string | null;
  characterSkills: CharacterDetail['skills'];
  trait: TraitOut;
  inventory: CharacterDetail['inventory'];
  canWrite: boolean;
  mode: TraitRowMode;
  visible: boolean;
  highlighted: boolean;
  onMode: (mode: TraitRowMode) => void;
}

const characterEffectsSchema = traitEffect.array().max(50);

function CharacterEffectsEditor({
  trait,
  inventory,
  campaignId,
  characterSkills,
  rowPatch,
}: {
  trait: TraitOut;
  inventory: CharacterDetail['inventory'];
  campaignId: string | null;
  characterSkills: CharacterDetail['skills'];
  rowPatch: ReturnType<typeof useEntityRowPatch>;
}) {
  const [valid, setValid] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const [removeRequested, setRemoveRequested] = useState(false);
  const hideEffects = useCallback(() => {
    setHasOpened(false);
    setEditorOpen(false);
    setValid(true);
    setEditorVersion((version) => version + 1);
  }, []);
  const effectsSaver = rowPatch.draftOptions<TraitEffect[] | undefined>('customEffects');
  const effectsField = useDraftField<TraitEffect[]>({
    name: `${trait.name} effects`,
    serverValue: trait.customEffects ?? [],
    format: JSON.stringify,
    parse: (raw) => characterEffectsSchema.parse(JSON.parse(raw) as unknown),
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ...effectsSaver,
    readRollbackValue: async () =>
      ('readRollbackValue' in effectsSaver ? await effectsSaver.readRollbackValue() : null) ?? [],
  });
  const effects = characterEffectsSchema.parse(JSON.parse(effectsField.value) as unknown);
  useEffect(() => {
    if (!removeRequested || effectsField.isSaving) return;
    if (effects.length === 0 && !effectsField.error) hideEffects();
    setRemoveRequested(false);
  }, [removeRequested, effectsField.isSaving, effectsField.error, effects.length, hideEffects]);

  if (effects.length === 0 && !hasOpened) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          setHasOpened(true);
          setEditorOpen(true);
        }}
      >
        + Add effects
      </button>
    );
  }

  return (
    <details
      className={`${DRAFT_FIELD_CLASS} rounded-lg border border-base-300 bg-base-100/50 p-2`}
      data-flashing={effectsField.inputProps['data-flashing']}
      data-flash-parity={effectsField.inputProps['data-flash-parity']}
      open={editorOpen}
      onToggle={(event) => {
        setEditorOpen(event.currentTarget.open);
        if (event.currentTarget.open) setHasOpened(true);
      }}
    >
      <summary className="cursor-pointer text-xs font-medium">
        Effects{effects.length > 0 ? ` (${effects.length})` : ''}
      </summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-base-content/60">
          “This inventory item” binds a bonus to one weapon and becomes inactive while it is
          unequipped.
        </p>
        <EffectsEditor
          campaignId={campaignId}
          characterSkills={characterSkills}
          key={editorVersion}
          effects={effects}
          inventoryItems={inventory}
          onDraftChange={() => {
            setRemoveRequested(false);
            effectsField.setValue(effectsField.value);
          }}
          onChange={(next) => effectsField.setValue(JSON.stringify(next))}
          onValidityChange={setValid}
        />
        {effectsField.error && <p className="text-xs text-error">{effectsField.error}</p>}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className="btn btn-ghost btn-sm text-error"
            onClick={() => {
              setRemoveRequested(true);
              effectsField.setValue('[]');
              effectsField.commit();
            }}
          >
            Remove effects
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!valid}
            onClick={effectsField.commit}
          >
            {effectsField.isSaving ? 'Save latest changes' : 'Save effects'}
          </button>
        </div>
      </div>
    </details>
  );
}

function traitEffectSummary(
  effect: TraitEffect,
  inventory: CharacterDetail['inventory'] = [],
): string {
  let summary = effectPreview(effect);
  if (effect.target === 'dr' && effect.hitLocation) {
    summary += ` at ${locationLabel(effect.hitLocation)}`;
  }
  const weaponSelector = effect.weaponSelector;
  if (weaponSelector?.kind === 'inventory_item') {
    const item = inventory.find((candidate) => candidate.id === weaponSelector.inventoryItemId);
    const itemLabel = item ? `“${item.name}”` : `inventory item ${weaponSelector.inventoryItemId}`;
    summary = summary.replace('selected inventory item', itemLabel);
  }
  return summary;
}

function TraitConfiguredDetails({ trait }: { trait: TraitOut }) {
  const libraryEffects = trait.libraryMechanics?.effects;
  return (
    <div className="space-y-3 text-xs">
      <LibraryMechanicsNote mechanics={trait.libraryMechanics} />
      {trait.modifiers.length > 0 && (
        <div>
          <h4 className="label-eyebrow mb-1">Modifiers</h4>
          <ul className="space-y-1">
            {trait.modifiers.map((modifier) => (
              <li className="min-w-0 break-words" key={`${modifier.category}:${modifier.name}`}>
                <span className="font-medium">{modifier.name}</span>{' '}
                <span className="text-base-content/60">
                  ({formatSigned(modifier.costValue)}
                  {modifier.costType === 'percent' ? '%' : ' pts'})
                </span>
                {modifier.description && (
                  <span className="block text-base-content/60">{modifier.description}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {Array.isArray(libraryEffects) && libraryEffects.length > 0 && (
        <div>
          <h4 className="label-eyebrow mb-1">Library effects</h4>
          <ul className="space-y-1 text-base-content/70">
            {libraryEffects.map((effect, index) => (
              <li key={`${traitEffectSummary(effect)}:${index}`}>{traitEffectSummary(effect)}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function TraitCustomEffects({
  trait,
  inventory,
}: {
  trait: TraitOut;
  inventory: CharacterDetail['inventory'];
}) {
  const effects = trait.customEffects ?? [];
  if (effects.length === 0) return null;
  return (
    <div>
      <h4 className="label-eyebrow mb-1">Effects</h4>
      <ul className="space-y-1 text-xs text-base-content/70">
        {effects.map((effect, index) => (
          <li key={`${traitEffectSummary(effect, inventory)}:${index}`}>
            {traitEffectSummary(effect, inventory)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function DisadvantageLimitToggle({
  trait,
  rowPatch,
}: {
  trait: TraitOut;
  rowPatch: ReturnType<typeof useEntityRowPatch>;
}) {
  const field = useDraftField<boolean>({
    name: `${trait.name} disadvantage limit exemption`,
    serverValue: trait.disadvantageLimitExempt ?? false,
    parse: (raw) => raw === 'true',
    ...rowPatch.draftOptions<boolean>('disadvantageLimitExempt'),
  });
  return (
    <label
      className="field-rollback-flash label min-h-11 cursor-pointer justify-start gap-2 whitespace-normal text-base-content"
      data-flashing={field.inputProps['data-flashing']}
      data-flash-parity={field.inputProps['data-flash-parity']}
    >
      <input
        type="checkbox"
        className="checkbox checkbox-sm"
        aria-label={`${trait.name} doesn't count toward disadvantage limit`}
        checked={field.value === 'true'}
        onChange={(e) => {
          field.setValue(String(e.target.checked));
          field.commit();
        }}
      />
      <span className="text-sm">Doesn't count toward disadvantage limit</span>
    </label>
  );
}

function TraitRow({
  characterId,
  campaignId,
  characterSkills,
  trait,
  inventory,
  canWrite,
  mode,
  visible,
  highlighted,
  onMode,
}: TraitRowProps) {
  const rowPatch = useEntityRowPatch('character_trait', trait.id, characterId, trait.name, {
    canWrite,
  });

  const nameField = useEntityNameField(rowPatch, trait.name);
  // Unbounded (no min/max) — matches the previous inline validator,
  // which only checked "is this an integer."
  const pointsField = useEntityPointsField(rowPatch, trait.name, trait.points, (raw) => {
    const checked = checkInt(raw, -1000, 1000, 'Enter points (0 for none).');
    if ('error' in checked) throw new Error(checked.error.replace(/\.$/, '').toLowerCase());
    return checked.value;
  });
  const notesField = useDraftField<string | null>({
    name: `${trait.name} notes`,
    serverValue: trait.notes ?? null,
    format: (value) => value ?? '',
    parse: (s) => (s.trim().length === 0 ? null : s),
    ...rowPatch.draftOptions<string | null>('notes'),
  });
  const hasSourceRules = Boolean(trait.libraryMechanics || trait.modifiers.length > 0);
  const hasCustomEffects = (trait.customEffects ?? []).length > 0;
  // Mount the Markdown editor on first edit, then keep it so drafts survive closing.
  const [editorMounted, setEditorMounted] = useState(false);
  if (mode === 'edit' && !editorMounted) setEditorMounted(true);
  const hasDetails = Boolean(trait.notes) || hasSourceRules || hasCustomEffects;
  const expanded = mode === 'details' ? hasDetails : mode === 'edit' && canWrite;

  const deletion = useConfirmedEntityDelete({
    entityClass: 'character_trait',
    noun: 'trait',
    label: trait.name,
    entity: trait,
    characterId,
  });

  return (
    <TableBody
      {...(!highlighted
        ? {
            filterValues: {
              name: trait.name,
              kind: traitKindLabel(trait.kind),
              points: trait.points,
              level: trait.level,
            },
          }
        : {})}
      aria-label={trait.name}
      hidden={!visible && !highlighted}
    >
      <tr
        id={`trait-${trait.id}`}
        aria-current={highlighted ? true : undefined}
        className={`${highlighted ? 'bg-primary/20 outline outline-2 outline-primary ' : expanded ? 'bg-primary/5 ' : ''}scroll-mt-24 target:!bg-primary/20 target:outline target:outline-2 target:outline-primary`}
      >
        <td className="min-w-0 py-2">
          <div className="flex min-w-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              {hasDetails ? (
                <button
                  type="button"
                  className={`${ENTRY_NAME_BUTTON_CLASS} block`}
                  onClick={() => onMode(mode === 'details' ? 'closed' : 'details')}
                  aria-expanded={mode === 'details'}
                  aria-label={`View ${trait.name}`}
                >
                  {trait.name}
                </button>
              ) : (
                <span className="block min-w-0 break-words font-medium">{trait.name}</span>
              )}
              <span className="mt-0.5 block text-xs capitalize text-muted sm:hidden">
                {traitKindLabel(trait.kind)}
              </span>
              {trait.variantName && (
                <span className="block break-words text-xs italic text-muted">
                  {trait.variantName}
                </span>
              )}
            </div>
            {canWrite && (
              <button
                type="button"
                className={ENTRY_EDIT_BUTTON_CLASS}
                onClick={() => onMode(mode === 'edit' ? 'closed' : 'edit')}
                aria-expanded={mode === 'edit'}
                aria-label={`Edit ${trait.name}`}
              >
                <AppIcon name="edit" size={16} />
              </button>
            )}
          </div>
        </td>
        <td className="w-0 overflow-hidden p-0 text-center text-xs capitalize text-base-content/70 sm:w-32 sm:px-3">
          <span className="hidden sm:inline">{traitKindLabel(trait.kind)}</span>
        </td>
        <td className="num w-11 text-right text-xs text-base-content/70 sm:w-14">{trait.points}</td>
        <td className="num w-12 text-right text-xs text-base-content/70 sm:w-16">
          {trait.level ?? '—'}
        </td>
      </tr>
      {canWrite && (
        <tr hidden={mode !== 'edit'}>
          <td colSpan={4} className="border-b border-base-300 bg-base-200 p-0">
            <div className="space-y-3 px-3 py-4 md:px-14 md:py-5">
              <RepriceEntry section="traits" entry={trait} />
              <div
                className={`grid grid-cols-1 gap-2 md:gap-3 ${
                  trait.level == null
                    ? 'md:grid-cols-[minmax(0,1fr)_10rem_6rem]'
                    : 'md:grid-cols-[minmax(0,1fr)_10rem_6rem_6rem]'
                }`}
              >
                <fieldset className="fieldset min-w-0 p-0">
                  <legend className="fieldset-legend text-xs">Name</legend>
                  <input
                    aria-label={`${trait.name} name`}
                    className={`${DRAFT_FIELD_CLASS} input input-sm w-full`}
                    {...nameField.inputProps}
                  />
                </fieldset>
                <fieldset className="fieldset min-w-0 p-0">
                  <legend className="fieldset-legend text-xs">Type</legend>
                  <span className="flex min-h-8 items-center text-sm capitalize text-base-content/70">
                    {traitKindLabel(trait.kind)}
                  </span>
                </fieldset>
                {trait.level != null && (
                  <fieldset className="fieldset min-w-0 p-0">
                    <legend className="fieldset-legend text-xs">Level</legend>
                    <span className="num flex min-h-8 items-center justify-end text-sm text-base-content/70">
                      {trait.level}
                    </span>
                  </fieldset>
                )}
                <fieldset className="fieldset min-w-0 p-0">
                  <legend className="fieldset-legend text-xs">Points</legend>
                  <input
                    aria-label={`${trait.name} points`}
                    className={`${DRAFT_FIELD_CLASS} input input-sm num w-full text-right`}
                    inputMode="numeric"
                    {...pointsField.inputProps}
                  />
                </fieldset>
              </div>
              {trait.kind !== 'quirk' &&
                (trait.kind === 'disadvantage' ||
                  trait.points < 0 ||
                  trait.disadvantageLimitExempt) && (
                  <DisadvantageLimitToggle trait={trait} rowPatch={rowPatch} />
                )}
              {trait.variantName && (
                <p className="text-xs text-base-content/70">
                  <span className="font-medium">Variant:</span> {trait.variantName}
                </p>
              )}
              <fieldset className="fieldset min-w-0 p-0">
                <legend className="fieldset-legend text-xs">Description</legend>
                {editorMounted && (
                  <RichTextEditor
                    aria-label={`${trait.name} description`}
                    value={notesField.value}
                    onChange={notesField.setValue}
                    onBlur={notesField.inputProps.onBlur}
                    onKeyDown={notesField.inputProps.onKeyDown}
                    data-flashing={notesField.inputProps['data-flashing']}
                    data-flash-parity={notesField.inputProps['data-flash-parity']}
                  />
                )}
              </fieldset>
              {hasSourceRules && (
                <details className="border-t border-base-300 pt-1">
                  <summary className="cursor-pointer py-2 text-xs text-base-content/70">
                    Source &amp; rules
                  </summary>
                  <div className="pb-2">
                    <TraitConfiguredDetails trait={trait} />
                  </div>
                </details>
              )}
              <div className={hasSourceRules ? undefined : 'border-t border-base-300 pt-3'}>
                <CharacterEffectsEditor
                  trait={trait}
                  inventory={inventory}
                  campaignId={campaignId}
                  characterSkills={characterSkills}
                  rowPatch={rowPatch}
                />
              </div>
              <footer className="flex items-center justify-between gap-3 border-t border-base-300 pt-3">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-error"
                  onClick={deletion.request}
                >
                  Delete trait
                </button>
                <button type="button" className="btn btn-sm" onClick={() => onMode('closed')}>
                  Done
                </button>
              </footer>
              {deletion.dialog}
            </div>
          </td>
        </tr>
      )}
      {mode === 'details' && hasDetails && (
        <tr>
          <td colSpan={4} className="border-b border-base-300 bg-base-200 p-0">
            <div className="space-y-3 px-3 py-4 text-sm md:px-14 md:py-5">
              {trait.notes && <Markdown source={trait.notes} />}
              {hasSourceRules && <TraitConfiguredDetails trait={trait} />}
              {hasCustomEffects && <TraitCustomEffects trait={trait} inventory={inventory} />}
            </div>
          </td>
        </tr>
      )}
    </TableBody>
  );
}

export function TraitsPanel({
  character,
  canWrite,
  anchorTraitId = null,
  hideHeading = false,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  anchorTraitId?: string | null;
  /** Set when a FoldSection already supplies the heading; standalone usage keeps its own. */
  hideHeading?: boolean;
}) {
  return (
    <TraitsTable
      key={character.id}
      hideHeading={hideHeading}
      character={character}
      canWrite={canWrite}
      anchorTraitId={anchorTraitId}
    />
  );
}

function TraitsTable({
  character,
  canWrite,
  anchorTraitId,
  hideHeading,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  anchorTraitId: string | null;
  hideHeading: boolean;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const addId = useId();
  const creation = useSheetCreationDraft({
    collection: 'trait',
    characterId: character.id,
    campaignId: character.campaignId ?? null,
    enabled: canWrite,
    defaults: TRAIT_CREATION_DEFAULTS,
    describe: describeTraitDraft,
    onDiscarded: () => setShowAdd(false),
  });
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<{ id: string; mode: TraitRowMode } | null>(null);
  const [revealedAnchor, setRevealedAnchor] = useState<string | null>(null);
  const revealingAnchor = !!anchorTraitId && anchorTraitId !== revealedAnchor;
  useEffect(() => {
    if (!anchorTraitId) {
      setRevealedAnchor(null);
      return;
    }
    if (!revealingAnchor) return;
    setQuery('');
    setRevealedAnchor(anchorTraitId);
  }, [anchorTraitId, revealingAnchor]);
  const {
    preferences,
    saveFailed,
    announcement,
    sortedRows: sortedTraits,
    visibleRows: visibleTraits,
    visibleIds: visibleTraitIds,
    sortBy,
  } = useSortableCharacterRows<TraitOut, TraitSort>({
    rows: character.traits,
    characterId: character.id,
    query: revealingAnchor ? '' : query,
    readPreferences: readTraitTablePreferences,
    savePreferences: saveTraitTablePreferences,
    comparators: {
      name: (left, right) => compareTableText(left.name, right.name),
      kind: (left, right) => compareTableText(left.kind, right.kind),
      points: (left, right) => left.points - right.points,
      level: (left, right) => compareOptionalLevel(left.level, right.level),
    },
    matchesSearch: (trait, normalizedQuery) =>
      [
        trait.name,
        traitKindLabel(trait.kind),
        trait.variantName ?? '',
        trait.notes ?? '',
        ...trait.modifiers.flatMap((modifier) => [modifier.name, modifier.description ?? '']),
        ...(trait.customEffects ?? []).map((effect) =>
          traitEffectSummary(effect, character.inventory),
        ),
        ...(trait.libraryMechanics?.effects ?? []).map((effect) => traitEffectSummary(effect)),
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(normalizedQuery),
    announcementName: (trait) => trait.name,
  });

  return (
    <section className={hideHeading ? 'min-w-0' : 'card p-0'}>
      <header
        className={`flex items-center justify-between gap-3 pb-3 ${hideHeading ? '' : 'px-4 pt-4 sm:px-5 sm:pt-5'}`}
      >
        <div className="min-w-0 flex-1">
          {!hideHeading && (
            <>
              <p className="label-eyebrow">Traits</p>
              <h2 className="font-display text-2xl">Advantages, disadvantages & quirks</h2>
            </>
          )}
          <p className={`${hideHeading ? '' : 'mt-1 '}text-xs text-base-content/60`}>
            {character.traits.length} {character.traits.length === 1 ? 'trait' : 'traits'}
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            className={`btn btn-sm shrink-0 ${showAdd ? 'btn-ghost' : 'btn-primary'}`}
            onClick={() => setShowAdd((current) => !current)}
            aria-expanded={showAdd}
            aria-controls={addId}
          >
            {creationToggleLabel(showAdd, creation.draft.dirty, 'trait')}
          </button>
        )}
      </header>

      <div
        id={addId}
        hidden={!showAdd || !canWrite}
        className={hideHeading ? 'pb-3' : 'px-4 pb-3 sm:px-5'}
      >
        <AddTraitForm
          characterId={character.id}
          campaignId={character.campaignId ?? null}
          canWrite={canWrite}
          creation={creation}
        />
      </div>
      {creation.discardDialog}

      {character.traits.length === 0 ? (
        <p className={`pb-5 text-sm text-base-content/60 ${hideHeading ? '' : 'px-4 sm:px-5'}`}>
          No traits yet.
        </p>
      ) : (
        <>
          <div className={hideHeading ? 'pb-3' : 'px-4 pb-3 sm:px-5'}>
            <label className="input input-sm flex w-full items-center gap-2 bg-base-200">
              <svg
                className="h-4 w-4 shrink-0 fill-none stroke-current text-base-content/50"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="6.5" />
                <path d="m15 15 5 5" />
              </svg>
              <input
                type="search"
                className="min-w-0 grow"
                aria-label="Search traits"
                placeholder="Search traits…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <div className="border-t border-base-300">
            <Table
              preferenceKey={`${character.id}:traits`}
              filterRows={character.traits.map(traitFilterValues)}
              searchRows={visibleTraits.map(traitFilterValues)}
              className="table table-sm w-full table-fixed"
              aria-label="Traits"
            >
              <caption className="sr-only">Character traits. Sort with column headings.</caption>
              <thead>
                <tr>
                  <SortableHeader
                    label="Trait"
                    sort="name"
                    preferences={preferences}
                    onSort={sortBy}
                  />
                  <SortableHeader
                    label="Type"
                    sort="kind"
                    preferences={preferences}
                    onSort={sortBy}
                    headerClassName="w-0 px-0 text-center sm:w-32"
                    hideButtonOnMobile
                  />
                  <SortableHeader
                    label="Points"
                    sort="points"
                    preferences={preferences}
                    onSort={sortBy}
                    headerClassName="w-11 text-right sm:w-14"
                    shortLabel="Pts"
                  />
                  <SortableHeader
                    label="Level"
                    sort="level"
                    preferences={preferences}
                    onSort={sortBy}
                    headerClassName="w-12 text-right sm:w-16"
                    shortLabel="Lvl"
                  />
                </tr>
              </thead>
              {sortedTraits.map((trait) => (
                <TraitRow
                  key={trait.id}
                  characterId={character.id}
                  campaignId={character.campaignId ?? null}
                  characterSkills={character.skills}
                  trait={trait}
                  inventory={character.inventory}
                  canWrite={canWrite}
                  mode={expanded?.id === trait.id ? expanded.mode : 'closed'}
                  visible={visibleTraitIds.has(trait.id)}
                  highlighted={
                    anchorTraitId === trait.id && (revealingAnchor || query.trim() === '')
                  }
                  onMode={(next) =>
                    setExpanded(next === 'closed' ? null : { id: trait.id, mode: next })
                  }
                />
              ))}
            </Table>
          </div>
          {visibleTraits.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-base-content/60">
              No traits match “{query}”.
            </p>
          )}
          {saveFailed && (
            <output
              className={`block pb-3 text-xs text-warning ${hideHeading ? '' : 'px-4 sm:px-5'}`}
            >
              This browser could not save the trait order. It will reset when you leave this page.
            </output>
          )}
          <output className="sr-only" aria-live="polite">
            {announcement}
          </output>
        </>
      )}
    </section>
  );
}
