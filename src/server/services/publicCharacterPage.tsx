import {
  type CSSProperties,
  type ReactNode,
  createContext,
  createElement,
  useContext,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MANEUVERS } from '../../shared/constants/combat.ts';
import { locationLabel } from '../../shared/constants/hitLocations.ts';
import { MANA_LEVEL_LABELS } from '../../shared/constants/magic.ts';
import { formatAmmoWeight } from '../../shared/domain/ammoWeight.ts';
import { characterCombatAdjustments } from '../../shared/domain/combatAdjustments.ts';
import { conditionLabel } from '../../shared/domain/conditions.ts';
import {
  effectiveDodge,
  skillDisplayName,
  skillReferenceDisplayName,
} from '../../shared/domain/defenseCalc.ts';
import { effectiveMove } from '../../shared/domain/encumbrance.ts';
import { formatEquipmentRatings } from '../../shared/domain/equipmentRatings.ts';
import { type LedgerRow, buildInventoryLedger } from '../../shared/domain/inventoryLedger.ts';
import { raceName } from '../../shared/domain/race.ts';
import { formatRangedRange } from '../../shared/domain/rangedRange.ts';
import {
  type SituationSheet,
  rollSituationsOf,
  standingText,
} from '../../shared/domain/rollSituations.ts';
import { characterCanCast } from '../../shared/domain/spellCalc.ts';
import { formatSpellClasses } from '../../shared/domain/spellClassText.ts';
import { weaponModes } from '../../shared/domain/weaponModes.ts';
import { formatEquipmentNumber, formatSigned } from '../../shared/format/number.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import type { InventoryItemOut } from '../../shared/schemas/inventory.ts';
import { FLUENCY_LABELS } from '../../shared/schemas/language.ts';
import { TECHNIQUE_DIFFICULTY_LABELS } from '../../shared/schemas/technique.ts';
import { type SummaryInput, buildCharacterSheet } from './characterSummary.ts';
import { collectMarkdownSources, renderMarkdownSources } from './publicCharacterMarkdown.ts';
import { navigationScript, styles } from './publicCharacterStyles.ts';

export { publicShareCsp } from './publicCharacterStyles.ts';

const MarkdownContext = createContext<ReadonlyMap<string, string>>(new Map());

/** Sanitized Markdown, prepared before rendering; a `<div>` because it may hold blocks. */
function Md({ source }: { source: string | null | undefined }) {
  const html = useContext(MarkdownContext).get(source ?? '');
  if (!html) return null;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: Output of the shared sanitizing Markdown pipeline, which escapes raw HTML and strips unsafe URLs.
  return <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />;
}

function Document({
  title,
  children,
  enhance = false,
}: { title: string; children: ReactNode; enhance?: boolean }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow, noarchive" />
        <title>{title}</title>
        <style>{styles}</style>
      </head>
      <body>
        <main>{children}</main>
        {enhance && (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: Fixed script, authorized by its CSP hash.
          <script dangerouslySetInnerHTML={{ __html: navigationScript }} />
        )}
      </body>
    </html>
  );
}

function serialize(page: ReactNode): string {
  // Complete HTML in both modes; no hydration state or client bundle.
  return `<!doctype html>${renderToStaticMarkup(page)}`;
}

type Value = string | number | null | undefined | false;
type Fact = readonly [label: string, value: Value];

const present = (value: Value): value is string | number =>
  value != null && value !== '' && value !== false;

/** `standingText` puts what situations would make of a value after it, past a semicolon. */
function standingParts(value: string): [string, string] {
  const at = value.indexOf('; ');
  return at < 0 ? [value, ''] : [value.slice(0, at), value.slice(at + 2)];
}

/** The saved number stands out; what a situation would make of it reads under it. */
function statValue(value: Fact[1]) {
  if (typeof value !== 'string') return value;
  const [base, rest] = standingParts(value);
  if (!rest) return base;
  return (
    <>
      {base}
      <span className="sr">; </span>
      <small className="alt">{rest}</small>
    </>
  );
}

