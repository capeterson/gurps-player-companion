import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MANA_LEVEL_LABELS } from '../../../../shared/constants/magic.ts';
import { applyFatigueLoss } from '../../../../shared/domain/fatigue.ts';
import { inventoryAvailability } from '../../../../shared/domain/inventoryAvailability.ts';
import {
  characterMagicTraits,
  hasMagery,
  magicItemSkill,
  spellFpRecovery,
} from '../../../../shared/domain/spellCalc.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import type {
  InventoryItemOut,
  MagicItemData,
  PowerstoneData,
} from '../../../../shared/schemas/inventory.ts';
import type { SpellOut } from '../../../../shared/schemas/spell.ts';
import { Table, TableBody } from '../../../components/ui/Table.tsx';
import { useDialogState } from '../../../hooks/useDialogState.ts';
import { useToasts } from '../../../lib/toast.tsx';
import { makeFlashKey } from '../../../sync/flashBus.ts';
import { enqueueFieldPatch, newBatchId } from '../../../sync/outbox.ts';
import { useCombatPatch } from './useCombatPatch.ts';

/** A magic item whose user casts its spell, paying a normal casting's energy (M19). */
export interface ItemSpellSource {
  item: InventoryItemOut;
  data: MagicItemData;
}

type CastSpellDialogProps = {
  character: CharacterDetail;
  onClose(): void;
} & (
  | {
      spell: SpellOut;
      /** 'cast' pays the casting cost; 'maintain' pays the per-interval
       * maintenance cost to keep an already-running spell up. */
      mode?: 'cast' | 'maintain';
      itemSource?: never;
    }
  | { itemSource: ItemSpellSource; spell?: never; mode?: never }
);

interface Allocation {
  fromFp: number;
  fromHp: number;
  /** Map of inventory item id → energy drawn from that powerstone. */
  fromStones: Map<string, number>;
}

const MAX_ENERGY = 999;

type WholeNumber = { value: number } | { error: string };

/** Parse a raw draft as a whole number in [min, max]; never coerces blank or junk to 0. */
function parseWhole(raw: string, min: number, max: number, blank: string): WholeNumber {
  const text = raw.trim();
  if (text === '') return { error: blank };
  const n = Number(text);
  if (!Number.isInteger(n)) return { error: 'Enter a whole number.' };
  if (n < min) return { error: `Must be at least ${min}.` };
  if (n > max) return { error: `Must be at most ${max}.` };
  return { value: n };
}

function emptyAllocation(): Allocation {
  return { fromFp: 0, fromHp: 0, fromStones: new Map() };
}

function totalAllocation(a: Allocation): number {
  let stoneTotal = 0;
  for (const v of a.fromStones.values()) stoneTotal += v;
  return a.fromFp + a.fromHp + stoneTotal;
}

/**
 * Auto-pick a sensible default allocation: FP first, then a powerstone,
 * HP only as last resort.  A single casting may draw from at most ONE
 * powerstone (M69), so the suggestion picks the fullest stone
 * rather than splitting across several.  The player can redistribute by
 * editing the per-source numbers.
 */
function suggestAllocation(
  cost: number,
  fpAvailable: number,
  hpAvailable: number,
  stones: readonly InventoryItemOut[],
): Allocation {
  const out = emptyAllocation();
  let remaining = cost;
  if (remaining <= 0) return out;

  const drawFromFp = Math.min(remaining, Math.max(0, fpAvailable));
  out.fromFp = drawFromFp;
  remaining -= drawFromFp;

  if (remaining > 0) {
    let best: InventoryItemOut | null = null;
    let bestEnergy = 0;
    for (const stone of stones) {
      const have = stone.powerstoneData?.currentEnergy ?? 0;
      if (have > bestEnergy) {
        best = stone;
        bestEnergy = have;
      }
    }
    if (best) {
      const draw = Math.min(remaining, bestEnergy);
      out.fromStones.set(best.id, draw);
      remaining -= draw;
    }
  }

  if (remaining > 0) {
    const drawFromHp = Math.min(remaining, Math.max(0, hpAvailable));
    out.fromHp = drawFromHp;
    remaining -= drawFromHp;
  }
  return out;
}

