/**
 * Campaign settings modal — owners edit rules; managers manage members.
 * Lets the GM tune point
 * target, disadvantage / quirk caps, and toggle whether character
 * sheets are shared with other members.
 *
 * Patches go through the standard `/campaigns/{id}` PATCH; on
 * success we invalidate the `['campaigns']` query so the list and
 * any open character sheet (which reads the campaign's
 * `shareCharacterSheets` flag) re-render.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MANA_LEVELS, MANA_LEVEL_LABELS, type ManaLevel } from '../../../shared/constants/magic.ts';
import {
  HOUSE_RULE_DEFINITIONS,
  HOUSE_RULE_SET_VALUES,
  type NumberHouseRuleDefinition,
  type NumberHouseRuleKey,
  type RulesetFallbackToggle,
  applyHouseRuleSet,
  effectiveRulesetToggle,
  groupGearEnabled,
  isNumberHouseRule,
  isRulesetFallbackToggle,
  normalizeHouseRuleSettings,
} from '../../../shared/domain/campaignRules.ts';
import {
  COMBAT_OPTIONS,
  type CombatOptionGroup,
  type CombatOptionKey,
  type CombatOptionSource,
  type CombatOptions,
  combatOptionCitation,
  combatOptionKeys,
} from '../../../shared/domain/combatOptions.ts';
import { campaignHouseRules, campaignUpdate } from '../../../shared/schemas/campaign.ts';
import type {
  CampaignHouseRules,
  CampaignMemberOut,
  CampaignOut,
  CampaignRole,
  CampaignUpdate,
  HouseRuleSet,
  TransferOwnershipRequest,
} from '../../../shared/schemas/campaign.ts';
import { MediaImage } from '../../components/MediaImage.tsx';
import type { LocalCampaign } from '../../db/dexie.ts';
import {
  DraftConflictReview,
  DraftStatus,
  draftAccentClass,
  draftValuesEqual,
  useDiscardDraftConfirmation,
  useWorkingDraft,
} from '../../drafts/index.ts';
import { useConnectionStatus } from '../../hooks/useConnectionStatus.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { ApiError, api } from '../../lib/api.ts';
import { useToasts } from '../../lib/toast.tsx';
import { journalCampaignMutation } from '../../sync/onlineMutationLog.ts';
import { CampaignInvitePanel } from './CampaignInvitePanel.tsx';
import { CampaignMembersPanel } from './CampaignMembersPanel.tsx';
import { DeleteCampaignDialog } from './DeleteCampaignDialog.tsx';
import { TransferOwnershipDialog } from './TransferOwnershipDialog.tsx';

interface Props {
  open: boolean;
  campaign: CampaignOut | LocalCampaign;
  onlineAvailable?: boolean;
  /** Role of the viewer in this campaign — owner or manager unlocks invitations. */
  viewerRole: CampaignRole;
  onClose: () => void;
}

function houseRuleNumberFromInput(s: string, rule: NumberHouseRuleDefinition): number | null {
  const t = s.trim();
  const n = Number(t);
  return t !== '' && Number.isInteger(n) && n >= rule.min && n <= rule.max ? n : null;
}

function nullableIntFromInput(s: string): number | null | 'invalid' {
  const t = s.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return 'invalid';
  return n;
}

const SOURCE_LABELS = { revised: 'Revised', martial_arts: 'Martial Arts' } as const;
const SOURCES = Object.keys(SOURCE_LABELS) as CombatOptionSource[];
const OPTION_GROUPS: readonly CombatOptionGroup[] = [
  'Revised maneuvers',
  'Ranged options',
  'Combat extra effort',
  'Martial Arts',
];
const NUMBER_SETTINGS = {
  pointTarget: 'Point target',
  disadvantageCap: 'Disadv. cap',
  quirkCap: 'Quirk cap',
  techLevel: 'Tech level',
} as const;
const NUMBER_SETTING_KEYS = Object.keys(NUMBER_SETTINGS) as (keyof typeof NUMBER_SETTINGS)[];
const PREFERENCE_DEFAULTS = {
  manaLevel: 'normal',
  enforceAttributeCaps: true,
  enforceLegalityClass: true,
  shareCharacterSheets: true,
  allowGmCharacterEditing: false,
  skillPrerequisitePolicy: 'block',
  experimentalTurnTracker: false,
  experimentalActiveEffects: false,
} as const;
const PREFERENCE_KEYS = Object.keys(PREFERENCE_DEFAULTS) as (keyof typeof PREFERENCE_DEFAULTS)[];
const NUMBER_HOUSE_RULES = HOUSE_RULE_DEFINITIONS.filter(isNumberHouseRule);
const RULES_PREFERENCES = {
  enforceLegalityClass: true,
  experimentalTurnTracker: true,
  experimentalActiveEffects: true,
};
const PRESET_LABELS = { none: 'None', j_talisar: 'J Talisar', custom: 'Custom' } as const;
const SETTINGS_LABELS = {
  ...NUMBER_SETTINGS,
  manaLevel: 'Mana level',
  enforceAttributeCaps: 'Enforce attribute caps',
  enforceLegalityClass: 'Enforce Legality Class',
  shareCharacterSheets: 'Share character sheets',
  allowGmCharacterEditing: 'Allow GM character editing',
  skillPrerequisitePolicy: 'Skill prerequisites',
  experimentalTurnTracker: 'Enable turn tracker',
  experimentalActiveEffects: 'Enable active effects',
  ruleSet: 'House rule set',
  ...Object.fromEntries(HOUSE_RULE_DEFINITIONS.map(({ key, label }) => [key, label])),
  ...Object.fromEntries(combatOptionKeys.map((key) => [key, COMBAT_OPTIONS[key].label])),
};
const COMBAT_CONTROLS = OPTION_GROUPS.map((group) => ({
  group,
  options: combatOptionKeys
    .filter((key) => COMBAT_OPTIONS[key].group === group)
    .map((key) => ({
      key,
      label: COMBAT_OPTIONS[key].label,
      sources: SOURCES.filter((source) => combatOptionCitation(key, source)),
    })),
}));

