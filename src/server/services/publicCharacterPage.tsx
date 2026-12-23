import { createHash } from 'node:crypto';
import { type ReactNode, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MANEUVERS } from '../../shared/constants/combat.ts';
import { locationLabel } from '../../shared/constants/hitLocations.ts';
import { MANA_LEVEL_LABELS } from '../../shared/constants/magic.ts';
import { characterCombatAdjustments } from '../../shared/domain/combatAdjustments.ts';
import { conditionLabel } from '../../shared/domain/conditions.ts';
import {
  effectiveDodge,
  skillDisplayName,
  skillReferenceDisplayName,
} from '../../shared/domain/defenseCalc.ts';
import { effectiveMove } from '../../shared/domain/encumbrance.ts';
import { inventoryAvailability } from '../../shared/domain/inventoryAvailability.ts';
import { raceName } from '../../shared/domain/race.ts';
import { formatRangedRange } from '../../shared/domain/rangedRange.ts';
import {
  type SituationSheet,
  rollSituationsOf,
  standingText,
} from '../../shared/domain/rollSituations.ts';
import { characterCanCast } from '../../shared/domain/spellCalc.ts';
import { weaponModes } from '../../shared/domain/weaponModes.ts';
import { formatEquipmentNumber, formatSigned } from '../../shared/format/number.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import type { InventoryItemOut } from '../../shared/schemas/inventory.ts';
import { FLUENCY_LABELS } from '../../shared/schemas/language.ts';
import { TECHNIQUE_DIFFICULTY_LABELS } from '../../shared/schemas/technique.ts';
import { type SummaryInput, buildCharacterSheet } from './characterSummary.ts';

// Custom element state is live-only: a browser saving the current DOM cannot
// permanently hide the other sections in a copy that no longer runs scripts.
const navigationScript = `
(() => {
  if (!globalThis.ElementInternals || !('states' in ElementInternals.prototype)) return;
  const nav = document.getElementById('sheet-navigation');
  const sections = document.querySelector('share-sections');
  const links = nav.querySelectorAll('a[href^="#"]');
  const panels = Array.from(sections.children);
  function select(moveFocus) {
    const target = document.getElementById(location.hash.slice(1));
    const panel = panels.find(section => section.contains(target)) || panels[0];
    for (const section of panels) section.toggleAttribute('data-current', section === panel);
    for (const link of links) {
      if (link.hash === '#' + panel.id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (moveFocus) {
      const destination = panel.contains(target) ? target : panel;
      const heading = destination.matches('h2') ? destination : destination.querySelector('h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
      nav.scrollIntoView({ block: 'start' });
    }
  }
  customElements.define('share-sections', class extends HTMLElement {
    constructor() {
      super();
      this.attachInternals().states.add('navigating');
    }
  });
  select(location.hash !== '');
  addEventListener('hashchange', () => select(true));
})();
`;

const scriptHash = createHash('sha256').update(navigationScript).digest('base64');
export const publicShareCsp = `default-src 'none'; script-src 'sha256-${scriptHash}'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

function SheetSections({ children }: { children: ReactNode }) {
  return createElement('share-sections', null, children);
}

const styles = `
:root {
  color-scheme: light dark;
  --paper: #f7f5ef; --panel: #fffdfa; --ink: #242a34;
  --muted: #515765; --rule: #d4d0c6; --accent: #215077;
  font: 100%/1.5 system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #161a21; --panel: #20252e; --ink: #f1eee6;
    --muted: #bdc2cd; --rule: #464d5a; --accent: #a7d4fd;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); overflow-wrap: anywhere; }
main { max-width: 62rem; margin: auto; padding: clamp(.75rem, 3vw, 2rem); }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; }
header > div { flex: 1 1 15rem; min-width: 0; }
h1, h2, h3, p, dl { margin: 0; }
h1 { font-size: clamp(1.65rem, 5vw, 2.7rem); line-height: 1.15; }
h2 { font-size: 1.25rem; margin-bottom: .65rem; }
h3 { font-size: 1rem; margin-bottom: .25rem; }
p + p { margin-top: .5rem; }
img { width: 6rem; height: 6rem; object-fit: cover; border-radius: .5rem; }
a { color: var(--accent); text-underline-offset: .18em; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
nav { display: flex; flex-wrap: wrap; gap: 0 .25rem; margin: 1rem 0; }
nav a { padding: .6rem; }
nav a[aria-current] { text-decoration-thickness: .18em; }
share-sections { display: block; }
@media screen {
  share-sections:state(navigating) > :not([data-current]) { display: none; }
}
section { margin: 1rem 0; padding: clamp(.75rem, 2.5vw, 1.25rem); background: var(--panel);
  border: 1px solid var(--rule); border-radius: .6rem; min-width: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr)); gap: 1rem; }
