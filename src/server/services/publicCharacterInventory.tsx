/**
 * The Equipment section of the public sheet. One ruled table per location, each
 * item one `<tbody>`, containers before their contents. The browser view adds
 * search, filters, grouping, sorting and folding over this same markup; the
 * plain view carries no controls and is complete without script.
 */
import type { CSSProperties, ReactNode } from 'react';
import { locationLabel } from '../../shared/constants/hitLocations.ts';
import { formatAmmoWeight } from '../../shared/domain/ammoWeight.ts';
import { conditionLabel } from '../../shared/domain/conditions.ts';
import { skillReferenceDisplayName } from '../../shared/domain/defenseCalc.ts';
import { encumbranceThresholdText } from '../../shared/domain/encumbrance.ts';
import { formatEquipmentRatings } from '../../shared/domain/equipmentRatings.ts';
import {
  type EquippedBlocker,
  type LedgerGroup,
  type LedgerRow,
  buildInventoryLedger,
} from '../../shared/domain/inventoryLedger.ts';
import { INVENTORY_TYPE_LABELS, inventoryTypeLabels } from '../../shared/domain/itemCategories.ts';
import { formatRangedRange } from '../../shared/domain/rangedRange.ts';
import { weaponModes } from '../../shared/domain/weaponModes.ts';
import { formatEquipmentNumber, formatSigned } from '../../shared/format/number.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import type { InventoryItemOut } from '../../shared/schemas/inventory.ts';
import { Collection, Md, Runs, Stats, type Value, money, pounds } from './publicCharacterParts.tsx';

type Armor = NonNullable<InventoryItemOut['armor']>;

function ArmorLine({ armor }: { armor: Armor }) {
  const items: Array<readonly [string, ReactNode | Value]> = [
    ['Armor DR', armor.dr],
    ['Crushing DR', armor.drCrushing],
    ...Object.entries(armor.typedDr).map(([type, dr]): readonly [string, Value] => [
      `DR (${type})`,
      dr,
    ]),
    ['Covers', armor.locations.map(locationLabel).join(', ')],
    ['DB', armor.db],
    [
      '',
      [
        armor.flexible ? 'Flexible' : null,
        armor.concealable ? 'Concealable' : null,
        armor.frontOnly ? 'Front only' : null,
        armor.backOnly ? 'Back only' : null,
      ]
        .filter(Boolean)
        .join(', '),
    ],
  ];
  return (
    <>
      <Runs items={items} />
      <Md source={armor.notes} />
    </>
  );
}

function ItemMechanics({ item }: { item: InventoryItemOut }) {
  const { armor, weaponData, powerstoneData, magicItemData, enchantments } = item;
  return (
    <>
      {armor ? <ArmorLine armor={armor} /> : null}
      {weaponData ? (
        <>
          {weaponData.db == null ? null : (
            <Runs
              items={[
                ['Shield DB', weaponData.db],
                ['Wielded', weaponData.wieldedSide ? conditionLabel(weaponData.wieldedSide) : null],
              ]}
            />
          )}
          {weaponModes(weaponData).map((mode) => (
            <div key={mode.key} className="mode">
              <Runs
                items={[
                  ['', <strong key="n">{mode.name}</strong>],
                  ['Damage', mode.damage],
                  ['Skill', mode.skill ? skillReferenceDisplayName(mode.skill) : null],
                  ['Reach', mode.reach],
                  ['Parry', mode.parry],
                  ['Min ST', mode.stRequired],
                  ['Weapon ST', mode.weaponSt],
                  [
                    'Damage strength rule',
                    mode.strengthKind ? conditionLabel(mode.strengthKind) : null,
                  ],
                  ['Acc', mode.ranged?.acc],
                  ['Range', formatRangedRange(mode.ranged?.range)],
                  ['RoF', mode.ranged?.rof],
                  ['Shots', mode.ranged?.shots],
                  ['Ammo weight', mode.ammoWeight ? formatAmmoWeight(mode.ammoWeight) : null],
                  ['Bulk', mode.ranged?.bulk],
                  ['Recoil', mode.ranged?.recoil],
                ]}
              />
              <Md source={mode.notes} />
            </div>
          ))}
          <Md source={weaponData.notes} />
        </>
      ) : null}
      {powerstoneData ? (
        <>
          <Runs
            items={[
              [
                'Powerstone',
                `${powerstoneData.currentEnergy} / ${powerstoneData.maxEnergy} energy`,
              ],
            ]}
          />
          <Md source={powerstoneData.notes} />
        </>
      ) : null}
      {magicItemData ? (
        <>
          <Runs
            items={[
              ['Item spell', magicItemData.spellName],
              ['Power', magicItemData.spellSkillLevel],
              [
                'Energy',
                magicItemData.mode === 'continuous'
                  ? 'Always on'
                  : (magicItemData.energyCost ?? 'Not recorded'),
              ],
            ]}
          />
          <Md source={magicItemData.notes} />
        </>
      ) : null}
      {enchantments.map((enchantment, index) => (
        <div key={`${enchantment.spellName}:${index}`}>
          <Runs
            items={[
              ['Enchantment', enchantment.spellName],
              ['Category', enchantment.category],
              ['Level', enchantment.level],
              ['Power', enchantment.spellLevel],
            ]}
          />
          <Md source={enchantment.notes} />
        </div>
      ))}
      {item.enchantmentBreakdown?.map((effect, index) => (
        <p key={`${effect.sourceName}:${index}`} className="line">
          {effect.sourceName}: {effect.target.replaceAll('_', ' ')} {formatSigned(effect.value)}
          {!effect.active
            ? ` (${effect.inactiveReason ?? 'inactive'})`
            : effect.suppressedByStacking
              ? ' (suppressed)'
              : ''}
        </p>
      ))}
    </>
  );
}

