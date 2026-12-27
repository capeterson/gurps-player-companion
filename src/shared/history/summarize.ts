/**
 * Pure, DB/UI-free formatter for entity_history rows.
 * Used server-side (to compute the `summary` field before serving) and
 * client-side (for detail expansion).  No imports from server or client code.
 */

import {
  HOUSE_RULE_DEFINITIONS,
  type HouseRuleKey,
  isNumberHouseRule,
} from '../domain/campaignRules.ts';
import { skillDisplayName, skillReferenceDisplayName } from '../domain/defenseCalc.ts';
import { sharedGearLabel } from '../domain/sharedGear.ts';
import { formatSigned } from '../format/number.ts';
import { campaignHouseRules } from '../schemas/campaign.ts';
import { MANUAL_TEMP_EFFECT_ID } from '../schemas/character.ts';
import type { EntityClass } from '../schemas/sync.ts';
import { equipmentSwitchSummary } from './equipmentSwitchSummary.ts';

const HOUSE_RULE_DEFAULTS = campaignHouseRules.parse({});

// ---------- field-label maps ----------

const ATTR_LABELS: Record<string, string> = {
  st: 'ST',
  dx: 'DX',
  iq: 'IQ',
  ht: 'HT',
  hpMod: 'HP mod',
  willMod: 'Will mod',
  perMod: 'Per mod',
  fpMod: 'FP mod',
  speedQuarterMod: 'Speed mod',
  moveMod: 'Move mod',
  earnedPoints: 'Earned points',
};

/**
 * Labels for the ten scalar `temp*` columns that `characters` used to
 * carry before migration 0017 replaced them with the single
 * `temp_effects` jsonb list. Those columns are gone from the live
 * schema, but `entity_history` rows written before the migration are
 * append-only jsonb snapshots that still have `temp_dx` (etc.) keys
 * forever -- this map keeps old history entries readable rather than
 * falling through to the generic "N attributes updated" message. Do
 * NOT delete this even though no current write path produces these
 * keys.
 */
const TEMP_ATTR_LABELS: Record<string, string> = {
  tempSt: 'Temp ST',
  tempDx: 'Temp DX',
  tempIq: 'Temp IQ',
  tempHt: 'Temp HT',
  tempHpMod: 'Temp HP mod',
  tempWillMod: 'Temp Will mod',
  tempPerMod: 'Temp Per mod',
  tempFpMod: 'Temp FP mod',
  tempSpeedQuarterMod: 'Temp Speed mod',
  tempMoveMod: 'Temp Move mod',
};

/** Axis key -> display label for `temp_effects` mods (see TempStatAxis). */
const TEMP_EFFECT_AXIS_LABELS: Record<string, string> = {
  st: 'ST',
  dx: 'DX',
  iq: 'IQ',
  ht: 'HT',
  hp: 'HP',
  will: 'Will',
  per: 'Per',
  fp: 'FP',
  speedQuarter: 'Speed',
  move: 'Move',
};

const CAMPAIGN_FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  coverAssetId: 'Campaign cover',
  description: 'Description',
  pointTarget: 'Point target',
  disadvantageCap: 'Disadvantage cap',
  quirkCap: 'Quirk cap',
  enforceAttributeCaps: 'Attribute caps',
  enforceLegalityClass: 'Legality Class',
  shareCharacterSheets: 'Sheet sharing',
  allowGmCharacterEditing: 'GM character editing',
  experimentalTurnTracker: 'Experimental turn tracker',
  experimentalActiveEffects: 'Experimental active effects',
  ownerId: 'Owner',
};

const MEMBERSHIP_ROLE_LABELS: Record<string, string> = {
  owner: 'owner',
  manager: 'manager',
  member: 'member',
};

// ---------- helpers ----------

export interface FieldChange {
  field: string;
  label: string;
  oldValue: unknown;
  newValue: unknown;
}

/**
 * History triggers snapshot rows with `to_jsonb(NEW)`, so the keys are raw
 * Postgres column names (`temp_dx`, `current_hp`, `parent_id`,
 * `share_character_sheets`). The per-entity summarizers branch on the
 * camelCase field names the rest of the app uses, so we normalize snake_case
 * → camelCase once before summarizing. Already-camelCase keys (e.g. from the
 * unit tests or any future JS-side caller) pass through unchanged.
 */
function camelizeKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

export function camelizeRow(
  row: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[camelizeKey(k)] = v;
  return out;
}

/** Diff two jsonb snapshots, ignoring noise columns. */
const IGNORE_KEYS = new Set([
  'revision',
  'updatedAt',
  'createdAt',
  'updated_at',
  'created_at',
  'maneuverAssignment',
  'maneuver_assignment',
]);

export function diffRows(
  oldRow: Record<string, unknown> | null | undefined,
  newRow: Record<string, unknown> | null | undefined,
  ignoreKeys = IGNORE_KEYS,
): FieldChange[] {
  if (!oldRow || !newRow) return [];
  const changes: FieldChange[] = [];
  const allKeys = new Set([...Object.keys(oldRow), ...Object.keys(newRow)]);
  for (const k of allKeys) {
    if (ignoreKeys.has(k)) continue;
    const ov = oldRow[k];
    const nv = newRow[k];
    if (JSON.stringify(ov) !== JSON.stringify(nv)) {
      changes.push({ field: k, label: humanizeFieldKey(k), oldValue: ov, newValue: nv });
    }
  }
  return changes;
}

function humanizeFieldKey(k: string): string {
  // camelCase → Title Case with spaces
  return k
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/^./, (s) => s.toUpperCase())
    .trim();
}

/**
 * Fallback for a change that doesn't have a dedicated player-friendly
 * phrasing: names which field(s) changed (using their humanized label,
 * never the raw camelCase key) instead of a bare "X updated".
 */
function describeFieldChanges(subject: string, changes: FieldChange[]): string {
  if (changes.length === 0) return `${subject} updated`;
  return `${subject}: ${changes.map((c) => c.label).join(', ')} updated`;
}

function displayValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ---------- temp_effects diffing ----------

interface TempEffectRow {
  id: string;
  name: string;
  mods: Record<string, unknown>;
}

function asTempEffectList(v: unknown): TempEffectRow[] {
  if (!Array.isArray(v)) return [];
  return v.map((e) => {
    const row = (e ?? {}) as Record<string, unknown>;
    return {
      id: String(row.id ?? ''),
      name: String(row.name ?? 'effect'),
      mods: (row.mods ?? {}) as Record<string, unknown>,
    };
  });
}

function formatEffectMods(mods: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [axis, label] of Object.entries(TEMP_EFFECT_AXIS_LABELS)) {
    const v = mods[axis];
    if (typeof v === 'number' && v !== 0) parts.push(`${label} ${formatSigned(v)}`);
  }
  return parts.join(', ');
}

/**
 * Summarize a `temp_effects` array diff. Cases, in priority order:
 *   1. new list empty, old list non-empty -> "Temporary effects cleared"
 *   2. the only id that changed is the 'manual' sentinel -> a delta-style
 *      "Temporary adjustment: ..." line (mirrors the old scalar
 *      temp-boost summary the ✦ popovers used to produce)
 *   3. exactly one NAMED (non-manual) effect added, nothing else changed
 *      -> "Temporary effect added: Name (mods)"
 *   4. exactly one named effect removed, nothing else changed ->
 *      "Temporary effect removed: Name"
 *   5. anything else (multiple adds/removes, a named effect's mods
 *      edited in place, etc.) -> generic "Temporary effects updated"
 */
