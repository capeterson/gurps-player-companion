import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  maxIqWithMentalSecondaryCaps,
  maxMentalSecondaryModifier,
} from '../../../shared/domain/attributeCaps.ts';
import {
  ATTR_INFLUENCE,
  SECONDARY_INFO,
  type SecondaryModKey,
  attrNextCost,
  attrSpent,
  secondarySpent,
} from '../../../shared/domain/attributeTooltips.ts';
import { raceName } from '../../../shared/domain/race.ts';
import {
  type SituationSheet,
  type Standing,
  standingOf,
} from '../../../shared/domain/rollSituations.ts';
import { characterMagicTraits, hasMagery } from '../../../shared/domain/spellCalc.ts';
import { formatScaled, formatSigned } from '../../../shared/format/number.ts';
import type { CampaignOut } from '../../../shared/schemas/campaign.ts';
import {
  MANUAL_TEMP_EFFECT_ID,
  TEMP_STAT_AXES,
  type TempStatAxis,
} from '../../../shared/schemas/character.ts';
import { BuildEntry } from '../../buildTemplates/builder/BuildEntry.tsx';
import { MediaImage } from '../../components/MediaImage.tsx';
import { Markdown } from '../../components/markdown/Markdown.tsx';
import { RichTextEditor } from '../../components/markdown/RichTextEditor.tsx';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { EffectSourcesList } from '../../components/ui/EffectSourcesList.tsx';
import { FoldSection } from '../../components/ui/FoldSection.tsx';
import { InfoTooltip } from '../../components/ui/InfoTooltip.tsx';
import { Stat, StatCard } from '../../components/ui/StatCard.tsx';
import { TempBoostPopover } from '../../components/ui/TempBoostPopover.tsx';
import { getLocalDb } from '../../db/dexie.ts';
import { useDraftSummaries } from '../../drafts/index.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from '../../hooks/useDraftField.ts';
import { useFieldFlash } from '../../hooks/useFieldFlash.ts';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { api } from '../../lib/api.ts';
import { isGuestSession } from '../../lib/guestSession.ts';
import {
  intParser,
  nullableIntParser,
  nullableTextParser,
  scaledIntParser,
} from '../../lib/parsers.ts';
import { CampaignAssignmentControl } from './CampaignAssignmentControl.tsx';
import { CharacterRaceControl } from './CharacterRaceControl.tsx';
import {
  SHEET_CREATE_DRAFT_KINDS,
  SHEET_ICONS,
  SHEET_TABS,
  SheetNavigation,
  type SheetTab,
  sheetTabsWithDrafts,
} from './SheetNavigation.tsx';
import { parseSheetAnchor, sheetAnchor } from './sheetAnchors.ts';

import { CharacterMinimalView } from './CharacterMinimalView.tsx';
import { MechanicsUnavailable } from './MechanicsUnavailable.tsx';
import { WarningsPanel } from './WarningsPanel.tsx';
import { HistoryPanel } from './sections/HistoryPanel.tsx';
import { InventoryPanel } from './sections/InventoryPanel.tsx';
import { LanguagesPanel } from './sections/LanguagesPanel.tsx';
import { MagicSection } from './sections/MagicSection.tsx';
import { SkillsPanel } from './sections/SkillsPanel.tsx';
import { TechniquesPanel } from './sections/TechniquesPanel.tsx';
import { TraitsPanel } from './sections/TraitsPanel.tsx';
import { CombatStatusProvider } from './sections/combat/CombatStatusProvider.tsx';
import { CombatTab } from './sections/combat/CombatTab.tsx';
import { SituationTag } from './sections/situations/SituationTag.tsx';
import { useCharacterFieldSave } from './sections/useCharacterPatch.ts';
import { type TempEffectsApi, useTempEffects } from './sections/useTempEffects.ts';
import { useCharacterAccessLocal } from './useCharacterAccess.ts';
import {
  type EffectAwareCharacterDetail as CharacterDetail,
  useCharacterDetail,
} from './useCharacterDetail.ts';
import { useMirrorCampaigns } from './useMirrorCampaigns.ts';
import './characterSheet.css';

interface CountByTab {
  Skills?: number;
  Inventory?: number;
  Traits?: number;
  Magic?: number;
}

interface MeResponse {
  id: string;
  email: string;
  displayName: string;
}

type AttrField =
  | 'st'
  | 'dx'
  | 'iq'
  | 'ht'
  | 'hpMod'
  | 'willMod'
  | 'perMod'
  | 'fpMod'
  | 'speedQuarterMod'
  | 'moveMod';

interface AttrInputProps {
  label: string;
  field: AttrField;
  value: number;
  characterId: string;
  canWrite: boolean;
  min: number;
  max: number;
  width: string;
  /** "lg" renders a bordered input; "sm" renders a borderless inline number. */
  size?: 'lg' | 'sm';
  /** Scale factor for display (e.g. 0.25 converts stored quarter-units to decimal). */
  displayScale?: number | undefined;
}

function AttrInput({
  label,
  field,
  value,
  characterId,
  canWrite,
  min,
  max,
  width,
  size = 'lg',
  displayScale = 1,
}: AttrInputProps) {
  // Use the bundled saver so the input subscribes to the flashBus on
  // its own key.  Without `flashKey` an async server rejection would
  // toast but never visually flash this input.
  const buildSave = useCharacterFieldSave(characterId);
  const fieldSave = buildSave<number>(field, { humanName: label });
  const draft = useDraftField<number>({
    name: label,
    serverValue: value,
    format: (v) => formatScaled(v, displayScale),
    parse: displayScale !== 1 ? scaledIntParser(displayScale, min, max) : intParser(min, max),
    ...fieldSave,
  });
  if (!canWrite) {
    const display = formatScaled(value, displayScale);
    if (size === 'sm') {
      return (
        <span className="num" aria-label={label}>
          {display}
        </span>
      );
    }
    return (
      <span className="num text-xl font-semibold" aria-label={label}>
        {display}
      </span>
    );
  }
  if (size === 'sm') {
    // Borderless inline number used inside the "base ±temp" caption.
    // On mobile add a visible chip + 28px touch target so the input
    // reads as editable; ≥sm reverts to the borderless inline style.
    return (
      <input
        aria-label={label}
        className={`${DRAFT_FIELD_CLASS} num text-[11px] bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded border border-base-300/60 px-1 h-7 min-w-[2rem] sm:border-0 sm:px-0 sm:h-auto sm:min-w-0 ${width}`}
        {...draft.inputProps}
      />
    );
  }
  // Larger primary number: bordered, semibold.
  return (
    <input
      aria-label={label}
      className={`${DRAFT_FIELD_CLASS} num text-xl font-semibold bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded ${width}`}
      {...draft.inputProps}
    />
  );
}

/**
 * Compact ✦ button used inline beside a stat. Click to open the
 * shared modifier popover. The popover edits a temp delta and,
 * optionally, a permanent modifier (used by secondary stats whose
 * "base" is computed from primary attributes and can only be
 * shifted via a stored mod). Renders `border-warning text-warning`
 * only while a temporary modifier is active; permanent purchases never
 * change the color.
 *
 * Subscribes to the flashBus for both fields so an async server
 * rejection on either visually pulses the button (AGENTS.md rule 2).
 */