.grid > section { margin: 0; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr)); gap: .5rem 1rem; }
header .facts { margin-top: .75rem; }
dt, .muted { color: var(--muted); font-size: .875rem; }
dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.text { white-space: pre-wrap; }
.description { margin-top: .75rem; }
.rows, .details { list-style: none; margin: 0; padding: 0; }
.rows > li + li, .details > li + li { border-top: 1px solid var(--rule); }
summary { cursor: pointer; }
.row, .row-title { padding: .5rem 0; }
.row-title { min-height: 44px; }
.row strong, .row-title strong { margin-inline-end: .4rem; }
.row-detail { margin: 0 0 .75rem; padding-inline-start: 1rem; border-inline-start: 2px solid var(--rule); }
.details > li { padding: .45rem 0; }
@media print {
  :root { color-scheme: light; --paper: #fff; --panel: #fff; --ink: #000; --muted: #222; --rule: #aaa; }
  main { max-width: none; padding: 0; }
  nav { display: none; }
  section { padding: .5rem 0; border: 0; }
  h1, h2, h3, summary { break-after: avoid; }
  details::details-content { content-visibility: visible; display: block; }
}
`;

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

type Fact = readonly [label: string, value: string | number | null | undefined];

function Facts({ items }: { items: readonly Fact[] }) {
  return (
    <dl className="facts">
      {items.map(([label, value]) =>
        value == null || value === '' ? null : (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function Text({ value }: { value: string | null | undefined }) {
  return value?.trim() ? <p className="text">{value}</p> : null;
}

function Row({
  name,
  meta,
  notes,
  children,
}: {
  name: string;
  meta: readonly (string | null | undefined)[];
  notes?: string | null;
  children?: ReactNode;
}) {
  const label = (
    <>
      <strong>{name}</strong> <span className="muted">{meta.filter(Boolean).join(' · ')}</span>
    </>
  );
  return (
    <li>
      {notes?.trim() || children ? (
        <details>
          <summary className="row-title">{label}</summary>
          <div className="row-detail">
            {children}
            <Text value={notes} />
          </div>
        </details>
      ) : (
        <div className="row">{label}</div>
      )}
    </li>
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
      <h2 id={`${id}-heading`}>{title}</h2>
      {intro ? <p className="muted">{intro}</p> : null}
      {count ? <ul className="rows">{children}</ul> : <p className="muted">{empty}</p>}
    </section>
  );
}

const pounds = (weight: number) => `${formatEquipmentNumber(weight)} lb`;
const pointCost = (points: number) => `${points} ${Math.abs(points) === 1 ? 'pt' : 'pts'}`;
const levelLabel = (level: number | null) =>
  level == null ? 'Level unavailable' : `Level ${level}`;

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
  return (
    <>
      {known ? null : (
        <p>
          {detail.libraryEffectsKnown === false ? 'Linked rules are unavailable. ' : null}
          {detail.houseRulesKnown === false ? 'Campaign house rules are unavailable. ' : null}
          Affected statistics and levels are unavailable.
        </p>
      )}
      <div className="grid">
        <section aria-labelledby="attributes">
          <h2 id="attributes">Attributes</h2>
          <Facts
            items={[
              ['ST', standing((sheet) => sheet.derived.effectiveSt)],
              ['DX', standing((sheet) => sheet.derived.effectiveDx)],
              ['IQ', standing((sheet) => sheet.derived.effectiveIq)],
              ['HT', standing((sheet) => sheet.derived.effectiveHt)],
            ]}
          />
        </section>
        <section aria-labelledby="secondary">
          <h2 id="secondary">Secondary attributes</h2>
          <Facts
            items={[
              ['HP', standing((sheet) => sheet.derived.hp)],
              ['FP', standing((sheet) => sheet.derived.fp)],
              ['Will', standing((sheet) => sheet.derived.will)],
              ['Perception', standing((sheet) => sheet.derived.per)],
              ['Basic Speed', standing((sheet) => sheet.derived.basicSpeed)],
              ['Basic Move', standing((sheet) => sheet.derived.basicMove)],
              ['Basic Lift', stat(pounds(derived.basicLift))],
            ]}
          />
        </section>
        <section aria-labelledby="combat">
          <h2 id="combat">Combat</h2>
          <Facts
            items={[
              ['Current HP', known ? `${currentHp} / ${derived.hp}` : combat?.currentHp],
              ['Current FP', known ? `${currentFp} / ${derived.fp}` : combat?.currentFp],
              ['Dodge before DB', dodge ?? 'Unavailable'],
              ['Thrust', stat(derived.thrust)],
              ['Swing', stat(derived.swing)],
              ['Innate DR', standing((sheet) => sheet.derived.traitDr)],
              ['Parry bonus', bonus((sheet) => sheet.derived.parryMod)],
              ['Block bonus', bonus((sheet) => sheet.derived.blockMod)],
              ['Fright Check', bonus((sheet) => sheet.derived.frightCheckMod)],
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
            <p className="muted description">{adjustments.notes.join(' · ')}</p>
          ) : null}
        </section>
        <section aria-labelledby="encumbrance">
          <h2 id="encumbrance">Encumbrance</h2>
          <Facts
            items={[
              ['Carried weight', pounds(encumbrance.playerWeightLbs)],
              ['Encumbrance', stat(encumbrance.label)],
              ['Move with load', move ?? 'Unavailable'],
              ['Dodge penalty', stat(formatSigned(encumbrance.dodgePenalty, { zero: 'plain' }))],
            ]}
          />
        </section>
      </div>
      <section aria-labelledby="points">
        <h2 id="points">Points</h2>
        <Facts
          items={[
            ['Total', points.total],
            ['Available', points.unspent === 0 ? null : points.unspent],
            ['Earned', earnedPoints || null],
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
      </section>
    </>
  );
}

function EquipmentDetails({ item }: { item: InventoryItemOut }) {
  const { armor, weaponData, powerstoneData, magicItemData, enchantments } = item;
  const reduction = item.effectiveWeightReductionPercent ?? item.weightReductionPercent;
  return (
    <>
      {item.isContainer || reduction ? (
        <Facts
          items={[
            [
              'Hideaway capacity',
              item.hideawayCapacityLbs ? pounds(item.hideawayCapacityLbs) : null,
            ],
            ['Weight reduction', reduction ? `${reduction}%` : null],
            ['Effective item weight', pounds(item.effectiveWeightLbs)],
          ]}
        />
      ) : null}
      {armor ? (
        <div className="description">
          <h3>Armor</h3>
          <Facts
            items={[
              ['DR', armor.dr],
              ['Crushing DR', armor.drCrushing],
              ...Object.entries(armor.typedDr).map(([type, dr]): Fact => [`DR (${type})`, dr]),
              ['Coverage', armor.locations.map(locationLabel).join(', ')],
              ['Defense bonus', armor.db],
              [
                'Properties',
                [
                  armor.flexible ? 'Flexible' : null,
                  armor.concealable ? 'Concealable' : null,
                  armor.frontOnly ? 'Front only' : null,
                  armor.backOnly ? 'Back only' : null,
                ]
                  .filter(Boolean)
                  .join(', '),
              ],
            ]}
          />
          <Text value={armor.notes} />
        </div>
      ) : null}
      {weaponData ? (
        <div className="description">
          <h3>{weaponData.db == null ? 'Weapon' : 'Shield'}</h3>
          {weaponData.db == null ? null : (
            <Facts
              items={[
                ['Defense bonus', weaponData.db],
                [
                  'Wielded side',
                  weaponData.wieldedSide ? conditionLabel(weaponData.wieldedSide) : null,
                ],
              ]}
            />
          )}
          <ul className="details">
            {weaponModes(weaponData).map((mode) => (
              <li key={mode.key}>
                <strong>{mode.name}</strong>
                <Facts
                  items={[
                    ['Damage', mode.damage],
                    ['Skill', mode.skill ? skillReferenceDisplayName(mode.skill) : null],
                    ['Reach', mode.reach],
                    ['Parry modifier', mode.parry],
                    ['Minimum ST', mode.stRequired],
                    ['Weapon ST', mode.weaponSt],
                    ['Accuracy', mode.ranged?.acc],
                    ['Range', formatRangedRange(mode.ranged?.range)],
                    ['Rate of fire', mode.ranged?.rof],
                    ['Shots', mode.ranged?.shots],
                    ['Bulk', mode.ranged?.bulk],
                    ['Recoil', mode.ranged?.recoil],
                  ]}
                />
                <Text value={mode.notes} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {powerstoneData ? (
        <div className="description">
          <h3>Powerstone</h3>
          <p>
            {powerstoneData.currentEnergy} / {powerstoneData.maxEnergy} energy
          </p>
          <Text value={powerstoneData.notes} />
        </div>
      ) : null}
      {magicItemData ? (
        <div className="description">
          <h3>Item spell</h3>
          <Facts
            items={[
              ['Spell', magicItemData.spellName],
              ['Power', magicItemData.spellSkillLevel],
              [
                'Energy cost',
                magicItemData.mode === 'continuous'
                  ? 'Always on'
                  : (magicItemData.energyCost ?? 'Not recorded'),
              ],
            ]}
          />
          <Text value={magicItemData.notes} />
        </div>
      ) : null}
      {enchantments.length ? (
        <div className="description">
          <h3>Enchantments</h3>
          <ul className="details">
            {enchantments.map((enchantment, index) => (
              <li key={`${enchantment.spellName}:${index}`}>
                <strong>{enchantment.spellName}</strong>
                <Facts
                  items={[
                    ['Category', enchantment.category],
                    ['Level', enchantment.level],
                    ['Power', enchantment.spellLevel],
                  ]}
                />
                <Text value={enchantment.notes} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function Equipment({ items }: { items: CharacterDetail['inventory'] }) {
  const availability = inventoryAvailability(items);
  const names = new Map(items.map((item) => [item.id, item.name]));
  return (
    <Collection id="equipment" title="Equipment" count={items.length} empty="No equipment.">
      {items.map((item) => {
        const container = item.parentId ? names.get(item.parentId) : null;
        const location = container
          ? `In ${container}`
          : item.externalLocation || (item.worn ? 'Carried' : 'Stashed');
        const details =
          item.isContainer ||
          item.weightReductionPercent ||
          item.effectiveWeightReductionPercent ||
          item.armor ||
          item.weaponData ||
          item.powerstoneData ||
          item.magicItemData ||
          item.enchantments.length;
        return (
          <Row
            key={item.id}
            name={item.name}
            meta={[
              `Qty ${item.quantity}`,
              item.quantity === 1 ? pounds(item.weightLbs) : `${pounds(item.weightLbs)} each`,
              `$${formatEquipmentNumber(item.cost)}${item.quantity === 1 ? '' : ' each'}`,
              location,
              availability.get(item.id)?.equipped ? 'Equipped' : null,
            ]}
            notes={item.notes}
          >
            {details ? <EquipmentDetails item={item} /> : null}
          </Row>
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
  const { race, traits, skills, techniques, languages, spells, inventory } = detail;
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
    return text === null ? levelLabel(null) : `Level ${text}`;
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
  return (
    <Document title={`${detail.name} — Sunbolt character sheet`} enhance={!plainHtml}>
      <header>
        {portraitUrl ? (
          <img
            alt="Character portrait"
            src={portraitUrl}
            width="96"
            height="96"
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ) : null}
        <div>
          <p className="muted">Sunbolt · Character sheet</p>
          <h1>{detail.name}</h1>
          <p className="muted">Read-only · Refresh for the latest saved sheet.</p>
          <Facts
            items={[
              ['Race', raceName(race)],
              ['Age', detail.age],
              ['Birthdate', detail.birthdate],
              ['Height', detail.height],
              ['Weight', detail.weight],
              ['Tech level', detail.techLevel],
            ]}
          />
        </div>
      </header>
      {detail.appearance?.trim() ? (
        <details className="description" open>
          <summary className="row-title">Description</summary>
          <div className="row-detail">
            <Text value={detail.appearance} />
          </div>
        </details>
      ) : null}
      {racial && (racial.description?.trim() || racial.features.length) ? (
        <details className="description">
          <summary className="row-title">Race description</summary>
          <div className="row-detail">
            <Text value={racial.description} />
            {racial.features.length ? (
              <ul>
                {racial.features.map((feature, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: Static HTML never reconciles these unkeyed strings.
                  <li key={`${feature}:${index}`}>{feature}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
      ) : null}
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
      <SheetSections>
        <div id="overview">
          <Overview detail={detail} known={known} />
        </div>
        <Collection
          id="traits"
          title="Traits"
          count={traits.length + (racial?.traits.length ?? 0)}
          empty="No traits."
        >
          {traits.map((trait) => (
            <Row
              key={trait.id}
              name={trait.name}
              notes={trait.notes}
              meta={[
                conditionLabel(trait.kind),
                trait.variantName,
                trait.level == null ? null : levelLabel(trait.level),
                pointCost(trait.points),
              ]}
            >
              {trait.modifiers.length ? (
                <ul className="details">
                  {trait.modifiers.map((modifier, index) => (
                    <li key={`${modifier.name}:${index}`}>
                      <strong>{modifier.name}</strong>{' '}
                      <span className="muted">
                        {conditionLabel(modifier.category)} · {formatSigned(modifier.costValue)}
                        {modifier.costType === 'percent' ? '%' : ' pts'}
                      </span>
                      <Text value={modifier.description} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </Row>
          ))}
          {racial?.traits.map((trait) => (
            <Row
              key={`race:${trait.key}`}
              name={trait.name}
              notes={trait.description}
              meta={[
                `Racial ${conditionLabel(trait.kind).toLowerCase()}`,
                trait.level == null ? null : levelLabel(trait.level),
              ]}
            />
          ))}
        </Collection>
        <Collection
          id="skills"
          title="Skills"
          count={skills.length + (racialReferences?.length ?? 0)}
          empty="No skills."
        >
          {skills.map((skill) => (
            <Row
              key={skill.id}
              name={skillDisplayName(skill.name, skill.specialization)}
              notes={skill.notes}
              meta={[
                skillLevel(skill),
                `${skill.attribute}/${skill.difficulty}`,
                skill.techLevel == null ? null : `TL ${skill.techLevel}`,
                skill.raceGranted ? null : pointCost(skill.points),
                skill.racialTrainingPoints
                  ? `${pointCost(skill.racialTrainingPoints)} racial training`
                  : null,
              ]}
            />
          ))}
          {racialReferences?.map((skill) => (
            <Row
              key={`race:${skill.key}`}
              name={skillDisplayName(skill.name, skill.specialization)}
              notes={skill.description}
              meta={[
                levelLabel(known ? skill.effectiveLevel : null),
                skill.techLevel == null ? null : `TL ${skill.techLevel}`,
                `${pointCost(skill.points)} racial training`,
              ]}
            />
          ))}
        </Collection>
        <Collection
          id="techniques"
          title="Techniques"
          count={techniques.length}
          empty="No techniques."
        >
          {techniques.map((technique) => (
            <Row
              key={technique.id}
              name={technique.name}
              notes={technique.notes}
              meta={[
                levelLabel(known ? technique.level : null),
                TECHNIQUE_DIFFICULTY_LABELS[technique.difficulty],
                `Defaults to ${skillReferenceDisplayName(technique.defaultSkillName)}${technique.defaultModifier ? ` ${formatSigned(technique.defaultModifier)}` : ''}`,
                pointCost(technique.points),
              ]}
            />
          ))}
        </Collection>
        <Collection id="languages" title="Languages" count={languages.length} empty="No languages.">
          {languages.map((language) => (
            <Row
              key={language.id}
              name={language.name}
              notes={language.notes}
              meta={[
                `Spoken: ${FLUENCY_LABELS[language.spokenFluency]}`,
                `Written: ${FLUENCY_LABELS[language.writtenFluency]}`,
                pointCost(language.points),
              ]}
            />
          ))}
        </Collection>
        <Collection
          id="spells"
          title="Spells"
          count={spells.length}
          empty="No spells."
          intro={spellIntro}
        >
          {spells.map((spell) => {
            const resolved = spellLevelsKnown && spell.level != null;
            const baseCost =
              resolved && spell.effectiveCost !== spell.baseEnergyCost
                ? spell.baseEnergyCost
                : null;
            const baseUpkeep =
              !resolved || spell.maintenanceCost !== spell.effectiveMaintenanceCost
                ? spell.maintenanceCost
                : null;
            const hasDetails =
              spell.castingTime ||
              spell.duration ||
              spell.prerequisites ||
              baseCost != null ||
              baseUpkeep != null;
            return (
              <Row
                key={spell.id}
                name={spell.name}
                notes={spell.notes}
                meta={[
                  spell.level == null ? 'Unlearned' : levelLabel(resolved ? spell.level : null),
                  spell.college,
                  `IQ/${spell.difficulty}`,
                  pointCost(spell.points),
                  resolved ? `Cost ${spell.effectiveCost}` : `Base cost ${spell.baseEnergyCost}`,
                  resolved && spell.effectiveMaintenanceCost != null
                    ? `Upkeep ${spell.effectiveMaintenanceCost}`
                    : null,
                ]}
              >
                {hasDetails ? (
                  <Facts
                    items={[
                      ['Casting time', spell.castingTime],
                      ['Duration', spell.duration],
                      ['Prerequisites', spell.prerequisites],
                      ['Base cost', baseCost],
                      ['Base upkeep', baseUpkeep],
                    ]}
                  />
                ) : null}
              </Row>
            );
          })}
        </Collection>
        <Equipment items={inventory} />
      </SheetSections>
    </Document>
  );
}

export async function renderPublicCharacter(
  detail: SituationSheet,
  portraitUrl: string | null,
  plainHtml: boolean,
): Promise<string> {
  return serialize(
    <CharacterSheet detail={detail} portraitUrl={portraitUrl} plainHtml={plainHtml} />,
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
    <p className="description">This link no longer opens a character sheet.</p>
  </Document>,
);

export async function renderUnavailableCharacterShare(): Promise<string> {
  return unavailablePage;
}