function summarizeTempEffects(oldValue: unknown, newValue: unknown): string {
  const oldList = asTempEffectList(oldValue);
  const newList = asTempEffectList(newValue);
  if (newList.length === 0 && oldList.length > 0) return 'Temporary effects cleared';

  const oldById = new Map(oldList.map((e) => [e.id, e]));
  const newById = new Map(newList.map((e) => [e.id, e]));
  const allIds = new Set([...oldById.keys(), ...newById.keys()]);
  const changedIds = [...allIds].filter(
    (id) => JSON.stringify(oldById.get(id)) !== JSON.stringify(newById.get(id)),
  );

  if (changedIds.length === 1) {
    const id = changedIds[0] as string;
    const before = oldById.get(id);
    const after = newById.get(id);
    if (id === MANUAL_TEMP_EFFECT_ID) {
      const modsText = after ? formatEffectMods(after.mods) : '';
      return modsText ? `Temporary adjustment: ${modsText}` : 'Temporary adjustment cleared';
    }
    if (after && !before) {
      const modsText = formatEffectMods(after.mods);
      return modsText
        ? `Temporary effect added: ${after.name} (${modsText})`
        : `Temporary effect added: ${after.name}`;
    }
    if (before && !after) {
      return `Temporary effect removed: ${before.name}`;
    }
  }
  return 'Temporary effects updated';
}

// ---------- per-entity-class summarizers ----------

/** Moving to / out of the recycle bin is an update of `deletedAt`. */
function recycleBinSummary(
  subject: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string | null {
  const before = old?.deletedAt ?? null;
  const after = next?.deletedAt ?? null;
  if (before === null && after !== null) return `Moved ${subject} to the recycle bin`;
  if (before !== null && after === null) return `Restored ${subject} from the recycle bin`;
  return null;
}

function summarizeCharacter(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  if (op === 'insert') return `Created character ${next?.name ?? ''}`;
  if (op === 'delete') return `Deleted character ${old?.name ?? ''}`;
  const recycled = recycleBinSummary(
    `character ${next?.name ?? old?.name ?? ''}`.trim(),
    old,
    next,
  );
  if (recycled) return recycled;
  // patch: find first meaningful change
  const changes = diffRows(old, next);
  if (changes.length === 0) return 'Character updated';
  const c = changes[0] as FieldChange;
  if (c.field === 'race') {
    const display = (value: unknown) =>
      (value as { snapshot?: { name?: string } } | null)?.snapshot?.name ?? 'Human';
    return `Race: ${display(c.oldValue)} → ${display(c.newValue)}`;
  }
  if (c.field === 'portraitAssetId') return c.newValue ? 'Portrait updated' : 'Portrait removed';
  if (c.field === 'lastEquipmentSwitch')
    return equipmentSwitchSummary(c.newValue) ?? 'Last Equipped cleared';
  if (c.field === 'activeEffects') {
    const before = (c.oldValue ?? []) as Array<{ id: string; name: string; state: string }>;
    const after = (c.newValue ?? []) as typeof before;
    const changes = [
      ...after.filter((e) => !before.some((b) => b.id === e.id)).map((e) => `Applied ${e.name}`),
      ...before.filter((e) => !after.some((b) => b.id === e.id)).map((e) => `Removed ${e.name}`),
      ...after
        .filter((e) => before.some((b) => b.id === e.id && b.state !== e.state))
        .map((e) => `${e.name}: ${e.state}`),
    ];
    return changes.join('; ') || 'Updated active effect mechanics, duration or notes';
  }
  if (c.field === 'tempEffects') return summarizeTempEffects(c.oldValue, c.newValue);
  // Temp boost: delta-style label
  if (c.field in TEMP_ATTR_LABELS) {
    const label = TEMP_ATTR_LABELS[c.field];
    const val = Number(c.newValue ?? 0);
    if (val === 0) return `${label} boost cleared`;
    return `${label} ${formatSigned(val, { zero: 'plain' })}`;
  }
  if (c.field in ATTR_LABELS) {
    return `${ATTR_LABELS[c.field]} ${c.oldValue} → ${c.newValue}`;
  }
  if (c.field === 'name') return `Renamed to ${c.newValue}`;
  return describeFieldChanges('Character', changes);
}

function summarizeOwnedMechanics(
  name: unknown,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string | null {
  if (JSON.stringify(old?.libraryMechanics) === JSON.stringify(next?.libraryMechanics)) return null;
  const copy = next?.libraryMechanics as {
    detached?: boolean;
    sourceRevision?: number;
    effects?: unknown;
  } | null;
  if (!copy) return `${name}: library rules cleared`;
  if (copy.effects === null) return `${name}: library rules unresolved`;
  if (copy.detached) return `${name}: saved library rules retained after detaching`;
  return `${name}: library rules updated to version ${copy.sourceRevision}`;
}

function summarizeCharacterTrait(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'trait';
  if (op === 'insert') return `Added ${old?.kind ?? next?.kind ?? 'trait'} ${name}`;
  if (op === 'delete') return `Removed ${old?.kind ?? 'trait'} ${old?.name ?? ''}`;
  const mechanics = summarizeOwnedMechanics(name, old, next);
  if (mechanics) return mechanics;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `Trait ${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'points') return `${name} points ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'level') return `${name} level ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'name') return `Renamed trait to ${c.newValue}`;
  if (c.field === 'customEffects') {
    const count = Array.isArray(c.newValue) ? c.newValue.length : 0;
    return `${name}: ${count} custom ${count === 1 ? 'effect' : 'effects'} saved`;
  }
  return describeFieldChanges(String(name), changes);
}

function summarizeCharacterSkill(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'skill';
  const attr = next?.attribute ?? old?.attribute ?? '';
  const diff = next?.difficulty ?? old?.difficulty ?? '';
  const spec = next?.specialization ?? old?.specialization;
  const fullName = skillDisplayName(String(name), typeof spec === 'string' ? spec : null);
  if (op === 'insert') return `Added skill ${fullName} (${attr}/${diff})`;
  if (op === 'delete') {
    const oldSpec = old?.specialization;
    return `Removed skill ${skillDisplayName(
      String(old?.name ?? ''),
      typeof oldSpec === 'string' ? oldSpec : null,
    )}`;
  }
  const mechanics = summarizeOwnedMechanics(fullName, old, next);
  if (mechanics) return mechanics;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `Skill ${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'points') return `${fullName} ${c.oldValue} → ${c.newValue} pts`;
  if (c.field === 'name') return `Renamed skill to ${c.newValue}`;
  return describeFieldChanges(String(fullName), changes);
}

function summarizeCharacterSpell(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'spell';
  if (op === 'insert') return `Learned spell ${name}`;
  if (op === 'delete') return `Removed spell ${old?.name ?? ''}`;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `Spell ${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'points') return `${name} ${c.oldValue} → ${c.newValue} pts`;
  if (c.field === 'college') return `${name} college updated`;
  return describeFieldChanges(String(name), changes);
}

function summarizeCharacterLanguage(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'language';
  if (op === 'insert') return `Added language ${name}`;
  if (op === 'delete') return `Removed language ${old?.name ?? ''}`;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `Language ${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'spokenFluency') return `${name} spoken ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'writtenFluency') return `${name} written ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'points') return `${name} ${c.oldValue} → ${c.newValue} pts`;
  if (c.field === 'name') return `Renamed language to ${c.newValue}`;
  return `${name} updated`;
}