function ModifierButton({
  label,
  baseValue,
  characterId,
  tempTotal,
  tempManual,
  onApplyTempManual,
  tempFlashKey,
  permField,
  permValue,
  permCostLabel,
  permMax,
  displayScale,
}: {
  label: string;
  /** Raw base before perm mod and temp (display-scaled inside the popover). */
  baseValue: number;
  characterId: string;
  /** `totals[axis]` from useTempEffects -- the total temp contribution
   * to this axis (just the manual entry now that named effects are gone). */
  tempTotal: number;
  /** The 'manual' effect's axis value -- what this popover's Temporary
   * section actually edits. */
  tempManual: number;
  onApplyTempManual: (next: number) => void;
  /** Shared across every axis -- all of them patch the same `tempEffects` field. */
  tempFlashKey: string;
  /** Optional permanent-modifier field; omit for primary attributes. */
  permField?: AttrField;
  permValue?: number;
  permCostLabel?: string;
  /** Optional campaign-rule maximum for the permanent modifier. */
  permMax?: number | undefined;
  displayScale?: number | undefined;
}) {
  const buildSave = useCharacterFieldSave(characterId);
  const permSaver = permField ? buildSave(permField, { humanName: `${label} mod` }) : null;
  const tempFlash = useFieldFlash(tempFlashKey);
  const permFlash = useFieldFlash(permSaver?.flashKey);
  const [open, setOpen] = useState(false);
  // Color means a temporary boost only; a permanent purchase stays neutral.
  const active = tempTotal !== 0;
  const flashing = tempFlash.flashing || permFlash.flashing ? 'true' : 'false';
  const parity = tempFlash.flashing
    ? tempFlash['data-flash-parity']
    : permFlash['data-flash-parity'];
  return (
    <span className="relative inline-block">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={`Edit ${label} modifiers`}
        aria-expanded={open}
        title="Edit modifiers"
        className={`${DRAFT_FIELD_CLASS} num relative min-h-6 min-w-6 text-xs rounded px-1 border transition-colors pointer-coarse:min-h-8 pointer-coarse:min-w-8 pointer-coarse:after:absolute pointer-coarse:after:-inset-2 ${
          active
            ? 'border-warning text-warning'
            : 'border-base-content/20 text-muted hover:text-base-content hover:border-base-content/40'
        }`}
        data-flashing={flashing}
        data-flash-parity={parity}
      >
        ✦
      </button>
      {open && (
        <TempBoostPopover
          label={label}
          baseValue={baseValue}
          temp={{
            value: tempManual,
            onApply: onApplyTempManual,
            // Mirrors the bounds the legacy inline AttrInput enforced;
            // keeps a stray "100" from corrupting Dexie before the
            // server's mod-schema rejects it.
            min: -50,
            max: 50,
          }}
          otherTemp={tempTotal - tempManual}
          perm={
            permSaver && permValue !== undefined
              ? {
                  value: permValue,
                  onApply: (v) => {
                    void permSaver.onSave(v);
                  },
                  min: -50,
                  max: permMax ?? 50,
                }
              : undefined
          }
          permCostLabel={permCostLabel}
          onClose={() => setOpen(false)}
          displayScale={displayScale}
        />
      )}
    </span>
  );
}

/**
 * Tooltip body shared by primary attribute and secondary mod cells:
 * "Spent X · Next Y" plus a plain-language influence list.
 */