export function CastSpellDialog({
  character,
  spell,
  mode = 'cast',
  itemSource,
  onClose,
}: CastSpellDialogProps) {
  const ref = useDialogState(true);
  const toasts = useToasts();
  const patchCombat = useCombatPatch(character);

  // Defined whenever no item is the source (enforced by the props union).
  const spellOut = spell as SpellOut;
  const maintaining = !itemSource && mode === 'maintain';
  const spellName = itemSource ? itemSource.data.spellName : spellOut.name;
  const seedCost = itemSource
    ? (itemSource.data.energyCost ?? 0)
    : maintaining
      ? (spellOut.effectiveMaintenanceCost ?? 0)
      : spellOut.effectiveCost;
  // Energy actually spent this casting.  Seeded from the discounted
  // cost but editable: a critical success costs 0, an ordinary failure
  // costs 1, a critical failure costs the full base cost (B236), and
  // Area / Missile spells scale their cost per casting.
  // An item without a recorded cost must not look free: the player enters
  // the spell's normal casting cost before paying (M19).
  const costUnrecorded = itemSource != null && itemSource.data.energyCost == null;
  const seedRaw = costUnrecorded ? '' : String(seedCost);
  const [energyRaw, setEnergyRaw] = useState(seedRaw);
  const energyParsed = parseWhole(
    energyRaw,
    0,
    MAX_ENERGY,
    costUnrecorded ? "Enter the spell's normal casting cost." : 'Enter 0 or more energy.',
  );
  const costEntered = 'value' in energyParsed;
  const energyError = 'error' in energyParsed ? energyParsed.error : null;
  const cost = 'value' in energyParsed ? energyParsed.value : 0;
  const idBase = useId();
  const castInFlight = useRef(false);
  // Raw per-source drafts, keyed 'fp' | 'hp' | stone id; absent means "show the allocation".
  const [spendDrafts, setSpendDrafts] = useState<Record<string, string>>({});
  // A powerstone only powers a spell if the caster is touching it
  // (M69). Carried stones are candidates; the player confirms physical touch.
  const casterHasMagery = hasMagery(characterMagicTraits(character));
  const inventory = character.inventory;
  const manaLevel = character.manaLevel;
  const stones = useMemo(() => {
    const availability = inventoryAvailability(inventory);
    return inventory.filter(
      (i): i is InventoryItemOut & { powerstoneData: PowerstoneData } =>
        i.powerstoneData != null &&
        availability.get(i.id)?.carried === true &&
        manaLevel !== 'none' &&
        casterHasMagery,
    );
  }, [inventory, manaLevel, casterHasMagery]);
  const fpAvailable = character.combat?.currentFp ?? character.derived.fp;
  const hpAvailable = character.combat?.currentHp ?? character.derived.hp;

  const [alloc, setAlloc] = useState<Allocation>(() =>
    suggestAllocation(cost, fpAvailable, hpAvailable, stones),
  );
  const [casting, setCasting] = useState(false);

  // Re-seed the editable amount if the discounted cost itself shifts
  // (e.g. user edits base cost while the dialog is open in another tab).
  useEffect(() => {
    setEnergyRaw(seedRaw);
  }, [seedRaw]);

  // Re-suggest the allocation whenever the amount to spend or the pool
  // sizes shift.
  useEffect(() => {
    setAlloc(suggestAllocation(cost, fpAvailable, hpAvailable, stones));
    setSpendDrafts({});
  }, [cost, fpAvailable, hpAvailable, stones]);

  const allocated = totalAllocation(alloc);
  // Next-turn FP recovery applies to the caster's own spells, not to powering an item.
  const recovery =
    !itemSource && mode === 'cast'
      ? spellFpRecovery(
          character.manaLevel,
          hasMagery(characterMagicTraits(character)),
          alloc.fromFp,
        )
      : 0;
  const remaining = cost - allocated;
  const overspent = allocated > cost;
  // One casting can draw from at most one powerstone (M69).
  const stonesUsed = [...alloc.fromStones.values()].filter((v) => v > 0).length;

  function spendError(key: string, max: number): string | null {
    const raw = spendDrafts[key];
    if (raw === undefined) return null;
    const parsed = parseWhole(raw, 0, max, 'Enter 0 for none.');
    return 'error' in parsed ? parsed.error : null;
  }
  function draftSpend(key: string, raw: string, max: number, apply: (n: number) => void) {
    setSpendDrafts((d) => ({ ...d, [key]: raw }));
    const parsed = parseWhole(raw, 0, max, 'Enter 0 for none.');
    if ('value' in parsed) apply(parsed.value);
  }
  function setFp(raw: string) {
    draftSpend('fp', raw, fpAvailable, (n) => setAlloc((a) => ({ ...a, fromFp: n })));
  }
  function setHp(raw: string) {
    draftSpend('hp', raw, hpAvailable, (n) => setAlloc((a) => ({ ...a, fromHp: n })));
  }
  function setStone(id: string, raw: string, max: number) {
    draftSpend(id, raw, max, (n) =>
      setAlloc((a) => {
        const copy = new Map(a.fromStones);
        if (n === 0) copy.delete(id);
        else copy.set(id, n);
        return { ...a, fromStones: copy };
      }),
    );
  }
  const fpError = spendError('fp', fpAvailable);
  const hpError = spendError('hp', hpAvailable);
  const stoneErrors = new Map(
    stones.map((s) => [s.id, spendError(s.id, s.powerstoneData.currentEnergy)]),
  );
  const hasSpendError =
    fpError !== null || hpError !== null || [...stoneErrors.values()].some((e) => e !== null);

  async function performCast() {
    if (castInFlight.current || hasSpendError) return;
    if (stonesUsed > 1) {
      toasts.push('Use only one powerstone per casting (M69).', { kind: 'error' });
      return;
    }
    if (!costEntered) return;
    if (allocated !== cost) {
      toasts.push(`Allocate exactly ${cost} energy (currently ${allocated}).`, { kind: 'error' });
      return;
    }
    castInFlight.current = true;
    setCasting(true);
    try {
      const batchId = newBatchId();
      // Share the B426 calculation and atomically queue the pool fields.
      if (alloc.fromFp > 0 || alloc.fromHp > 0) {
        const fatigue = applyFatigueLoss(fpAvailable, alloc.fromFp, character.derived.fp);
        const pools: Record<string, number> = {};
        if (alloc.fromFp > 0) pools.currentFp = fatigue.fp;
        if (alloc.fromHp > 0 || fatigue.hpCost > 0)
          pools.currentHp = hpAvailable - alloc.fromHp - fatigue.hpCost;
        await patchCombat(pools, undefined, batchId);
      }
      // Each stone we drew from gets its own patch.  Whole-jsonb so the
      // field validator accepts the full PowerstoneData shape.
      for (const stone of stones) {
        const draw = alloc.fromStones.get(stone.id) ?? 0;
        if (draw <= 0) continue;
        const data = stone.powerstoneData;
        const next: PowerstoneData = {
          maxEnergy: data.maxEnergy,
          currentEnergy: Math.max(0, data.currentEnergy - draw),
          ...(data.notes != null ? { notes: data.notes } : {}),
        };
        await enqueueFieldPatch({
          entityClass: 'character_inventory',
          entityId: stone.id,
          fieldPath: 'powerstoneData',
          attemptedValue: next,
          humanName: `${stone.name} charge`,
          flashKey: makeFlashKey('character_inventory', stone.id, 'powerstoneData'),
          characterId: character.id,
          batchId,
        });
      }
      const verb = maintaining ? 'Maintained' : 'Cast';
      const subject = itemSource ? `${spellName} from ${itemSource.item.name}` : spellName;
      toasts.push(
        (cost === 0 ? `${verb} ${subject} (free).` : `${verb} ${subject} for ${cost} energy.`) +
          (recovery > 0
            ? ` If spent on your turn, at the start of your next turn restore ${recovery} FP manually (up to your maximum).`
            : ''),
        { kind: 'success' },
      );
      onClose();
    } catch (err) {
      toasts.push(`Couldn't cast — ${(err as Error).message}`, { kind: 'error' });
    } finally {
      castInFlight.current = false;
      setCasting(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={
        itemSource
          ? `Cast ${spellName} from ${itemSource.item.name}`
          : `${maintaining ? 'Maintain' : 'Cast'} ${spellName}`
      }
      onClose={onClose}
      onCancel={onClose}
    >
      <div className="modal-box w-[calc(var(--dialog-viewport-width,100dvw)-2rem)] max-h-[calc(var(--dialog-viewport-height,100dvh)-3rem)] overflow-y-auto bg-base-100 border border-base-300/60 rounded-2xl max-w-xl">
        <h3 className="break-words font-display text-2xl">
          {maintaining ? `Maintain ${spellName}` : spellName}
        </h3>
        {itemSource ? (
          <>
            <p className="text-sm text-base-content/70 mt-1 [overflow-wrap:anywhere]">
              From {itemSource.item.name} · skill{' '}
              <span className="num text-base-content">
                {magicItemSkill(itemSource.data.spellSkillLevel, character.manaLevel)}
              </span>
              {character.manaLevel !== 'normal' && (
                <> · {MANA_LEVEL_LABELS[character.manaLevel].toLowerCase()}</>
              )}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <p className="label-eyebrow">Energy cost</p>
                <p className="num text-xl text-primary">{costUnrecorded ? '—' : seedCost}</p>
              </div>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-base-content/70 mt-1 [overflow-wrap:anywhere]">
              {spellOut.college ?? 'No college'} · IQ/{spellOut.difficulty} · effective skill{' '}
              <span className="num text-base-content">{spellOut.level ?? '—'}</span>
              {character.manaLevel !== 'normal' && (
                <> · {MANA_LEVEL_LABELS[character.manaLevel].toLowerCase()}</>
              )}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3 text-sm [overflow-wrap:anywhere] sm:grid-cols-4">
              <div>
                <p className="label-eyebrow">{maintaining ? 'Base upkeep' : 'Base cost'}</p>
                <p className="num text-xl">
                  {maintaining ? (spellOut.maintenanceCost ?? 0) : spellOut.baseEnergyCost}
                </p>
              </div>
              <div>
                <p className="label-eyebrow">After discount</p>
                <p className="num text-xl text-primary">{seedCost}</p>
              </div>
              <div>
                <p className="label-eyebrow">{maintaining ? 'Cast cost' : 'Maintain'}</p>
                <p className="num text-xl">
                  {maintaining
                    ? spellOut.effectiveCost
                    : spellOut.effectiveMaintenanceCost != null
                      ? spellOut.effectiveMaintenanceCost
                      : '—'}
                </p>
              </div>
              <div>
                <p className="label-eyebrow">{maintaining ? 'Duration' : 'Casting time'}</p>
                <p className="text-base-content/80">
                  {(maintaining ? spellOut.duration : spellOut.castingTime) ?? '—'}
                </p>
              </div>
            </div>
          </>
        )}

        <div className="divider my-3" />

        <div className="mb-2 flex flex-col items-stretch gap-2 sm:flex-row sm:items-end sm:gap-3">
          <div className="form-control w-full min-w-0 sm:w-28 sm:shrink-0">
            <label className="form-control w-full min-w-0">
              <span className="label-text text-xs">Energy to spend</span>
              <input
                type="number"
                className="input input-bordered input-sm num w-full min-w-0 text-right"
                min={0}
                max={MAX_ENERGY}
                value={energyRaw}
                aria-invalid={energyError !== null}
                aria-describedby={energyError ? `${idBase}-energy-error` : undefined}
                onChange={(e) => setEnergyRaw(e.target.value)}
              />
            </label>
            {energyError && (
              <span id={`${idBase}-energy-error`} role="alert" className="text-xs text-error">
                {energyError}
              </span>
            )}
          </div>
          {costUnrecorded && (
            <p className="text-xs text-base-content/60">
              This item has no recorded cost. Enter the spell&apos;s normal casting cost.
            </p>
          )}
          {!itemSource && (
            <p className="text-xs text-base-content/60">
              {maintaining
                ? 'Paid once per duration interval; a maintenance of 0 keeps the spell up for free.'
                : character.manaLevel === 'very_high'
                  ? 'Critical success costs 0. Every failure is critical and costs the full base cost; a rolled critical failure causes a spectacular disaster.'
                  : 'Critical success costs 0, a failure costs 1, a critical failure costs the full ' +
                    'base cost; Area and Missile spells scale with size.'}
            </p>
          )}
        </div>
        {!maintaining && !itemSource && (
          <p className="text-xs text-base-content/50 mb-2">
            Resisted spells: effective skill is capped at 16 against the subject&apos;s resistance
            unless the resistance is higher (Rule of 16, B349).
          </p>
        )}
        <p className="label-eyebrow mb-2">Draw {cost} energy from</p>
        {character.manaLevel === 'very_high' && !itemSource && (
          <p className="text-xs text-base-content/70 mb-2">
            Pay all energy now.{' '}
            {mode === 'maintain'
              ? 'FP spent maintaining a spell does not recover next turn.'
              : recovery > 0
                ? `If spent on your turn, at the start of your next turn restore ${recovery} personal FP manually (up to your maximum). No automatic refund occurs.`
                : hasMagery(characterMagicTraits(character))
                  ? 'Only personal FP spent on your own turn can recover at the start of your next turn.'
                  : 'Without Magery, personal FP does not recover next turn.'}{' '}
            HP and powerstone energy are not refunded.
          </p>
        )}
        <Table
          preferenceKey={`${character.id}:spell-energy`}
          filterable={false}
          aria-label="Energy allocation"
          className="table table-sm w-full table-fixed"
        >
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col" className="hidden w-20 text-right sm:table-cell">
                Available
              </th>
              <th scope="col" className="w-24 text-right">
                Spend
              </th>
            </tr>
          </thead>
          <TableBody>
            <SourceRow
              label="Fatigue Points (FP)"
              available={fpAvailable}
              value={spendDrafts.fp ?? String(alloc.fromFp)}
              error={fpError}
              onChange={setFp}
            />

            {stones.map((stone) => (
              <SourceRow
                key={stone.id}
                label={`${stone.name} (powerstone)`}
                available={stone.powerstoneData.currentEnergy}
                value={spendDrafts[stone.id] ?? String(alloc.fromStones.get(stone.id) ?? 0)}
                error={stoneErrors.get(stone.id) ?? null}
                onChange={(v) => setStone(stone.id, v, stone.powerstoneData.currentEnergy)}
              />
            ))}
            <SourceRow
              label="Hit Points (HP) — risky"
              available={hpAvailable}
              value={spendDrafts.hp ?? String(alloc.fromHp)}
              error={hpError}
              onChange={setHp}
              tone="warning"
            />
          </TableBody>
        </Table>
        {stones.length > 0 && (
          <p className="text-xs text-base-content/60">
            Use a carried powerstone only while touching it (M69).
          </p>
        )}

        {stonesUsed > 1 && (
          <p className="mt-2 text-xs text-warning">
            A single casting can draw energy from only one powerstone (M69) — you&apos;ve allocated
            from {stonesUsed}.
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="text-base-content/70">
            Allocated <span className="num text-base-content">{allocated}</span> / {cost}
          </span>
          {overspent ? (
            <span className="text-error num">Over by {-remaining}</span>
          ) : remaining > 0 ? (
            <span className="text-warning num">{remaining} more needed</span>
          ) : (
            <span className="text-success">Ready</span>
          )}
        </div>

        <div className="modal-action flex-wrap sticky bottom-0 z-10 -mx-6 border-t border-base-300/60 bg-base-100 px-6 py-3">
          <button type="button" className="btn btn-ghost w-full sm:w-auto" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary w-full sm:w-auto"
            disabled={casting || !costEntered || hasSpendError || remaining !== 0}
            onClick={() => void performCast()}
          >
            {casting
              ? 'Paying…'
              : !costEntered
                ? 'Enter energy cost'
                : cost === 0
                  ? maintaining
                    ? 'Record free maintenance'
                    : 'Record free cast'
                  : `Pay ${cost} energy`}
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

interface SourceRowProps {
  label: string;
  available: number;
  value: string;
  error: string | null;
  onChange(raw: string): void;
  tone?: 'warning';
}

function SourceRow({ label, available, value, error, onChange, tone }: SourceRowProps) {
  const errorId = useId();
  return (
    <tr>
      <td
        className={`min-w-0 [overflow-wrap:anywhere] ${tone === 'warning' ? 'text-warning' : ''}`}
      >
        {label}
        <span className="block text-xs text-base-content/60 sm:hidden">
          Available: <span className="num">{available}</span>
        </span>
      </td>
      <td className="num hidden text-right text-xs text-base-content/60 sm:table-cell">
        {available}
      </td>
      <td className="text-right">
        <input
          type="number"
          aria-label={label}
          className="input input-bordered input-sm num w-20 min-w-0 text-right"
          value={value}
          min={0}
          max={available}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        {error && (
          <span id={errorId} role="alert" className="block text-xs text-error">
            {error}
          </span>
        )}
      </td>
    </tr>
  );
}