// Keys are flat so a refetch can merge untouched settings, including options
// and house rules that share the same JSON column on the server.
type HouseRulesDraft = Omit<
  CampaignHouseRules,
  'combatOptions' | NumberHouseRuleKey | RulesetFallbackToggle
> &
  Record<NumberHouseRuleKey, string> &
  Record<RulesetFallbackToggle, boolean | null>;

function houseRulesDraftValues(rules: CampaignHouseRules): HouseRulesDraft {
  const { combatOptions: _policy, ...ordinary } = rules;
  const numberInputs = Object.fromEntries(
    NUMBER_HOUSE_RULES.map(({ key }) => [key, String(ordinary[key])]),
  ) as Record<NumberHouseRuleKey, string>;
  return {
    ...ordinary,
    ...numberInputs,
    convertDamageAddsToDice: ordinary.convertDamageAddsToDice ?? null,
    groupGear: ordinary.groupGear ?? null,
  };
}

type CampaignSettingsDraft = HouseRulesDraft &
  Record<CombatOptionKey, CombatOptionSource | null> &
  Record<keyof typeof NUMBER_SETTINGS, string> & {
    [K in keyof typeof PREFERENCE_DEFAULTS]: NonNullable<CampaignUpdate[K]>;
  };

function campaignSettingsValues(campaign: CampaignOut | LocalCampaign): CampaignSettingsDraft {
  const rules = normalizeHouseRuleSettings(campaignHouseRules.parse(campaign.houseRules ?? {}));
  const options = Object.fromEntries(
    combatOptionKeys.map((key) => [key, rules.combatOptions?.[key] ?? null]),
  ) as Record<CombatOptionKey, CombatOptionSource | null>;
  return {
    ...houseRulesDraftValues(rules),
    ...options,
    pointTarget: String(campaign.pointTarget ?? ''),
    disadvantageCap: String(campaign.disadvantageCap ?? ''),
    quirkCap: String(campaign.quirkCap ?? ''),
    techLevel: String(campaign.techLevel ?? ''),
    manaLevel: campaign.manaLevel ?? PREFERENCE_DEFAULTS.manaLevel,
    enforceAttributeCaps: campaign.enforceAttributeCaps ?? PREFERENCE_DEFAULTS.enforceAttributeCaps,
    enforceLegalityClass: campaign.enforceLegalityClass ?? PREFERENCE_DEFAULTS.enforceLegalityClass,
    shareCharacterSheets: campaign.shareCharacterSheets ?? PREFERENCE_DEFAULTS.shareCharacterSheets,
    allowGmCharacterEditing:
      campaign.allowGmCharacterEditing ?? PREFERENCE_DEFAULTS.allowGmCharacterEditing,
    skillPrerequisitePolicy:
      campaign.skillPrerequisitePolicy ?? PREFERENCE_DEFAULTS.skillPrerequisitePolicy,
    experimentalTurnTracker:
      campaign.experimentalTurnTracker ?? PREFERENCE_DEFAULTS.experimentalTurnTracker,
    experimentalActiveEffects:
      campaign.experimentalActiveEffects ?? PREFERENCE_DEFAULTS.experimentalActiveEffects,
  };
}

