/** Armor inspection and incoming damage share the same typed DR and divisor math. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HIT_LOCATIONS } from '../../../../../shared/constants/hitLocations.ts';
import {
  type ArmorFacing,
  aggregateDrByLocation,
  armorAppliesToFacing,
  armorCoversLocation,
  armorLayerStacks,
  armorLayering,
  describeArmorLayerStacks,
  effectiveDrByLocation,
  innateDrCoversLocation,
  layeredArmorDrContributions,
  naturalSkullDr,
  resolveDr,
} from '../../../../../shared/domain/armorDr.ts';
import {
  effectiveDrAgainstAttack,
  parseArmorDivisor,
  woundingMultiplier,
} from '../../../../../shared/domain/injuryCalc.ts';
import { availableEquipment } from '../../../../../shared/domain/inventoryAvailability.ts';
import { maneuverIdentity } from '../../../../../shared/domain/maneuvers.ts';
import { type Standing, signed, standingOf } from '../../../../../shared/domain/rollSituations.ts';
import { formatSigned } from '../../../../../shared/format/number.ts';
import { AppIcon } from '../../../../components/ui/AppIcon.tsx';
import { FoldSection } from '../../../../components/ui/FoldSection.tsx';
import { InventoryAnchorLink } from '../../InventoryAnchorLink.tsx';
import { SheetAnchorLink } from '../../SheetAnchorLink.tsx';
import { mechanicsUnavailableReason } from '../../mechanicsUnavailableReason.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';
import type { RollRequest } from '../rollTypes.ts';
import { SituationTag, isOn } from '../situations/SituationTag.tsx';
import { ArmorLocationMap } from './ArmorLocationMap.tsx';
import { DefensesCard } from './DefensesCard.tsx';
import { IncomingDamageDialog } from './IncomingDamageDialog.tsx';
import { ARMOR_DIVISORS, DAMAGE_TYPES, locationLabel } from './armorViewOptions.ts';

export interface DrSummaryCardProps {
  character: CharacterDetail;
  canWrite?: boolean;
  hpMax?: number;
  bumpHp?: (delta: number) => void;
  openRoll?: (request: RollRequest) => void;
  location?: string;
  facing?: ArmorFacing | undefined;
  onLocationChange?: (location: string) => void;
  onFacingChange?: (facing: ArmorFacing) => void;
}

interface ArmorDrEnchantmentLine {
  sourceName: string;
  value: number;
  stackingKey: string | null;
  status: 'applied' | 'winning' | 'suppressed' | 'inactive';
  winnerName?: string;
}

function enchantmentLabel(itemName: string, sourceName: string): string {
  const prefix = `${itemName}: `;
  return sourceName.startsWith(prefix) ? sourceName.slice(prefix.length) : sourceName;
}

export function armorDrEnchantmentLines(
  item: CharacterDetail['inventory'][number],
  layers: readonly CharacterDetail['inventory'][number][],
  location: string,
): ArmorDrEnchantmentLine[] {
  return layeredArmorDrContributions(layers, location)
    .filter((line) => line.itemKey === item.id)
    .map((line) => ({
      sourceName: enchantmentLabel(item.name, line.sourceName),
      value: line.value,
      stackingKey: line.stackingKey,
      status: line.status,
      ...(line.winnerName ? { winnerName: enchantmentLabel(item.name, line.winnerName) } : {}),
    }));
}

export function DrSummaryCard({
  character,
  canWrite = false,
  hpMax,
  bumpHp,
  openRoll = () => {},
  location: controlledLocation,
  facing,
  onLocationChange,
  onFacingChange,
}: DrSummaryCardProps) {
  const [localLocation, setLocalLocation] = useState('torso');
  const [localFacing, setLocalFacing] = useState<ArmorFacing>('front');
  const [type, setType] = useState('cr');
  const [divisor, setDivisor] = useState('');
  const [customDivisor, setCustomDivisor] = useState(false);
  const [damageOpen, setDamageOpen] = useState(false);
  const [resolvedAttacks, setResolvedAttacks] = useState(0);
  const [selectedDefense, setSelectedDefense] = useState<{
    id: string;
    label: string;
    target: number;
    context: string;
  } | null>(null);
  const location = controlledLocation ?? localLocation;
  const selectedFacing = facing ?? localFacing;
  const declaration = maneuverIdentity(
    character.combat?.maneuver,
    character.combat?.maneuverSelection,
  );
  const attackDetails = JSON.stringify([type, divisor, resolvedAttacks]);
  const defenseContext = JSON.stringify([
    character.id,
    location,
    selectedFacing,
    declaration,
    canWrite,
    attackDetails,
  ]);
  const liveContext = useRef<string | null>(null);
  useLayoutEffect(() => {
    liveContext.current = defenseContext;
    return () => {
      liveContext.current = null;
    };
  }, [defenseContext]);
  const currentDefense = selectedDefense?.context === defenseContext ? selectedDefense : null;
  useEffect(() => {
    if (selectedDefense && selectedDefense.context !== defenseContext) {
      setSelectedDefense(null);
      setDamageOpen(false);
    }
  }, [defenseContext, selectedDefense]);
  const resolveAttack = () => {
    liveContext.current = null;
    setResolvedAttacks((count) => count + 1);
    setSelectedDefense(null);
  };
  const setLocation = (next: string) => {
    setLocalLocation(next);
    setSelectedDefense(null);
    onLocationChange?.(next);
  };
  const setFacing = (next: ArmorFacing) => {
    setLocalFacing(next);
    setSelectedDefense(null);
    onFacingChange?.(next);
  };
  const enforceLayering = character.houseRules?.armorLayeringLimits ?? true;
  const invalidLayers = armorLayering(character.inventory, selectedFacing, {
    limits: enforceLayering,
  }).invalidLocations;
  const known =
    character.libraryEffectsKnown !== false &&
    character.houseRulesKnown !== false &&
    !invalidLayers.includes(location);
  const protectNaturalDr = character.houseRules?.protectNaturalDr ?? true;
  const validDivisor = !divisor.trim() || parseArmorDivisor(divisor) != null;
  const fatigueType = type.trim().toLowerCase() === 'fat';
  const map = known
    ? effectiveDrByLocation(character.inventory, character.effects, selectedFacing, enforceLayering)
    : new Map();
  // A location can lose all protection when turning. Keep it selectable.
  const custom = new Set<string>();
  const equipment = availableEquipment(character.inventory);
  for (const item of equipment) {
    if (item.equipped && item.isArmor && item.armor) {
      for (const key of item.armor.locations) custom.add(key);
    }
  }
  for (const key of map.keys()) custom.add(key);
  custom.add(location);
  for (const key of HIT_LOCATIONS) custom.delete(key);
  const dr = resolveDr(type, map.get(location));
  const effective = effectiveDrAgainstAttack(type, map.get(location), divisor, protectNaturalDr);
  const multiplier = woundingMultiplier(type, location);
  const maps = new Map<object, ReturnType<typeof effectiveDrByLocation>>([[character, map]]);
  const standingAt = (place: string): Standing =>
    known
      ? standingOf(character, (detail) => {
          const protection =
            maps.get(detail) ??
            effectiveDrByLocation(
              detail.inventory,
              detail.effects,
              selectedFacing,
              enforceLayering,
            );
          maps.set(detail, protection);
          return effectiveDrAgainstAttack(type, protection.get(place), divisor, protectNaturalDr);
        })
      : { changes: [], added: 0 };
  const selected = standingAt(location);
  const layers = known
    ? equipment.filter(
        (item) =>
          item.equipped &&
          item.isArmor &&
          item.armor &&
          armorCoversLocation(item.armor, location) &&
          armorAppliesToFacing(item.armor, selectedFacing),
      )
    : [];
  const innateSources = new Map<string, CharacterDetail['effects'][number]>();
  for (const effect of known ? (character.effects ?? []) : []) {
    if (
      !effect.active ||
      effect.target !== 'dr' ||
      !innateDrCoversLocation(effect.hitLocation, location)
    )
      continue;
    const key = `${effect.sourceKind}:${effect.sourceId}`;
    const previous = innateSources.get(key);
    innateSources.set(key, { ...effect, value: (previous?.value ?? 0) + effect.value });
  }
  const innateContributions = [...innateSources.values()].filter((effect) => effect.value !== 0);

  return (
    <>
      <FoldSection
        preferenceKey={`${character.id}:DrSummaryCard`}
        title="Incoming attack"
        icon="defense"
      >
        <section className="space-y-4" aria-label="Incoming attack">
          {!known && (
            <output className="block break-words text-sm text-warning">
              {invalidLayers.includes(location)
                ? `DR unavailable: resolve overlapping armor layers in Inventory (B286). ${describeArmorLayerStacks(armorLayerStacks(character.inventory, selectedFacing, enforceLayering).filter((stack) => stack.invalid && stack.locations.includes(location)))}`
                : `DR unavailable. ${mechanicsUnavailableReason(character)} Reconnect to load the missing rules.`}
            </output>
          )}
          <div className="armor-workspace">
            <ArmorLocationMap
              signFor={(place) => {
                const standing = standingAt(place);
                return standing.changes.length
                  ? { on: isOn(standing), raised: standing.added > 0 }
                  : null;
              }}
              facing={selectedFacing}
              onTurn={setFacing}
              custom={[...custom]}
              map={map}
              type={type}
              divisor={divisor}
              known={known}
              protectNaturalDr={protectNaturalDr}
              selected={location}
              onSelect={setLocation}
            />
            {character.derived && character.encumbrance && character.skills && (
              <div className="armor-defenses space-y-2 rounded-xl border border-base-300 p-3">
                <h3 className="label-eyebrow flex items-center gap-2">
                  <AppIcon name="activeDefense" size={18} />
                  Active defenses
                </h3>
                <DefensesCard
                  character={character}
                  canWrite={canWrite}
                  openRoll={(request) =>
                    openRoll({
                      ...request,
                      isCurrent: () =>
                        liveContext.current === defenseContext && request.isCurrent?.() !== false,
                      onDefenseSucceeded: resolveAttack,
                      ...(bumpHp && hpMax != null && canWrite && validDivisor && !fatigueType
                        ? { onIncomingDamage: () => setDamageOpen(true) }
                        : {}),
                    })
                  }
                  hitLocation={location}
                  facing={selectedFacing}
                  incomingAttackContext={attackDetails}
                  onDefenseUsed={(defense) =>
                    setSelectedDefense({ ...defense, context: defenseContext })
                  }
                  selectedDefenseId={currentDefense?.id ?? null}
                  selectedDefenseTarget={currentDefense?.target ?? null}
                  onDefenseInvalidated={() => setSelectedDefense(null)}
                />
                {currentDefense && (
                  <p aria-live="polite" className="text-xs text-muted">
                    {`Selected defense: ${currentDefense.label} ${currentDefense.target} against ${locationLabel(location)} from the ${selectedFacing}.`}
                  </p>
                )}
              </div>
            )}
            <div className="armor-damage space-y-4 min-w-0">
              <div className="space-y-3 border-t border-base-300 pt-4">
                <h3 className="label-eyebrow">If the attack hits</h3>
                <label className="flex flex-col gap-1 min-w-0">
                  <span className="label-eyebrow">Damage type</span>
                  <select
                    className="select select-sm select-bordered w-full"
                    value={DAMAGE_TYPES.some(([value]) => value === type) ? type : '__other'}
                    onChange={(e) => setType(e.target.value === '__other' ? '' : e.target.value)}
                  >
                    {DAMAGE_TYPES.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                    <option value="__other">Other…</option>
                  </select>
                </label>
                {!DAMAGE_TYPES.some(([value]) => value === type) && (
                  <label className="flex flex-col gap-1">
                    <span className="label-eyebrow">Custom damage type</span>
                    <input
                      className="input input-sm input-bordered"
                      value={type}
                      onChange={(event) => setType(event.target.value)}
                      placeholder="e.g. fat"
                    />
                  </label>
                )}
                <details className="space-y-2">
                  <summary className="cursor-pointer py-1 text-sm font-medium [overflow-wrap:anywhere]">
                    Armor penetration
                    {divisor && (
                      <span className="ml-2 text-primary">
                        {ARMOR_DIVISORS.find(([value]) => value === divisor)?.[1] ??
                          `Divisor ${divisor}`}
                      </span>
                    )}
                  </summary>
                  <select
                    aria-label="Armor penetration"
                    className="select select-sm select-bordered w-full"
                    value={customDivisor ? '__custom' : divisor}
                    onChange={(e) => {
                      const custom = e.target.value === '__custom';
                      setCustomDivisor(custom);
                      setDivisor(custom ? '' : e.target.value);
                    }}
                  >
                    {ARMOR_DIVISORS.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                    <option value="__custom">Custom divisor…</option>
                  </select>
                  {customDivisor && (
                    <label className="flex flex-col gap-1">
                      <span className="label-eyebrow">Custom armor divisor</span>
                      <input
                        className="input input-sm input-bordered"
                        value={divisor}
                        onChange={(event) => setDivisor(event.target.value)}
                        placeholder="e.g. (2) or 0.5"
                        aria-invalid={!validDivisor}
                      />
                    </label>
                  )}
                  <p className="text-xs text-muted">
                    Use the effective divisor after Hardened DR or other special defenses.
                  </p>
                </details>
                {!validDivisor && (
                  <p role="alert" className="text-xs text-error">
                    Enter a positive armor divisor, such as 2 or (0.5).
                  </p>
                )}
                {fatigueType && (
                  <p role="alert" className="text-xs text-warning">
                    Fatigue damage affects FP. Use the Fatigue pool controls instead of applying HP
                    injury.
                  </p>
                )}
              </div>
              <div
                className="rounded-xl border border-base-300 bg-base-200/50 p-4"
                aria-live="polite"
              >
                <p className="font-display text-lg">{locationLabel(location)}</p>
                <div className="flex items-baseline gap-3 mt-1">
                  <strong
                    className={`num text-4xl ${selected.added > 0 ? 'text-warning' : 'text-primary'}`}
                    aria-label="Selected effective DR"
                  >
                    {known ? effective : '—'}
                  </strong>
                  {selected.added !== 0 && (
                    <span
                      className={`num text-sm ${selected.added > 0 ? 'text-warning' : 'text-muted'}`}
                    >
                      {effective - selected.added} {signed(selected.added)}
                    </span>
                  )}
                  {selected.changes.length > 0 && (
                    <span className="-mx-1 self-center">
                      <SituationTag
                        character={character}
                        canWrite={canWrite}
                        name={`${locationLabel(location)} DR`}
                        standing={selected}
                      />
                    </span>
                  )}
                  <span className="min-w-0 text-sm text-muted [overflow-wrap:anywhere]">
                    DR
                    {type &&
                      ` against ${DAMAGE_TYPES.find(([value]) => value === type)?.[1] ?? type}`}
                  </span>
                </div>
                {known && divisor && (
                  <p className="text-xs text-muted mt-2">
                    {dr === 0 && effective === 1
                      ? 'Unprotected target: DR 1 against a fractional divisor (B379).'
                      : `Before penetration: ${dr} DR. After penetration: ${effective} DR.`}
                  </p>
                )}
                <p className="text-sm mt-2">
                  Injury = penetrating damage × <strong className="num">{multiplier}</strong>
                </p>
                <details className="mt-2 text-xs text-muted">
                  <summary className="cursor-pointer py-1">Injury rules</summary>
                  <p>
                    {protectNaturalDr
                      ? 'House rule: armor penetration leaves innate and skull DR intact.'
                      : 'Standard rules: armor penetration also reduces innate and skull DR.'}
                  </p>
                  <p>
                    Location modifiers replace the damage-type multiplier rather than stacking with
                    it.
                  </p>
                </details>
              </div>
              {known && (
                <div>
                  <h3 className="label-eyebrow mb-2">Protection before penetration</h3>
                  <ul className="divide-y divide-base-300 text-sm" aria-label="Protection layers">
                    {layers.map((item) => {
                      const enchantments = armorDrEnchantmentLines(
                        item,
                        character.inventory,
                        location,
                      );
                      const baseArmor =
                        item.enchantmentBreakdown !== undefined ? item.baseArmor : undefined;
                      const baseDr = baseArmor
                        ? resolveDr(
                            type,
                            aggregateDrByLocation(
                              [{ equipped: true, isArmor: true, armor: baseArmor }],
                              selectedFacing,
                            ).get(location),
                          )
                        : null;
                      const appliedEnchantmentDr = enchantments
                        .filter((entry) => entry.status === 'applied' || entry.status === 'winning')
                        .reduce((sum, entry) => sum + entry.value, 0);
                      const floorAdjustment =
                        baseDr === null ? 0 : Math.max(0, -(baseDr + appliedEnchantmentDr));
                      const layerDr =
                        baseDr === null
                          ? resolveDr(
                              type,
                              aggregateDrByLocation([item], selectedFacing).get(location),
                            )
                          : Math.max(0, baseDr + appliedEnchantmentDr);
                      return (
                        <li className="py-2" key={item.id}>
                          <div className="flex min-w-0 justify-between gap-3">
                            <InventoryAnchorLink
                              itemId={item.id}
                              className="link link-hover min-w-0 [overflow-wrap:anywhere]"
                            >
                              {item.name}
                            </InventoryAnchorLink>
                            <span className="num shrink-0">{layerDr} DR</span>
                          </div>
                          {enchantments.length > 0 && (
                            <ul
                              className="ml-3 mt-1 space-y-1 border-l border-base-300 pl-3 text-xs"
                              aria-label={`${item.name} DR breakdown`}
                            >
                              {baseDr === null ? (
                                <li className="flex justify-between gap-3 text-muted">
                                  <span>Base armor unavailable</span>
                                </li>
                              ) : (
                                <li className="flex justify-between gap-3 text-muted">
                                  <span>Base armor</span>
                                  <span className="num shrink-0">{baseDr} DR</span>
                                </li>
                              )}
                              {enchantments.map((entry, index) => (
                                <li
                                  key={`${entry.sourceName}:${entry.stackingKey ?? 'stack'}:${index}`}
                                  className={`flex justify-between gap-3 ${
                                    entry.status === 'suppressed' || entry.status === 'inactive'
                                      ? 'text-muted'
                                      : ''
                                  }`}
                                >
                                  <span>
                                    <span
                                      className={
                                        entry.status === 'suppressed' || entry.status === 'inactive'
                                          ? 'line-through'
                                          : undefined
                                      }
                                    >
                                      {entry.sourceName}
                                    </span>
                                    {entry.status === 'suppressed' && (
                                      <small className="ml-2">
                                        suppressed
                                        {entry.winnerName ? ` — ${entry.winnerName} wins` : ''}
                                      </small>
                                    )}
                                    {entry.status === 'inactive' && (
                                      <small className="ml-2">inactive</small>
                                    )}
                                  </span>
                                  <span
                                    className={`num shrink-0 ${
                                      entry.status === 'suppressed' || entry.status === 'inactive'
                                        ? 'line-through'
                                        : ''
                                    }`}
                                  >
                                    {formatSigned(entry.value)} DR
                                  </span>
                                </li>
                              ))}
                              {floorAdjustment > 0 && (
                                <li className="flex justify-between gap-3 text-muted">
                                  <span>Minimum DR floor</span>
                                  <span className="num shrink-0">+{floorAdjustment} DR</span>
                                </li>
                              )}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                    {innateContributions.map((effect) => (
                      <li
                        className="flex justify-between gap-3 py-2"
                        key={`${effect.sourceKind}:${effect.sourceId}`}
                      >
                        {effect.sourceKind === 'active_effect' || effect.sourceKind === 'race' ? (
                          <span className="min-w-0 break-words">{effect.sourceName}</span>
                        ) : (
                          <SheetAnchorLink
                            kind={effect.sourceKind === 'item' ? 'inventory' : effect.sourceKind}
                            id={effect.sourceId}
                            className="link link-hover min-w-0 break-words"
                          >
                            {effect.sourceName}
                          </SheetAnchorLink>
                        )}
                        <span className="num shrink-0">{effect.value} DR</span>
                      </li>
                    ))}
                    {location === 'skull' && naturalSkullDr(type) > 0 && (
                      <li className="flex justify-between gap-3 py-2">
                        <span>Natural skull protection</span>
                        <span className="num">2 DR</span>
                      </li>
                    )}
                  </ul>
                  {layers.length === 0 &&
                    innateContributions.length === 0 &&
                    (location !== 'skull' || naturalSkullDr(type) === 0) && (
                      <p className="text-sm text-muted">No protection at this location.</p>
                    )}
                </div>
              )}
              {bumpHp && hpMax != null && canWrite && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm w-full"
                  disabled={!validDivisor || fatigueType}
                  onClick={() => setDamageOpen(true)}
                >
                  Incoming damage…
                </button>
              )}
            </div>
          </div>
        </section>
      </FoldSection>
      {damageOpen && bumpHp && hpMax != null && (
        <IncomingDamageDialog
          open
          character={character}
          canWrite={canWrite}
          hpMax={hpMax}
          bumpHp={bumpHp}
          onClose={() => setDamageOpen(false)}
          onApplied={resolveAttack}
          location={location}
          facing={selectedFacing}
          type={type}
          divisor={divisor}
          defenseUsed={currentDefense ? `${currentDefense.label} ${currentDefense.target}` : null}
        />
      )}
    </>
  );
}
