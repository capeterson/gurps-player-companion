# Development and test seed data

Run the standard seed after migrations:

```sh
./scripts/dev-worktree.sh run --rm migrate bun run db:seed
```

This seeds two campaigns: **Sample**, the small existing library fixture, and
**The Lantern Coast**, a populated campaign based on the fictional characters
used in the root README screenshots. Use these known-credential accounts for
local development and testing, not real player data.

All seven accounts initially use the password:

```text
change-me-please-this-is-a-seed-account
```

| Email | Campaign role | Character |
| --- | --- | --- |
| `seed@example.invalid` | Owner / GM of both seeded campaigns | Can inspect the entire Lantern Coast party through GM View |
| `rowan@example.invalid` | Member | Kestrel Vale, coastal scout |
| `mira@example.invalid` | Member | Mira Ashfall, mage and researcher |
| `bram@example.invalid` | Manager | Bram Stonebridge, armored veteran |
| `iona@example.invalid` | Member | Iona Reedwake, tide pilot and rescue specialist |
| `sable@example.invalid` | Member | Sable Fenwick, marsh medic and shore mage |
| `orin@example.invalid` | Member | Orin Bellstrand, signaler and jetty mechanic |

Existing accounts retain their passwords, display names, and account state.
Sign in as a player to edit that player's sheet. The GM sees every sheet;
**GM character editing starts disabled** so authorization checks remain useful.

## What the populated campaign exercises

The Lantern Coast uses TL3, normal mana, a 250-point budget, a 50-point
disadvantage cap, a five-quirk cap, attribute-cap enforcement, and the **None**
house-rule set. Character sheets are shared initially; turn tracking is enabled.
Greyhaven’s lighthouse has gone dark. Fen, its keeper, is missing, and lights
are moving in the sea caves. The party is already on the trail, with depleted
resources and conditions to inspect. Try **Stealth** against **Observation**
to slip past a lookout, **First Aid** to help a casualty, or **Thaumatology**
to investigate a strange pulse of light. Fresh sheets have 12–15 skills and 6–8
traits apiece, including career training, professional privileges, obligations and
personal habits. Each spends 250 of its 256 points (the starting budget plus six
awarded in the existing sessions), leaving only the recent award unspent, within the
50-point disadvantage cap and the five-point quirk cap.

| Fixture | Useful cases |
| --- | --- |
| Kestrel | Human scout with Combat Reflexes, Acute Vision, two Survival specializations, Merchant at default and an unlocked Stealth benefit. Running Shot, Breakwater Bind and a bought-up False Lantern Step; three enchanted sword modes, ST 11 bow with ordinary/bodkin shots, shield defenses, mail under brigandine, coif/cap, a front visor and limb armor, sign language and a six-round ward. |
| Mira | Human with the Tide-touched lens, Magery 2, Symbol Drawing learned through Thaumatology and eight spells including Fogbank Lantern and Keeper's Lamp. Very Hard spells, maintenance, discounted casting costs, a partly charged and an empty powerstone, a Tideglass wand, fire-treated quilt under a mantle, layered head armor, FP below one-third, kneeling and an inactive sense effect. |
| Bram | Damage Resistance, enchanted mail and separate front/back plates, head and limb armor, a spare mantle, axe hook/spike/close-haft modes, bought-up Hook the Haft, Low Haft Sweep and Breakwater Bind. Worn containers, heavy stashed salvage, HP below one-third, Reeling and an expired potion effect linked to an inventory item. |
| Iona | Selkie-blooded with a Seal form, Tidesong, Navigation (Sea), Survival (Tide Flats) and Tether Snare. Quilt under a front apron and backplate, head/leg armor, a weighted rescue line with fixed Range/minimum and a melee lash, and a left-hand buckler with a blocking enchantment. |
| Sable | First Aid, Diagnosis, Pharmacy (Herbal), Magery 2, six spells and Reedmarsh Cant. Fire-treated quilt under a mantle with two competing Warden's Stitches, head/hand armor, an enchanted nested distiller roll, an active ward and a partly charged focus. |
| Orin | Fogward Shoalborn variant with racial Swimming, Cryptography bonuses from Eidetic Memory and equipped beads, Engineer (Machines) at TL3 and Low Haft Sweep. Quilt under a front-only apron with corrosion-specific DR, head/hand armor, tools and externally stashed spare parts. |
| Inventory | Quantities, equipped/worn distinctions, external storage, and three-level nesting: trail pack → oilskin pouch → compass/chart; satchel → medical kit → bandages |
| Campaign library | 30 traits, 48 skills, 26 items, 16 spells with prerequisite chains, seven techniques, three styles, five languages, three races (Shoalborn with a Fogward variant, Selkie-blooded with a Seal form, the Tide-touched lens), four standalone modifiers, two original maneuver entries, mechanical enchantments, active effects, the Trail Scout build template and sourcebooks; portable YAML v17 with saved library links and owned mechanics on the sheets |
| Adventure log | Five shared entries for sessions 0–4 and three private entries per character for sessions 0, 3 and 4; distinct personal clues, locations, Markdown paragraphs/lists/table/quote examples, and the original six-point XP award total |
| Encounter | Six PCs, a wounded raider, a hidden captive, turn order, and a three-round effect with maintenance cost; the encounter effect is a tracker reminder, not a linked sheet bonus |
| History and sync | Real API writes from seven actors, audited changes, positive revisions, and owned mechanics for offline character use |