function summarizeCharacterTechnique(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'technique';
  const defaultSkill = next?.defaultSkillName ?? old?.defaultSkillName;
  const displayedDefault =
    typeof defaultSkill === 'string' ? skillReferenceDisplayName(defaultSkill) : null;
  if (op === 'insert') {
    return displayedDefault
      ? `Added technique ${name} (${displayedDefault})`
      : `Added technique ${name}`;
  }
  if (op === 'delete') return `Removed technique ${old?.name ?? ''}`;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `Technique ${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'points') return `${name} ${c.oldValue} → ${c.newValue} pts`;
  if (c.field === 'difficulty') return `${name} difficulty ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'defaultSkillName') {
    return `${name} now defaults from ${skillReferenceDisplayName(String(c.newValue))}`;
  }
  if (c.field === 'maxLevel') return `${name} max level ${displayValue(c.newValue)}`;
  if (c.field === 'name') return `Renamed technique to ${c.newValue}`;
  return `${name} updated`;
}

function summarizeInventory(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'item';
  if (op === 'insert') {
    const qty = Number(next?.quantity ?? 1);
    return qty > 1 ? `Added ${name} ×${qty}` : `Added ${name}`;
  }
  if (op === 'delete') return `Removed ${old?.name ?? 'item'}`;
  const changes = diffRows(old, next);
  if (changes.length === 0) return `${name} updated`;
  const c = changes[0] as FieldChange;
  if (c.field === 'parentId') {
    if (c.newValue === null) return `Moved ${name} out of container`;
    return `Moved ${name} into container`;
  }
  if (c.field === 'quantity') return `${name} qty ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'worn') return c.newValue ? `Carrying ${name}` : `Stashed ${name}`;
  if (c.field === 'equipped') return c.newValue ? `Equipped ${name}` : `Unequipped ${name}`;
  if (c.field === 'isArmor') return `${name}: ${c.newValue ? 'set' : 'unset'} as armor`;
  if (c.field === 'isContainer') return `${name}: ${c.newValue ? 'set' : 'unset'} as container`;
  if (c.field === 'name') return `Renamed ${old?.name ?? name} to ${c.newValue}`;
  return describeFieldChanges(String(name), changes);
}

function summarizeLoadout(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'loadout';
  if (op === 'insert') return `Created loadout ${name}`;
  if (op === 'delete') return `Deleted loadout ${old?.name ?? name}`;
  const changes = diffRows(old, next);
  const c = changes[0];
  if (!c) return `Loadout ${name} updated`;
  if (c.field === 'name') return `Renamed loadout ${c.oldValue} to ${c.newValue}`;
  if (c.field === 'mode') return `Changed loadout ${name} to ${c.newValue}`;
  if (c.field === 'itemIds') return `Changed items in ${name}`;
  if (c.field === 'includedLoadoutIds') return `Changed included loadouts in ${name}`;
  if (c.field === 'sortOrder') return `Reordered loadout ${name}`;
  return describeFieldChanges(`Loadout ${name}`, changes);
}

function summarizeBuildApplication(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const receipt = (next ?? old)?.receipt as { templateName?: unknown } | undefined;
  // Absent when redacted for this viewer.
  const name = receipt?.templateName;
  if (op === 'delete') return 'Removed a build record';
  return name ? `Applied build template ${name}` : 'Applied a build template';
}

function summarizeCombat(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  if (op === 'insert') return 'Combat tracker initialized';
  const changes = diffRows(old, next);
  if (changes.length === 0) return 'Combat state updated';
  const c = changes[0] as FieldChange;
  if (c.field === 'currentHp') return `HP ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'currentFp') return `FP ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'posture') return `Posture ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'maneuver') return `Maneuver: ${c.newValue ?? 'none'}`;
  if (c.field === 'maneuverSelection') {
    type WaitAudit = { declarationId?: string; wait?: { triggerId?: string } };
    const before = old?.maneuverSelection as WaitAudit | null | undefined;
    const after = next?.maneuverSelection as WaitAudit | null | undefined;
    if (
      before?.declarationId &&
      before.declarationId === after?.declarationId &&
      !before.wait?.triggerId &&
      after.wait?.triggerId
    )
      return `Triggered ${next?.maneuver ?? 'Wait'}`;
    return next?.maneuver ? `Chose ${next.maneuver} again` : 'Maneuver: none';
  }
  if (c.field === 'conditions') return 'Conditions updated';
  return describeFieldChanges('Combat state', changes);
}

