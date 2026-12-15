import { useLiveQuery } from 'dexie-react-hooks';
import { useId, useRef, useState } from 'react';
import { EFFECT_TEMPLATES } from '../../../../../shared/constants/effectTemplates.ts';
import {
  effectRemainingLabel,
  isEffectExpired,
  needsMaintenance,
} from '../../../../../shared/domain/encounterEffects.ts';
import { advanceTurn, previousTurn } from '../../../../../shared/domain/encounterTurns.ts';
import type { EffectDuration } from '../../../../../shared/schemas/encounter.ts';
import { FoldSection } from '../../../../components/ui/FoldSection.tsx';
import { type LocalSoloEncounter, getLocalDb } from '../../../../db/dexie.ts';
import { useFlashState } from '../../../../hooks/useFlashState.ts';
import { useToasts } from '../../../../lib/toast.tsx';
import { flashBus } from '../../../../sync/flashBus.ts';
import { campaignTransferStores } from '../../../../sync/localCampaignTransfer.ts';
import { newClientId } from '../../../../sync/outbox.ts';
import { mutateActiveEffects } from '../activeEffectMutations.ts';

type FieldCheck = { value: number | undefined } | { error: string };

/** Raw numeric draft check. Blank is "not provided" only when `blankOk`; it is never read as 0. */
function checkWhole(raw: string, min: number, blankOk: boolean, blankMessage: string): FieldCheck {
  const text = raw.trim();
  if (text === '') return blankOk ? { value: undefined } : { error: blankMessage };
  const n = Number(text);
  if (!Number.isInteger(n)) return { error: 'Enter a whole number.' };
  if (n < min) return { error: `Must be at least ${min}.` };
  return { value: n };
}