function StatTooltipContent({
  title,
  spent,
  nextCostLabel,
  influences,
}: {
  title: string;
  spent: number;
  nextCostLabel: string;
  influences: readonly string[];
}) {
  return (
    <div className="grid gap-1.5">
      <div className="font-semibold text-base-content">{title}</div>
      <div className="num">
        Spent: <span className="text-base-content">{spent} pts</span>
        {' · '}
        Next: <span className="text-base-content">{nextCostLabel}</span>
      </div>
      <div>
        <div className="label-eyebrow">Influences</div>
        <ul className="mt-1 list-disc pl-4 space-y-0.5 text-base-content/70">
          {influences.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * Render a signed delta with an optional display scale. Delegates
 * magnitude formatting to the shared `formatScaled` helper, which uses
 * an ASCII hyphen-minus for negative values (was U+2212 '−').
 */
function fmtSignedDelta(value: number, scale = 1): string {
  const text = formatScaled(Math.abs(value), scale);
  return value >= 0 ? `+${text}` : `-${text}`;
}

/**
 * Value block of an attribute cell. The value and its ✦ action share the first
 * line, with the action at the end of a capped width so every cell in a card
 * column places it at the same x. A modified value's breakdown always sits on
 * its own line below, so modified and unmodified cells keep the value and
 * action in the same place. A value too wide for its cell wraps the action as
 * a group instead of overlapping it.
 */
function StatValueRow({
  value,
  tag,
  breakdown,
  action,
}: {
  value: ReactNode;
  tag?: ReactNode;
  breakdown?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="max-w-36">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="situation-inline flex items-center">
          {value}
          {tag}
        </span>
        {action}
      </div>
      {breakdown}
    </div>
  );
}

/** What the situations that are on add to a number. Only a raise is amber. */
function SituationDelta({ standing, scale = 1 }: { standing: Standing; scale?: number }) {
  if (standing.added === 0) return null;
  return (
    <span className={standing.added > 0 ? 'text-warning' : ''}>
      {fmtSignedDelta(standing.added, scale)}
    </span>
  );
}

/**
 * Single primary-attribute cell. When the effective value differs from the base, the
 * effective value reads as the big number and the input shrinks to a
 * small "base ±adjustment" line below it, including racial and trait effects.
 * Tooltip on the label shows points spent / next +1 cost / what
 * the attribute influences.
 */
function PrimaryAttrCell({
  label,
  base,
  baseValue,
  axis,
  tempEffects,
  effective: effectiveOf,
  min,
  max,
  character,
  canWrite,
}: {
  label: 'ST' | 'DX' | 'IQ' | 'HT';
  base: AttrField;
  baseValue: number;
  axis: TempStatAxis;
  tempEffects: TempEffectsApi;
  effective: (detail: CharacterDetail) => number;
  min: number;
  max: number;
  character: SituationSheet;
  canWrite: boolean;
}) {
  const characterId = character.id;
  const effective = effectiveOf(character);
  const standing = standingOf(character, effectiveOf);
  const tempTotal = tempEffects.totals[axis];
  const raised = tempTotal !== 0 || standing.added > 0;
  const totalAdjustment = effective - baseValue;
  const manualEffect = tempEffects.effects.find((e) => e.id === MANUAL_TEMP_EFFECT_ID);
  const tempManual = manualEffect?.mods[axis] ?? 0;
  return (
    <div id={`attribute-${label}`} className="flex flex-col gap-0.5 min-w-0">
      <InfoTooltip
        content={
          <StatTooltipContent
            title={label}
            spent={attrSpent(label, baseValue)}
            nextCostLabel={`+1 = ${attrNextCost(label)} pts`}
            influences={ATTR_INFLUENCE[label]}
          />
        }
      >
        <span className="label-eyebrow">{label}</span>
      </InfoTooltip>
      <StatValueRow
        tag={
          <SituationTag
            character={character}
            canWrite={canWrite}
            name={label}
            standing={standing}
          />
        }
        value={
          totalAdjustment !== 0 ? (
            <span
              className={`num text-2xl font-semibold ${raised ? 'text-warning' : ''}`}
              title={`Effective ${effective} (base ${baseValue} ${fmtSignedDelta(totalAdjustment)})`}
            >
              {effective}
            </span>
          ) : (
            <AttrInput
              label={`${label} base`}
              field={base}
              value={baseValue}
              characterId={characterId}
              canWrite={canWrite}
              min={min}
              max={max}
              width="w-14"
              size="lg"
            />
          )
        }
        breakdown={
          totalAdjustment !== 0 && (
            <span className="num mt-0.5 flex items-baseline gap-0.5 text-[11px] text-base-content/60">
              <AttrInput
                label={`${label} base`}
                field={base}
                value={baseValue}
                characterId={characterId}
                canWrite={canWrite}
                min={min}
                max={max}
                width="w-12 sm:w-9"
                size="sm"
              />
              {totalAdjustment !== standing.added && (
                <span className={tempTotal !== 0 ? 'text-warning' : ''}>
                  {fmtSignedDelta(totalAdjustment - standing.added)}
                </span>
              )}
              <SituationDelta standing={standing} />
            </span>
          )
        }
        action={
          canWrite && (
            <ModifierButton
              label={label}
              tempTotal={tempTotal}
              tempManual={tempManual}
              onApplyTempManual={(v) => tempEffects.setManualAxis(axis, v)}
              tempFlashKey={tempEffects.flashKey}
              baseValue={baseValue}
              characterId={characterId}
            />
          )
        }
      />
    </div>
  );
}

/**
 * Secondary-mod cell (HP / Will / Per / FP / Speed / Move). The big
 * number is the effective derived value; both the permanent mod and
 * the temporary delta are edited through the shared modifier popover
 * (the ✦ button), so we hide the inline detail line entirely when
 * neither is set — mirroring how PrimaryAttrCell hides its "base ±
 * temp" line when temp is zero.
 */
function SecondaryModCell({
  label,
  modField,
  modValue,
  axis,
  tempEffects,
  derived: derivedOf,
  derivedDisplay,
  modScale,
  infoKey,
  character,
  permMax,
  canWrite,
}: {
  label: string;
  modField: AttrField;
  modValue: number;
  axis: TempStatAxis;
  tempEffects: TempEffectsApi;
  derived: (detail: CharacterDetail) => number;
  /** Optional override for the derived display (e.g. "5.50" for Speed). */
  derivedDisplay?: string;
  /** Scale factor for displaying mod/temp values (e.g. 0.25 converts quarter-units to decimal). */
  modScale?: number;
  infoKey: SecondaryModKey;
  character: SituationSheet;
  permMax?: number | undefined;
  canWrite: boolean;
}) {
  const info = SECONDARY_INFO[infoKey];
  const characterId = character.id;
  const derived = derivedOf(character);
  const standing = standingOf(character, derivedOf);
  const fmtRaw = (v: number) => formatScaled(v, modScale ?? 1);
  const tempTotal = tempEffects.totals[axis];
  const manualEffect = tempEffects.effects.find((e) => e.id === MANUAL_TEMP_EFFECT_ID);
  const tempManual = manualEffect?.mods[axis] ?? 0;
  const baseRaw = derived - modValue - tempTotal - standing.added;
  const adjusted = modValue !== 0 || tempTotal !== 0 || standing.added !== 0;
  const displayValue = derivedDisplay ?? String(derived);
  const breakdown = `base ${fmtRaw(baseRaw)}${
    modValue !== 0 ? ` ${fmtSignedDelta(modValue, modScale ?? 1)}` : ''
  }${tempTotal !== 0 ? ` ${fmtSignedDelta(tempTotal, modScale ?? 1)}` : ''}${
    standing.added !== 0 ? ` ${fmtSignedDelta(standing.added, modScale ?? 1)}` : ''
  }`;

  return (
    <div id={`attribute-${label}`} className="flex flex-col gap-0.5 min-w-0">
      <InfoTooltip
        content={
          <StatTooltipContent
            title={info.label}
            spent={secondarySpent(infoKey, modValue)}
            nextCostLabel={info.nextCostLabel}
            influences={info.influences}
          />
        }
      >
        <span className="label-eyebrow">{label}</span>
      </InfoTooltip>
      <StatValueRow
        tag={
          <SituationTag
            character={character}
            canWrite={canWrite}
            name={label}
            standing={standing}
            print={(change) => fmtSignedDelta(change, modScale ?? 1)}
          />
        }
        value={
          <span
            className={`num text-xl font-semibold ${tempTotal !== 0 || standing.added > 0 ? 'text-warning' : ''}`}
            title={adjusted ? `Effective ${displayValue} (${breakdown})` : undefined}
          >
            {displayValue}
          </span>
        }
        breakdown={
          adjusted && (
            <span className="num flex items-baseline gap-0.5 text-xs text-muted">
              <span>{fmtRaw(baseRaw)}</span>
              {modValue !== 0 && <span>{fmtSignedDelta(modValue, modScale ?? 1)}</span>}
              {tempTotal !== 0 && (
                <span className="text-warning">{fmtSignedDelta(tempTotal, modScale ?? 1)}</span>
              )}
              <SituationDelta standing={standing} scale={modScale ?? 1} />
            </span>
          )
        }
        action={
          canWrite && (
            <ModifierButton
              label={label}
              baseValue={baseRaw}
              characterId={characterId}
              tempTotal={tempTotal}
              tempManual={tempManual}
              onApplyTempManual={(v) => tempEffects.setManualAxis(axis, v)}
              tempFlashKey={tempEffects.flashKey}
              permField={modField}
              permValue={modValue}
              permCostLabel={info.nextCostLabel}
              permMax={permMax}
              displayScale={modScale}
            />
          )
        }
      />
    </div>
  );
}

function IdentityPanel({
  character,
  canWrite,
}: {
  character: CharacterDetail;
  canWrite: boolean;
}) {
  // Bundled saver -- spreading `{ onSave, flashKey }` into useDraftField
  // wires the field to the flashBus so async server rejections trigger
  // the rollback animation on the offending input.
  const buildSave = useCharacterFieldSave(character.id);
  const nameField = useDraftField<string>({
    name: 'name',
    serverValue: character.name,
    parse: (s) => s.trim(),
    validate: (v) => (v.length > 0 ? null : 'name cannot be empty'),
    ...buildSave<string>('name', { humanName: 'name' }),
  });
  const heightField = useDraftField<string | null>({
    name: 'height',
    serverValue: character.height ?? null,
    format: (value) => value ?? '',
    parse: nullableTextParser,
    ...buildSave<string | null>('height', { humanName: 'height' }),
  });
  const weightField = useDraftField<string | null>({
    name: 'weight',
    serverValue: character.weight ?? null,
    format: (value) => value ?? '',
    parse: nullableTextParser,
    ...buildSave<string | null>('weight', { humanName: 'weight' }),
  });
  const birthdateField = useDraftField<string | null>({
    name: 'birthdate',
    serverValue: character.birthdate ?? null,
    format: (value) => value ?? '',
    parse: nullableTextParser,
    ...buildSave<string | null>('birthdate', { humanName: 'birthdate' }),
  });
  const ageField = useDraftField<number | null>({
    name: 'age',
    serverValue: character.age ?? null,
    format: (v) => (v === null ? '' : String(v)),
    parse: nullableIntParser(0, 10000),
    ...buildSave<number | null>('age', { humanName: 'age' }),
  });
  const appearanceField = useDraftField<string | null>({
    name: 'description',
    serverValue: character.appearance ?? null,
    format: (value) => value ?? '',
    parse: nullableTextParser,
    ...buildSave<string | null>('appearance', { humanName: 'description' }),
  });
  // Lazily create the editor, then retain it across view/edit switches so its
  // source mode and unsaved draft survive. The shared hook owns all saves.
  const [descriptionMode, setDescriptionMode] = useState<'unopened' | 'view' | 'edit'>('unopened');

  return (
    <div className="space-y-3">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-6">
        <MediaImage
          targetType="character"
          targetId={character.id}
          assetId={character.portraitAssetId}
          name={character.name}
          editable={canWrite}
        />
        <div className="w-full min-w-0 flex-1">
          {canWrite ? (
            <input
              aria-label="character name"
              className={`${DRAFT_FIELD_CLASS} font-name text-2xl sm:text-4xl text-ellipsis bg-transparent border-0 outline-0 w-full focus:ring-2 focus:ring-primary/40 rounded px-1`}
              {...nameField.inputProps}
            />
          ) : (
            <h1 className="font-name break-words text-2xl sm:text-4xl">{character.name}</h1>
          )}
        </div>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <CharacterRaceControl key={character.id} character={character} canWrite={canWrite} />
        <div className="form-control">
          <span className="label-text-alt label-eyebrow">Tech level</span>
          <span>TL {character.techLevel ?? '—'}</span>
        </div>
        <div className="form-control">
          <span className="label-text-alt label-eyebrow">Age</span>
          {canWrite ? (
            <input
              aria-label="age"
              className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm num`}
              {...ageField.inputProps}
            />
          ) : (
            <span>{character.age ?? '—'}</span>
          )}
        </div>
        <div className="form-control">
          <span className="label-text-alt label-eyebrow">Height</span>
          {canWrite ? (
            <input
              aria-label="height"
              className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm`}
              {...heightField.inputProps}
            />
          ) : (
            <span>{character.height ?? '—'}</span>
          )}
        </div>
        <div className="form-control">
          <span className="label-text-alt label-eyebrow">Weight</span>
          {canWrite ? (
            <input
              aria-label="weight"
              className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm`}
              {...weightField.inputProps}
            />
          ) : (
            <span>{character.weight ?? '—'}</span>
          )}
        </div>
        <div className="form-control">
          <span className="label-text-alt label-eyebrow">Birthdate</span>
          {canWrite ? (
            <input
              aria-label="birthdate"
              className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm`}
              placeholder="e.g. March 3, 1987"
              {...birthdateField.inputProps}
            />
          ) : (
            <span>{character.birthdate ?? '—'}</span>
          )}
        </div>
        <CampaignAssignmentControl
          characterId={character.id}
          campaignId={character.campaignId ?? null}
          canWrite={canWrite}
        />
      </div>
      <fieldset
        aria-label="Character description"
        className={`form-control min-w-0 ${DRAFT_FIELD_CLASS}`}
        data-flashing={appearanceField.inputProps['data-flashing']}
        data-flash-parity={appearanceField.inputProps['data-flash-parity']}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="label-text-alt label-eyebrow">Description</span>
          {canWrite &&
            (descriptionMode === 'edit' ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm min-h-11"
                aria-label="Done editing description"
                onClick={() => {
                  appearanceField.commit();
                  setDescriptionMode('view');
                }}
              >
                Done
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-square min-h-11 min-w-11"
                aria-label="Edit description"
                onClick={() => setDescriptionMode('edit')}
              >
                <AppIcon name="edit" size={18} />
              </button>
            ))}
        </div>
        {canWrite && descriptionMode !== 'unopened' && (
          <div hidden={descriptionMode !== 'edit'}>
            <RichTextEditor
              id="character-description-editor"
              aria-label="description"
              value={appearanceField.value}
              onChange={appearanceField.setValue}
              onBlur={appearanceField.inputProps.onBlur}
              onKeyDown={appearanceField.inputProps.onKeyDown}
              placeholder="Appearance, mannerisms, background, and other descriptive details…"
            />
          </div>
        )}
        {(!canWrite || descriptionMode !== 'edit') &&
          ((canWrite ? appearanceField.value : character.appearance)?.trim() ? (
            <Markdown source={canWrite ? appearanceField.value : (character.appearance ?? '')} />
          ) : (
            <p className="text-sm text-muted">No description yet.</p>
          ))}
      </fieldset>
    </div>
  );
}

