import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useId, useState } from 'react';
import { useParams } from 'react-router-dom';
import { COMMON_CONDITIONS } from '../../../shared/constants/combat.ts';
import {
  EFFECT_TEMPLATES,
  type EffectTemplate,
} from '../../../shared/constants/effectTemplates.ts';
import { parseSpellDurationText } from '../../../shared/domain/effectDuration.ts';
import {
  effectRemainingLabel,
  isEffectExpired,
  needsMaintenance,
} from '../../../shared/domain/encounterEffects.ts';
import type {
  CombatantCreate,
  CombatantUpdate,
  EffectCreate,
  EffectDuration,
  EffectUpdate,
  EncounterOut,
} from '../../../shared/schemas/encounter.ts';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { LibraryAutocomplete } from '../../components/ui/LibraryAutocomplete.tsx';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import { type LocalCharacter, type LocalCharacterSpell, getLocalDb } from '../../db/dexie.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { ApiError } from '../../lib/api.ts';
import { NetworkUnavailableError, isNetworkError } from '../../lib/networkErrors.ts';
import { isAccessLostError, isReadPaused } from '../../lib/readState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { CampaignWorkspaceHeader } from '../campaigns/CampaignWorkspaceHeader.tsx';
import { useCampaignWorkspace } from '../campaigns/useCampaignWorkspace.ts';
import { useCampaignCharactersList } from '../characters/useCharacterDetail.ts';
import { Initiative } from './Initiative.tsx';
import { NpcForm } from './NpcForm.tsx';
import { cleanupLinkedSheetEffect } from './effectSheetCleanup.ts';
import { encounterKeys, encountersApi } from './encountersApi.ts';
import { useEncounter } from './useEncounters.ts';

function problem(error: unknown) {
  if (isNetworkError(error))
    return 'Offline — encounter changes need a connection. Try again once reconnected.';
  return error instanceof Error ? error.message : 'Request failed';
}

type Effect = EncounterOut['effects'][number];
type Combatant = EncounterOut['combatants'][number];

export function EncounterPage() {
  const { id = '', encounterId = '' } = useParams<{ id: string; encounterId: string }>();
  return <EncounterTracker key={encounterId} id={id} encounterId={encounterId} />;
}

