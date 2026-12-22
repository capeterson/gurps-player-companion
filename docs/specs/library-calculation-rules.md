# Library calculation rules and source editions

This subsystem represents user-supplied material without supplying book content or
extracting PDFs. YAML v15, REST, MCP and local-first authoring share the same
schemas. Extraction, OCR and classification remain external responsibilities.

## Identity, sources and completeness

Every live definition has a canonical `key`, optional sourcebook UUID `sourceId` and
`sourceLocator`, legacy free-form `source`, `status`, `role`,
`preferredEdition`, and optional `extraction` evidence. The latter retains
`rawText`, `reviewNotes` and an optional locator; none is executable.
Keys normalize whitespace and case. A section's natural identity is key plus
sourcebook UUID; traits additionally include kind. Display names are not identities.
Renaming an entry does not change its explicit key.

Changing an entry's type, key or book makes it a different edition, and everything
that refers to it by those follows in the same transaction and history batch.
`followLibraryIdentity` (`src/shared/domain/libraryReferences.ts`) finds the references:
calculation `call` nodes in any price, including trait-local modifiers and the entry
itself; the traits a modifier applies to; and, for races, the keys a lens is compatible
with, unless another edition of the race keeps the old key. References by name, a
lens's removed components and characters' own copies do not follow. The referring rows
get normal revisions, history and invalidation. A move onto an existing entry is
refused with a message that names it.

Sources are campaign-owned, sync-backed records with UUID, publication title
(`name` in the API), abbreviation, edition, priority and notes. Lower priority
numbers win. Preferred editions resolve by explicit entry override, source
priority, then stable source-UUID order. Multiple explicit overrides of the same
concept are rejected. Source-less legacy entries are a single legacy edition:
citations are never guessed or parsed into source identities.
The database uses campaign-scoped foreign keys to the sourcebook UUID. Titles,
abbreviations and editions can be edited without changing links. The sourcebook
form has no key field; entry editors select a book by UUID and show
`<abbreviation>: <publication title>`. A compact **Page** input stays beside the
sourcebook on the same row at every width; its text preserves existing ranges
and section references. The normal metadata editor does not expose the definition
key; edits preserve it, and new entries use the existing automatic key derivation.
Definition keys still participate in edition matching and rule references.
Portable YAML `key`/`sourceKey` labels are
translated only during import/export, including nested calculation calls and
modifier applicability. Import matches declared book metadata to target UUIDs;
export derives distinct labels from the abbreviation/title/edition. Source-scoped
export selects live UUIDs, while an incoming YAML scope selects its portable labels.
Migration 0068 backfills existing links within each campaign before removing
`source_key` columns and the sourcebook's `key` column. Unresolved live links abort
migration. Character pricing snapshots keep rules and paid values, resolving the
original definition's campaign even after a character move. Historical audit rows
remain untouched. Dexie v17 upgrades cached and queued references; unresolved
older queued intent is retained and held for an explicit sourcebook choice.

New campaigns begin with 16 common Fourth Edition source records (all priority
100), listed in [campaign content sharing](campaign-content-sharing.md); owners
can delete any of them. This seed runs only when the campaign is created.
The combined Basic Set, Fourth Edition Revised replaces the separate unrevised
Characters and Campaigns books. Library rows, expanded details and pricing
dialogs omit source-key, completeness, role, restriction and preferred-edition
labels. Completeness, role, restriction and preferred-edition properties remain
editable in the existing metadata form and continue to govern adoption, access and edition selection. Autocomplete options
show their authored label without automatically appending a raw source key.
Collapsed library rows show their citation beside the type/points or other
summary at every screen width. The expanded body does not repeat that citation;
additional page/PDF locator information remains in the details. Entries without
a citation use their page/locator text in the summary. The graphical metadata
editor links a sourcebook through its UUID-backed **Sourcebook** picker under
**Source and completeness**, with a compact **Page** field beside it; the separate
**Source** citation field does not establish that link.