The campaign uses streamlined GURPS Fourth Edition–style rules, with original
descriptions and examples rather than a published rules catalog. Ordinary skills
work across the adventure: both of Kestrel’s arrow types use Bow, and the same
Knot-Tying skill serves a climbing party or a rescue crew. Magery affects spell
levels and casting in normal mana. Each skill explains its scope, time, obstacles
and limits. Conditional task modifiers, timed action
previews, structured defaults/prerequisites and selected level benefits use supported
mechanics. Action consequences, professional access, social obligations, inventory
consumption and recovery remain explicitly subject to manual adjudication; narrative
traits do not silently grant universal skill or reaction bonuses. Private journals
develop each character's own questions and loyalties across the shared adventure;
their private conclusions are not copied into the shared notes. Seeded rounds
and indefinite effects are stable across dates; there are no active wall-clock
expirations that make the fixture decay while it sits unused. HP/FP and conditions
are seeded explicitly, and the UI will not automatically adjudicate the encounter.
Lantern Coast retains demonstration active-effect instances and definitions, but
the finished campaign leaves **Enable active effects** off. Its construction
briefly opts in to use the normal guarded write APIs, then disables the experiment
before publishing the completed fixture. Reruns preserve an owner’s later choice.
The owner can enable the experiment to exercise the sheet’s management tools.

On a new writable character in this campaign, choose **Overview → Points →
Build from template → Trail Scout**. Spend 4 points on Stealth, 2 each on
Observation and Climbing, and 2 on either Bow or Broadsword. Both choices
cost 10 points in total. Guests can read the template but cannot apply it.

The standard maneuvers come from Sunbolt’s published catalog, not copied
campaign entries. Fresh demos and guest previews opt into All-Out Concentrate
(B575) and Feint’s Defensive Feint variant (MA101), leaving other published
options off. **Lantern Guard** is an original maneuver: take a Step, make no
attack, and give up Parry until your next maneuver. Dodge, Block and retreat
follow their usual rules. Confirm that you’re carrying a lit lantern at the
table. **Crossing Signals** is a library reference, not a selectable maneuver.

## Incoming attack examples

All six loadouts have legal two-layer body armor: a flexible, concealable inner
piece beneath an outer piece. The ordinary layering DX penalty is 1; the coif/cap
head layers are exempt. Front and back plates do not overlap for a known facing.
Bram carries his spare mantle unequipped, because wearing it over the mail and
plates would make three overlapping layers.

Open **Combat → Incoming attack**, choose the hit location, armor facing, damage
type and armor penetration, then open **Incoming damage…** and enter basic damage.
These original synthetic profiles demonstrate the app's calculations on fresh
fixtures with the **None** house-rule set; previewing does not change HP.