function summarizeCampaign(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  if (op === 'insert') return `Created campaign ${next?.name ?? ''}`;
  if (op === 'delete') return `Deleted campaign ${old?.name ?? ''}`;
  const recycled = recycleBinSummary(`campaign ${next?.name ?? old?.name ?? ''}`.trim(), old, next);
  if (recycled) return recycled;
  const changes = diffRows(old, next);
  if (changes.length === 0) return 'Campaign updated';
  const msgs: string[] = [];
  for (const c of changes) {
    const label = CAMPAIGN_FIELD_LABELS[c.field] ?? humanizeFieldKey(c.field);
    if (c.field === 'coverAssetId') {
      msgs.push(c.newValue ? 'Campaign cover updated' : 'Campaign cover removed');
    } else if (c.field === 'shareCharacterSheets') {
      msgs.push(`Sheet sharing ${c.newValue ? 'enabled' : 'disabled'}`);
    } else if (c.field === 'houseRules') {
      const oldRules = c.oldValue as
        | ({ ruleSet?: string; protectNaturalDr?: boolean } & Record<string, unknown>)
        | null
        | undefined;
      const rules = c.newValue as
        | ({ ruleSet?: string; protectNaturalDr?: boolean } & Record<string, unknown>)
        | null
        | undefined;
      if (rules?.ruleSet && rules.ruleSet !== oldRules?.ruleSet) {
        const setLabel =
          rules.ruleSet === 'j_talisar'
            ? 'J Talisar'
            : rules.ruleSet === 'none'
              ? 'None'
              : 'Custom';
        msgs.push(`House rule set changed to ${setLabel}`);
      } else if (rules?.protectNaturalDr !== oldRules?.protectNaturalDr) {
        msgs.push(
          `Natural DR penetration immunity ${rules?.protectNaturalDr !== false ? 'enabled' : 'disabled'} (house rule)`,
        );
      } else {
        // Keys absent from older rows hold their schema default.
        const value = (row: typeof rules, key: HouseRuleKey) =>
          row?.[key] ?? HOUSE_RULE_DEFAULTS[key];
        const changed = HOUSE_RULE_DEFINITIONS.filter(
          (rule) => value(rules, rule.key) !== value(oldRules, rule.key),
        );
        const [only] = changed;
        if (changed.length === 1 && only)
          msgs.push(
            isNumberHouseRule(only)
              ? `${only.label} set to ${String(value(rules, only.key))}${only.unit}`
              : `${only.label} ${value(rules, only.key) ? 'enabled' : 'disabled'}`,
          );
        else msgs.push('House rules customized');
      }
    } else if (c.field === 'allowGmCharacterEditing') {
      msgs.push(`GM character editing ${c.newValue ? 'enabled' : 'disabled'}`);
    } else if (c.field === 'experimentalTurnTracker') {
      msgs.push(`Experimental turn tracker ${c.newValue ? 'enabled' : 'disabled'}`);
    } else if (c.field === 'experimentalActiveEffects') {
      msgs.push(`Experimental active effects ${c.newValue ? 'enabled' : 'disabled'}`);
    } else if (c.field === 'enforceAttributeCaps' || c.field === 'enforceLegalityClass') {
      msgs.push(`${label} ${c.newValue !== false ? 'enabled' : 'disabled'}`);
    } else {
      msgs.push(`${label} ${displayValue(c.oldValue)} → ${displayValue(c.newValue)}`);
    }
  }
  return msgs.join('; ') || 'Campaign settings updated';
}