export function SoloTrackerCard({
  characterId,
  canWrite,
}: { characterId: string; canWrite: boolean }) {
  const db = getLocalDb();
  const tracker = useLiveQuery(() => db.soloEncounters.get(characterId), [characterId]);
  const [combatantName, setCombatantName] = useState('');
  const [effectName, setEffectName] = useState('');
  const [effectUnit, setEffectUnit] = useState<EffectDuration['unit']>('rounds');
  const [effectAmount, setEffectAmount] = useState('1');
  const [maintenance, setMaintenance] = useState('');
  const combatantEditVersion = useRef(0);
  const effectEditVersion = useRef(0);
  const combatantAddInFlight = useRef(false);
  const effectAddInFlight = useRef(false);
  const [addingCombatant, setAddingCombatant] = useState(false);
  const [combatantAttempted, setCombatantAttempted] = useState(false);
  const [effectAttempted, setEffectAttempted] = useState(false);
  const combatantInput = useRef<HTMLInputElement>(null);
  const effectNameInput = useRef<HTMLInputElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const maintenanceInput = useRef<HTMLInputElement>(null);
  const errorBase = useId();
  const [addingEffect, setAddingEffect] = useState(false);
  const combatantFlash = useFlashState(undefined);
  const effectFlash = useFlashState(undefined);
  const { push } = useToasts();

  function reportFailure(label: string, error: unknown, flash?: () => void) {
    const reason = error instanceof Error ? error.message : String(error);
    push(`Couldn't save ${label} — ${reason}`, { kind: 'error' });
    flash?.();
  }

  async function update(change: (row: LocalSoloEncounter) => LocalSoloEncounter) {
    // Read inside the transaction so rapid local controls do not overwrite each other.
    await db.transaction('rw', db.soloEncounters, async () => {
      const row = await db.soloEncounters.get(characterId);
      if (!row) throw new Error('The local tracker is no longer available');
      await db.soloEncounters.put(change(row));
    });
  }

  function updateEffect(label: string, change: (row: LocalSoloEncounter) => LocalSoloEncounter) {
    void update(change).catch((error: unknown) => reportFailure(label, error));
  }

  function start() {
    void db.soloEncounters
      .put({
        characterId,
        round: 1,
        activeCombatantId: null,
        combatants: [],
        effects: [],
        updatedAt: new Date().toISOString(),
      })
      .catch((error: unknown) => reportFailure('turn tracker', error));
  }

  const stamp = (row: LocalSoloEncounter) => ({ ...row, updatedAt: new Date().toISOString() });
  function turn(direction: 'next' | 'previous') {
    void db
      .transaction(
        'rw',
        [db.campaigns, db.soloEncounters, db.characters, db.outbox, ...campaignTransferStores()],
        async () => {
          const row = await db.soloEncounters.get(characterId);
          if (!row) return;
          const next = stamp({
            ...row,
            ...(direction === 'next' ? advanceTurn : previousTurn)(row, row.combatants),
          });
          await db.soloEncounters.put(next);
          const character = await db.characters.get(characterId);
          const effectsEnabled = character?.campaignId
            ? (await db.campaigns.get(character.campaignId))?.experimentalActiveEffects === true
            : false;
          if (effectsEnabled && next.round > row.round)
            await mutateActiveEffects(characterId, 'Advance active effects one round', (entries) =>
              entries.map((e) =>
                e.state === 'active' && e.remainingRounds !== null
                  ? {
                      ...e,
                      remainingRounds: Math.max(0, e.remainingRounds - 1),
                      state: e.remainingRounds <= 1 ? 'expired' : 'active',
                    }
                  : e,
              ),
            );
        },
      )
      .catch((error) => {
        push(`Couldn't advance turn — ${error.message}`, { kind: 'error' });
        flashBus.emit({
          key: `character:${characterId}:activeEffects`,
          visualOnly: true,
          reason: error.message,
        });
      });
  }
  function addCombatant() {
    if (combatantAddInFlight.current) return;
    if (!combatantName.trim()) {
      setCombatantAttempted(true);
      combatantInput.current?.focus();
      return;
    }
    setCombatantAttempted(false);
    combatantAddInFlight.current = true;
    setAddingCombatant(true);
    const submittedName = combatantName.trim();
    const submittedVersion = combatantEditVersion.current;
    void update((row) =>
      stamp({
        ...row,
        combatants: [
          ...row.combatants,
          {
            id: newClientId(),
            name: submittedName,
            orderKey: (row.combatants.length + 1) * 10,
            active: true,
          },
        ],
      }),
    )
      .then(() => {
        if (combatantEditVersion.current === submittedVersion) {
          setCombatantName((current) => (current.trim() === submittedName ? '' : current));
        }
      })
      .catch((error: unknown) =>
        reportFailure('solo combatant name', error, combatantFlash.trigger),
      )
      .finally(() => {
        combatantAddInFlight.current = false;
        setAddingCombatant(false);
      });
  }
  function applyTemplate(templateId: string) {
    const template = EFFECT_TEMPLATES.find((entry) => entry.id === templateId);
    if (!template) return;
    effectEditVersion.current++;
    setEffectName(template.name);
    setEffectUnit(template.duration.unit);
    setEffectAmount(String(template.duration.unit === 'indefinite' ? 1 : template.duration.amount));
  }
  function addEffect() {
    if (effectAddInFlight.current) return;
    const nameMissing = !effectName.trim();
    const amountCheck =
      effectUnit === 'indefinite'
        ? { value: undefined }
        : checkWhole(effectAmount, 1, false, 'Enter a duration of 1 or more.');
    const maintenanceCheck = checkWhole(maintenance, 0, true, '');
    if (nameMissing || 'error' in amountCheck || 'error' in maintenanceCheck) {
      setEffectAttempted(true);
      (nameMissing
        ? effectNameInput.current
        : 'error' in amountCheck
          ? amountInput.current
          : maintenanceInput.current
      )?.focus();
      return;
    }
    setEffectAttempted(false);
    const amount = amountCheck.value as number;
    const maintenanceCost = maintenanceCheck.value;
    const duration: EffectDuration =
      effectUnit === 'indefinite' ? { unit: effectUnit } : { unit: effectUnit, amount };
    effectAddInFlight.current = true;
    setAddingEffect(true);
    const submittedName = effectName.trim();
    const submittedUnit = effectUnit;
    const submittedAmount = effectAmount;
    const submittedMaintenance = maintenance;
    const submittedVersion = effectEditVersion.current;
    void update((row) =>
      stamp({
        ...row,
        effects: [
          ...row.effects,
          {
            id: newClientId(),
            name: submittedName,
            duration,
            startedAtRound: row.round,
            ...(maintenanceCost === undefined ? {} : { maintenanceCost }),
          },
        ],
      }),
    )
      .then(() => {
        if (effectEditVersion.current !== submittedVersion) return;
        setEffectName((current) => (current.trim() === submittedName ? '' : current));
        setEffectUnit((current) => (current === submittedUnit ? 'rounds' : current));
        setEffectAmount((current) => (current === submittedAmount ? '1' : current));
        setMaintenance((current) => (current === submittedMaintenance ? '' : current));
      })
      .catch((error: unknown) => reportFailure('solo effect', error, effectFlash.trigger))
      .finally(() => {
        effectAddInFlight.current = false;
        setAddingEffect(false);
      });
  }

  const combatantError =
    combatantAttempted && !combatantName.trim() ? 'Enter a combatant name.' : null;
  const effectNameError = effectAttempted && !effectName.trim() ? 'Enter an effect name.' : null;
  const amountCheckView =
    effectUnit === 'indefinite'
      ? null
      : checkWhole(effectAmount, 1, false, 'Enter a duration of 1 or more.');
  const amountError =
    amountCheckView && 'error' in amountCheckView && (effectAttempted || effectAmount.trim() !== '')
      ? amountCheckView.error
      : null;
  const maintenanceCheckView = checkWhole(maintenance, 0, true, '');
  const maintenanceError = 'error' in maintenanceCheckView ? maintenanceCheckView.error : null;

  function removeEffect(effect: LocalSoloEncounter['effects'][number]) {
    let index = -1;
    void update((row) => {
      index = row.effects.findIndex((entry) => entry.id === effect.id);
      if (index < 0) return row;
      return stamp({ ...row, effects: row.effects.filter((entry) => entry.id !== effect.id) });
    })
      .then(() => {
        if (index < 0) return;
        const at = index;
        push(`Removed ${effect.name}.`, {
          kind: 'info',
          action: {
            label: 'Undo',
            onClick: () =>
              updateEffect(`restoring ${effect.name}`, (row) => {
                if (row.effects.some((entry) => entry.id === effect.id)) return row;
                const effects = [...row.effects];
                effects.splice(Math.min(at, effects.length), 0, effect);
                return stamp({ ...row, effects });
              }),
          },
        });
      })
      .catch((error: unknown) => reportFailure('effect removal', error));
  }

  return (
    <FoldSection preferenceKey={`${characterId}:SoloTrackerCard`} title="Turn tracker" icon="dice">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="label-eyebrow">Solo tracker</p>
        </div>
        {tracker && <span className="badge">Round {tracker.round}</span>}
      </div>
      {!tracker ? (
        canWrite && (
          <button type="button" className="btn btn-sm" onClick={start}>
            Start tracker
          </button>
        )
      ) : (
        <>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => turn('previous')}
              disabled={!canWrite}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => turn('next')}
              disabled={!canWrite}
            >
              Next turn
            </button>
          </div>
          <div className="flex gap-2">
            <input
              aria-label="Solo combatant name"
              ref={combatantInput}
              className="input input-bordered input-sm min-w-0 field-rollback-flash"
              {...combatantFlash.flashProps}
              value={combatantName}
              onChange={(event) => {
                combatantEditVersion.current++;
                setCombatantName(event.target.value);
              }}
              placeholder="Combatant name"
              disabled={!canWrite}
              aria-invalid={combatantError !== null}
              aria-describedby={combatantError ? `${errorBase}-combatant` : undefined}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addCombatant();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={addCombatant}
              disabled={!canWrite || addingCombatant}
            >
              {addingCombatant ? 'Adding…' : 'Add'}
            </button>
          </div>
          {combatantError && (
            <p id={`${errorBase}-combatant`} role="alert" className="text-error text-xs">
              {combatantError}
            </p>
          )}
          <ul className="space-y-1 text-sm">
            {tracker.combatants.map((combatant) => (
              <li
                key={combatant.id}
                className={`min-w-0 [overflow-wrap:anywhere] ${
                  combatant.id === tracker.activeCombatantId ? 'font-semibold text-primary' : ''
                }`}
              >
                {combatant.name}
                {combatant.id === tracker.activeCombatantId ? ' · acting' : ''}
              </li>
            ))}
          </ul>
          <section className="space-y-2 border-t border-base-300 pt-3">
            <h3 className="font-semibold">Effects</h3>
            {tracker.effects.length === 0 && (
              <p className="text-sm text-base-content/60">No active effects.</p>
            )}
            {tracker.effects.map((effect) => {
              const expired = isEffectExpired(
                effect.duration,
                effect.startedAtRound,
                tracker.round,
              );
              const maintenanceDue = needsMaintenance(
                effect.maintenanceCost,
                effect.lastMaintainedRound,
                effect.startedAtRound,
                tracker.round,
              );
              return (
                <article
                  key={effect.id}
                  className={`rounded border p-2 ${expired ? 'border-warning' : 'border-base-300'}`}
                >
                  <strong>{effect.name}</strong>
                  <p className="text-sm text-base-content/70">
                    {effectRemainingLabel(effect.duration, effect.startedAtRound, tracker.round)} ·
                    started round {effect.startedAtRound}
                    {effect.maintenanceCost != null &&
                      ` · maintain ${effect.maintenanceCost} FP/min`}
                  </p>
                  {expired && effect.expiryAcknowledgedAtRound === undefined && (
                    <p className="text-warning text-sm">
                      Expired: resolve or acknowledge this effect.
                    </p>
                  )}
                  {maintenanceDue && (
                    <p className="text-warning text-sm">
                      Maintenance due ({effect.maintenanceCost} FP).
                    </p>
                  )}
                  {canWrite && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {maintenanceDue && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() =>
                            updateEffect('effect maintenance', (row) =>
                              stamp({
                                ...row,
                                effects: row.effects.map((entry) =>
                                  entry.id === effect.id
                                    ? { ...entry, lastMaintainedRound: row.round }
                                    : entry,
                                ),
                              }),
                            )
                          }
                        >
                          Maintain
                        </button>
                      )}
                      {expired && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() =>
                            updateEffect('effect expiry', (row) =>
                              stamp({
                                ...row,
                                effects: row.effects.map((entry) =>
                                  entry.id === effect.id
                                    ? { ...entry, expiryAcknowledgedAtRound: row.round }
                                    : entry,
                                ),
                              }),
                            )
                          }
                        >
                          Acknowledge expiry
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        aria-label={`Remove ${effect.name}`}
                        onClick={() => removeEffect(effect)}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
            {canWrite && (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="form-control">
                  <span className="label-text">Template</span>
                  <select
                    aria-label="Effect template"
                    className="select select-bordered select-sm"
                    defaultValue=""
                    onChange={(event) => applyTemplate(event.target.value)}
                  >
                    <option value="">Manual</option>
                    {EFFECT_TEMPLATES.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="form-control">
                  <span className="label-text">Effect name</span>
                  <input
                    aria-label="Effect name"
                    ref={effectNameInput}
                    aria-invalid={effectNameError !== null}
                    aria-describedby={effectNameError ? `${errorBase}-name` : undefined}
                    className="input input-bordered input-sm field-rollback-flash"
                    {...effectFlash.flashProps}
                    value={effectName}
                    onChange={(event) => {
                      effectEditVersion.current++;
                      setEffectName(event.target.value);
                    }}
                  />
                  {effectNameError && (
                    <span id={`${errorBase}-name`} role="alert" className="text-error text-xs">
                      {effectNameError}
                    </span>
                  )}
                </label>
                <label className="form-control">
                  <span className="label-text">Duration</span>
                  <select
                    aria-label="Effect duration"
                    className="select select-bordered select-sm"
                    value={effectUnit}
                    onChange={(event) => {
                      effectEditVersion.current++;
                      setEffectUnit(event.target.value as EffectDuration['unit']);
                    }}
                  >
                    <option value="rounds">Rounds</option>
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="indefinite">Until removed</option>
                  </select>
                </label>
                {effectUnit !== 'indefinite' && (
                  <label className="form-control">
                    <span className="label-text">Duration amount</span>
                    <input
                      aria-label="Duration amount"
                      ref={amountInput}
                      aria-invalid={amountError !== null}
                      aria-describedby={amountError ? `${errorBase}-amount` : undefined}
                      className="input input-bordered input-sm"
                      type="number"
                      min={1}
                      value={effectAmount}
                      onChange={(event) => {
                        effectEditVersion.current++;
                        setEffectAmount(event.target.value);
                      }}
                    />
                    {amountError && (
                      <span id={`${errorBase}-amount`} role="alert" className="text-error text-xs">
                        {amountError}
                      </span>
                    )}
                  </label>
                )}
                <label className="form-control">
                  <span className="label-text">Maintenance FP/min</span>
                  <input
                    aria-label="Maintenance FP/min"
                    ref={maintenanceInput}
                    aria-invalid={maintenanceError !== null}
                    aria-describedby={maintenanceError ? `${errorBase}-maintenance` : undefined}
                    className="input input-bordered input-sm"
                    type="number"
                    min={0}
                    value={maintenance}
                    onChange={(event) => {
                      effectEditVersion.current++;
                      setMaintenance(event.target.value);
                    }}
                  />
                  {maintenanceError && (
                    <span
                      id={`${errorBase}-maintenance`}
                      role="alert"
                      className="text-error text-xs"
                    >
                      {maintenanceError}
                    </span>
                  )}
                </label>
                <div className="flex items-end">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={addEffect}
                    disabled={addingEffect}
                  >
                    {addingEffect ? 'Adding effect…' : 'Add effect'}
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </FoldSection>
  );
}