Only `status: complete` with role `definition` or `template` is adoptable.
`needs_review`, `reference_only`, examples and references remain searchable in
the library. Character pickers exclude them, and the server independently enforces
the gate. Promotion is an explicit authoring operation, not an importer heuristic.
Normal pickers show preferred adoptable editions; Other sources exposes alternatives
within the same picker. Source changes never silently change a character's prices.
The separate **Restricted** flag makes a definition GM-only. Player REST,
MCP, YAML and sync reads exclude it; new player character links are rejected.
Existing character snapshots remain usable. Restriction is independent of
completeness, so internal pricing references still resolve.

## Modifiers

`campaign_library_modifier` holds standalone enhancements and limitations.
Applicability is an OR of universal, trait kinds, trait tags and exact portable
trait references. Advisory prose is displayed, not interpreted as code or a
guaranteed machine-checkable prerequisite. Exact references include source edition
and may include trait kind. A modifier declares `costType: percent | flat`.
The calculation resolves its `modifier` output before the existing GURPS
percentage/flat adjustment pipeline runs. Mutually exclusive group selections
are rejected.

Trait-local `availableModifiers` remain supported. Legacy fixed values normalize
to constant rules. Trait-local calculation snapshots identify the parent trait
edition/revision and `localModifier` name. Standalone snapshots identify their own
definition. Purchased modifier name, description, group and resolved cost are
retained with the character.

## CalculationDefinitionV1

The public language is a flat, named expression graph, not source code. Each
definition has `version: 1`, `inputs`, `tables`, `nodes` and `outputs`.
Node IDs and input/output/table keys are local to a rule.

Inputs are bounded numbers (min/max/step and unit), choices (labeled scalar
values), or booleans. Defaults are optional and validated. Units include level,
dice, count, divisor, percentage, points, currency and pounds.

Nodes support:

- `constant` and `input`.
- `add`, `multiply`, `min`, `max` with argument node IDs.
- `subtract`, `divide`, `eq`, `lt`, `lte` with left/right IDs.
- `abs`, `ceil`, `floor`, `round` with one argument ID.
- `if` with condition, then and else IDs; the condition must be boolean.
- `lookup` with table key and an expression selecting an exact scalar row key.
- `call` with a source-qualified trait/item/modifier reference, output key, and
  explicit input-to-expression argument bindings.

Outputs declare a node, unit (points/percentage/currency/pounds), bounds,
increment and rounding (`exact`, `ceil`, `floor`, `nearest`). Nearest ties
round toward positive infinity; exact rejects nonmultiples. Internal arithmetic
uses bounded BigInt rational numbers derived from decimal input text, avoiding
binary-floating-point accumulation. Conversion to JSON numbers happens only
after output rounding and bounds checks. No eval, JavaScript callbacks, network
access, environment access or database access exists in the evaluator.

Limits: 50 inputs, 20 tables with at most 500 rows each, four outputs, 500 nodes
and depth 32. Validation and evaluation also have operation budgets, and rational
magnitude is bounded. Each pricing rule may depend on at most 100 distinct rules,
matching the retained snapshot limit; authoring rejects larger dependency graphs.
Missing inputs/IDs/references, bad bindings, cycles,
divide-by-zero, invalid table keys, nonfinite numbers and output-bound violations
are errors, not zero-valued fallbacks.

Traits require a points-valued `points` output. Items require currency `cost`
and pounds `weightLbs` outputs sharing one input set. Modifiers require
`modifier` with percentage or points according to cost type. Legacy trait
base/per-level inputs normalize to an affine rule; legacy item values normalize
to two constants. Pricing output bounds must also fit the destination character
schemas. Material without a faithful complete rule must remain incomplete.
Even incomplete records must have valid references when a structured rule is supplied;
unfinished formulas belong in extraction evidence until their graph is valid.

The visual editor creates fixed, per-unit, bounded-range, choice and lookup-table
presets. The typed definition builder edits all inputs, typed choice/table values, named
operations, source-qualified calls, and output units/rounding/bounds. It preserves
arbitrary supported ASTs without reverse-engineering them into a preset. The
entry’s subtle **Raw YAML** disclosure provides synchronized whole-entry source editing.
Using a preset explicitly replaces the current rule. No preset contains inferred
book prices.

Trait-local modifiers use editable typed rows, including fixed or calculated
costs and descriptions. Variants, per-level costs, caps, tags, and modifier
applicability are authorable without YAML. Applicability combines universal,
kind, tag and source-qualified trait matches using the existing OR semantics.