/** The app's wording for the same states. */
const BLOCKED: Record<EquippedBlocker, string> = {
  stashed: 'Unavailable while stashed.',
  quantity: 'Unavailable at quantity zero.',
  container: 'Unavailable because a container has quantity zero.',
  'missing-container': 'Unavailable because its container is missing.',
  loop: 'Unavailable because its containers contain each other.',
};

/** Past this depth a narrow screen stops indenting, so the row names its container. */
const NARROW_DEPTH = 4;
/** The same limit for wide screens and print. */
const WIDE_DEPTH = 6;

const count = (entries: number) =>
  entries === 0 ? 'Empty' : `${entries} ${entries === 1 ? 'item' : 'items'}`;

function PackageIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 1.5 14 4.5v7L8 14.5 2 11.5v-7zM2 4.5l6 3 6-3M8 7.5v7" />
    </svg>
  );
}

function ItemRow({
  row,
  anchor,
  cellId,
  controls,
  enforceLegalityClass,
}: {
  row: LedgerRow<InventoryItemOut>;
  anchor: string;
  cellId: string;
  controls: boolean;
  enforceLegalityClass: boolean;
}) {
  const { item, depth, contents, blocked } = row;
  const style = { '--depth': depth } as CSSProperties;
  const ownWeight = item.weightLbs * item.quantity;
  const ownCost = item.cost * item.quantity;
  const reduced = Math.abs(row.weightLbs - ownWeight) > 0.004;
  const lighten = item.effectiveWeightReductionPercent ?? item.weightReductionPercent;
  const ratings = formatEquipmentRatings(item, enforceLegalityClass);
  const meta = [
    item.quantity !== 1 ? `${pounds(item.weightLbs)} each · ${money(item.cost)} each` : null,
    reduced ? `Full weight ${pounds(ownWeight)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const summary = contents ? (
    <Runs
      items={[
        ['Contents', contents.entries > 0 ? pounds(contents.rawLbs) : null],
        [
          '',
          contents.entries > 0 &&
          row.onPlayer &&
          Math.abs(contents.rawLbs - contents.rowLbs) > 0.004
            ? `${pounds(contents.rowLbs)} load`
            : null,
        ],
        [
          '',
          row.costTotal > ownCost
            ? `${money(ownCost)} + ${money(row.costTotal - ownCost)} contents`
            : null,
        ],
        ['Hideaway capacity', item.hideawayCapacityLbs ? pounds(item.hideawayCapacityLbs) : null],
      ]}
    />
  ) : null;
  const mechanics = Boolean(
    item.armor ||
      item.weaponData ||
      item.powerstoneData ||
      item.magicItemData ||
      item.enchantments.length ||
      item.enchantmentBreakdown?.length,
  );
  const lightened = lighten > 0 && (item.isArmor || item.weaponData?.db != null);
  const hasDetail = Boolean(summary || ratings || mechanics || lightened || item.notes?.trim());
  const compact = `Qty ${item.quantity} · ${pounds(row.weightLbs)} · ${money(row.costTotal)}`;
  const classes = [
    'item',
    depth === 0 ? 'root-start' : '',
    contents ? 'container' : '',
    depth > NARROW_DEPTH ? 'deep-narrow' : '',
    depth > WIDE_DEPTH ? 'deep' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <tbody
      id={anchor}
      className={classes}
      data-depth={depth}
      data-types={inventoryTypeLabels(item).join('|')}
      data-equipped={row.equipped ? '' : undefined}
      data-qty={item.quantity}
      data-wt={row.weightLbs}
      data-cost={row.costTotal}
    >
      <tr className="entry">
        <th scope="row" id={cellId} style={style}>
          <span className="item-line">
            {contents && contents.entries > 0 && controls ? (
              <button type="button" className="slot fold" disabled aria-expanded="true">
                <span className="sr">Contents of {item.name}</span>
                <span className="chevron" aria-hidden="true" />
                <PackageIcon />
              </button>
            ) : (
              <span className="slot">{contents ? <PackageIcon /> : null}</span>
            )}
            <span className="item-name">{item.name}</span>
            {depth > 0 ? <span className="inside">in {row.parentName}</span> : null}
            {contents ? <span className="count">{count(contents.entries)}</span> : null}
            {row.equipped ? <span className="pill">✓ Equipped</span> : null}
            {blocked ? <span className="pill blocked">Equipped, not in effect</span> : null}
          </span>
          {blocked ? <span className="meta">{BLOCKED[blocked]}</span> : null}
          {meta ? <span className="meta">{meta}</span> : null}
          <span className="compact meta">{compact}</span>
        </th>
        <td className="num wide">{item.quantity}</td>
        <td className="num wide">{formatEquipmentNumber(row.weightLbs)}</td>
        <td className="num wide">{formatEquipmentNumber(row.costTotal)}</td>
      </tr>
      {hasDetail ? (
        <tr className="detail">
          <td colSpan={4} headers={cellId} style={style}>
            {summary}
            {ratings ? <p className="line">{ratings}</p> : null}
            {lightened ? (
              <p className="line">Lighten: {lighten}% of equipped armor or shield weight (M67).</p>
            ) : null}
            <ItemMechanics item={item} />
            <Md source={item.notes} />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

const COLUMNS = [
  { key: 'name', label: 'Item', className: undefined },
  { key: 'qty', label: 'Qty', className: 'num wide' },
  { key: 'wt', label: 'Wt (lb)', className: 'num wide' },
  { key: 'cost', label: 'Cost ($)', className: 'num wide' },
] as const;

function LocationTable({
  group,
  tableId,
  anchors,
  controls,
  enforceLegalityClass,
}: {
  group: LedgerGroup<InventoryItemOut>;
  tableId: string;
  anchors: ReadonlyMap<string, string>;
  controls: boolean;
  enforceLegalityClass: boolean;
}) {
  return (
    <table className="sheet inv">
      <caption>
        {controls && !group.onPlayer && !group.unresolved ? (
          <button type="button" className="fold-group" disabled aria-expanded="true">
            <span className="chevron" aria-hidden="true" />
            {group.title}
          </button>
        ) : (
          group.title
        )}
        <span className="muted">
          {' '}
          · {count(group.rows.length)}
          {group.unresolved
            ? null
            : ` · ${pounds(group.weightLbs)}${group.onPlayer ? ' load' : ''} · ${money(group.costTotal)}`}
        </span>
        {group.unresolved ? (
          <span className="meta">
            These containers contain each other, so their totals are not shown.
          </span>
        ) : null}
      </caption>
      <thead>
        <tr>
          {COLUMNS.map((column) => (
            <th
              key={column.key}
              scope="col"
              className={column.className}
              aria-sort={controls && column.key === 'name' ? 'ascending' : undefined}
            >
              {controls ? (
                <button type="button" data-sort={column.key} disabled>
                  {column.label}
                </button>
              ) : (
                column.label
              )}
            </th>
          ))}
        </tr>
      </thead>
      {group.rows.map((row, index) => (
        <ItemRow
          key={row.item.id}
          row={row}
          anchor={anchors.get(row.item.id) as string}
          cellId={`${tableId}-${index}`}
          controls={controls}
          enforceLegalityClass={enforceLegalityClass}
        />
      ))}
    </table>
  );
}

/** Controls appear only while the page's script is running; see `.inv-tools`. */
function Tools({ types, folds }: { types: readonly string[]; folds: boolean }) {
  return (
    <div className="inv-tools">
      <input type="search" aria-label="Filter inventory" placeholder="Filter item names…" />
      <label>
        <input type="checkbox" name="equipped" /> Equipped only
      </label>
      <label>
        Type{' '}
        <select name="type">
          <option value="">All types</option>
          {types.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input type="checkbox" name="group" /> Group by type
      </label>
      {folds ? (
        <>
          <button type="button" data-fold-all="closed">
            Collapse containers
          </button>
          <button type="button" data-fold-all="open">
            Expand containers
          </button>
        </>
      ) : null}
      <button type="button" data-clear hidden>
        Clear filters
      </button>
      <output aria-live="polite" />
    </div>
  );
}

export function Equipment({
  detail,
  known,
  plainHtml,
}: {
  detail: CharacterDetail;
  /** False when linked rules or house rules are missing, as in the Overview. */
  known: boolean;
  plainHtml: boolean;
}) {
  const items = detail.inventory;
  const controls = !plainHtml;
  const enforceLegalityClass = detail.enforceLegalityClass !== false;
  const groups = buildInventoryLedger(items);
  const rows = groups.flatMap((group) => group.rows);
  // Page-local fragment targets in reading order; item ids stay private.
  const anchors = new Map(rows.map((row, index) => [row.item.id, `item-${index + 1}`]));
  const equipped = rows.filter((row) => row.equipped);
  const present = new Set(rows.flatMap((row) => inventoryTypeLabels(row.item)));
  const cost = groups.reduce((total, group) => total + group.costTotal, 0);
  const raw = items.reduce((total, item) => total + item.weightLbs * item.quantity, 0);
  const stashed = groups.filter((group) => !group.onPlayer && !group.unresolved);
  const stashedItems = stashed.reduce((total, group) => total + group.rows.length, 0);
  const stashedWeight = stashed.reduce((total, group) => total + group.weightLbs, 0);
  const stashedCost = stashed.reduce((total, group) => total + group.costTotal, 0);
  const { encumbrance } = detail;
  const loadKnown = detail.libraryEffectsKnown !== false;
  const threshold = known ? encumbranceThresholdText(encumbrance) : null;
  return (
    <Collection
      id="equipment"
      title="Equipment"
      count={items.length}
      empty="No equipment."
      intro="Wt is each item's own load: carried items count their reduced weight, stashed items their full weight. Container costs include their contents."
    >
      <Stats
        small
        items={[
          ['Carried weight', loadKnown ? pounds(encumbrance.playerWeightLbs) : 'Unavailable'],
          ['Encumbrance', known ? encumbrance.label : 'Unavailable'],
          ['Basic Lift', loadKnown ? pounds(encumbrance.basicLift) : 'Unavailable'],
          ['All weight', pounds(raw)],
          ['Total value', money(cost)],
          [
            'Stashed',
            stashedItems
              ? `${count(stashedItems)} · ${pounds(stashedWeight)} · ${money(stashedCost)}`
              : null,
          ],
        ]}
      />
      {threshold ? <p className="muted">{threshold}</p> : null}
      <div className="eq-index">
        <h3>Equipped ({equipped.length})</h3>
        {equipped.length ? (
          <ul>
            {equipped.map((row) => (
              <li key={row.item.id}>
                <a href={`#${anchors.get(row.item.id)}`}>{row.item.name}</a>
                {row.depth > 0 ? <span className="muted"> in {row.parentName}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing equipped.</p>
        )}
      </div>
      {controls ? (
        <>
          <Tools
            types={INVENTORY_TYPE_LABELS.filter((type) => present.has(type))}
            folds={rows.some((row) => (row.contents?.entries ?? 0) > 0)}
          />
          <p className="inv-none muted">No matching items.</p>
        </>
      ) : null}
      {groups.map((group, index) => (
        <LocationTable
          key={group.key}
          group={group}
          tableId={`inv${index}`}
          anchors={anchors}
          controls={controls}
          enforceLegalityClass={enforceLegalityClass}
        />
      ))}
    </Collection>
  );
}