| Character and attack | Result to inspect |
| --- | --- |
| Kestrel: front torso, 10 cutting | DR 8, 2 penetrating damage, 3 injury; crushing against the same layers has DR 4 |
| Kestrel: skull or eye | Cutting skull DR 9 includes natural skull DR; the visor gives eye DR 2 from the front and 0 from a side |
| Kestrel: front left hand, 12 impaling, divisor 2 | Effective DR 1, pre-cap injury 11, destruction hint and the extremity HP-loss cap |
| Bram: front vitals, 12 impaling, divisor 2 | DR 10 becomes 5, 7 penetrates and ×3 gives 21 injury; torso impaling DR is 8 from the back and 5 from a side |
| Bram: front torso, divisor 3 | Effective DR 3 normally, or 4 with the campaign's natural-DR protection option |
| Mira: torso, burning | Quilt plus mantle gives burning DR 5 versus default DR 2 |
| Sable: torso, burning | DR 6; one Warden's Stitch wins and the other is suppressed rather than both stacking |
| Orin: torso, corrosion | Front DR 3, back/side DR 0; the inner quilt still provides crushing DR 1 |

The weapon examples include cutting, impaling and crushing modes, an unbalanced
parry, close reach, bow ST and armor divisors. Ammunition consumption, tether
entanglement and flexible-armor blunt trauma remain manual; the damage tool
computes penetration, injury and supported location effects.
Fresh enchanted purchases have synthetic item Power 15, so their mechanical
bonuses function at normal mana. The equipment refresh fills blank Power on
matching unconfigured enchantments on existing top-level library purchases;
manually recorded values are kept.

## Fictional sourcebooks

Every synthetic library entry, including languages, techniques, styles, modifiers
and active effects, cites one of these fictional books and a section locator.
These abbreviations are distinct from every default campaign source abbreviation.
The app still creates its normal 17 published-source metadata rows when a campaign
is created; none of this synthetic content cites those rows.

| Fictional title | Key | Abbreviation | Content |
| --- | --- | --- | --- |
| Greyhaven Lives and Vows | `lantern_lives` | `LCGV` | Traits, languages, modifiers |
| The Shoalwatch Training Almanac | `lantern_training` | `LCST` | Skills, techniques, styles, Trail Scout build template |
| Tideglass Rites and Resonances | `lantern_rites` | `LCTR` | Spells, enchantments, active effects |
| The Quaywright’s Outfit Ledger | `lantern_outfits` | `LCQO` | Items |

Definitions carry complete/definition metadata. Purchases capture current pricing
resolutions and owned mechanics. The equipment uses independent keyed attack
modes, fixed and ST-multiplier Range, directional armor and typed DR, plus
mechanical accuracy, block, weight and skill enchantments. These fields use the
same v13/shared schemas as normal API and MCP writes.

## Reusable scripts and MCP acceptance

To create only Lantern Coast (without refreshing Sample):

```sh
./scripts/dev-worktree.sh run --rm migrate bun run db:seed:lantern
```

`seedLanternCoast(ownerId)` can also be imported by other seed scripts. The
transport-neutral `populateLanternCoast` recipe accepts a request function and a
player resolver, so both adapters create identical content from the same data.
The standard script creates six separate demo players and assigns Bram a manager
role. The MCP adapter uses one existing account for all characters, because user
creation is outside MCP's domain surface.

The read-only guest preview ([preview-mode.md](../docs/specs/preview-mode.md))
uses the same campaign under separate `@preview.invalid` system accounts.
It is on by default: the server provisions it at startup and `bun run db:seed`
includes it. Set `PREVIEW_MODE_ENABLED=false` to disable it. To build or rebuild
the preview by hand:

```sh
./scripts/dev-worktree.sh run --rm migrate bun run db:seed:preview --force
```

Those accounts cannot sign in, so the demo passwords above do not apply to them.

