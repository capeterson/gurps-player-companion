# Active effects and skill procedures

Timed active effects are an experimental campaign feature; [situations](#situations)
and skill procedures work in every campaign. The owner opts in through
**Campaign settings → Rules → Experimental features → Enable active effects**
(`experimentalActiveEffects`). Migration `0064_experimental_active_effects.sql`
adds a non-null boolean defaulting to false for every existing campaign; new
campaigns also default false. Missing cached flags, unresolved campaigns, and
campaignless characters are disabled.

While disabled, Combat's Active Effects and character pickers are hidden, and members
do not see Library → Active Effects. Owners can still write definitions there. Shared
server/player/GM calculations ignore active instances and their capabilities,
regardless of stored state. Automatic expiry and solo-turn instance advancement
stop. Situations, manual `tempEffects`, permanent mechanics, skill procedures and the
separately gated turn tracker remain independent.

The setting is owner-only, online-only, audited, and propagated through REST and
the read-only campaign cursor into Dexie. Turning it off retains definitions,
and instances. Re-enabling resolves saved state against
the current time; wall-clock durations are not paused. Owner-only definition CRUD
remains available through the ordinary library REST/sync/MCP handlers while
disabled. Character instance writes reject with 403 through shared
REST/sync/MCP handlers. Empty defaults on ordinary character creation remain valid.
YAML import/export and read/history/sync payloads retain stored data without enabling
the experiment; import previews include archived definitions. Archived conditional
trait/skill declarations may still be stored but cannot contribute while disabled.

Campaign owners manage reusable active effects in Library → Active Effects. Each
has description, source, tags, numeric declarations, typed capability declarations,
duration, and an explicit stacking key/policy. Character effect instances can be applied and managed in the sheet’s
Combat → Active Effects panel, alongside their API, MCP, sync and calculation model.
The panel supports library and custom effects, notes, activation/deactivation, expiry,
independent copies, removal and explicit round advancement. Reactivation starts a new
duration; advancing the optional turn tracker also advances round effects when
the active-effects experiment is enabled. Source inventory links are optional; applying an effect
does not consume the item. A deleted source item remains a historical reference and
does not prevent subsequent instance edits.
A definition is written as lines ([library-entry-text.md](library-entry-text.md)),
and a character's own effect uses the same lines in the Combat panel:

| Line | Example | Unwritten |
|---|---|---|
| Lasts | `6 rounds`, `10 minutes`, `until ended` | Until ended. |
| Gives | `+2 to ST`, `+1 to Dodge when facing the undead` | No numbers change. |
| Grants | `sense: Dark Vision`, `resistance: …`, `ability: …` | Nothing extra. |
| With other | `Beacon Ward effects, bonuses add up` | Of effects with this name, only the highest counts. |

A situation after `when` becomes a condition group; keys and codes are generated from
the wording and stored ones are kept. Library conditions can be written while the
experiment is off; that does not activate them on a character.

A **Gives** line names a weapon by skill (`using the Broadsword skill`), by library item
(`with the item Broadsword`) or by weapon name (`with any weapon named "Moonblade"`), with
an optional attack name. A name the library lacks is kept in quotes for later matching.
Wording that could mean the skill or the item is refused with both choices. Library
definitions cannot bind a character inventory row; the effect rows of a character's
own trait can.

## Persistence and ownership

Definitions live in `campaign_library_active_effects`, with the normal library
CRUD, ownership checks, revision invalidation, YAML import/export, and campaign history.
`/campaigns/{id}/library/active-effects` supports POST and its `/{effectId}` route
supports PATCH/DELETE. The aggregate library GET lists definitions. MCP exposes
all three mutations through the shared handler graph.

Instances live in the separate `characters.active_effects` JSONB field. This is
intentionally distinct from the existing manual `temp_effects` adjustments.
`activeEffectsField` validates a maximum of 100 unique instance IDs. Each instance
owns its numeric mechanics, capabilities, provenance/version, state, applied time,
remaining rounds or wall-clock expiry, source inventory ID and notes.

The root JSON design reuses the character's existing revision, audited trigger,
REST/sync authorization, cursor projection, conflict rollback and logout purge.
`mutateActiveEffects` reads the latest character inside the same Dexie transaction
as the outbox write. Independent local instance/property gestures therefore compose
before the whole-field patch coalesces. Same-field in-flight follow-ups use the
ordinary outbox queue; cursor pulls preserve pending intent. A rejected patch
restores the previous array and emits both a persisted toast and field flash.
Cross-device conflicting arrays use the existing visible conflict policy; this is
not a field-level merge between different devices.

Linked writes resolve definitions authoritatively in the character's current
campaign. Library edits refresh owned mechanics and advance character revisions
inside the audited library transaction. Applied duration is instance state and does
not restart on a definition edit. Deleting/replacing definitions, campaign transfer,
campaign deletion and membership removal detach links while preserving snapshots.
An explicit independent copy also retains source provenance. Minimal character
projections clear the entire field; history requires full access.

Campaign cursor rows carry a validated, read-only `activeEffectDefinitions`
projection. This uses the existing campaign store, revision invalidation, access
pruning and logout purge. The picker can use those saved templates after an offline
reload. Enabled applied instances calculate from their own saved mechanics.

## Situations

A situation is anything a stored rule waits for: "when mounted" on a trait, an item or
an effect, a skill's **When** line, or a default that serves one task. They are not
gated by any campaign setting. `domain/situations.ts` is the one place that decides
whether such a rule applies; `domain/rollSituations.ts` works out what a roll offers.

- **Identity is the words.** `situationKey` ignores case and punctuation, so the same
  situation written on two entries is one switch. A stored `conditionGroup` is an older
  name for it and still turns it on. Switching one writes the word key and removes its
  older names, while another situation that shared such a name stays as it was. The sheet
  and the REST switches both go through `storedAfter`. "unless X" is its own situation, the alternative to X.
- **Left on from the sheet** they are saved in `characters.activeConditionGroups` through
  the root outbox, and count everywhere until ended. The sign beside a number opens the
  switches that would change it; the header lists what is on, and the Conditions menu
  lists every situation.
- **Pressed in a roll** they apply to that roll and carry to its damage roll. A situation
  left on or ended on the sheet in between counts there too, as the newer choice. Nothing is
  saved. Chips also hold numbers ("helpers") and amounts the player picks.
- `buildCharacterDetail(input, state?)` calculates the sheet for any set of situations.
  A roll rebuilds it through the client-only `rebuild`, so a chip shows the change the
  whole sheet would show, and a rule never counts twice. `detail.situations` lists them.
  These sheets are kept while the calculation's inputs stay the same (`sameCalculation`);
  the combat row, with HP and FP, is not one of them. The agent character view has no
  `rebuild`, so it offers only rules for the roll, its damage and its time.
- Under an attack the base is the level with whatever situation gives one, and each other
  situation is named with what it adds.
- Alternatives release each other: other values of one question, the tasks of one skill's
  defaults, and rules in one exclusive group, by the first thing the player answers that
  tells two of them apart.
- "to the roll" reaches skill, action, technique and attack rolls. "to the skill level"
  also reaches defenses and anything defaulting from the skill. Time is shown, never
  calculated. Contest amounts are offered on a plain roll but start off.
- Something the sheet already knows (skill and trait levels, TL, campaign facts) is not
  asked. A rule comparing with a trait or skill the character lacks does not apply.
- Left on from the sheet, a chosen amount counts at its mildest value and a number at the
  smallest that makes the rule true; the roll sets either.

## Resolution and duration

`domain/activeEffects.ts` is shared by server and browser. Active, non-expired
numeric declarations enter the same attribute/skill/weapon pipeline as traits.
Capabilities have stable keys, labels, optional parameters and sense/resistance/
capability kinds; they appear in a separate summary, never as guessed numeric stats.
An inactive or expired instance still needs activating in Combat → Active Effects
before a situation it names can contribute.

Stacking uses explicit keys, never display names. Additive keeps every contribution.
Highest selects the greatest signed value per exact target/selector and deduplicates
identical capabilities. Replace uses the latest applied timestamp, breaking ties
by UUID. Mixed policies resolve conservatively: replace before highest before
additive. Independent keys remain independent.

Wall-clock expiry is checked when constructing the sheet, when its nearest expiry
arrives in an open view, and when the document returns to the foreground. No closed
app timer is assumed. The writable Combat panel reconciles elapsed effects to
`expired` through the outbox; expired/inactive rows stay inspectable. Reactivation
starts a fresh duration. Round effects can be advanced explicitly or by a forward
round change in the solo tracker. Previous-turn navigation never resurrects an
expired effect. Manual temporary stat adjustments retain their existing behavior.

## Skill rules

`campaign_library_skills.procedures` contains bounded `modifiers`, `actions` and
`benefits` arrays. It is validated at REST/YAML writes and included in the owned
`libraryMechanics.skillRules` snapshot, so edits, deletion/detachment, transfer,
MCP and offline calculation share the existing skill-library lifecycle. Missing
arrays remain compatible.

A library skill writes each rule as a line:

- **When** — a contextual modifier: `the beacon lens is cracked: −2 to the roll`.
  Conditions are joined with `, and when`; an amount may be a choice (`−1 to −5`), a
  calculation or a small table. The line can also name a limit or a group in which
  only the highest or lowest counts.
- **Action** — `Bandage a wound: takes 1 minute; costs 2 bandages; roll the skill at
  −2; success: The bleeding stops.` Time, costs, roll, contest and outcomes are
  separated by semicolons. Outcome wording that could be another rule goes in quotes.
- **Benefit** — `Practiced herbalist: at attribute+2 or better; gives +1 to
  Naturalist`, or by level, points or specialty.

`situationalModifiers` is the older flat list. Each entry is mirrored in
`procedures.modifiers` with an id `legacy-N` and prints once, as a **When** line.
Editing or deleting that line changes both. If the new wording says more than the
older list can hold, the rule leaves the list and becomes an ordinary procedure
modifier with its description kept as source text. A REST or sync write that sends only
`situationalModifiers` rebuilds the mirrors.

**Tech level** writes the TL policy and the older `techLevel` field together: `8` is a
fixed TL and `chosen when learned` a required one.

`schemas/skillProcedures.ts` and `domain/skillProcedures.ts` define and evaluate:

- Fixed, selected-range, per-difference (factor/step/rounding), non-overlapping
  interval-table, and reference values. References without an authoritative value
  remain unapplied until the player/GM supplies one.
- Bounded predicates over task, equipment, environment, familiarity, movement, TL,
  character, skill, trait and campaign inputs. Unknown or false context never
  silently applies a rule: the roll asks for it instead. No arbitrary formulas, scripts or prose are executed.
- Per-rule and accumulated-group floors/caps and deterministic additive, highest, lowest or explicitly
  chosen exclusive groups. Mixed group policies remain unapplied with a diagnostic.
  Fractional calculated modifiers truncate toward zero before becoming skill levels.
- Separate base-level, task-roll, contest, damage and time destinations. Task and
  contest modifiers affect rolls only, and damage modifiers the damage roll. Time is
  displayed for adjudication.

Skill actions appear separately from notes and describe skill/attribute/other-skill
roll bases, time, resource costs, contests and bounded outcomes. Numeric actions
open the shared roll sheet with the same chips as the skill. Time/cost/outcome previews do not automatically spend resources or adjudicate
an opponent's contest; prose-only procedures remain explicit and expose their
structured details without offering a fabricated roll. After a roll, the shared
outcome evaluator selects matching success/failure/critical and signed-margin
bounds and supplies `task:margin` to numeric outcomes. Ordinary success/failure
outcomes also apply to their corresponding critical results.

Relative/absolute level, purchased points and specialization determine unlocked
benefits. The shared detail builder evaluates them against the pre-benefit sheet
(including base modifiers), then applies their declared effects exactly once in a
second calculation pass. A benefit cannot unlock itself through its own attribute
or skill bonus. Attribute, point, modifier and specialization changes recalculate
this state in both server and local detail builders.

## Verification

Domain tests cover all modifier forms, context categories, deterministic stacking,
expiry, representative combat/recovery/movement/healing/throwing/social actions,
benefit thresholds and YAML. PostgreSQL tests cover definitions, owned snapshots,
authorization, privacy, history and lifecycle changes; MCP runs its operation matrix.
Client tests exercise local persistence, coalescing, stale cursor protection,
rollback notices/flashes, purge and roll previews. Chromium coverage exercises
application offline, reconnect, skill action context and expiry.