function Stats({ items, small = false }: { items: readonly Fact[]; small?: boolean }) {
  const shown = items.filter(([, value]) => present(value));
  if (shown.length === 0) return null;
  return (
    <dl className={small ? 'stats small' : 'stats'}>
      {shown.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{statValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A wrapping "Label value · Label value" line. A blank label renders the value alone. */
function Runs({
  items,
}: { items: readonly (readonly [label: string, value: ReactNode | Value])[] }) {
  const shown = items.filter(([, value]) => value != null && value !== '' && value !== false);
  if (shown.length === 0) return null;
  return (
    <p className="line runs">
      {shown.map(([label, value]) => (
        <span key={`${label}:${String(value)}`}>
          {label ? <span className="k">{label} </span> : null}
          {value}
        </span>
      ))}
    </p>
  );
}

const pounds = (weight: number) => `${formatEquipmentNumber(weight)} lb`;
const money = (value: number) => `$${formatEquipmentNumber(value)}`;
const pts = (points: number) => String(points);

function SectionHead({
  id,
  title,
  count,
}: { id: string; title: string; count?: string | undefined }) {
  return (
    <div className="sec-head">
      <h2 id={`${id}-heading`}>{title}</h2>
      {count ? <span className="muted">{count}</span> : null}
    </div>
  );
}

interface Column {
  label: string;
  num?: boolean;
  /** Hidden on narrow screens; its value then appears under the name. */
  wide?: boolean;
}

interface EntryRow {
  key: string;
  name: ReactNode;
  /** Always shown under the name. */
  sub?: ReactNode;
  /** Narrow screens only: the values of this row's wide columns. */
  compact?: readonly (string | null | undefined | false)[];
  cells: readonly ReactNode[];
  detail?: ReactNode;
}

function EntryTable({
  nameLabel,
  columns,
  rows,
}: { nameLabel: string; columns: readonly Column[]; rows: readonly EntryRow[] }) {
  const cls = (column: Column) =>
    [column.num ? 'num' : '', column.wide ? 'wide' : ''].filter(Boolean).join(' ') || undefined;
  return (
    <table className="sheet">
      <thead>
        <tr>
          <th scope="col">{nameLabel}</th>
          {columns.map((column) => (
            <th key={column.label} scope="col" className={cls(column)}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      {rows.map((row) => {
        const compact = (row.compact ?? []).filter(Boolean).join(' · ');
        return (
          <tbody key={row.key}>
            <tr className="entry">
              <th scope="row">
                {row.name}
                {row.sub ? <span className="meta">{row.sub}</span> : null}
                {compact ? <span className="compact meta">{compact}</span> : null}
              </th>
              {columns.map((column, index) => (
                <td key={column.label} className={cls(column)}>
                  {row.cells[index]}
                </td>
              ))}
            </tr>
            {row.detail ? (
              <tr className="detail">
                <td colSpan={columns.length + 1}>{row.detail}</td>
              </tr>
            ) : null}
          </tbody>
        );
      })}
    </table>
  );
}

function Collection({
  id,
  title,
  count,
  empty,
  intro,
  children,
}: {
  id: string;
  title: string;
  count: number;
  empty: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`}>
      <SectionHead
        id={id}
        title={title}
        count={count ? `${count} ${count === 1 ? 'entry' : 'entries'}` : undefined}
      />
      {intro ? <p className="muted intro">{intro}</p> : null}
      {count ? children : <p className="muted">{empty}</p>}
    </section>
  );
}

const dash = '—';
const levelCell = (level: number | null | undefined, known: boolean) =>
  !known ? 'Unavailable' : (level ?? dash);

/** Anyone with the link can ask for the page, so its longest calculation has an end. */
const MOST_SITUATIONS = 40;

function Overview({ detail, known }: { detail: SituationSheet; known: boolean }) {
  const { derived, combat, points, encumbrance, earnedPoints } = detail;
  const currentHp = combat?.currentHp ?? derived.hp;
  const currentFp = combat?.currentFp ?? derived.fp;
  const adjustments = known ? characterCombatAdjustments(detail) : null;
  const dodge = known
    ? standingText(
        detail,
        (sheet) =>
          characterCombatAdjustments(sheet).defense(
            'dodge',
            effectiveDodge(sheet.derived.dodge, sheet.encumbrance.dodgePenalty),
          ),
        { most: MOST_SITUATIONS },
      )
    : null;
  const move = known ? effectiveMove(derived.basicMove, encumbrance) : null;
  const currentMove = move == null ? null : (adjustments?.movement(move) ?? null);
  const stat = (value: string | number) => (known ? value : 'Unavailable');
  // Nothing here can be pressed, so each number says what a situation would make of it.
  const standing = (
    value: (sheet: CharacterDetail) => number,
    print: (value: number) => string = String,
  ) => (known ? standingText(detail, value, { print, most: MOST_SITUATIONS }) : 'Unavailable');
  /** Left out while it is nothing and no situation would change that. */
  const bonus = (value: (sheet: CharacterDetail) => number) => {
    const text = known
      ? standingText(detail, value, { print: formatSigned, most: MOST_SITUATIONS })
      : null;
    return text === formatSigned(0) ? null : text;
  };
  const maneuver = combat?.maneuver;
  const maneuverLabel = maneuver
    ? (MANEUVERS.find((m) => m.id === maneuver)?.label ?? conditionLabel(maneuver))
    : null;
  const racial = detail.race?.snapshot;
  return (
    <section id="overview" aria-labelledby="overview-heading">
      <SectionHead id="overview" title="Overview" />
      {known ? null : (
        <p className="intro">
          {detail.libraryEffectsKnown === false ? 'Linked rules are unavailable. ' : null}
          {detail.houseRulesKnown === false ? 'Campaign house rules are unavailable. ' : null}
          Affected statistics and levels are unavailable.
        </p>
      )}
      <div className="ov">
        <div>
          <h3>Attributes</h3>
          <Stats
            items={[
              ['ST', standing((sheet) => sheet.derived.effectiveSt)],
              ['DX', standing((sheet) => sheet.derived.effectiveDx)],
              ['IQ', standing((sheet) => sheet.derived.effectiveIq)],
              ['HT', standing((sheet) => sheet.derived.effectiveHt)],
              ['Will', standing((sheet) => sheet.derived.will)],
              ['Perception', standing((sheet) => sheet.derived.per)],
              ['Basic Speed', standing((sheet) => sheet.derived.basicSpeed)],
              ['Basic Move', standing((sheet) => sheet.derived.basicMove)],
              ['Basic Lift', stat(pounds(derived.basicLift))],
            ]}
          />
        </div>
        <div>
          <h3>Combat</h3>
          <Stats
            items={[
              [
                'HP',
                known
                  ? `${currentHp} / ${standing((sheet) => sheet.derived.hp)}`
                  : combat?.currentHp,
              ],
              [
                'FP',
                known
                  ? `${currentFp} / ${standing((sheet) => sheet.derived.fp)}`
                  : combat?.currentFp,
              ],
              ['Dodge before DB', dodge ?? 'Unavailable'],
              ['Thrust', stat(derived.thrust)],
              ['Swing', stat(derived.swing)],
              ['Innate DR', standing((sheet) => sheet.derived.traitDr)],
              ['Parry bonus', bonus((sheet) => sheet.derived.parryMod)],
              ['Block bonus', bonus((sheet) => sheet.derived.blockMod)],
              ['Fright Check', bonus((sheet) => sheet.derived.frightCheckMod)],
            ]}
          />
          <div className="status">
            <Stats
              small
              items={[
                ['Posture', combat ? conditionLabel(combat.posture) : null],
                ['Maneuver', maneuverLabel],
                [
                  'Conditions',
                  [
                    ...(combat?.conditions ?? []).map(conditionLabel),
                    ...detail.situations.flatMap(({ active, label }) => (active ? [label] : [])),
                  ].join(', '),
                ],
                ['Current Move', currentMove !== move ? currentMove : null],
              ]}
            />
            {adjustments?.notes.length ? (
              <p className="muted">{adjustments.notes.join(' · ')}</p>
            ) : null}
          </div>
        </div>
      </div>
      <div className="strip">
        <h3>Encumbrance</h3>
        <Stats
          items={[
            ['Carried weight', pounds(encumbrance.playerWeightLbs)],
            ['Encumbrance', stat(encumbrance.label)],
            ['Move with load', move ?? 'Unavailable'],
            ['Dodge penalty', stat(formatSigned(encumbrance.dodgePenalty, { zero: 'plain' }))],
          ]}
        />
      </div>
      <div className="strip">
        <h3>Points</h3>
        <Stats
          items={[
            ['Total', points.total],
            ['Available', points.unspent === 0 ? null : points.unspent],
            ['Earned', earnedPoints || null],
          ]}
        />
        <Stats
          small
          items={[
            ['Race', points.race],
            ['Attributes', points.attributes],
            ['Secondary', points.secondary],
            ['Advantages', points.advantages],
            ['Disadvantages', points.disadvantages],
            ['Quirks', points.quirks],
            ['Skills', points.skills],
            ['Techniques', points.techniques],
            ['Languages', points.languages],
            ['Spells', points.spells],
          ]}
        />
      </div>
      {detail.appearance?.trim() ? (
        <div className="strip">
          <h3>Description</h3>
          <Md source={detail.appearance} />
        </div>
      ) : null}
      {racial && (racial.description?.trim() || racial.features.length) ? (
        <div className="strip">
          <h3>Race</h3>
          <Md source={racial.description} />
          {racial.features.length ? (
            <ul className="prose">
              {racial.features.map((feature, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Static HTML never reconciles these unkeyed strings.
                <li key={`${feature}:${index}`}>{feature}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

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
    </>
  );
}

const DEEP_NESTING = 4;

function InventoryRow({
  row,
  tableId,
  index,
  enforceLegalityClass,
}: {
  row: LedgerRow<InventoryItemOut>;
  tableId: string;
  index: number;
  enforceLegalityClass: boolean;
}) {
  const { item, depth, contents } = row;
  const id = `${tableId}-${index}`;
  const style = { '--depth': depth } as CSSProperties;
  const reduction = item.effectiveWeightReductionPercent ?? item.weightReductionPercent;
  const each =
    item.quantity !== 1 ? `${pounds(item.weightLbs)} each · ${money(item.cost)} each` : null;
  const loadDiffers =
    contents && row.onPlayer && Math.abs(contents.rawLbs - contents.rowLbs) > 0.004;
  const summary = contents ? (
    <Runs
      items={[
        [
          '',
          contents.entries === 0
            ? 'Empty'
            : `Contents: ${contents.entries} ${contents.entries === 1 ? 'entry' : 'entries'}`,
        ],
        ['', contents.entries > 0 ? `${pounds(contents.rawLbs)} raw` : null],
        ['', loadDiffers ? `${pounds(contents.rowLbs)} load` : null],
        ['Hideaway capacity', item.hideawayCapacityLbs ? pounds(item.hideawayCapacityLbs) : null],
        ['Weight reduction', reduction ? `${reduction}%` : null],
      ]}
    />
  ) : null;
  const hasMechanics = Boolean(
    item.armor ||
      item.weaponData ||
      item.powerstoneData ||
      item.magicItemData ||
      item.enchantments.length,
  );
  const ratings = formatEquipmentRatings(item, enforceLegalityClass);
  const deep = depth > DEEP_NESTING;
  const hasDetail = Boolean(summary || hasMechanics || ratings || item.notes?.trim() || deep);
  const compact = `Qty ${item.quantity} · ${pounds(row.weightLbs)} · ${money(row.costTotal)}`;
  return (
    <tbody className={depth === 0 ? 'root-start' : undefined}>
      <tr className="entry">
        <th scope="row" id={id} style={style}>
          {depth > 0 ? (
            <span className="elbow" aria-hidden="true">
              {row.lastSibling ? '└─' : '├─'}
            </span>
          ) : null}
          {item.name}
          {depth > 0 ? <span className="sr">, inside {row.parentName}</span> : null}
          {row.equipped ? <span className="tag"> · Equipped</span> : null}
          {each ? <span className="meta">{each}</span> : null}
          <span className="compact meta">{compact}</span>
        </th>
        <td className="num wide">{item.quantity}</td>
        <td className="num wide">{formatEquipmentNumber(row.weightLbs)}</td>
        <td className="num wide">{formatEquipmentNumber(row.costTotal)}</td>
      </tr>
      {hasDetail ? (
        <tr className="detail">
          <td colSpan={4} headers={id} style={style}>
            {summary}
            {deep ? (
              <p className="line muted">
                Inside: {row.parentName} · Depth {depth}
              </p>
            ) : null}
            {ratings && <p className="line">{ratings}</p>}
            {hasMechanics && <ItemMechanics item={item} />}
            <Md source={item.notes} />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

function Equipment({ detail }: { detail: CharacterDetail }) {
  const items = detail.inventory;
  const groups = buildInventoryLedger(items);
  const cost = groups.reduce((total, group) => total + group.costTotal, 0);
  return (
    <Collection
      id="equipment"
      title="Equipment"
      count={items.length}
      empty="No equipment."
      intro="Wt is each item's own load: carried items count their reduced weight, stashed items their full weight. Container costs include their contents."
    >
      <p className="line">
        <strong>{pounds(detail.encumbrance.playerWeightLbs)}</strong> carried ·{' '}
        <strong>{money(cost)}</strong> total value
      </p>
      {groups.map((group, groupIndex) => {
        const tableId = `inv${groupIndex}`;
        return (
          <table key={group.key} className="sheet inv">
            <caption>
              {group.title}
              <span className="muted">
                {' '}
                · {pounds(group.weightLbs)}
                {group.onPlayer ? ' load' : ''} · {money(group.costTotal)}
              </span>
              {group.unresolved ? (
                <span className="meta">
                  These containers contain each other, so their totals are not shown.
                </span>
              ) : null}
            </caption>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col" className="num wide">
                  Qty
                </th>
                <th scope="col" className="num wide">
                  Wt (lb)
                </th>
                <th scope="col" className="num wide">
                  Cost ($)
                </th>
              </tr>
            </thead>
            {group.rows.map((row, index) => (
              <InventoryRow
                key={row.item.id}
                row={row}
                tableId={tableId}
                index={index}
                enforceLegalityClass={detail.enforceLegalityClass !== false}
              />
            ))}
          </table>
        );
      })}
    </Collection>
  );
}

function CharacterSheet({
  detail,
  portraitUrl,
  plainHtml,
}: {
  detail: SituationSheet;
  portraitUrl: string | null;
  plainHtml: boolean;
}) {
  const { race, traits, skills, techniques, languages, spells } = detail;
  const racial = race?.snapshot;
  // Mechanically complete racial skills are already projected into detail.skills.
  const racialReferences = detail.racialSkills?.filter(
    (skill) => !skill.attribute || !skill.difficulty,
  );
  const known = detail.libraryEffectsKnown !== false && detail.houseRulesKnown !== false;
  const skillLevel = (skill: CharacterDetail['skills'][number]) => {
    const text = known
      ? standingText(
          detail,
          (sheet) => sheet.skills.find(({ id }) => id === skill.id)?.effectiveLevel ?? null,
          // "11 mounted" would promise a roll against 11 where the skill itself takes 3 off.
          { most: MOST_SITUATIONS, except: rollSituationsOf(skill) },
        )
      : null;
    return known ? (text ?? dash) : 'Unavailable';
  };
  const spellLevelsKnown = known && detail.manaLevelKnown;
  let spellIntro: string | undefined;
  if (spells.length) {
    if (!detail.manaLevelKnown) spellIntro = 'Mana unavailable';
    else {
      const mana = MANA_LEVEL_LABELS[detail.manaLevel];
      spellIntro = characterCanCast(detail) ? mana : `${mana} · Cannot cast in current mana`;
    }
  }

  const traitRows: EntryRow[] = [
    ...traits.map((trait) => ({
      key: trait.id,
      name: trait.name,
      sub: trait.variantName,
      compact: [conditionLabel(trait.kind)],
      cells: [conditionLabel(trait.kind), trait.level ?? dash, pts(trait.points)],
      detail:
        trait.modifiers.length || trait.notes?.trim() ? (
          <>
            {trait.modifiers.map((modifier, index) => (
              <div key={`${modifier.name}:${index}`} className="mod">
                <Runs
                  items={[
                    ['', <strong key="n">{modifier.name}</strong>],
                    [
                      '',
                      `${conditionLabel(modifier.category)} ${formatSigned(modifier.costValue)}${modifier.costType === 'percent' ? '%' : ' pts'}`,
                    ],
                  ]}
                />
                <Md source={modifier.description} />
              </div>
            ))}
            <Md source={trait.notes} />
          </>
        ) : null,
    })),
    ...(racial?.traits ?? []).map((trait) => ({
      key: `race:${trait.key}`,
      name: trait.name,
      sub: `Racial ${conditionLabel(trait.kind).toLowerCase()}`,
      compact: [conditionLabel(trait.kind)],
      cells: [conditionLabel(trait.kind), trait.level ?? dash, dash],
      detail: trait.description?.trim() ? <Md source={trait.description} /> : null,
    })),
  ];

  const skillRows: EntryRow[] = [
    ...skills.map((skill) => {
      const [level, otherwise] = standingParts(String(skillLevel(skill)));
      return {
        key: skill.id,
        name: skillDisplayName(skill.name, skill.specialization),
        sub:
          [
            skill.racialTrainingPoints
              ? `${pts(skill.racialTrainingPoints)} racial training points`
              : skill.raceGranted
                ? 'Racial'
                : null,
            otherwise,
          ]
            .filter(Boolean)
            .join(' · ') || null,
        compact: [
          `${skill.attribute}/${skill.difficulty}`,
          skill.techLevel == null ? null : `TL ${skill.techLevel}`,
        ],
        cells: [
          `${skill.attribute}/${skill.difficulty}`,
          skill.techLevel ?? dash,
          level,
          skill.raceGranted ? dash : pts(skill.points),
        ],
        detail: skill.notes?.trim() ? <Md source={skill.notes} /> : null,
      };
    }),
    ...(racialReferences ?? []).map((skill) => ({
      key: `race:${skill.key}`,
      name: skillDisplayName(skill.name, skill.specialization),
      sub: 'Racial training',
      compact: [skill.techLevel == null ? null : `TL ${skill.techLevel}`],
      cells: [
        dash,
        skill.techLevel ?? dash,
        levelCell(skill.effectiveLevel, known),
        pts(skill.points),
      ],
      detail: skill.description?.trim() ? <Md source={skill.description} /> : null,
    })),
  ];

  const techniqueRows: EntryRow[] = techniques.map((technique) => {
    const defaults = `${skillReferenceDisplayName(technique.defaultSkillName)}${technique.defaultModifier ? ` ${formatSigned(technique.defaultModifier)}` : ''}`;
    return {
      key: technique.id,
      name: technique.name,
      compact: [`Defaults to ${defaults}`, TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty]],
      cells: [
        defaults,
        TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty],
        levelCell(technique.level, known),
        pts(technique.points),
      ],
      detail: technique.notes?.trim() ? <Md source={technique.notes} /> : null,
    };
  });

  const languageRows: EntryRow[] = languages.map((language) => ({
    key: language.id,
    name: language.name,
    compact: [
      `Spoken: ${FLUENCY_LABELS[language.spokenFluency]}`,
      `Written: ${FLUENCY_LABELS[language.writtenFluency]}`,
    ],
    cells: [
      FLUENCY_LABELS[language.spokenFluency],
      FLUENCY_LABELS[language.writtenFluency],
      pts(language.points),
    ],
    detail: language.notes?.trim() ? <Md source={language.notes} /> : null,
  }));

  const spellRows: EntryRow[] = spells.map((spell) => {
    const spellClassText = formatSpellClasses(spell.spellClasses);
    const classLabel = spellClassText ? `Class: ${spellClassText}` : null;
    const resolved = spellLevelsKnown && spell.level != null;
    const baseCost =
      resolved && spell.effectiveCost !== spell.baseEnergyCost ? spell.baseEnergyCost : null;
    const baseUpkeep =
      !resolved || spell.maintenanceCost !== spell.effectiveMaintenanceCost
        ? spell.maintenanceCost
        : null;
    const cost = resolved ? spell.effectiveCost : `Base ${spell.baseEnergyCost}`;
    const upkeep =
      resolved && spell.effectiveMaintenanceCost != null ? spell.effectiveMaintenanceCost : dash;
    const hasDetail =
      spell.resistedBy != null ||
      spell.castingTime ||
      spell.duration ||
      spell.prerequisites ||
      baseCost != null ||
      baseUpkeep != null ||
      spell.notes?.trim();
    return {
      key: spell.id,
      name: spell.name,
      compact: [
        spell.college,
        classLabel,
        `IQ/${spell.difficulty}`,
        `Cost ${cost}`,
        upkeep === dash ? null : `Upkeep ${upkeep}`,
      ],
      cells: [
        classLabel ? (
          <>
            {spell.college}
            <span key="class" className={spell.college ? 'meta' : undefined}>
              {classLabel}
            </span>
          </>
        ) : (
          spell.college
        ),
        `IQ/${spell.difficulty}`,
        spell.level == null ? 'Unlearned' : levelCell(resolved ? spell.level : null, true),
        cost,
        upkeep,
        pts(spell.points),
      ],
      detail: hasDetail ? (
        <>
          {spell.resistedBy != null && (
            <p className="line" style={{ whiteSpace: 'pre-wrap' }}>
              Resisted by: {spell.resistedBy}
            </p>
          )}
          <Runs
            items={[
              ['Casting time', spell.castingTime],
              ['Duration', spell.duration],
              ['Base cost', baseCost],
              ['Base upkeep', baseUpkeep],
            ]}
          />
          {spell.prerequisites?.trim() ? (
            <>
              <p className="line runs">
                <span className="k">Prerequisites</span>
              </p>
              <Md source={spell.prerequisites} />
            </>
          ) : null}
          <Md source={spell.notes} />
        </>
      ) : null,
    };
  });

  const spellColumns: Column[] = [
    { label: 'College', wide: true },
    { label: 'Diff', wide: true },
    { label: 'Level', num: true },
    { label: 'Cost', num: true, wide: true },
    { label: 'Upkeep', num: true, wide: true },
    { label: 'Pts', num: true },
  ];

  return (
    <Document title={`${detail.name} — Sunbolt character sheet`} enhance={!plainHtml}>
      <header className="top">
        {portraitUrl ? (
          <img
            className="portrait"
            alt="Character portrait"
            src={portraitUrl}
            width="72"
            height="72"
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ) : null}
        <div>
          <p className="kicker">Sunbolt · Read-only · Refresh for the latest saved sheet</p>
          <h1>{detail.name}</h1>
          <dl className="idfacts">
            {(
              [
                ['Race', raceName(race)],
                ['Age', detail.age],
                ['Birthdate', detail.birthdate],
                ['Height', detail.height],
                ['Weight', detail.weight],
                ['TL', detail.techLevel],
              ] as const
            )
              .filter(([, value]) => present(value))
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
        </div>
      </header>
      <nav id="sheet-navigation" aria-label="Character sheet sections">
        <a href="#overview">Overview</a>
        <a href="#traits">Traits</a>
        <a href="#skills">Skills</a>
        <a href="#techniques">Techniques</a>
        <a href="#languages">Languages</a>
        <a href="#spells">Spells</a>
        <a href="#equipment">Equipment</a>
        {!plainHtml && <a href="?view=html">Plain HTML</a>}
      </nav>
      {createElement(
        'share-sections',
        null,
        <Overview detail={detail} known={known} />,
        <Collection id="traits" title="Traits" count={traitRows.length} empty="No traits.">
          <EntryTable
            nameLabel="Trait"
            columns={[
              { label: 'Kind', wide: true },
              { label: 'Level', num: true },
              { label: 'Pts', num: true },
            ]}
            rows={traitRows}
          />
        </Collection>,
        <Collection id="skills" title="Skills" count={skillRows.length} empty="No skills.">
          <EntryTable
            nameLabel="Skill"
            columns={[
              { label: 'Attr/Diff', wide: true },
              { label: 'TL', num: true, wide: true },
              { label: 'Level', num: true },
              { label: 'Pts', num: true },
            ]}
            rows={skillRows}
          />
        </Collection>,
        <Collection
          id="techniques"
          title="Techniques"
          count={techniqueRows.length}
          empty="No techniques."
        >
          <EntryTable
            nameLabel="Technique"
            columns={[
              { label: 'Defaults to', wide: true },
              { label: 'Difficulty', wide: true },
              { label: 'Level', num: true },
              { label: 'Pts', num: true },
            ]}
            rows={techniqueRows}
          />
        </Collection>,
        <Collection
          id="languages"
          title="Languages"
          count={languageRows.length}
          empty="No languages."
        >
          <EntryTable
            nameLabel="Language"
            columns={[
              { label: 'Spoken', wide: true },
              { label: 'Written', wide: true },
              { label: 'Pts', num: true },
            ]}
            rows={languageRows}
          />
        </Collection>,
        <Collection
          id="spells"
          title="Spells"
          count={spellRows.length}
          empty="No spells."
          intro={spellIntro}
        >
          <EntryTable nameLabel="Spell" columns={spellColumns} rows={spellRows} />
        </Collection>,
        <Equipment detail={detail} />,
      )}
    </Document>
  );
}

export async function renderPublicCharacter(
  detail: SituationSheet,
  portraitUrl: string | null,
  plainHtml: boolean,
): Promise<string> {
  const markdown = await renderMarkdownSources(collectMarkdownSources(detail));
  return serialize(
    <MarkdownContext.Provider value={markdown}>
      <CharacterSheet detail={detail} portraitUrl={portraitUrl} plainHtml={plainHtml} />
    </MarkdownContext.Provider>,
  );
}

const pages = new Map<string, { readonly html: string; readonly until: number }>();
const MOST_PAGES = 100;
/** The page for one saved state of a character. It is worked out again once anything on it changes. */
export async function publicCharacterHtml(
  input: SummaryInput,
  portraitUrl: string | null,
  plainHtml: boolean,
): Promise<string> {
  const { character, traits, skills, spells, languages, techniques, inventory, combat, campaign } =
    input;
  const rows = [
    character,
    ...traits,
    ...skills,
    ...spells,
    ...languages,
    ...techniques,
    ...inventory,
    ...(combat ? [combat] : []),
    ...(campaign ? [campaign] : []),
  ];
  const key = JSON.stringify([
    plainHtml,
    portraitUrl && Bun.hash(portraitUrl).toString(36),
    rows.map(({ id, revision }) => [id, revision]),
  ]);
  const now = Date.now();
  const known = pages.get(key);
  pages.delete(key);
  const page =
    known && now < known.until
      ? known
      : {
          html: await renderPublicCharacter(buildCharacterSheet(input), portraitUrl, plainHtml),
          // Nothing is saved when a timed effect runs out.
          until: Math.min(
            ...character.activeEffects.flatMap(({ expiresAt }) => {
              const ends = expiresAt ? Date.parse(expiresAt) : 0;
              return ends > now ? [ends] : [];
            }),
          ),
        };
  // The pages read last stay.
  pages.set(key, page);
  for (const [oldest] of pages) {
    if (pages.size <= MOST_PAGES) break;
    pages.delete(oldest);
  }
  return page.html;
}

const unavailablePage = serialize(
  <Document title="Character sheet unavailable — Sunbolt">
    <h1>Character sheet unavailable</h1>
    <p className="intro">This link no longer opens a character sheet.</p>
  </Document>,
);

export async function renderUnavailableCharacterShare(): Promise<string> {
  return unavailablePage;
}