## Purchase snapshots and explicit re-resolution

Character traits and inventory retain concrete points/cost/weight and optional
`PricingResolution`: reference, definition ID/revision, full definition, effective
input choices, rounded outputs and referenced-rule definitions/revisions. Existing
characters and legacy API calls without an explicit pricing resolution retain their original concrete values and modifier snapshots without
automatic linkage or repricing.

The resolver previews live results and modifiers. The server recalculates through
the same pure engine, authorizes all source access, rejects changed revisions, and
does not trust client-computed totals on resolved purchases. Legacy manual-price
API calls without a pricing resolution retain their explicit paid values and
remain without a new pricing snapshot; required unresolved inputs still reject
adoption. Recalculation lives in the existing trait/inventory editor, labeled
**Recalculate points** / **Recalculate price**.
The dialog identifies cost, weight and base points with player-facing labels and
units in both saved and previewed results. Definition or dependency changes
produce a changed-source state; prices stay saved until explicit acceptance. A
deleted/detached source leaves a retained snapshot.

Re-resolution uses one whole-entry character outbox patch containing values and
snapshots together. Library authoring uses the same whole-entry outbox path.
Cursor application must preserve every pending patched key. Rejection persists a
toast and flashes the entry. Defaults are captured as effective inputs, not left
implicit in historical snapshots.

Dependent outbox writes wait for source/definition creates and preceding rule
edits to be acknowledged. Locally edited pricing rows use an unresolved revision
in the resolver view; their snapshots bind the exact pending definition instead
of claiming its old server revision. Server resolution checks the saved definition
as well as any known revision, so a delayed library edit cannot silently produce
a different price. Independent library writes remain parallel.

## Equipment modes and facets

`weaponData.modes` is the ordered authoritative list, with unique stable keys.
Each mode independently carries name, skill, damage, reach, parry, minimum ST,
ranged statistics, notes and preserved source-row text. Legacy primary and
alternate fields normalize to primary/alternate-N keys; legacy inheritance is
resolved once during conversion. Modes in the new shape do not inherit omitted
values from each other. A compatibility primary projection remains for old
consumers. Weapon effects select stable `modeKey`; legacy mode names remain
accepted. Item-level Parry/Block effects do not accept an attack-mode restriction.
The character inventory editor preserves these stable keys internally and never
exposes them as editable fields. It edits **Attack name** and **Source reference**
instead, with automatic keys for newly added alternate attacks. Linked enchantment
IDs/revisions likewise remain stored while the character editor shows source
references and readable effect choices. Because the server rehydrates every linked
entry from its definition on each `enchantments` write, the character editor shows
linked names and effects read-only; **Make independent** keeps the snapshot as owned
mechanics that the effects form then edits. A newer, different local definition is
offered through **Review update**, which previews removed/added effect lines and
never downgrades to an older library row.

Weapon, armor, shield, container, powerstone, magic-item and enchantment facets
coexist on one physical item. The library editor offers visual attack modes and
complete typed weapon/armor detail views. New and duplicated library attack modes
receive unused bounded keys; renaming or reordering preserves their existing keys.
The editor also provides container fields, powerstone capacity
and energy, every magic-item mode, and editable enchantment attachments.
Linked enchantment mechanics remain authoritative until **Make independent**
retains the snapshot and removes the link. Unrelated edits preserve dormant
facets and container values; mode key and mode name restrictions are independent.
Ambiguous extraction belongs in evidence with incomplete status, not fabricated
damage/skill/reach fields.

Character equipment bonuses require an equipped, positive-quantity item on the
player. `inventoryAvailability` follows the entire ancestor chain; a stashed,
external, zero-quantity or cyclic ancestor makes descendants unavailable. The
legacy `worn` field marks root carrying, not actual wearing.