function projectedHouseRules(
  values: CampaignSettingsDraft,
  saved: CampaignSettingsDraft,
): CampaignHouseRules {
  const rules = campaignHouseRules.parse({
    ruleSet: values.ruleSet,
    ...Object.fromEntries(
      HOUSE_RULE_DEFINITIONS.map((rule) => [
        rule.key,
        isNumberHouseRule(rule)
          ? (houseRuleNumberFromInput(values[rule.key], rule) ?? Number(saved[rule.key]))
          : (values[rule.key] ?? undefined),
      ]),
    ),
  });
  // A concurrent merge can produce a combination the selected preset cannot
  // represent. Keep the actual selections as Custom instead of resetting them.
  if (rules.ruleSet !== 'custom') {
    const preset = HOUSE_RULE_SET_VALUES[rules.ruleSet];
    if (
      HOUSE_RULE_DEFINITIONS.some(
        ({ key }) => !isRulesetFallbackToggle(key) && rules[key] !== preset[key],
      )
    ) {
      return applyHouseRuleSet(rules, 'custom');
    }
  }
  return rules;
}

function formatSettingsConflict(key: string, value: unknown) {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (key === 'ruleSet') return PRESET_LABELS[value as HouseRuleSet];
  if (key === 'manaLevel') return MANA_LEVEL_LABELS[value as ManaLevel];
  if (key === 'skillPrerequisitePolicy')
    return value === 'block' ? 'Block unmet prerequisites' : 'Warn only';
  if (Object.hasOwn(COMBAT_OPTIONS, key))
    return value === 'revised' || value === 'martial_arts' ? SOURCE_LABELS[value] : 'Off';
  if (value === null) return 'Follow house rule set';
  return value === '' ? 'Blank' : String(value);
}

function sectionForSettingsField(key: string) {
  return Object.hasOwn(NUMBER_SETTINGS, key) ||
    (Object.hasOwn(PREFERENCE_DEFAULTS, key) && !Object.hasOwn(RULES_PREFERENCES, key))
    ? 'campaign'
    : 'rules';
}