function summarizeMembership(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  if (op === 'insert') {
    const role = next?.role ?? 'member';
    return `Member added (${MEMBERSHIP_ROLE_LABELS[String(role)] ?? role})`;
  }
  if (op === 'delete') {
    return 'Member removed';
  }
  const changes = diffRows(old, next);
  if (changes.length === 0) return 'Membership updated';
  const c = changes[0] as FieldChange;
  if (c.field === 'role') {
    const from = MEMBERSHIP_ROLE_LABELS[String(c.oldValue)] ?? c.oldValue;
    const to = MEMBERSHIP_ROLE_LABELS[String(c.newValue)] ?? c.newValue;
    return `Member role ${from} → ${to}`;
  }
  return describeFieldChanges('Membership', changes);
}

function summarizeLibraryTrait(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'trait';
  if (op === 'insert') return `Added library trait ${name}`;
  if (op === 'delete') return `Removed library trait ${old?.name ?? ''}`;
  return describeFieldChanges(`Library trait ${name}`, diffRows(old, next));
}

function summarizeLibrarySkill(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'skill';
  if (op === 'insert') return `Added library skill ${name}`;
  if (op === 'delete') return `Removed library skill ${old?.name ?? ''}`;
  return describeFieldChanges(`Library skill ${name}`, diffRows(old, next));
}

function summarizeLibrarySpell(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'spell';
  if (op === 'insert') return `Added library spell ${name}`;
  if (op === 'delete') return `Removed library spell ${old?.name ?? ''}`;
  return describeFieldChanges(`Library spell ${name}`, diffRows(old, next));
}

function summarizeLibraryLanguage(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'language';
  if (op === 'insert') return `Added library language ${name}`;
  if (op === 'delete') return `Removed library language ${old?.name ?? ''}`;
  return `Library language ${name} updated`;
}