Typed enchantments use per-spell `spellLevel` as **Item Power** (B481, M17).
Unknown Power is visibly inactive and requires GM confirmation; Power below 15
is inactive, low mana subtracts 5, and no mana suspends effects. Inactive
candidates cannot suppress an active highest-policy effect. Legacy note-only
entries remain notes; manually resolved base values remain manual.
Deflect declarations add magical DB independently of the shield marker and DR
coverage (M67); highest-policy groups compete across equipped items, while
stack-policy contributions remain additive. Manual armor DB is the highest
equipped armor value and applies to all active defenses. Base DB authoring
permits 5. Physical shield DB remains directional and Block still requires a shield.

Lighten (`weightReductionPercent`, including typed effects) affects only equipped
armor/shields' own weight (M67). A plain container may still store the value (for
example from a library template); its editor shows it with a note that it has no
effect there, and no container self-weight reduction is calculated. Hideaway deducts only a container's contents,
recursively after nested adjustments, never its own weight (M61). The resolved
capacity field denotes the weightless variant; ordinary storage capacity and the
weighted Hideaway variant belong in notes and do not remove load. These manual
resolved fields do not infer an enchantment's Power; use typed effects for a
Power/mana-gated Lighten declaration. No mana also suspends manual resolved
Lighten, Hideaway and armor Deflect fields. Ordinary sample backpacks record 40 lb
storage capacity in notes and have no Hideaway.

Final weapon damage uses the shared `damageParse.ts` resolver: ST-based and
explicit dice receive applicable flat and per-die bonuses before optional B269
adds-to-dice conversion. Per-die bonuses use the original basic dice count.
Campaign `convertDamageAddsToDice` overrides the J Talisar default; conversion
also turns +3 into 1d-1 and changes roll distribution. Separate parsed damage modes retain types/divisors,
and unsupported composite/multiplier notation stays raw. Inventory strings,
enchantments and the ST table are never rewritten to implement conversion.

Weapon modes optionally record `weaponSt` separately from `stRequired`, and
`strengthKind` distinguishes ordinary, bow, crossbow and natural attacks.
Ordinary melee ST-based damage caps ST at 3× MinST (B270); natural weapons are
exempt. Bow/crossbow damage and range use purchased ST (B275), with legacy
weapon-strength range records falling back to recorded ST. A bow above usable
wielder ST cannot attack; crossbow reloading time remains manual. Flat character
damage adds survive the ST cap. Fencing Parry subtracts encumbrance level after
halving skill (B376).

Armor records `concealable` for the inner-layer requirement (B286). At most two
layers may overlap; one must be flexible and concealable. Invalid locations
have no automatic armor DR, show an explicit unavailable state, and disable
applying injury until corrected. Sheet warnings and incoming-damage blockers name
the overlapping inventory pieces, group their affected locations using friendly
body-part labels, and distinguish excess layers from a missing flexible,
concealable inner layer. Only available, equipped pieces that actually overlap
on a facing are implicated. Legal layering warnings also name the pieces.
Legal layering outside the head subtracts 1
from effective DX and DX-based skills without altering Basic Speed/Move.

Carried powerstones with positive quantities and available ancestors are casting
candidates for mages, including Magery 0, except in no mana. The caster must
confirm physical touch (M69); a casting uses at most one stone. Recharge,
proximity sharing, dedicated/exclusive stones and destruction remain manual.
The owned-stone panel includes stashed possessions and describes them as owned.

## Persistence, import and public access

Migrations 0054–0056 add common metadata, sources/modifiers, typed JSON rules and
snapshots, edition-qualified indexes, history/revision/tombstone triggers and
compatibility backfills. Character paid values are not recalculated.

YAML parsers accept v1–v15; exporters emit only canonical v15. Legacy weapon Range strings convert at import; fixed-yard and ST-multiplier values are typed in storage, API, MCP and visual editors. Sources and
modifiers are optional sections: omission preserves them even in replace mode;
explicit empty arrays prune them. Merge/replace uses canonical edition identity.
The final graph includes retained existing rows. It is validated under the
campaign lock before import writes; failures roll back the entire audited
transaction. An import that carries the reviewed library snapshot (`expected`) is
also compared with the locked rows and refused with 409 if anything in its scope
changed since review; `excludeSections` leaves whole categories unread. CRUD deletion/definition-key changes must also leave the graph valid.