export function CampaignSettingsDialog({
  open,
  campaign,
  viewerRole,
  onlineAvailable: remoteAvailable = true,
  onClose,
}: Props) {
  const [section, setSection] = useState<'campaign' | 'rules' | 'members'>(
    viewerRole === 'owner' ? 'campaign' : 'members',
  );
  const { online } = useConnectionStatus();
  const onlineAvailable = remoteAvailable && online;
  const canEditSettings = viewerRole === 'owner' && onlineAvailable;
  const members = 'members' in campaign ? campaign.members : [];
  const ref = useDialogState(open);
  const bodyRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState<{ key: string; conflict?: boolean } | null>(
    null,
  );
  const toasts = useToasts();
  const qc = useQueryClient();
  const saved = useMemo(() => campaignSettingsValues(campaign), [campaign]);
  const draft = useWorkingDraft({
    scope:
      open && viewerRole === 'owner'
        ? {
            kind: 'campaign.settings',
            campaignId: campaign.id,
            characterId: null,
            target: { entityId: campaign.id },
          }
        : null,
    latest: saved,
    label: `settings for ${campaign.name}`,
  });
  const values = draft.values ?? saved;
  const houseRules = projectedHouseRules(values, saved);
  const settingsLocked = !canEditSettings || !draft.loaded || draft.saving;
  const [error, setError] = useState<string | null>(null);
  const discardDraft = useDiscardDraftConfirmation(draft, { onDiscarded: () => setError(null) });
  const close = () => {
    if (!draft.saving) void draft.closeWhenStored(onClose);
  };
  // Turning group gear off hides the pool without deleting it; say so beside
  // the change, including when a preset change turns it off.
  const hidesGroupGear = groupGearEnabled(campaign.houseRules) && !groupGearEnabled(houseRules);
  const groupGearHiddenNote = (
    <output className="block text-xs text-warning">
      Existing group gear will be hidden, not deleted. Turn this back on to access it.
    </output>
  );
  const [transferTarget, setTransferTarget] = useState<CampaignMemberOut | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!focusRequest) return;
    const conflict = focusRequest.conflict && conflictRef.current?.querySelector('button');
    if (conflict) {
      conflict.focus();
      return;
    }
    const control = bodyRef.current?.querySelector<HTMLElement>(
      `[data-settings-field="${focusRequest.key}"]`,
    );
    const disclosure = control?.closest('details');
    if (disclosure) disclosure.open = true;
    control?.focus();
  }, [focusRequest]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: changing campaigns resets focus and the active tab.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setFocusRequest(null);
    setSection(viewerRole === 'owner' ? 'campaign' : 'members');
  }, [open, campaign.id, viewerRole]);

  const update = useMutation({
    networkMode: 'always',
    mutationFn: (body: CampaignUpdate) =>
      journalCampaignMutation(
        {
          entityId: campaign.id,
          command: 'patch',
          method: 'PATCH',
          path: `/campaigns/${campaign.id}`,
          body,
          before: { ...campaign },
          source: 'Campaign settings',
          humanName: 'campaign rules updated',
        },
        () => api<CampaignOut>(`/campaigns/${campaign.id}`, { method: 'PATCH', body }),
      ),
  });

  const transfer = useMutation({
    mutationFn: (newOwnerId: string) =>
      journalCampaignMutation(
        {
          entityId: campaign.id,
          command: 'patch',
          method: 'POST',
          path: `/campaigns/${campaign.id}/transfer`,
          body: { newOwnerId },
          before: { ...campaign },
          source: 'Campaign ownership',
          humanName: 'ownership transferred',
        },
        () =>
          api<CampaignOut>(`/campaigns/${campaign.id}/transfer`, {
            method: 'POST',
            body: { newOwnerId } satisfies TransferOwnershipRequest,
          }),
      ),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      setTransferTarget(null);
      onClose();
      toasts.push(
        `Ownership transferred to ${data.members.find((m) => m.userId === data.ownerId)?.displayName ?? 'new owner'}`,
        { kind: 'success' },
      );
    },
    onError: (err) =>
      toasts.push(err instanceof ApiError ? err.message : 'Transfer failed', { kind: 'error' }),
  });

  const remove = useMutation({
    mutationFn: () =>
      journalCampaignMutation(
        {
          entityId: campaign.id,
          command: 'delete',
          method: 'DELETE',
          path: `/campaigns/${campaign.id}`,
          before: { ...campaign },
          source: 'Campaign deletion',
          humanName: 'campaign deleted',
        },
        () => api<void>(`/campaigns/${campaign.id}`, { method: 'DELETE' }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      setConfirmDelete(false);
      onClose();
      toasts.push(`Deleted ${campaign.name}`, {
        kind: 'success',
        action: {
          label: 'Undo',
          onClick: () => {
            api<void>(`/campaigns/${campaign.id}/restore`, { method: 'POST' })
              .then(() => {
                qc.invalidateQueries({ queryKey: ['campaigns'] });
                toasts.push(`Restored ${campaign.name}`, { kind: 'success' });
              })
              .catch((err: unknown) =>
                toasts.push(
                  `Couldn't restore ${campaign.name} — ${err instanceof Error ? err.message : 'please try again'}`,
                  { kind: 'error' },
                ),
              );
          },
        },
      });
    },
    onError: (err) => {
      setConfirmDelete(false);
      toasts.push(err instanceof ApiError ? err.message : 'Delete failed', { kind: 'error' });
    },
  });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settingsLocked) return;
    setError(null);
    const revealField = (key: string, conflict = false) => {
      setSection(sectionForSettingsField(key));
      setFocusRequest({ key, conflict });
    };
    const firstConflict = draft.conflicts[0];
    if (firstConflict) {
      setError('Review the conflicting campaign settings before saving.');
      revealField(firstConflict.key, true);
      return;
    }

    const body: CampaignUpdate = {};
    for (const key of NUMBER_SETTING_KEYS) {
      if (values[key] === saved[key]) continue;
      const value = nullableIntFromInput(values[key]);
      if (value === 'invalid') {
        setError(`${NUMBER_SETTINGS[key]} must be a non-negative integer (or blank).`);
        revealField(key);
        return;
      }
      const checked = campaignUpdate.shape[key].safeParse(value);
      if (!checked.success) {
        setError(
          `${NUMBER_SETTINGS[key]}: ${checked.error.issues[0]?.message ?? 'Enter a valid number.'}`,
        );
        revealField(key);
        return;
      }
      if (value !== (campaign[key] ?? null)) body[key] = value;
    }
    for (const key of PREFERENCE_KEYS) {
      if (values[key] !== saved[key]) Object.assign(body, { [key]: values[key] });
    }
    const invalidRule = NUMBER_HOUSE_RULES.find(
      (rule) => houseRuleNumberFromInput(values[rule.key], rule) === null,
    );
    if (invalidRule) {
      setError(
        `${invalidRule.label} must be a whole number from ${invalidRule.min} to ${invalidRule.max}${invalidRule.unit}.`,
      );
      revealField(invalidRule.key);
      return;
    }
    try {
      let savedSettings = false;
      const result = await draft.commit(async (snapshot) => {
        if (
          !draftValuesEqual(houseRules, projectedHouseRules(saved, saved)) ||
          combatOptionKeys.some((key) => snapshot[key] !== saved[key])
        ) {
          const combatOptions: CombatOptions = {};
          for (const key of combatOptionKeys) {
            const source = snapshot[key];
            if (source !== null) combatOptions[key] = source;
          }
          body.houseRules = Object.keys(combatOptions).length
            ? { ...houseRules, combatOptions }
            : houseRules;
        }
        if (!Object.keys(body).length) return;
        await update.mutateAsync({ ...body, expectedRevision: campaign.revision });
        savedSettings = true;
      });
      if (result === 'blocked_conflicts') {
        setError('Review the conflicting campaign settings before saving.');
        setFocusRequest({ key: '', conflict: true });
      } else if (result === 'saved' || result === 'saved_with_newer_edits') {
        if (savedSettings) {
          void qc.invalidateQueries({ queryKey: ['campaigns'] });
          toasts.push('Settings saved', { kind: 'success' });
        }
        if (result === 'saved') onClose();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Save failed');
      const firstChanged = draft.dirtyFields.values().next().value;
      if (firstChanged) revealField(firstChanged);
      if (err instanceof ApiError && err.status === 409) {
        void qc.invalidateQueries({ queryKey: ['campaigns'] });
      }
    }
  };

  if (!open) return null;

  return (
    <>
      <dialog
        ref={ref}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          close();
        }}
        className="modal"
        aria-labelledby="campaign-settings-title"
      >
        <form
          method="dialog"
          className={`campaign-settings-dialog modal-box flex max-h-[calc(var(--dialog-viewport-height,100dvh)_-_1rem)] w-[60rem] max-w-[calc(var(--dialog-viewport-width,100dvw)_-_1rem)] flex-col overflow-hidden p-0 ${draftAccentClass(draft.dirty)}`}
          onSubmit={onSubmit}
        >
          <header className="campaign-settings-dialog__header flex shrink-0 items-start justify-between gap-3 px-4 pt-5 pb-4 sm:px-7">
            <div className="min-w-0">
              <p className="campaign-settings-dialog__label label-eyebrow">Campaign settings</p>
              <h2
                id="campaign-settings-title"
                className="campaign-settings-dialog__header-name font-display text-2xl font-semibold [overflow-wrap:anywhere]"
              >
                {campaign.name}
              </h2>
            </div>
            <button
              type="button"
              className="campaign-settings-dialog__close btn btn-ghost btn-square shrink-0"
              onClick={close}
              disabled={draft.saving}
              aria-label="Close"
            >
              ×
            </button>
          </header>

          <nav
            aria-label="Settings sections"
            className="campaign-settings-dialog__sections flex shrink-0 flex-wrap gap-1 border-b border-base-300 px-4 pb-3 sm:px-7"
          >
            {[
              ...(viewerRole === 'owner' ? [{ id: 'campaign' as const, label: 'Campaign' }] : []),
              { id: 'rules' as const, label: 'Rules' },
              { id: 'members' as const, label: 'Members' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn btn-sm ${section === item.id ? 'btn-active' : 'btn-ghost'}`}
                aria-pressed={section === item.id}
                aria-controls={`settings-${item.id}`}
                onClick={() => {
                  setSection(item.id);
                  if (bodyRef.current) bodyRef.current.scrollTop = 0;
                }}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div
            ref={bodyRef}
            className="campaign-settings-dialog__body min-h-0 overflow-y-auto overscroll-contain px-4 py-5 sm:px-7"
          >
            <h2 className="campaign-settings-dialog__context mb-3 break-words text-base font-semibold">
              {campaign.name}
            </h2>
            {!onlineAvailable && (
              <p className="alert mb-5 text-sm">
                Connect to change campaign rules or manage members. Cover changes can still queue on
                this device.
              </p>
            )}
            {canEditSettings && draft.conflicts.length > 0 && (
              <div ref={conflictRef} className="mb-5">
                <DraftConflictReview
                  draft={draft}
                  fieldLabels={SETTINGS_LABELS}
                  formatValue={formatSettingsConflict}
                />
              </div>
            )}
            <section
              id="settings-campaign"
              aria-label="Campaign preferences"
              hidden={section !== 'campaign'}
              className="space-y-6"
            >
              {viewerRole === 'owner' && (
                <section className="space-y-3" aria-labelledby="settings-cover-title">
                  <div>
                    <h3 id="settings-cover-title" className="text-lg font-semibold">
                      Campaign cover
                    </h3>
                  </div>
                  <MediaImage
                    targetType="campaign"
                    targetId={campaign.id}
                    assetId={campaign.coverAssetId}
                    name={campaign.name}
                    editable
                  />
                </section>
              )}
              <fieldset
                disabled={settingsLocked}
                className="min-w-0 space-y-4 border-t border-base-300 pt-4"
              >
                <legend className="text-lg font-semibold">Character creation &amp; play</legend>
                {viewerRole === 'owner' && (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                    {NUMBER_SETTING_KEYS.map((key) => (
                      <label key={key} className="form-control min-w-0 gap-1.5">
                        <span className="label-text text-xs">{NUMBER_SETTINGS[key]}</span>
                        <input
                          className="input w-full min-w-0 num"
                          inputMode="numeric"
                          data-settings-field={key}
                          value={values[key]}
                          onChange={(e) => draft.setField(key, e.target.value)}
                          placeholder="—"
                        />
                      </label>
                    ))}
                  </div>
                )}

                {viewerRole === 'owner' && (
                  <label className="form-control min-w-0 gap-1.5">
                    <span className="label-text text-xs">Mana level</span>
                    <select
                      className="select w-full"
                      data-settings-field="manaLevel"
                      value={values.manaLevel}
                      onChange={(e) => draft.setField('manaLevel', e.target.value as ManaLevel)}
                    >
                      {MANA_LEVELS.map((m) => (
                        <option key={m} value={m}>
                          {MANA_LEVEL_LABELS[m]}
                        </option>
                      ))}
                    </select>
                    <span className="label-text-alt text-xs text-base-content/60">
                      Low mana is −5 to every spell; high or better lets non-mages cast. Very high
                      mana requires energy up front, restores mages' personal FP spent casting on
                      their own turn next turn, and makes every failure critical. Applied to every
                      character sheet in this campaign.
                    </span>
                  </label>
                )}

                {viewerRole === 'owner' && (
                  <label className="form-control min-w-0 gap-1.5">
                    <span className="label-text text-xs">Skill prerequisites</span>
                    <select
                      className="select w-full"
                      data-settings-field="skillPrerequisitePolicy"
                      value={values.skillPrerequisitePolicy}
                      onChange={(event) =>
                        draft.setField(
                          'skillPrerequisitePolicy',
                          event.target.value as 'block' | 'warn',
                        )
                      }
                    >
                      <option value="block">Block unmet prerequisites</option>
                      <option value="warn">Warn only</option>
                    </select>
                  </label>
                )}

                {viewerRole === 'owner' && (
                  <label className="cursor-pointer flex items-start gap-3 pt-2 border-t border-base-300">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm mt-0.5"
                      data-settings-field="enforceAttributeCaps"
                      checked={values.enforceAttributeCaps}
                      onChange={(e) => draft.setField('enforceAttributeCaps', e.target.checked)}
                    />
                    <span className="flex-1">
                      <span className="block text-sm font-medium">Enforce attribute caps</span>
                      <span className="block text-xs text-base-content/60">
                        Caps purchased DX, IQ, and HT at 20, and purchased Will and Per at 20 total.
                        ST and temporary bonuses remain uncapped (B14-B16).
                      </span>
                    </span>
                  </label>
                )}

                {viewerRole === 'owner' && (
                  <label className="cursor-pointer flex items-start gap-3 pt-2 border-t border-base-300">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm mt-0.5"
                      data-settings-field="shareCharacterSheets"
                      checked={values.shareCharacterSheets}
                      onChange={(e) => draft.setField('shareCharacterSheets', e.target.checked)}
                    />
                    <span className="flex-1">
                      <span className="block text-sm font-medium">Share character sheets</span>
                      <span className="block text-xs text-base-content/60">
                        When off, fellow members see only "readily apparent" details (name, height,
                        weight, age, appearance, TL) instead of the full sheet. The owner and you
                        (the GM) always see the full sheet.
                      </span>
                    </span>
                  </label>
                )}

                {viewerRole === 'owner' && (
                  <label className="cursor-pointer flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm mt-0.5"
                      data-settings-field="allowGmCharacterEditing"
                      checked={values.allowGmCharacterEditing}
                      onChange={(e) => draft.setField('allowGmCharacterEditing', e.target.checked)}
                    />
                    <span className="flex-1">
                      <span className="block text-sm font-medium">Allow GM character editing</span>
                      <span className="block text-xs text-base-content/60">
                        Lets campaign owners and managers edit player-owned character sheets.
                        Players still control their own sheets, and all changes remain visible in
                        history.
                      </span>
                    </span>
                  </label>
                )}
              </fieldset>
            </section>
            <section
              id="settings-rules"
              aria-label="Campaign rules"
              hidden={section !== 'rules'}
              className="space-y-6"
            >
              <fieldset className="min-w-0 space-y-4" disabled={settingsLocked}>
                <legend className="text-lg font-semibold">House rules</legend>
                <label className="form-control gap-1.5">
                  <span className="label-text text-xs">House rule set</span>
                  <select
                    className="select w-full"
                    aria-label="House rule set"
                    data-settings-field="ruleSet"
                    value={houseRules.ruleSet}
                    onChange={(e) => {
                      const next = e.target.value as HouseRuleSet;
                      draft.setValues(houseRulesDraftValues(applyHouseRuleSet(houseRules, next)));
                    }}
                  >
                    <option value="none">None</option>
                    <option value="j_talisar">J Talisar</option>
                    <option value="custom">Custom</option>
                  </select>
                  <span className="label-text-alt text-xs text-base-content/60">
                    Named sets load their complete bundle. Choose Custom to edit the current bundle;
                    none of its options are reset.
                  </span>
                  {hidesGroupGear && houseRules.ruleSet !== 'custom' && groupGearHiddenNote}
                </label>

                {(['General', 'Combat', 'Magic', 'Path magic', 'Campaign content'] as const).map(
                  (group) => (
                    <details
                      key={group}
                      open={group === 'Combat'}
                      className="collapse collapse-arrow rounded-box border border-base-300 bg-base-200/30"
                    >
                      <summary className="collapse-title font-semibold">{group}</summary>
                      <div className="collapse-content space-y-4">
                        {HOUSE_RULE_DEFINITIONS.filter((rule) => rule.group === group).map(
                          (rule) =>
                            isNumberHouseRule(rule) ? (
                              <label key={rule.key} className="form-control min-w-0 gap-1.5">
                                <span className="block text-sm font-medium">{rule.label}</span>
                                <span className="join w-32">
                                  <input
                                    className="input join-item w-full min-w-0 num"
                                    inputMode="numeric"
                                    aria-label={rule.label}
                                    data-settings-field={rule.key}
                                    value={values[rule.key]}
                                    disabled={houseRules.ruleSet !== 'custom'}
                                    onChange={(e) =>
                                      draft.setValues({
                                        ruleSet: 'custom',
                                        [rule.key]: e.target.value,
                                      })
                                    }
                                  />
                                  <span className="join-item flex items-center border border-base-300 bg-base-200 px-3 text-sm">
                                    {rule.unit}
                                  </span>
                                </span>
                                <span className="block text-xs text-base-content/60">
                                  {rule.description}
                                </span>
                              </label>
                            ) : (
                              <label key={rule.key} className="flex items-start gap-3">
                                <input
                                  type="checkbox"
                                  className="checkbox checkbox-sm mt-0.5"
                                  data-settings-field={rule.key}
                                  checked={
                                    isRulesetFallbackToggle(rule.key)
                                      ? effectiveRulesetToggle(houseRules, rule.key)
                                      : houseRules[rule.key]
                                  }
                                  disabled={houseRules.ruleSet !== 'custom'}
                                  onChange={(e) =>
                                    draft.setValues({
                                      ruleSet: 'custom',
                                      [rule.key]: e.target.checked,
                                    })
                                  }
                                />
                                <span>
                                  <span className="block text-sm font-medium">{rule.label}</span>
                                  <span className="block text-xs text-base-content/60">
                                    {rule.description}
                                  </span>
                                  {rule.key === 'groupGear' &&
                                    hidesGroupGear &&
                                    houseRules.ruleSet === 'custom' &&
                                    groupGearHiddenNote}
                                </span>
                              </label>
                            ),
                        )}
                      </div>
                    </details>
                  ),
                )}
              </fieldset>

              <fieldset disabled={settingsLocked} className="min-w-0 space-y-3">
                <legend className="text-lg font-semibold">Combat options</legend>
                {COMBAT_CONTROLS.map(({ group, options }) => (
                  <details
                    key={group}
                    className="collapse collapse-arrow rounded-box border border-base-300 bg-base-200/30"
                  >
                    <summary className="collapse-title font-semibold">{group}</summary>
                    <div className="collapse-content space-y-2">
                      {options.map(({ key, label, sources }) => {
                        const value = values[key];
                        const source = sources[0];
                        if (!source) return null;
                        return sources.length > 1 ? (
                          <label key={key} className="form-control min-w-0 gap-1">
                            <span className="text-sm font-medium">{label}</span>
                            <select
                              className="select w-full min-w-0"
                              data-settings-field={key}
                              value={value ?? ''}
                              onChange={(event) => {
                                const choice = sources.find(
                                  (source) => source === event.target.value,
                                );
                                draft.setField(key, choice ?? null);
                              }}
                            >
                              <option value="">Off</option>
                              {sources.map((source) => (
                                <option key={source} value={source}>
                                  {SOURCE_LABELS[source]} ({combatOptionCitation(key, source)})
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <label key={key} className="flex min-h-11 items-center gap-3">
                            <input
                              type="checkbox"
                              className="checkbox checkbox-sm shrink-0"
                              data-settings-field={key}
                              checked={value === source}
                              aria-label={label}
                              aria-describedby={`combat-option-cite-${key}`}
                              onChange={(event) =>
                                draft.setField(key, event.target.checked ? source : null)
                              }
                            />
                            <span className="min-w-0 break-words">
                              <span className="block text-sm font-medium">{label}</span>
                              <span
                                id={`combat-option-cite-${key}`}
                                className="block text-xs text-base-content/60"
                              >
                                {combatOptionCitation(key, source)}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </details>
                ))}
              </fieldset>

              <fieldset disabled={settingsLocked} className="min-w-0 border-t border-base-300 pt-3">
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm mt-0.5"
                    data-settings-field="enforceLegalityClass"
                    checked={values.enforceLegalityClass}
                    onChange={(e) => draft.setField('enforceLegalityClass', e.target.checked)}
                    aria-describedby="settings-legality-class-help"
                  />
                  <span className="block text-sm font-medium">Enforce Legality Class</span>
                </label>
                <p id="settings-legality-class-help" className="mt-1 text-xs text-base-content/60">
                  Turning this off hides Legality Class on equipment without deleting saved values.
                </p>
              </fieldset>

              <fieldset disabled={settingsLocked} className="min-w-0 border-t border-base-300 pt-3">
                <legend className="label-eyebrow">Experimental features</legend>
                <label className="flex items-start gap-3 pt-2">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm mt-0.5"
                    data-settings-field="experimentalActiveEffects"
                    checked={values.experimentalActiveEffects}
                    onChange={(e) => draft.setField('experimentalActiveEffects', e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-medium">Enable active effects</span>
                    <span className="block text-xs text-base-content/60">
                      Unfinished, experimental tools for active effects and conditional modifiers.
                      Off by default. Turning this off hides the tools and stops their bonuses;
                      saved effects and definitions are kept.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-3 pt-2">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm mt-0.5"
                    data-settings-field="experimentalTurnTracker"
                    checked={values.experimentalTurnTracker}
                    onChange={(e) => draft.setField('experimentalTurnTracker', e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-medium">Enable turn tracker</span>
                    <span className="block text-xs text-base-content/60">
                      Unfinished, experimental tools for campaign encounters and character turn
                      tracking. Off by default. Turning this off keeps saved encounters and local
                      tracker data.
                    </span>
                  </span>
                </label>
              </fieldset>
            </section>
            <section
              id="settings-members"
              aria-label="Campaign membership"
              hidden={section !== 'members'}
              className="space-y-5"
            >
              <p className="text-sm text-base-content/60">
                Invitations, role changes, and ownership actions take effect immediately.
              </p>

              {onlineAvailable &&
                'members' in campaign &&
                (viewerRole === 'owner' || viewerRole === 'manager') && (
                  <>
                    <CampaignMembersPanel campaign={campaign} viewerRole={viewerRole} />
                    <CampaignInvitePanel campaignId={campaign.id} viewerRole={viewerRole} />
                  </>
                )}

              {viewerRole === 'owner' && onlineAvailable && (
                <section className="border-t border-base-300 pt-3 mt-1 space-y-2">
                  <p className="label-eyebrow">Danger zone</p>
                  <div className="flex flex-wrap gap-2">
                    <details className="w-full">
                      <summary className="btn btn-ghost btn-xs">Transfer ownership ▾</summary>
                      <ul className="menu mt-2 max-h-[min(14rem,50dvh)] w-full [overflow-wrap:anywhere] overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2">
                        {members.filter((m) => m.userId !== campaign.ownerId).length === 0 && (
                          <li className="text-xs text-base-content/60 px-2 py-1">
                            No other members yet.
                          </li>
                        )}
                        {members
                          .filter((m) => m.userId !== campaign.ownerId)
                          .sort((a, b) => a.displayName.localeCompare(b.displayName))
                          .map((m) => (
                            <li key={m.userId}>
                              <button
                                type="button"
                                onClick={() => setTransferTarget(m)}
                                disabled={transfer.isPending}
                              >
                                {m.displayName}
                                <span className="text-xs text-base-content/60">{m.role}</span>
                              </button>
                            </li>
                          ))}
                      </ul>
                    </details>
                    <button
                      type="button"
                      className="btn btn-error btn-outline btn-xs"
                      onClick={() => setConfirmDelete(true)}
                      disabled={remove.isPending}
                    >
                      Delete campaign…
                    </button>
                  </div>
                </section>
              )}
            </section>
          </div>
          <footer className="campaign-settings-dialog__footer shrink-0 border-t border-base-300 px-4 py-3 sm:px-7">
            {error && (
              <p role="alert" className="alert alert-error mb-3 text-sm">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {draft.dirty && <DraftStatus draft={draft} className="mr-auto" />}
              {viewerRole === 'owner' && draft.dirty && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={draft.saving}
                  onClick={discardDraft.requestDiscard}
                >
                  Discard changes
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={close}
                disabled={draft.saving}
                aria-label={draft.dirty ? 'Close settings' : undefined}
              >
                {draft.dirty ? 'Close' : 'Cancel'}
              </button>
              {canEditSettings && (
                <button type="submit" className="btn btn-primary btn-sm" disabled={settingsLocked}>
                  {draft.saving ? 'Saving…' : 'Save'}
                </button>
              )}
            </div>
          </footer>
        </form>
      </dialog>
      {discardDraft.dialog}
      <TransferOwnershipDialog
        open={transferTarget !== null}
        campaignName={campaign.name}
        target={transferTarget}
        pending={transfer.isPending}
        onConfirm={() => {
          if (transferTarget) transfer.mutate(transferTarget.userId);
        }}
        onCancel={() => setTransferTarget(null)}
      />
      <DeleteCampaignDialog
        open={confirmDelete}
        campaignName={campaign.name}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