function EncounterTracker({ id, encounterId }: { id: string; encounterId: string }) {
  const queryClient = useQueryClient();
  const toasts = useToasts();
  const [pcCharacterId, setPcCharacterId] = useState('');
  const [editingNpc, setEditingNpc] = useState<Combatant | null>(null);
  const [editingEffect, setEditingEffect] = useState<Effect | null | undefined>(undefined);
  const [confirmation, setConfirmation] = useState<
    | ((
        | { kind: 'end' }
        | { kind: 'remove'; effect: Effect }
        | { kind: 'acknowledge'; effect: Effect }
      ) & { campaignId: string; encounterId: string })
    | null
  >(null);
  const encounter = useEncounter(id, encounterId);
  const workspace = useCampaignWorkspace(id);
  const roster = useCampaignCharactersList(id || undefined);
  const canManage = workspace.canManage;
  // The list key is also the prefix for encounter details. Keep reslots pending
  // until the refreshed order (and the new turn version) are available.
  const refresh = () => queryClient.invalidateQueries({ queryKey: encounterKeys.list(id) });
  const mutation = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: refresh,
    onError: (error) => toasts.push(problem(error), { kind: 'error' }),
  });

  if (!id || !encounterId) return <p className="alert alert-error">Missing encounter.</p>;
  if (encounter.isLoading || workspace.isLoading)
    return <p className="text-sm text-base-content/60">Loading encounter...</p>;
  if (!workspace.campaign)
    return workspace.error instanceof ApiError && workspace.error.status === 404 ? (
      <p className="alert alert-error">{workspace.error.message || 'Campaign not found.'}</p>
    ) : (
      <QueryReadError
        label="campaign"
        error={workspace.error ?? new NetworkUnavailableError()}
        onRetry={() => void queryClient.refetchQueries({ queryKey: ['campaigns', id] })}
      />
    );
  if (!workspace.campaign?.experimentalTurnTracker)
    return (
      <div className="mx-auto max-w-[96rem] space-y-6">
        <CampaignWorkspaceHeader campaignId={id} workspace={workspace} />
        <section className="card max-w-5xl p-5 space-y-3">
          <h2 className="font-display text-xl">Turn tracker is disabled</h2>
          <p className="text-sm">
            The campaign owner can enable this experimental feature in campaign settings. Saved
            encounters are kept.
          </p>
        </section>
      </div>
    );
  const accessLost = encounter.isError && isAccessLostError(encounter.error);
  if (!encounter.data || accessLost)
    return (
      <div className="mx-auto max-w-[96rem] space-y-5">
        <CampaignWorkspaceHeader campaignId={id} workspace={workspace} />
        {encounter.error instanceof ApiError && encounter.error.status === 404 ? (
          <p className="alert alert-error">Encounter not found.</p>
        ) : (
          <QueryReadError
            label="encounter"
            error={encounter.error ?? new NetworkUnavailableError()}
            onRetry={() => void encounter.refetch()}
          />
        )}
      </div>
    );
  const data = encounter.data;
  const readStale = encounter.isError || isReadPaused(encounter);
  const activeName =
    data.combatants.find((row) => row.id === data.activeCombatantId)?.name ?? 'No active combatant';
  const addPc = () => {
    if (!pcCharacterId) return;
    mutation.mutate(() =>
      encountersApi.createCombatant(id, encounterId, { kind: 'pc', characterId: pcCharacterId }),
    );
    setPcCharacterId('');
  };
  const cleanup = async (effect: Effect) =>
    cleanupLinkedSheetEffect(
      effect,
      data.combatants.find((row) => row.id === effect.targetCombatantId),
      {
        viewerId: workspace.viewerId ?? undefined,
        isStaff: canManage,
        allowGmCharacterEditing: workspace.campaign?.allowGmCharacterEditing ?? false,
      },
    );
  const confirmDestructiveAction = () => {
    if (
      !confirmation ||
      mutation.isPending ||
      confirmation.campaignId !== id ||
      confirmation.encounterId !== encounterId
    )
      return;
    const selected = confirmation;
    mutation.mutate(
      async () => {
        if (selected.kind === 'end') {
          await encountersApi.update(selected.campaignId, selected.encounterId, {
            status: 'ended',
          });
        } else if (selected.kind === 'remove') {
          await encountersApi.deleteEffect(
            selected.campaignId,
            selected.encounterId,
            selected.effect.id,
          );
          await cleanup(selected.effect);
        } else {
          await encountersApi.updateEffect(
            selected.campaignId,
            selected.encounterId,
            selected.effect.id,
            {
              expiryAcknowledgedAtRound: data.round,
            },
          );
          await cleanup(selected.effect);
        }
      },
      { onSuccess: () => setConfirmation(null) },
    );
  };
  return (
    <div className="mx-auto max-w-[96rem] space-y-5 [&>section]:max-w-5xl">
      <CampaignWorkspaceHeader campaignId={id} workspace={workspace} />
      {readStale && (
        <div className="max-w-5xl space-y-1">
          <QueryReadError
            label="encounter"
            error={encounter.isError ? encounter.error : new NetworkUnavailableError()}
            onRetry={() => void encounter.refetch()}
          />
          <p className="text-xs text-muted">
            Showing the last loaded round and turn order; it may be out of date.
          </p>
        </div>
      )}
      <header className="card card-border flex max-w-5xl flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0 max-w-full [overflow-wrap:anywhere]">
          <p className="label-eyebrow">Encounter</p>
          <h2 className="font-display text-3xl">{data.name}</h2>
          <p className="text-sm text-base-content/60">
            Round {data.round} · {activeName}
          </p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {data.status === 'active' && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={mutation.isPending}
                  onClick={() =>
                    mutation.mutate(() =>
                      encountersApi.advance(id, encounterId, {
                        direction: 'previous',
                        expectedRound: data.round,
                        expectedActiveCombatantId: data.activeCombatantId,
                        expectedVersion: data.version,
                      }),
                    )
                  }
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={mutation.isPending}
                  onClick={() =>
                    mutation.mutate(() =>
                      encountersApi.advance(id, encounterId, {
                        direction: 'next',
                        expectedRound: data.round,
                        expectedActiveCombatantId: data.activeCombatantId,
                        expectedVersion: data.version,
                      }),
                    )
                  }
                >
                  Next turn
                </button>
              </>
            )}
            {data.status === 'active' && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={mutation.isPending}
                onClick={() => setConfirmation({ kind: 'end', campaignId: id, encounterId })}
              >
                End combat
              </button>
            )}
          </div>
        ) : (
          <span className="chip">Player view</span>
        )}
      </header>
      {data.status === 'ended' && (
        <section className="card border border-base-300 p-4">
          <h2 className="font-semibold">Combat ended</h2>
          <p className="text-sm text-base-content/70">
            Ended {data.endedAt ? new Date(data.endedAt).toLocaleString() : 'just now'} at round{' '}
            {data.round} with {data.combatants.length} combatants.
          </p>
        </section>
      )}
      <Initiative
        encounter={data}
        canManage={canManage}
        viewerId={workspace.viewerId ?? undefined}
        pending={mutation.isPending}
        refresh={refresh}
        onEdit={setEditingNpc}
        onRemove={(combatantId) =>
          mutation.mutate(() => encountersApi.deleteCombatant(id, encounterId, combatantId))
        }
        onMove={(combatantId, orderKey, onSuccess) =>
          mutation.mutate(
            () => encountersApi.updateCombatant(id, encounterId, combatantId, { orderKey }),
            { onSuccess },
          )
        }
      />
      {canManage && (
        <section className="card border border-base-300 p-4">
          <h2 className="font-semibold">Add combatant</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            <select
              aria-label="Campaign PC"
              className="select select-bordered select-sm min-w-0 max-w-full"
              value={pcCharacterId}
              onChange={(event) => setPcCharacterId(event.target.value)}
            >
              <option value="">Choose PC from campaign roster</option>
              {(roster ?? [])
                .filter(
                  (character) =>
                    !data.combatants.some((combatant) => combatant.characterId === character.id),
                )
                .map((character) => (
                  <option key={character.id} value={character.id}>
                    {character.name}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={mutation.isPending}
              onClick={addPc}
            >
              Add PC
            </button>
          </div>
          <h3 className="mt-4 text-sm font-semibold">Add NPC</h3>
          <NpcForm
            pending={mutation.isPending}
            onSave={(body, onSuccess) =>
              mutation.mutate(
                () => encountersApi.createCombatant(id, encounterId, body as CombatantCreate),
                { onSuccess },
              )
            }
          />
        </section>
      )}
      {canManage && editingNpc && (
        <NpcForm
          combatant={editingNpc}
          pending={mutation.isPending}
          onClose={() => setEditingNpc(null)}
          onSave={(body, onSuccess) =>
            mutation.mutate(
              () =>
                encountersApi.updateCombatant(
                  id,
                  encounterId,
                  editingNpc.id,
                  body as CombatantUpdate,
                ),
              { onSuccess },
            )
          }
        />
      )}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Effects</h2>
          {canManage && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setEditingEffect(null)}
            >
              Add effect
            </button>
          )}
        </div>
        {data.effects.length === 0 && (
          <p className="text-sm text-base-content/60">No active effects.</p>
        )}
        {data.effects.map((effect) => (
          <EffectRow
            key={effect.id}
            effect={effect}
            round={data.round}
            canManage={canManage}
            onEdit={() => setEditingEffect(effect)}
            onMaintain={() =>
              mutation.mutate(() =>
                encountersApi.updateEffect(id, encounterId, effect.id, {
                  lastMaintainedRound: data.round,
                }),
              )
            }
            onAcknowledge={() =>
              setConfirmation({ kind: 'acknowledge', effect, campaignId: id, encounterId })
            }
            onRemove={() =>
              setConfirmation({ kind: 'remove', effect, campaignId: id, encounterId })
            }
          />
        ))}
      </section>
      {canManage && editingEffect !== undefined && (
        <EffectDialog
          pending={mutation.isPending}
          encounter={data}
          effect={editingEffect}
          onClose={() => setEditingEffect(undefined)}
          onSave={(body) =>
            mutation.mutate(
              async () => {
                if (editingEffect)
                  return encountersApi.updateEffect(
                    id,
                    encounterId,
                    editingEffect.id,
                    body as EffectUpdate,
                  );
                return encountersApi.createEffect(id, encounterId, body as EffectCreate);
              },
              { onSuccess: () => setEditingEffect(undefined) },
            )
          }
        />
      )}
      <ConfirmDialog
        open={confirmation !== null}
        title={
          confirmation?.kind === 'end'
            ? 'End this combat?'
            : confirmation?.kind === 'acknowledge'
              ? `Acknowledge expiry for ${confirmation.effect.name}?`
              : `Remove ${confirmation?.effect.name ?? 'effect'}?`
        }
        tone="error"
        confirmLabel={
          confirmation?.kind === 'end'
            ? 'End combat'
            : confirmation?.kind === 'acknowledge'
              ? 'Acknowledge expiry'
              : 'Remove effect'
        }
        pending={mutation.isPending}
        pendingLabel="Saving…"
        onCancel={() => setConfirmation(null)}
        onConfirm={confirmDestructiveAction}
      >
        {confirmation?.kind === 'end'
          ? 'The turn tracker will stop advancing.'
          : 'Linked sheet effects will be cleared.'}
      </ConfirmDialog>
    </div>
  );
}

