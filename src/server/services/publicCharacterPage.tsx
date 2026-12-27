import { type ReactNode, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MANA_LEVEL_LABELS } from '../../shared/constants/magic.ts';
import { characterCombatAdjustments } from '../../shared/domain/combatAdjustments.ts';
import { conditionLabel } from '../../shared/domain/conditions.ts';
import {
  effectiveDodge,
  skillDisplayName,
  skillReferenceDisplayName,
} from '../../shared/domain/defenseCalc.ts';
import { effectiveMove } from '../../shared/domain/encumbrance.ts';
import { resolveManeuver } from '../../shared/domain/maneuvers.ts';
import { raceName } from '../../shared/domain/race.ts';
import {
  type SituationSheet,
  rollSituationsOf,
  standingText,
} from '../../shared/domain/rollSituations.ts';
import { characterCanCast } from '../../shared/domain/spellCalc.ts';
import { formatSpellClasses } from '../../shared/domain/spellClassText.ts';
import { formatSigned } from '../../shared/format/number.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import { FLUENCY_LABELS } from '../../shared/schemas/language.ts';
import { TECHNIQUE_DIFFICULTY_LABELS } from '../../shared/schemas/technique.ts';
import { type SummaryInput, buildCharacterSheet } from './characterSummary.ts';
import { Equipment } from './publicCharacterInventory.tsx';
import { collectMarkdownSources, renderMarkdownSources } from './publicCharacterMarkdown.ts';
import {
  Collection,
  MarkdownContext,
  Md,
  Runs,
  SectionHead,
  Stats,
  pounds,
  present,
  standingParts,
} from './publicCharacterParts.tsx';
import { pageScript, styles } from './publicCharacterStyles.ts';

export { publicShareCsp } from './publicCharacterStyles.ts';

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
          <script dangerouslySetInnerHTML={{ __html: pageScript }} />
        )}
      </body>
    </html>
  );
}

function serialize(page: ReactNode): string {
  // Complete HTML in both modes; no hydration state or client bundle.
  return `<!doctype html>${renderToStaticMarkup(page)}`;
}

const pts = (points: number) => String(points);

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

const dash = '—';
const levelCell = (level: number | null | undefined, known: boolean) =>
  !known ? 'Unavailable' : (level ?? dash);

/** Anyone with the link can ask for the page, so its longest calculation has an end. */
const MOST_SITUATIONS = 40;

function Overview({ detail, known }: { detail: SituationSheet; known: boolean }) {
  const { derived, combat, points, encumbrance, earnedPoints } = detail;
  const currentHp = combat?.currentHp ?? derived.hp;
  const currentFp = combat?.currentFp ?? derived.fp;
  const combatKnown = known && !combat?.maneuverWithheld;
  const adjustments = combatKnown ? characterCombatAdjustments(detail) : null;
  const dodge = combatKnown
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
  const maneuver = resolveManeuver(combat?.maneuver, combat?.maneuverSelection);
  const selection = combat?.maneuverSelection;
  const maneuverLabel =
    maneuver.label && selection?.kind === 'catalog' && selection.variantLabel
      ? `${maneuver.label} — ${selection.variantLabel}`
      : maneuver.label;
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
              ['Dodge before DB', dodge ?? (combatKnown ? 'No roll' : 'Unavailable')],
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
                [
                  'Current Move',
                  combat?.maneuverWithheld
                    ? 'Unavailable'
                    : currentMove !== move
                      ? currentMove
                      : null,
                ],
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
      sub: [trait.variantName, trait.disadvantageLimitExempt && 'Outside the disadvantage limit']
        .filter(Boolean)
        .join(' · '),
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
        <Equipment detail={detail} known={known} plainHtml={plainHtml} />,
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