`bun run db:seed:lantern:mcp` is an NDJSON bridge for a connected-tool orchestrator:
it emits `{kind: "call", name, args}` on stdout, consumes the tool's
`{status, body}` structured result on stdin, and ends with
`{kind: "complete", campaignId, characterIds, calls}`. It creates content only
through MCP tool calls and never opens a direct REST connection. The orchestrator
must check for an existing campaign before starting. This bridge creates a fresh
campaign; it does not implement the standard script's database identity lock or
whole-recipe transaction. A fixed `LANTERN_SEED_RUN_KEY` makes individual mutation
retry keys reproducible within a run. Check each result before advancing; keep
failed runs' acknowledged IDs to repair partial remote content.

The real `/mcp` integration test creates the same entire graph under one existing
owner and compares it with the standard multi-user REST seed, including current
pricing, snapshots, nested items, effects, logs, XP and encounter content. It
normalizes generated IDs/revisions/timestamps and the allowed owner/author
change, asserts no additional users, and verifies delegated audit provenance.
It obeys the real MCP rate budget, so this test may take over a minute.
It is an explicit agent pre-PR acceptance check outside CI; run
`bun run test:acceptance:mcp-seed` and record the tested commit/result before
opening a PR or pushing code changes to it. The normal seed and focused MCP
parity/security tests remain in CI.

## Repeat runs and isolation

- The whole standard seed runs in one PostgreSQL transaction. Advisory locks
  serialize seed runs. A failure leaves no partial campaign or character graph.
- **Sample** retains its existing merge/upsert behavior: rerunning refreshes its
  bootstrap library entries.
- **The Lantern Coast** is created once per GM account and exact campaign name.
  Subsequent runs skip it completely: no duplicate rows or extra history, and no
  resetting pools, replacing player edits, or recreating deleted child rows.
  Another owner's campaign with the same name is never adopted or changed.
- Keep the seeded campaign name to retain that identity. Renaming it allows a
  fresh **The Lantern Coast** to be created on the next seed run; the renamed
  campaign and its characters remain intact. Seeding does not migrate or adopt
  the original screenshot account's separate campaign.
- Fresh campaigns receive the enriched catalog, purchases and journals. To bring
  a recognized older demo forward without deleting the database, use the explicit
  refresh below. For a completely clean dev database,
  `./scripts/dev-worktree.sh down -v` removes the development database and
  dependency volumes; restart and seed afterward.

### Refresh an existing demo conservatively

After applying migrations, run:

```sh
./scripts/dev-worktree.sh run --rm migrate bun run db:seed:lantern:refresh
```

This targets the standard demo GM's exact **The Lantern Coast** campaign.
**Revision 7 is a new ruleset, not an in-place upgrade.** Fresh campaigns and
the separately provisioned read-only guest preview use it. Older campaigns keep
their original skill and trait names, prices and weapon links. The command
finishes any outstanding upgrades through revision 6, then leaves the campaign
alone. To try the new rules without losing your party, rename the old campaign
and run the standard seed again.

For older campaigns the command compares recognized defaults with the saved
content, updates only unchanged legacy fields, and adds catalog definitions,
background purchases, journal entries and layered combat gear. Equipment
revision 3 compares armor, weapon modes and descriptions against the public V2
baseline before updating each unchanged facet. Quantities, containment,
edited readiness, HP/FP, existing
awards and campaign settings survive. Deleted older definitions/purchases stay
deleted. A campaign already at revision 2 skips the earlier library and journal
refresh, so skills or journals deleted since then stay deleted. A revision 5
campaign receives only missing maneuver entries in revision 6. This refresh
does not enable the two published options for an existing campaign, change its
current maneuvers, or replace a campaign entry with the same name or key.
Missing or ambiguous character matches are skipped and reported rather than
reconstructed. An edited old private session-4 entry is kept alongside all three
new authored journals, yielding four private entries for that character; an
unchanged generic session-4 note is replaced.

The refresh records its revision in the same transaction. Fresh campaigns already
carry that revision, and later refreshes do nothing: deleting an added skill or
note afterward does not make the command restore it. Refreshing a customized older
demo may therefore retain fewer entries than a fresh fixture. Ordinary `db:seed`
continues to skip an existing Lantern campaign and does not perform this refresh.