/**
 * "ST +2, HT +1" -- every axis an effect touches, signed and labeled.
 * `speedQuarter` is stored in quarter-Speed-point units (S2/S3 raw
 * value); scale it back to whole Speed points for display, mirroring
 * `SecondaryModCell`'s `modScale={0.25}` for the same axis so the row
 * and the "±N from effects" caption agree (PR #46 review finding).
 */
function AttributesPanel({
  character,
  canWrite,
  tempEffects,
  enforceAttributeCaps,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  tempEffects: TempEffectsApi;
  enforceAttributeCaps: boolean;
}) {
  const tempActive = canWrite && TEMP_STAT_AXES.some((axis) => tempEffects.totals[axis] !== 0);
  return (
    <StatCard title="Attributes" points={character.points.attributes}>
      <div className="grid grid-cols-2 gap-3.5">
        <PrimaryAttrCell
          label="ST"
          base="st"
          baseValue={character.st}
          axis="st"
          tempEffects={tempEffects}
          effective={({ derived }) => derived.effectiveSt}
          min={1}
          max={99}
          character={character}
          canWrite={canWrite}
        />
        <PrimaryAttrCell
          label="DX"
          base="dx"
          baseValue={character.dx}
          axis="dx"
          tempEffects={tempEffects}
          effective={({ derived }) => derived.effectiveDx}
          min={1}
          max={enforceAttributeCaps ? 20 : 99}
          character={character}
          canWrite={canWrite}
        />
        <PrimaryAttrCell
          label="IQ"
          base="iq"
          baseValue={character.iq}
          axis="iq"
          tempEffects={tempEffects}
          effective={({ derived }) => derived.effectiveIq}
          min={1}
          max={
            enforceAttributeCaps
              ? maxIqWithMentalSecondaryCaps(character.willMod, character.perMod)
              : 99
          }
          character={character}
          canWrite={canWrite}
        />
        <PrimaryAttrCell
          label="HT"
          base="ht"
          baseValue={character.ht}
          axis="ht"
          tempEffects={tempEffects}
          effective={({ derived }) => derived.effectiveHt}
          min={1}
          max={enforceAttributeCaps ? 20 : 99}
          character={character}
          canWrite={canWrite}
        />
      </div>
      {tempActive && (
        <button
          type="button"
          onClick={() => tempEffects.clearAll()}
          className="num mt-3 h-7 w-full rounded-lg border border-dashed border-warning/60 text-[11px] text-warning hover:bg-warning/10 transition-colors"
        >
          Revert all temporary buffs
        </button>
      )}
    </StatCard>
  );
}