function summarizeLibraryTechnique(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'technique';
  if (op === 'insert') return `Added library technique ${name}`;
  if (op === 'delete') return `Removed library technique ${old?.name ?? ''}`;
  return `Library technique ${name} updated`;
}

function summarizeLibraryStyle(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'style';
  if (op === 'insert') return `Added style ${name}`;
  if (op === 'delete') return `Removed style ${old?.name ?? ''}`;
  return `Style ${name} updated`;
}

function summarizeLibraryItem(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'item';
  if (op === 'insert') return `Added library item ${name}`;
  if (op === 'delete') return `Removed library item ${old?.name ?? ''}`;
  return describeFieldChanges(`Library item ${name}`, diffRows(old, next));
}

function summarizeLibraryEnchantment(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const name = next?.name ?? old?.name ?? 'enchantment';
  if (op === 'insert') return `Added library enchantment ${name}`;
  if (op === 'delete') return `Removed library enchantment ${old?.name ?? ''}`;
  return describeFieldChanges(`Library enchantment ${name}`, diffRows(old, next));
}

/** "4 × Healing potion" or "Travel chest and 6 contained items". */
function sharedGearRowLabel(
  row: Record<string, unknown> | null,
  quantity = Number(row?.quantity ?? 1),
): string {
  const label = sharedGearLabel(String(row?.name ?? 'item'), quantity);
  const contents = (row?.details as { contents?: unknown } | null | undefined)?.contents;
  const count = Array.isArray(contents) ? contents.length : 0;
  if (count === 0) return label;
  return `${label} and ${count} contained ${count === 1 ? 'item' : 'items'}`;
}

type GearTransfer = { characterName: string | null };

function summarizeSharedGear(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
  transfer?: GearTransfer | null,
): string {
  if (transfer) {
    const name = transfer.characterName;
    if (op === 'insert') {
      return `Gave ${sharedGearRowLabel(next)}${name ? ` from ${name}` : ''} to group gear`;
    }
    const moved = Number(old?.quantity) - Number(next?.quantity ?? 0);
    return `Took ${sharedGearRowLabel(old, moved)} from group gear${name ? ` for ${name}` : ''}`;
  }
  if (op === 'insert') return `Added ${sharedGearRowLabel(next)} to group gear`;
  if (op === 'delete') return `Removed ${sharedGearRowLabel(old)} from group gear`;
  const name = next?.name ?? old?.name ?? 'item';
  const changes = diffRows(old, next);
  const c = changes[0];
  if (!c) return `Group gear ${name} updated`;
  if (c.field === 'quantity') return `${name} quantity ${c.oldValue} → ${c.newValue}`;
  if (c.field === 'name') return `Renamed ${c.oldValue} to ${c.newValue} in group gear`;
  if (c.field === 'weightLbs') return `${name} unit weight ${c.oldValue} → ${c.newValue} lb`;
  if (c.field === 'cost') return `${name} unit cost $${c.oldValue} → $${c.newValue}`;
  if (c.field === 'notes') return `${name} notes updated`;
  return describeFieldChanges(`Group gear ${name}`, changes);
}

function summarizeAdventureLog(
  op: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown> | null,
): string {
  const title = next?.title ?? old?.title ?? 'entry';
  if (op === 'insert') return `Posted session log: ${title}`;
  if (op === 'delete') return `Deleted session log: ${old?.title ?? ''}`;
  const changes = diffRows(old, next);
  if (changes.length === 0) return 'Log entry updated';
  const c = changes[0] as FieldChange;
  if (c.field === 'title') return `Log renamed to: ${c.newValue}`;
  if (c.field === 'body') return `Log ${title} content updated`;
  if (c.field === 'visibility') return `Log ${title} visibility → ${c.newValue}`;
  return describeFieldChanges(`Log ${title}`, changes);
}

// ---------- public API ----------

export interface SummarizedEvent {
  summary: string;
  changes: FieldChange[];
}

type Row = Record<string, unknown> | null;
type EventSummarizer = (
  op: string,
  oldRow: Row,
  newRow: Row,
  gearTransfer?: GearTransfer | null,
) => string;