Sources/modifiers use owner-only CRUD under
`/api/v1/campaigns/{id}/library/{sources|modifiers}`; members read them through
the aggregate library and section filters. REST and sync call shared handlers;
OpenAPI and MCP expose the same fields and permissions. Both classes have Dexie
v13 stores, outbox operations, campaign-parent checks, cursor/tombstone delivery,
logout purge and human-readable campaign history.

Implementation: `shared/schemas/{calculation,libraryMetadata}.ts`,
`shared/domain/{calculation,libraryPricing,libraryGraph,libraryIdentity,weaponModes}.ts`,
`server/services/{libraryPricing,libraryReferences}.ts`, and
`client/features/library/{LibraryEntryEditor,LibraryEntryFields,StructuredFields,CalculationEditor,
PricingResolver,RepriceEntry,WeaponModesEditor,ItemEnchantmentEditor}.tsx`.

Item cost and weight use unconstrained PostgreSQL `numeric` storage (API bounds still apply), so a rule's declared rounding is not silently replaced by a two-decimal database scale. Existing paid values are unchanged.

### Editor disclosure and presets

Calculated pricing is optional and folds away for simple fixed-price entries. An
existing calculation starts expanded, while raw YAML has its own disclosure.
Pattern controls are drafts until **Use pattern** explicitly replaces the rule.
Blank/nonfinite amounts, invalid bounds and nonpositive steps are explained before
replacement. Item presets retain the current basic or constant calculated weight
unless the author edits it. Returning to **Use basic price fields** clears the
calculation and restores the basic-value controls. Modifier catalog entries use
the calculation editor directly and can remove the rule without offering absent
basic-price fields. Named definition pickers preserve source edition and trait
kind. **Match another edition** adopts an existing semantic identity without
exposing a normal key input.

## Synthetic development catalog

The Lantern Coast bootstrap uses only original fixture definitions. Its four
fictional sourcebooks have distinct non-default abbreviations (`LCGV`, `LCST`,
`LCTR`, `LCQO`), and every imported entry links to a sourcebook UUID, section locator,
completeness status and definition role. Its 30 traits and 48 skills describe
practical coastal tasks, training and personal obligations in original prose:
an in-world opening plus a Markdown list of sheet effects, task time and penalties.
Spells state effects and prerequisites, techniques state their default and cap, and
three races demonstrate a complete variant, an alternate form and a lens.
Structured defaults, prerequisites, conditional task modifiers, timed actions and
selected level benefits use supported declarations. Social access and vows remain
explicitly manual rather than receiving invented universal bonuses; action previews
do not automatically change inventory, injury or recovery. Fixed and leveled trait pricing plus item
cost/weight calculations produce character-owned purchase resolutions through
the shared recipe. Equipment uses current independent weapon modes, structured
Range, directional/typed armor facets, enchantment mechanics and snapshots.
The mage trait retains `Magery` in its original campaign-specific name to use
the existing spell/mana semantics; its price and training benefit are synthetic.
No fictional source is represented as a published rules reference.
Fresh fixtures have six characters with 12–15 skills and 6–8 traits each, five shared
logs and three private journals apiece. The explicit `db:seed:lantern:refresh` command
conservatively updates recognized unchanged older defaults once; edited fields,
deleted older entries and play state are preserved. A completion marker preserves
later deletions on subsequent runs. See the [seed guide](../../bootstrap/README.md).

## Racial templates

Races use printed package points rather than the pricing expression engine. Components retain their printed cost for inspection but are not billed independently. One owned resolved snapshot applies racial attribute deltas, traits/effects and training; complete variants/forms replace profiles and lenses add explicit deltas/replacements. Source changes do not reprice existing race purchases. See [races.md](races.md).

## Campaign rule evaluation

Campaign-rule prerequisites, conditional defaults and skill procedures use a
shared schema-parsed projection of known campaign settings, both for locked
server validation and character detail on the server and local client. Sparse
legacy settings receive schema defaults without expanding the selected preset;
an unavailable campaign and unrecognized rule lookup remain unknown. Invalid
stored settings fail parsing rather than silently becoming defaults. The optional
`convertDamageAddsToDice` override remains optional on campaign reads; rule
expressions see its effective B269 value (the explicit override, otherwise true
only for `j_talisar`), matching damage calculation. No stored row is rewritten.