function SecondaryModsPanel({
  character,
  canWrite,
  tempEffects,
  enforceAttributeCaps,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  tempEffects: TempEffectsApi;
  enforceAttributeCaps: boolean;
}) {
  return (
    <StatCard title="Secondary attributes" points={character.points.secondary}>
      <div className="grid grid-cols-2 gap-3.5 min-[22.5rem]:grid-cols-3 md:grid-cols-2 lg:grid-cols-3">
        <SecondaryModCell
          label="HP"
          modField="hpMod"
          modValue={character.hpMod}
          axis="hp"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.hp}
          infoKey="hp"
          character={character}
          canWrite={canWrite}
        />
        <SecondaryModCell
          label="Will"
          modField="willMod"
          modValue={character.willMod}
          axis="will"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.will}
          infoKey="will"
          character={character}
          permMax={enforceAttributeCaps ? maxMentalSecondaryModifier(character.iq) : undefined}
          canWrite={canWrite}
        />
        <SecondaryModCell
          label="Per"
          modField="perMod"
          modValue={character.perMod}
          axis="per"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.per}
          infoKey="per"
          character={character}
          permMax={enforceAttributeCaps ? maxMentalSecondaryModifier(character.iq) : undefined}
          canWrite={canWrite}
        />
        <SecondaryModCell
          label="FP"
          modField="fpMod"
          modValue={character.fpMod}
          axis="fp"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.fp}
          infoKey="fp"
          character={character}
          canWrite={canWrite}
        />
        <SecondaryModCell
          label="Speed"
          modField="speedQuarterMod"
          modValue={character.speedQuarterMod}
          axis="speedQuarter"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.basicSpeedQuarters}
          derivedDisplay={character.derived.basicSpeed.toFixed(2)}
          modScale={0.25}
          infoKey="speed"
          character={character}
          canWrite={canWrite}
        />
        <SecondaryModCell
          label="Move"
          modField="moveMod"
          modValue={character.moveMod}
          axis="move"
          tempEffects={tempEffects}
          derived={({ derived }) => derived.basicMove}
          infoKey="move"
          character={character}
          canWrite={canWrite}
        />
      </div>
    </StatCard>
  );
}

/** Derived combat stats that aren't already surfaced by the Secondary card. */
function StatusPanel({ character, canWrite }: { character: SituationSheet; canWrite: boolean }) {
  const d = character.derived;
  const effects = character.effects;
  const number = (
    name: string,
    value: (detail: CharacterDetail) => number,
    print: (value: number) => string = String,
  ) => {
    const standing = standingOf(character, value);
    const now = value(character);
    return {
      offered: standing.changes.length > 0,
      value: (
        <span className="situation-inline flex items-center">
          <span className={standing.added > 0 ? 'text-warning' : ''}>{print(now)}</span>
          <SituationTag character={character} canWrite={canWrite} name={name} standing={standing} />
        </span>
      ),
      ...(standing.added === 0
        ? {}
        : {
            derived: (
              <>
                {print(now - standing.added)} <SituationDelta standing={standing} />
              </>
            ),
          }),
    };
  };
  const { offered: _dodge, ...dodge } = number('Dodge', ({ derived }) => derived.dodge);
  const { offered: parryOffered, ...parry } = number(
    'Parry',
    ({ derived }) => derived.parryMod,
    formatSigned,
  );
  const { offered: blockOffered, ...block } = number(
    'Block',
    ({ derived }) => derived.blockMod,
    formatSigned,
  );
  const { offered: _dr, ...traitDr } = number('DR (trait)', ({ derived }) => derived.traitDr);
  const { offered: _fright, ...fright } = number(
    'Fright',
    ({ derived }) => derived.frightCheckMod,
    formatSigned,
  );

  return (
    <StatCard title="Status">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <Stat
          singleLine
          label={
            <InfoTooltip
              content={
                <span>
                  <strong>Dodge</strong> = Basic Speed + 3 + trait bonuses, then encumbrance penalty
                  applies.
                  <EffectSourcesList effects={effects} targets="dodge" introLabel="Trait sources" />
                </span>
              }
            >
              <span>Dodge</span>
            </InfoTooltip>
          }
          {...dodge}
        />
        {(d.parryMod !== 0 || parryOffered) && (
          <Stat
            singleLine
            label={
              <InfoTooltip
                content={
                  <span>
                    <strong>Parry mod</strong> is added to per-weapon parry rolls (weapon parry =
                    (skill/2)+3 + this mod). Shown only when nonzero.
                    <EffectSourcesList
                      effects={effects}
                      targets="parry"
                      introLabel="Trait sources"
                    />
                  </span>
                }
              >
                <span>Parry +</span>
              </InfoTooltip>
            }
            {...parry}
          />
        )}
        {(d.blockMod !== 0 || blockOffered) && (
          <Stat
            singleLine
            label={
              <InfoTooltip
                content={
                  <span>
                    <strong>Block mod</strong> is added to per-shield block rolls. Shown only when
                    nonzero.
                    <EffectSourcesList
                      effects={effects}
                      targets="block"
                      introLabel="Trait sources"
                    />
                  </span>
                }
              >
                <span>Block +</span>
              </InfoTooltip>
            }
            {...block}
          />
        )}
        <Stat
          singleLine
          label={
            <InfoTooltip
              content={
                <span>
                  <strong>Trait DR</strong> shows unscoped innate protection. The Combat tab's
                  Incoming attack map combines it with armor and location-specific effects.
                  <EffectSourcesList
                    effects={effects.filter((effect) => !effect.hitLocation)}
                    targets="dr"
                    introLabel="Trait sources"
                  />
                </span>
              }
            >
              <span>DR (trait)</span>
            </InfoTooltip>
          }
          {...(character.libraryEffectsKnown === false ? { value: '—' } : traitDr)}
        />
        <Stat
          singleLine
          label={
            <InfoTooltip
              content={
                <span>
                  <strong>Fright check</strong> is rolled against Will + this mod. Combat Reflexes
                  (+6), High Pain Threshold, etc. contribute here.
                  <EffectSourcesList
                    effects={effects}
                    targets="fright_check"
                    introLabel="Trait sources"
                  />
                </span>
              }
            >
              <span>Fright +</span>
            </InfoTooltip>
          }
          {...fright}
        />
        <Stat
          singleLine
          label={
            <InfoTooltip
              content={
                <span>
                  <strong>Basic Lift</strong> = ST²/5 lbs. Encumbrance levels are multiples of this.
                </span>
              }
            >
              <span>Basic Lift</span>
            </InfoTooltip>
          }
          value={`${d.basicLift.toFixed(1)} lb`}
        />
        <Stat
          singleLine
          label={
            <InfoTooltip
              content={
                <span>
                  <strong>Basic damage</strong> from ST (B16): thrust for stabs and punches, swing
                  for swung weapons. Weapon lines add their own modifiers.
                </span>
              }
            >
              <span>Thr / Sw</span>
            </InfoTooltip>
          }
          value={`${d.thrust} / ${d.swing}`}
        />
      </div>
    </StatCard>
  );
}