/** Each history entity has exactly one formatter; new classes register here. */
const EVENT_SUMMARIZERS = {
  character: summarizeCharacter,
  character_trait: summarizeCharacterTrait,
  character_skill: summarizeCharacterSkill,
  character_spell: summarizeCharacterSpell,
  character_language: summarizeCharacterLanguage,
  character_technique: summarizeCharacterTechnique,
  character_inventory: summarizeInventory,
  character_combat: summarizeCombat,
  character_loadout: summarizeLoadout,
  character_build_application: summarizeBuildApplication,
  campaign: summarizeCampaign,
  campaign_membership: summarizeMembership,
  campaign_shared_item: summarizeSharedGear,
  campaign_library_source: (op, old, next) =>
    op === 'insert'
      ? `Added library source ${next?.name}`
      : op === 'delete'
        ? `Removed library source ${old?.name}`
        : describeFieldChanges(`Library source ${next?.name}`, diffRows(old, next)),
  campaign_library_modifier: (op, old, next) =>
    op === 'insert'
      ? `Added library modifier ${next?.name}`
      : op === 'delete'
        ? `Removed library modifier ${old?.name}`
        : describeFieldChanges(`Library modifier ${next?.name}`, diffRows(old, next)),
  campaign_library_trait: summarizeLibraryTrait,
  campaign_library_skill: summarizeLibrarySkill,
  campaign_library_spell: summarizeLibrarySpell,
  campaign_library_item: summarizeLibraryItem,
  campaign_library_language: summarizeLibraryLanguage,
  campaign_library_technique: summarizeLibraryTechnique,
  campaign_library_style: summarizeLibraryStyle,
  campaign_library_race: (op, oldRow, newRow) =>
    op === 'insert'
      ? `Added library race ${newRow?.name}`
      : op === 'delete'
        ? `Removed library race ${oldRow?.name}`
        : describeFieldChanges('Library race', diffRows(oldRow, newRow)),
  campaign_library_build_template: (op, oldRow, newRow) =>
    op === 'insert'
      ? `Added build template ${newRow?.name}`
      : op === 'delete'
        ? `Removed build template ${oldRow?.name}`
        : describeFieldChanges(`Build template ${newRow?.name}`, diffRows(oldRow, newRow)),
  campaign_library_active_effect: (op, oldRow, newRow) =>
    op === 'insert'
      ? `Added active effect definition ${newRow?.name}`
      : op === 'delete'
        ? `Removed active effect definition ${oldRow?.name}`
        : describeFieldChanges('Library active effect', diffRows(oldRow, newRow)),
  campaign_library_enchantment: summarizeLibraryEnchantment,
  campaign_library_maneuver: (op, old, next) => {
    const name = next?.name ?? old?.name ?? 'maneuver';
    if (op === 'insert') return `Added library maneuver ${name}`;
    if (op === 'delete') return `Removed library maneuver ${name}`;
    return describeFieldChanges(`Library maneuver ${name}`, diffRows(old, next));
  },
  adventure_log: summarizeAdventureLog,
} satisfies Record<EntityClass, EventSummarizer>;

/** Compute a one-line summary and structured field-level diff from a raw history row. */
export function summarizeEvent(event: {
  entityClass: string;
  op: string;
  oldRow?: Record<string, unknown> | null;
  newRow?: Record<string, unknown> | null;
  gearTransfer?: GearTransfer | null;
}): SummarizedEvent {
  const { entityClass, op } = event;
  // Normalize snake_case column names from the jsonb snapshot to the
  // camelCase the summarizers expect (see camelizeRow).
  const oldRow = camelizeRow(event.oldRow);
  const newRow = camelizeRow(event.newRow);
  const changes = diffRows(oldRow, newRow);
  const formatter = (EVENT_SUMMARIZERS as Record<string, EventSummarizer>)[entityClass];
  const summary = formatter?.(op, oldRow, newRow, event.gearTransfer) ?? `${entityClass} ${op}`;
  return { summary, changes };
}

export { groupIntoBatches, type HistoryGroup } from './groupBatches.ts';