## Files and verification

- [sample_library.yaml](sample_library.yaml): existing small Sample catalog.
- [lantern_coast.yaml](lantern_coast.yaml): campaign settings and thirteen
  populated library categories; also importable through the in-app YAML workflow.
- [lanternCoastData.ts](../src/server/db/seeds/lanternCoastData.ts): character
  identities, purchases, nested inventory, pool state, and effect selections.
- [lanternCoast.ts](../src/server/db/seeds/lanternCoast.ts): atomic creation through
  the normal API handlers, preserving validation, library snapshots, audit,
  server-generated UUIDs, and revision behavior.
- [lanternCoastContent.ts](../src/server/db/seeds/lanternCoastContent.ts): shared recipe
  used by both adapters.
- [lanternCoastRefresh.ts](../src/server/db/seeds/lanternCoastRefresh.ts): explicit,
  transactional upgrade of recognized older demo defaults.
- [lanternCoastEquipment.ts](../src/server/db/seeds/lanternCoastEquipment.ts) and
  [lanternCoastEquipmentV2.json](../src/server/db/seeds/lanternCoastEquipmentV2.json):
  transport-neutral equipment enrichment and its public synthetic baseline.
- [lanternCoastRevision.ts](../src/server/db/seeds/lanternCoastRevision.ts): internal
  completion marker that prevents later runs from restoring deleted additions.
- [lanternCoastV1.json](../src/server/db/seeds/lanternCoastV1.json): public synthetic
  older defaults used for conservative field comparisons; no user data.
- [lanternCoastV6.yaml](../src/server/db/seeds/lanternCoastV6.yaml) and
  [lanternCoastV6.json](../src/server/db/seeds/lanternCoastV6.json): the last
  compatible catalog and party for upgrading original campaigns.
- [lanternCoastMcp.ts](../src/server/db/seeds/lanternCoastMcp.ts): exact tool mapping
  and acknowledgement adapter.
- [lantern-coast-mcp.test.ts](../tests/acceptance/lantern-coast-mcp.test.ts):
  authenticated MCP acceptance against the complete REST graph.
- [lanternCoast.test.ts](../src/server/db/seeds/lanternCoast.test.ts): PostgreSQL
  integration coverage for usable mechanics, library ownership, nested items,
  private logs, hidden NPCs, repeat-run preservation, owner scoping, and rollback
  followed by a successful repair. Test-created campaigns and history roll back.
- [lanternCoastRefresh.test.ts](../src/server/db/seeds/lanternCoastRefresh.test.ts):
  conservative upgrades, preservation of edits and deletions, atomic failure,
  and revision-marker reruns.

```sh
./scripts/dev-worktree.sh exec -T app bun test src/server/db/seeds/lanternCoast.test.ts
./scripts/dev-worktree.sh exec -T app bun test src/server/db/seeds/lanternCoastRefresh.test.ts
./scripts/dev-worktree.sh exec -T app bun run test:acceptance:mcp-seed
```

## Optional artwork

The six character portraits are included. A campaign cover is optional.
The standard seed, guest preview and MCP bridge upload matching files in
`bootstrap/lantern_coast_art/` when media storage is enabled. Supported formats are
WebP, PNG and JPEG (10 MiB maximum); the media pipeline sanitizes and resizes them.

| File (any supported extension) | Attached to |
| --- | --- |
| `cover.webp` | The Lantern Coast campaign cover |
| `kestrel-vale.webp` | Kestrel Vale |
| `mira-ashfall.webp` | Mira Ashfall |
| `bram-stonebridge.webp` | Bram Stonebridge |
| `iona-reedwake.webp` | Iona Reedwake |
| `sable-fenwick.webp` | Sable Fenwick |
| `orin-bellstrand.webp` | Orin Bellstrand |

Missing files are skipped. Artwork applies when a campaign is first seeded; the
refresh command does not replace existing portraits or covers.