function EffectRow({
  effect,
  round,
  canManage,
  onEdit,
  onMaintain,
  onAcknowledge,
  onRemove,
}: {
  effect: Effect;
  round: number;
  canManage: boolean;
  onEdit(): void;
  onMaintain(): void;
  onAcknowledge(): void;
  onRemove(): void;
}) {
  const expired = isEffectExpired(effect.duration, effect.startedAtRound, round);
  const maintenance = needsMaintenance(
    effect.maintenanceCost,
    effect.lastMaintainedRound,
    effect.startedAtRound,
    round,
  );
  return (
    <article className={`card border p-3 ${expired ? 'border-warning' : 'border-base-300'}`}>
      <strong className="block min-w-0 [overflow-wrap:anywhere]">{effect.name}</strong>
      <p className="text-sm text-base-content/70">
        {effectRemainingLabel(effect.duration, effect.startedAtRound, round)} · started round{' '}
        {effect.startedAtRound}
        {effect.maintenanceCost != null && ` · maintain ${effect.maintenanceCost} FP/min`}
      </p>
      {expired && effect.expiryAcknowledgedAtRound === null && (
        <p className="text-warning text-sm">Expired: resolve or acknowledge this effect.</p>
      )}
      {maintenance && (
        <p className="text-warning text-sm">Maintenance due ({effect.maintenanceCost} FP).</p>
      )}
      {canManage && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn btn-xs" onClick={onEdit}>
            Edit
          </button>
          {maintenance && (
            <button type="button" className="btn btn-xs" onClick={onMaintain}>
              Maintain
            </button>
          )}
          {expired && (
            <button type="button" className="btn btn-xs" onClick={onAcknowledge}>
              Acknowledge expiry
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-xs" onClick={onRemove}>
            Remove
          </button>
        </div>
      )}
    </article>
  );
}

function EffectDialog({
  encounter,
  effect,
  pending,
  onClose,
  onSave,
}: {
  pending: boolean;
  encounter: EncounterOut;
  effect: Effect | null;
  onClose(): void;
  onSave(body: EffectCreate | EffectUpdate): void;
}) {
  const dialogRef = useDialogState(true);
  const [name, setName] = useState(effect?.name ?? '');
  const [targetCombatantId, setTarget] = useState(
    effect?.targetCombatantId ??
      (encounter.combatants.length === 1 ? encounter.combatants[0]?.id : undefined) ??
      '',
  );
  const effectNameId = useId();
  const [suggesting, setSuggesting] = useState(false);
  const [casterCombatantId, setCaster] = useState(effect?.casterCombatantId ?? '');
  const [unit, setUnit] = useState<EffectDuration['unit']>(effect?.duration.unit ?? 'rounds');
  const [amount, setAmount] = useState(
    String(effect?.duration.unit === 'indefinite' ? 1 : (effect?.duration.amount ?? 1)),
  );
  const [maintenance, setMaintenance] = useState(
    effect?.maintenanceCost == null ? '' : String(effect.maintenanceCost),
  );
  const [linkedCondition, setCondition] = useState(effect?.linkedCondition ?? '');
  const [linkedTempEffectId, setTempEffect] = useState(effect?.linkedTempEffectId ?? '');
  const [notes, setNotes] = useState(effect?.notes ?? '');
  const casterCharacterId = encounter.combatants.find(
    (row) => row.id === casterCombatantId,
  )?.characterId;
  const targetCharacterId = encounter.combatants.find(
    (row) => row.id === targetCombatantId,
  )?.characterId;
  const db = getLocalDb();
  const spells = useLiveQuery<LocalCharacterSpell[]>(async () => {
    if (!casterCharacterId) return [];
    return db.characterSpells.where('characterId').equals(casterCharacterId).toArray();
  }, [casterCharacterId]);
  const target = useLiveQuery<LocalCharacter | undefined>(async () => {
    if (!targetCharacterId) return undefined;
    return db.characters.get(targetCharacterId);
  }, [targetCharacterId]);
  const suggestions = useCallback(
    async (query: string) => {
      const term = query.trim().toLocaleLowerCase();
      const matches: (EffectTemplate | LocalCharacterSpell)[] = EFFECT_TEMPLATES.filter(
        (template) => template.name.toLocaleLowerCase().includes(term),
      );
      // Dexie can retain the previous live result until the new query resolves.
      if (casterCharacterId && spells) {
        for (const spell of spells) {
          if (
            spell.characterId === casterCharacterId &&
            spell.name.toLocaleLowerCase().includes(term)
          )
            matches.push(spell);
        }
      }
      return matches;
    },
    [casterCharacterId, spells],
  );
  const pick = (entry: EffectTemplate | LocalCharacterSpell) => {
    setSuggesting(false);
    setName(entry.name);
    const spell = 'characterId' in entry;
    const duration = spell ? parseSpellDurationText(entry.duration ?? '') : entry.duration;
    setUnit(duration?.unit ?? 'rounds');
    setAmount(String(!duration || duration.unit === 'indefinite' ? 1 : duration.amount));
    setMaintenance(spell && entry.maintenanceCost != null ? String(entry.maintenanceCost) : '');
    setCondition(spell ? '' : (entry.linkedCondition ?? ''));
  };
  const submit = () => {
    const n = Number(amount);
    if (
      !name.trim() ||
      !targetCombatantId ||
      (unit !== 'indefinite' && (!Number.isInteger(n) || n < 1))
    )
      return;
    const duration: EffectDuration = unit === 'indefinite' ? { unit } : { unit, amount: n };
    const upkeep = maintenance.trim() === '' ? null : Number(maintenance);
    if (upkeep !== null && (!Number.isInteger(upkeep) || upkeep < 0)) return;
    const body: EffectUpdate = {
      name: name.trim(),
      duration,
      casterCombatantId: casterCombatantId || null,
      maintenanceCost: upkeep,
      linkedCondition: linkedCondition || null,
      linkedTempEffectId: linkedTempEffectId || null,
      notes: notes.trim() || null,
    };
    const createBody: EffectCreate = {
      targetCombatantId,
      name: name.trim(),
      duration,
      ...(casterCombatantId && { casterCombatantId }),
      ...(upkeep !== null && { maintenanceCost: upkeep }),
      ...(linkedCondition && { linkedCondition }),
      ...(linkedTempEffectId && { linkedTempEffectId }),
      ...(notes.trim() && { notes: notes.trim() }),
    };
    onSave(effect ? body : createBody);
  };
  return (
    <dialog ref={dialogRef} className="modal" onClose={onClose}>
      <div className="modal-box max-h-[calc(var(--dialog-viewport-height,100dvh)-3rem)] max-w-xl overflow-y-auto">
        <h3 className="font-display text-2xl">{effect ? 'Edit effect' : 'Add effect'}</h3>
        <fieldset
          disabled={pending}
          className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2 [&>label]:min-w-0 [&_select]:w-full [&_select]:min-w-0 [&_input]:w-full [&_input]:min-w-0"
        >
          <label className="form-control">
            <span className="label-text">Target</span>
            <select
              className="select select-bordered"
              disabled={!!effect}
              value={targetCombatantId}
              onChange={(event) => {
                setTarget(event.target.value);
                setTempEffect('');
              }}
            >
              <option value="">Choose target</option>
              {encounter.combatants.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <label className="form-control">
            <span className="label-text">Caster (optional)</span>
            <select
              className="select select-bordered"
              value={casterCombatantId}
              onChange={(event) => setCaster(event.target.value)}
            >
              <option value="">None</option>
              {encounter.combatants.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <div className="form-control sm:col-span-2">
            <label htmlFor={effectNameId} className="label-text">
              Effect name
            </label>
            <LibraryAutocomplete
              key={casterCombatantId}
              aria-label="Effect name"
              value={name}
              inputProps={{
                id: effectNameId,
                role: 'combobox',
                maxLength: 120,
                onFocusCapture: () => setSuggesting(true),
                onBlur: () => setSuggesting(false),
                onClick: () => setSuggesting(true),
              }}
              onChange={(value) => {
                setSuggesting(true);
                setName(value);
              }}
              onPick={pick}
              fetchOptions={suggestions}
              minChars={suggesting ? 0 : Number.POSITIVE_INFINITY}
              debounceMs={0}
              getOptionKey={(entry) => entry.id}
              renderOption={(entry) => (
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{entry.name}</span>
                  <span className="text-xs text-muted">
                    {'characterId' in entry ? 'Caster spell' : 'Template'}
                  </span>
                </span>
              )}
            />
          </div>
          <label className="form-control">
            <span className="label-text">Duration</span>
            <select
              className="select select-bordered"
              value={unit}
              onChange={(event) => setUnit(event.target.value as EffectDuration['unit'])}
            >
              <option value="rounds">Rounds</option>
              <option value="minutes">Minutes</option>
              <option value="hours">Hours</option>
              <option value="indefinite">Until removed</option>
            </select>
          </label>
          {unit !== 'indefinite' && (
            <label className="form-control">
              <span className="label-text">Amount</span>
              <input
                className="input input-bordered"
                type="number"
                min={1}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
          )}
          <label className="form-control">
            <span className="label-text">Maintenance FP/min</span>
            <input
              className="input input-bordered"
              type="number"
              min={0}
              value={maintenance}
              onChange={(event) => setMaintenance(event.target.value)}
            />
          </label>
          <label className="form-control">
            <span className="label-text">Link condition on PC sheet</span>
            <select
              className="select select-bordered"
              value={linkedCondition}
              onChange={(event) => setCondition(event.target.value)}
            >
              <option value="">None</option>
              {COMMON_CONDITIONS.map((condition) => (
                <option key={condition} value={condition}>
                  {condition.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="form-control">
            <span className="label-text">Linked temporary effect</span>
            <select
              className="select select-bordered"
              value={linkedTempEffectId}
              onChange={(event) => setTempEffect(event.target.value)}
            >
              <option value="">None</option>
              {(target?.id === targetCharacterId ? (target?.tempEffects ?? []) : []).map(
                (entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ),
              )}
            </select>
          </label>
          <label className="form-control sm:col-span-2">
            <span className="label-text">Notes</span>
            <textarea
              className="textarea textarea-bordered w-full min-w-0"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        </fieldset>
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={pending} onClick={submit}>
            {effect ? 'Save effect' : 'Add effect'}
          </button>
        </div>
      </div>
      <form method="dialog" className="modal-backdrop">
        <button type="button" onClick={onClose}>
          close
        </button>
      </form>
    </dialog>
  );
}