function PointsPanel({
  character,
  pointTarget,
  canWrite,
}: {
  character: CharacterDetail;
  pointTarget: number | null;
  canWrite: boolean;
}) {
  const p = character.points;
  const unspent = pointTarget != null ? pointTarget - p.total : null;
  const rows: { label: string; value: number; muted?: boolean; total?: boolean }[] = [
    ...(pointTarget != null ? [{ label: 'Point cap', value: pointTarget, muted: true }] : []),
    ...((character.earnedPoints ?? 0) !== 0
      ? [{ label: 'Earned points', value: character.earnedPoints ?? 0, muted: true }]
      : []),
    { label: 'Race', value: character.race?.snapshot?.points ?? 0 },
    { label: 'Attributes', value: p.attributes },
    { label: 'Secondary', value: p.secondary },
    { label: 'Advantages', value: p.advantages },
    { label: 'Disadvantages', value: p.disadvantages },
    { label: 'Quirks', value: p.quirks },
    { label: 'Languages', value: p.languages },
    { label: 'Skills', value: p.skills },
    { label: 'Techniques', value: p.techniques },
    { label: 'Spells', value: p.spells },
    { label: 'Total', value: p.total, total: true },
  ];
  const breakdown = (
    <div className="grid gap-1.5">
      <div className="font-semibold text-base-content">Points</div>
      <ul className="num grid gap-0.5">
        {rows.map((row) => (
          <li
            key={row.label}
            className={`flex justify-between gap-3 ${
              row.total
                ? 'mt-1 border-t border-base-300 pt-1 font-semibold text-base-content'
                : row.muted
                  ? 'text-base-content/60'
                  : ''
            }`}
          >
            <span>{row.label}</span>
            <span>{row.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <StatCard
      title="Points"
      headerExtra={
        <span className="num flex flex-wrap items-baseline justify-end gap-x-4 gap-y-1 text-sm">
          <InfoTooltip content={breakdown}>
            <span>
              <span className="font-semibold">{p.total}</span>
              <span className="text-base-content/60"> pts</span>
            </span>
          </InfoTooltip>
          {unspent != null && (
            <span className={unspent < 0 ? 'text-error' : 'text-primary'}>
              <span className="label-eyebrow">Available</span>{' '}
              <span className="font-semibold">{unspent}</span>
            </span>
          )}
        </span>
      }
    >
      {canWrite && character.campaignId ? <BuildEntry characterId={character.id} /> : null}
    </StatCard>
  );
}

const ENCUMBRANCE_TONE = [
  { badge: 'badge-success', fill: 'bg-success' },
  { badge: 'badge-info', fill: 'bg-info' },
  { badge: 'badge-warning', fill: 'bg-warning' },
  { badge: 'badge-error', fill: 'bg-error' },
  { badge: 'badge-error', fill: 'bg-error' },
] as const;

function EncumbranceBadge({ character }: { character: CharacterDetail }) {
  const e = character.encumbrance;
  const tone = ENCUMBRANCE_TONE[e.level] ?? ENCUMBRANCE_TONE[0];
  return <span className={`badge ${tone.badge}`}>{e.label}</span>;
}

function EncumbrancePanel({
  character,
  className = '',
}: {
  character: CharacterDetail;
  className?: string;
}) {
  const e = character.encumbrance;
  const bl = e.basicLift;
  const tiers = [
    { label: 'None', from: 0, to: bl, level: 0 },
    { label: 'Light', from: bl, to: bl * 2, level: 1 },
    { label: 'Medium', from: bl * 2, to: bl * 3, level: 2 },
    { label: 'Heavy', from: bl * 3, to: bl * 6, level: 3 },
    { label: 'X-Heavy', from: bl * 6, to: bl * 10, level: 4 },
  ] as const;
  const maxWeight = bl * 10;
  const fillPct =
    maxWeight > 0 ? Math.max(0, Math.min(100, (e.playerWeightLbs / maxWeight) * 100)) : 100;
  const nextTier = tiers[e.level + 1];
  // At X-Heavy there's no next tier, but the player can still be below
  // the 10×BL carry cap — show headroom against `maxWeight` until they
  // actually reach it; otherwise the bar would lie.
  const nextThresholdLb = nextTier ? nextTier.from : maxWeight;
  const nextThresholdLabel = nextTier ? nextTier.label : 'cap';
  const lbToNext = Math.max(0, nextThresholdLb - e.playerWeightLbs);
  const atCap = !nextTier && e.playerWeightLbs >= maxWeight;
  const tone = ENCUMBRANCE_TONE[e.level] ?? ENCUMBRANCE_TONE[0];

  const tierBreakdown = (
    <div className="grid gap-1.5">
      <div className="font-semibold text-base-content">Encumbrance tiers</div>
      <div className="text-base-content/60">
        Carried weight relative to your Basic Lift ({bl.toFixed(1)} lb).
      </div>
      <ul className="num grid gap-0.5">
        {tiers.map((row) => (
          <li
            key={row.label}
            className={`flex justify-between gap-3 ${
              row.level === e.level ? 'text-base-content font-semibold' : 'text-base-content/60'
            }`}
          >
            <span>{row.label}</span>
            <span>
              {row.from.toFixed(1)} – {row.to.toFixed(1)} lb
            </span>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <StatCard
      title="Encumbrance"
      className={className}
      headerExtra={<EncumbranceBadge character={character} />}
    >
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <InfoTooltip content={tierBreakdown}>
            <span>Carrying</span>
          </InfoTooltip>
          <span className="num">
            <span className="font-semibold text-base-content">{e.playerWeightLbs.toFixed(1)}</span>
            <span className="text-base-content/50"> / {maxWeight.toFixed(1)} lb</span>
          </span>
        </div>
        <div
          className="relative h-2.5 rounded-full bg-base-200 overflow-hidden"
          aria-label={`Encumbrance ${e.label}, carrying ${e.playerWeightLbs.toFixed(1)} of ${maxWeight.toFixed(1)} lb`}
        >
          <div
            className={`absolute inset-y-0 left-0 ${tone.fill} transition-[width]`}
            style={{ width: `${fillPct}%` }}
          />
          {[10, 20, 30, 60].map((pct) => (
            <div
              key={pct}
              className="absolute inset-y-0 w-px bg-base-100"
              style={{ left: `${pct}%` }}
            />
          ))}
        </div>
        <div className="text-xs text-base-content/60 num">
          {atCap ? 'Maxed out' : `${lbToNext.toFixed(1)} lb until ${nextThresholdLabel}`}
        </div>
      </div>
    </StatCard>
  );
}

/**
 * Identity hero — the design's full-width header on the sheet view:
 * eyebrow kicker → big display-font name (drop-cap fires automatically)
 * → a horizontal row of read-only TL/Age/Height/Weight pairs
 * (the point total and Available live in the Points card below).
 *
 * The detail editors for each of those fields live in the Overview
 * section below; this hero is presentational + holds the inline name editor.
 */
function IdentityHero({
  character,
  canWrite,
  compact = false,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  compact?: boolean;
}) {
  const buildSave = useCharacterFieldSave(character.id);
  const nameField = useDraftField<string>({
    name: 'name',
    serverValue: character.name,
    parse: (s) => s.trim(),
    validate: (v) => (v.length > 0 ? null : 'name cannot be empty'),
    ...buildSave<string>('name', { humanName: 'name' }),
  });

  const chips: Array<[string, string]> = [
    ['TL', character.techLevel != null ? String(character.techLevel) : '—'],
    ['Age', character.age != null ? String(character.age) : '—'],
    ['Height', character.height ?? '—'],
    ['Weight', character.weight ?? '—'],
  ];

  return (
    <div className="grid items-end">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="label-eyebrow">Player Character · 4e</p>
          {!canWrite && (
            <span
              className="badge badge-ghost badge-sm"
              title="You can view this sheet but not edit it"
            >
              read-only
            </span>
          )}
        </div>
        {canWrite ? (
          <input
            aria-label="character name"
            className={`${DRAFT_FIELD_CLASS} font-name w-full text-ellipsis bg-transparent border-0 outline-0 px-0 ${compact ? 'text-2xl' : 'sheet-identity-name text-3xl sm:text-5xl'} leading-tight focus:ring-2 focus:ring-primary/40 rounded`}
            {...nameField.inputProps}
          />
        ) : (
          <h1
            className={`font-name [overflow-wrap:anywhere] ${compact ? 'text-2xl' : 'sheet-identity-name text-3xl sm:text-5xl'} leading-tight`}
          >
            {character.name}
          </h1>
        )}
        <div
          className={`${compact ? 'hidden sm:flex mt-1' : 'mt-1.5 flex sm:mt-3'} flex-wrap gap-x-4 gap-y-1 text-sm text-muted sm:gap-x-5 sm:gap-y-1.5`}
        >
          {chips.map(([k, v]) => (
            <span key={k}>
              <span className="label-eyebrow mr-1.5 inline">{k}</span>
              <span>{v}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CharacterSheetPage() {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  // Keep the section on the history entry. Back can then restore the right
  // page height and scroll position, including after a trip to Group gear.
  const selectedTab: SheetTab = location.state?.sheetTab ?? 'Overview';
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const anchor = parseSheetAnchor(location.hash);
  const anchorTab: SheetTab | null = anchor
    ? ({
        inventory: 'Inventory',
        skill: 'Skills',
        trait: 'Traits',
        spell: 'Magic',
        race: 'Overview',
        active_effect: 'Combat',
        attribute: 'Overview',
      }[anchor.kind] as SheetTab)
    : location.hash === '#history'
      ? 'History'
      : null;

  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<MeResponse>('/auth/me'),
  });

  // Local-first: read from Dexie via useLiveQuery.  The orchestrator
  // pulls /sync/cursor in the background to keep this fresh; we never
  // hit /characters/{id} directly anymore.
  const character = useCharacterDetail(id);
  // Sync keeps a revoked character row while an older edit is unsettled.
  // That row is not permission to keep the sheet or a transfer dialog open.
  const accessCheck = useLiveQuery(async () => {
    const row = await getLocalDb().characters.get(id);
    return { id, revoked: row?.accessRevoked === true };
  }, [id]);
  // Matches SheetNavigation: below 768px the sheet uses its phone layout.
  const phone = !useMediaQuery('(min-width: 768px)');
  useEffect(() => {
    if (location.hash !== '#history' || !character?.id) return;
    const frame = requestAnimationFrame(() => {
      sectionHeading.current?.focus({ preventScroll: true });
      sectionHeading.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.hash, character?.id]);

  // Fetch the character's campaign (if any) so the hero can show
  // a `Points / Target` ratio, and so the Identity panel can offer the
  // full campaign list. This is the online refresher only — see
  // useMirrorCampaigns.ts. CampaignAssignmentControl and the share-gate
  // decision read Dexie, including on an offline cold start.
  const campaigns = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => api<CampaignOut[]>('/campaigns'),
    // Always fetch when the user is known so the Identity panel can offer
    // the full campaign list — even for characters not yet in a campaign.
    enabled: !!me.data,
  });

  // Mirror the fetched campaigns into Dexie — see useMirrorCampaigns.ts.
  // The local-first detail builder (useCharacterDetail) reads caps +
  // mana level from `db.campaigns`, so this keeps offline sessions warm.
  useMirrorCampaigns(campaigns.isSuccess ? campaigns.data : undefined);

  // Access + share-gate decision, single-sourced (AGENTS.md: never
  // re-derive the share gate ad hoc; see useCharacterAccess.ts). Reads
  // campaign rows from Dexie rather than this REST query so the
  // decision is available offline / on a cold cache. Called before the
  // loading / not-found early returns so hook order stays stable; the
  // hook degrades gracefully while `character` is still loading.
  const access = useCharacterAccessLocal(character, me.data?.id);
  const anchorExists = Boolean(
    anchor &&
      character &&
      {
        inventory: character.inventory,
        skill: character.skills,
        trait: character.traits,
        spell: character.spells,
        race: [{ id: character.id }],
        active_effect: character.activeEffects ?? [],
        attribute: ['ST', 'DX', 'IQ', 'HT', 'Will', 'Per', 'HP', 'FP'].map((id) => ({ id })),
      }[anchor.kind].some((entry) => entry.id === anchor.id),
  );
  const anchorTargetId = anchor ? sheetAnchor(anchor.kind, anchor.id) : null;

  useEffect(() => {
    if (!anchorTargetId || !anchorExists || access.accessPending || access.isMinimal) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(anchorTargetId)?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [anchorTargetId, anchorExists, access.accessPending, access.isMinimal]);

  // Lifted to ONE hook instance shared by AttributesPanel,
  // SecondaryModsPanel, and the effects list (see useTempEffects.ts's
  // header comment for why -- calling it once per consumer would give
  // each its own latest-intended-array ref, reintroducing the compose
  // race the ref exists to prevent). Called before the early returns
  // below for the same Rules-of-Hooks reason as `access`; the hook
  // tolerates `character` still being null/undefined.
  const tempEffects = useTempEffects(character, access.canWrite);
  const draftSummaries = useDraftSummaries({ characterId: id, kind: SHEET_CREATE_DRAFT_KINDS });
  const draftKinds = new Set(draftSummaries?.map((draft) => draft.kind));
  const draftTabs = sheetTabsWithDrafts(draftKinds);

  if (character === undefined || accessCheck?.id !== id) {
    return <p className="text-muted">Loading…</p>;
  }
  if (accessCheck.revoked) {
    return (
      <p role="alert" className="alert alert-error">
        You no longer have access to this character.
      </p>
    );
  }
  if (character === null) {
    // A rebuilt preview retires all six character IDs together.
    if (isGuestSession()) return <Navigate to="/" replace />;
    return (
      <div className="space-y-3">
        <p className="text-error">Couldn't load character — not found locally.</p>
        <Link to="/characters" className="btn btn-sm btn-ghost">
          ← Back to characters
        </Link>
      </div>
    );
  }

  // Hold the gate: a non-owner viewing a campaign character whose
  // local Dexie campaigns table hasn't resolved yet must not
  // momentarily see the full sheet before the minimal (share-gated)
  // decision is known. See useCharacterAccessLocal.
  if (access.accessPending) {
    return <p className="text-muted">Loading…</p>;
  }

  const { canWrite, isMinimal, campaign } = access;
  const pointTarget =
    campaign?.pointTarget == null ? null : campaign.pointTarget + (character.earnedPoints ?? 0);

  if (isMinimal) {
    return (
      <CharacterMinimalView
        data={{
          view: 'minimal',
          raceName: character.raceName ?? raceName(character.race),
          id: character.id,
          ownerId: character.ownerId,
          // The schema marks `campaignId` optional+nullable, so coerce
          // `undefined` to null for the minimal-view props (which only
          // allow string|null).  Same coercion applies to the rest.
          campaignId: character.campaignId ?? null,
          name: character.name,
          portraitAssetId: character.portraitAssetId ?? null,
          height: character.height ?? null,
          weight: character.weight ?? null,
          age: character.age ?? null,
          birthdate: character.birthdate ?? null,
          appearance: character.appearance ?? null,
          techLevel: character.techLevel ?? null,
          updatedAt: character.updatedAt,
        }}
      />
    );
  }

  const powerstoneCount = character.inventory.filter((i) => i.powerstoneData != null).length;
  const magicItemCount = character.inventory.filter((i) => i.magicItemData != null).length;
  const magicTabCount = character.spells.length + powerstoneCount + magicItemCount;
  const counts: CountByTab = {
    Traits: character.traits.length,
    Skills: character.skills.length,
    Magic: magicTabCount,
    Inventory: character.inventory.length,
  };
  // Show the Magic section by default for any caster (Magery present, or
  // already has at least one spell / powerstone / magic item).  Owners
  // without any magic can still tab to it to add their first.
  const showMagicTab = hasMagery(characterMagicTraits(character)) || magicTabCount > 0 || canWrite;
  const visibleTabs: readonly SheetTab[] = showMagicTab
    ? SHEET_TABS
    : SHEET_TABS.filter((t) => t !== 'Magic');
  const tab =
    anchorTab && visibleTabs.includes(anchorTab)
      ? anchorTab
      : visibleTabs.includes(selectedTab)
        ? selectedTab
        : 'Overview';
  function navigateSection(next: SheetTab) {
    navigate(
      { pathname: location.pathname, search: location.search, hash: '' },
      { replace: !location.hash, state: { ...location.state, sheetTab: next } },
    );
    requestAnimationFrame(() => {
      sectionHeading.current?.focus({ preventScroll: true });
      sectionHeading.current?.scrollIntoView({ block: 'start' });
    });
  }

  const calculationsHeld = character.libraryEffectsKnown === false;
  const warnings = calculationsHeld ? (
    <div className="w-full min-w-0">
      <MechanicsUnavailable character={character} linkTraits />
    </div>
  ) : (
    <WarningsPanel
      // SheetNavigation is a sibling keyed by the bare character id.
      key={`warnings-${character.id}`}
      character={character}
      canWrite={canWrite}
      tab={tab}
      phone={phone}
    />
  );
  // On phones advisories collapse to an icon beside the section heading.
  const warningsAboveHeading = tab === 'Overview' && (calculationsHeld || !phone);

  return (
    <CombatStatusProvider
      key={character.id}
      character={character}
      canWrite={canWrite}
      userId={me.data?.id}
    >
      <div className="space-y-4 sm:space-y-6 sheet-with-navigation sheet-workspace">
        <IdentityHero character={character} canWrite={canWrite} compact={tab === 'Combat'} />

        {warningsAboveHeading && warnings}
        <SheetNavigation
          key={character.id}
          tabs={visibleTabs}
          active={tab}
          counts={counts}
          draftTabs={draftTabs}
          onSelect={navigateSection}
        />

        <div className="space-y-3 sm:space-y-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3 sm:gap-y-4">
            <h2
              ref={sectionHeading}
              tabIndex={-1}
              className="sheet-section-heading font-display text-xl flex flex-1 items-center gap-3 rounded-field focus-visible:outline-2 focus-visible:outline-primary"
            >
              <AppIcon name={SHEET_ICONS[tab]} className="text-primary" />
              {tab}
            </h2>
            {!warningsAboveHeading && warnings}
          </div>
          {tab === 'Combat' && character.libraryEffectsKnown !== false && (
            <CombatTab
              character={character}
              canWrite={canWrite}
              experimentalTurnTracker={campaign?.experimentalTurnTracker === true}
              experimentalActiveEffects={campaign?.experimentalActiveEffects === true}
              anchorActiveEffectId={anchor?.kind === 'active_effect' ? anchor.id : null}
            />
          )}
          {tab === 'Overview' && (
            <div className="space-y-3 md:space-y-4">
              {character.libraryEffectsKnown !== false && (
                <div className="grid items-stretch gap-3 md:grid-cols-2 md:gap-4">
                  <AttributesPanel
                    character={character}
                    canWrite={canWrite}
                    tempEffects={tempEffects}
                    enforceAttributeCaps={campaign?.enforceAttributeCaps ?? false}
                  />
                  <SecondaryModsPanel
                    character={character}
                    canWrite={canWrite}
                    tempEffects={tempEffects}
                    enforceAttributeCaps={campaign?.enforceAttributeCaps ?? false}
                  />
                  <StatusPanel character={character} canWrite={canWrite} />
                  <div className="flex min-w-0 flex-col gap-3 md:gap-4">
                    <PointsPanel
                      character={character}
                      pointTarget={pointTarget}
                      canWrite={canWrite}
                    />
                    <EncumbrancePanel character={character} className="flex-1" />
                  </div>
                </div>
              )}
              <StatCard title="Identity" icon="identity">
                <IdentityPanel key={character.id} character={character} canWrite={canWrite} />
              </StatCard>
            </div>
          )}
          {tab === 'Traits' && (
            <FoldSection
              preferenceKey={`${character.id}:TraitsPanel`}
              title="Traits"
              icon="traits"
              hasDraft={draftKinds.has('sheet.create.trait')}
              forceOpen={anchor?.kind === 'trait'}
            >
              <TraitsPanel
                character={character}
                canWrite={canWrite}
                hideHeading
                anchorTraitId={anchor?.kind === 'trait' ? anchor.id : null}
              />
            </FoldSection>
          )}
          {tab === 'Skills' && character.libraryEffectsKnown !== false && (
            <div className="space-y-4">
              <FoldSection
                preferenceKey={`${character.id}:SkillsPanel`}
                title="Skills"
                icon="skills"
                hasDraft={draftKinds.has('sheet.create.skill')}
                forceOpen={anchor?.kind === 'skill'}
              >
                <SkillsPanel character={character} canWrite={canWrite} hideHeading />
              </FoldSection>
              <FoldSection
                preferenceKey={`${character.id}:TechniquesPanel`}
                title="Techniques"
                hasDraft={draftKinds.has('sheet.create.technique')}
              >
                <TechniquesPanel character={character} canWrite={canWrite} />
              </FoldSection>
              <FoldSection
                preferenceKey={`${character.id}:LanguagesPanel`}
                title="Languages"
                hasDraft={draftKinds.has('sheet.create.language')}
              >
                <LanguagesPanel character={character} canWrite={canWrite} />
              </FoldSection>
            </div>
          )}
          {tab === 'Magic' && character.libraryEffectsKnown !== false && (
            <MagicSection
              key={character.id}
              character={character}
              canWrite={canWrite}
              anchorSpellId={anchor?.kind === 'spell' ? anchor.id : null}
            />
          )}
          {tab === 'Inventory' && (
            <InventoryPanel
              character={character}
              canWrite={canWrite}
              anchorItemId={anchor?.kind === 'inventory' ? anchor.id : null}
              onDismissAnchor={() => {
                // Stay on Inventory once the link no longer selects the tab.
                navigate(
                  { pathname: location.pathname, search: location.search, hash: '' },
                  { replace: true, state: { ...location.state, sheetTab: 'Inventory' } },
                );
              }}
            />
          )}
          {tab === 'History' && (
            <FoldSection
              preferenceKey={`${character.id}:HistoryPanel`}
              title="History"
              icon="history"
            >
              <HistoryPanel characterId={character.id} />
            </FoldSection>
          )}
        </div>
      </div>
    </CombatStatusProvider>
  );
}
