# Design Spec: Application Overview & Orientation

> **Read this first.** This is the entry point for the design-spec set. It
> describes the current state of Sunbolt — what it does for
> users, how the code is laid out, and where to go for the deep dives. It is
> written so a fresh session (human or LLM) can get oriented **without**
> scanning the whole tree first.

## What this is

Sunbolt is a **local-first Progressive Web App** for running
GURPS 4e player characters, campaigns, shared campaign content, and delegated
agent access. It is a single Bun process that serves the HTTP API, OAuth and
MCP, a WebSocket push channel, the OpenAPI document, and the React PWA client —
all on one origin, one port.

The official hosted instance is [gurps.abundant.zip](https://gurps.abundant.zip).
The root [README](../../README.md) is the player-facing introduction, with
current desktop/mobile screenshots and self-hosting/environment documentation
at the end. `APP_HOSTNAME` is the bare public hostname; the server derives HTTPS
in production and HTTP with `PORT` in development/test for all public app URLs.
Screenshot provenance and refresh notes live in
[screenshots/README.md](../screenshots/README.md).

Optional server OpenTelemetry export sends request, sync, database pool, WebSocket, worker, authentication, email and observed user activity signals to an OTLP collector; see [the operator guide](../observability.md). Client-side outbox visibility is not included.

The production image ships only production dependencies. The HTTP app denies
framing, restricts scripts to same-origin files in the PWA and admin app,
caches content-hashed assets immutably, and keeps HTML and service-worker
entrypoints uncached so releases remain discoverable (see
[architecture.md](architecture.md)).

A first download that fails displays its reason and a retry action; an ended session
before that download completes offers sign-in instead of an indefinite loading state.

The defining product promise is **edits never disappear**. Every character
mutation is written to IndexedDB and journaled to a durable outbox *before*
anything touches the network, so a player can keep editing a stale tab with no
connectivity indefinitely and converge later. See
[offline-sync.md](offline-sync.md).

When an older unsaved library addition lacks enough evidence to recover its
campaign-change order during an app upgrade, sync retains it and asks the user
to confirm the original or destination campaign in the sync log before replay.

## Document map

| Doc | Covers |
|---|---|
| [active-effects-skill-procedures.md](active-effects-skill-procedures.md) | Campaign active effects, owned character instances, contextual skill modifiers, actions and level benefits. |
| **overview.md** (this file) | Product surface, feature catalog, codebase map, orientation notes. |
| [architecture.md](architecture.md) | Stack, process model, request lifecycle, data model, auth, testing, deploy. |
| [interaction-design.md](interaction-design.md) | Character-sheet summary tables, disclosures, draft lifetime and explicit-save working drafts, read/recovery states, account security flows, rich-text links, toasts, responsive layout, and shared UI primitives. |
| [offline-sync.md](offline-sync.md) | The local-first / outbox / cursor / WebSocket system in depth. |
| [races.md](races.md) | Campaign races, variants/forms/lenses, one owned Overview choice and racial mechanics. |
| [library-calculation-rules.md](library-calculation-rules.md) | Declarative pricing, source editions, completeness, snapshots, modifiers and item modes. |
| [library-entry-text.md](library-entry-text.md) | Library entries as printed lines: the line registry shared by the editor, the guide and agents. |
| [campaign-content-sharing.md](campaign-content-sharing.md) | Campaigns, roles, invitations, the share gate / minimal view, and the YAML library. |
| [media-uploads.md](media-uploads.md) | Portraits, campaign covers, S3-compatible storage, public immutable caching and queued offline uploads. |
| [history-tracking.md](history-tracking.md) | The append-only audit-log subsystem (character + campaign history). |
| [mcp-agent-access.md](mcp-agent-access.md) | Same-process MCP/OAuth delegation, player API coverage, and parity gates. |
| [notifications.md](notifications.md) | Notification recipients, account settings, email policy, desktop opt-in and durable delivery. |
| [equipment-loadouts.md](equipment-loadouts.md) | Complete and partial packing instructions, encumbrance previews and atomic Equip/Restore from Inventory or Combat. |
| [group-gear.md](group-gear.md) | Optional campaign inventory, permissions, sharing loot and taking gear onto a sheet. |
| [build-templates.md](build-templates.md) | Campaign build templates written as printed lines, book-priced preview and atomic application to a character. |
| [json-fields.md](json-fields.md) | Catalog of every JSON/JSONB field, its Zod schema, and where it's validated. |
| [recycle-bin.md](recycle-bin.md) | The 30-day recycle bin for characters and campaigns: soft delete, restore, nightly purge, sync behaviour and the agent restriction. |
| [preview-mode.md](preview-mode.md) | The read-only guest preview: guest tokens, the route allow-list, the database guard, system accounts and provisioning. |

The **rules of engagement** (invariants you must not break, and the multi-site
checklists for extending sync/history) live in
[`AGENTS.md`](../../AGENTS.md), not here. These specs describe *what exists*;
`AGENTS.md` prescribes *what you must keep true*. Keep the two in sync — see
"Maintaining these docs" below.

---

## Portraits and campaign covers

With object storage configured in production (or automatic local storage in
development/test), character editors can add portraits and campaign owners can
add covers. The Overview Identity panel shows a portrait or neutral silhouette;
clicking it opens a portrait editor with upload/removal controls and image help.
Campaign cover controls and help live in the Campaign section of the centered
settings dialog, alongside separate Rules and Members sections. Workspace headers
only display covers. Selections and replacements queue locally,
including offline, and sync independently of text edits. At heights up to 500px,
the settings dialog keeps a compact label, Close button, section tabs and Save/Cancel
visible while the full campaign name and reduced cover preview scroll with the
upload controls. Portraits also appear
in minimal campaign views. Images are sanitized into two WebP sizes and served
through public, unguessable, immutable URLs; browser caches may retain them after
logout or removal. See [media-uploads.md](media-uploads.md) for access, limits and
recovery, and [../media-storage.md](../media-storage.md) for Garage/Unraid setup.

The subsystem lives in `src/server/services/media/`, `src/server/routes/media.ts`,
`src/shared/schemas/media.ts`, `src/client/components/MediaImage.tsx`, and
`src/client/sync/mediaUploads.ts` / `mediaRecovery.ts`. `/admin/media` is in the
separate admin entry. `docker-compose.media.yml` adds optional Garage storage.
Development/CI can use `services/media/localStorage.ts` without Garage; production
rejects the filesystem backend. See the storage guide for environment selection.

## Delegated agent access

[MCP agent access](mcp-agent-access.md) provides remote Streamable HTTP at `/mcp`
and OAuth delegation on the same app server. Settings lists connected clients
and confirms destructive revocation before invalidating their grants, while
`/oauth/consent` grants plain-language read/write/manage scopes.
If the player's primary sign-in is no longer recent, the authorization flow
returns to an explanatory login screen before rendering any approval controls,
then resumes the complete consent request after login.
Authorization discovery supports ChatGPT-style Client ID Metadata Documents and
Claude-compatible Dynamic Client Registration, so supported public clients need
no per-client server configuration or shared secret.
The tools use server-local names such as `list_characters` and `character_skill`,
without an application prefix. Related writes share entity tools with explicit
actions; reads remain separate. Clients refresh tool discovery after the rename.
Every player-domain raw API operation has an exact tool/action mapping; typed
media actions share one tool with action-specific schemas and permissions. Security, administration,
replication, and transport endpoints have exact checked-in exclusions. MCP commits
use the same route graph, validation, authorization, audit, revisions, and
invalidation behavior as REST. Successful mutations return a compact
acknowledgement rather than echoing complete character/campaign resources; errors
retain their actionable body and agents re-read when refreshed state is needed.
Successful result payloads are emitted only as structured content, with concise
status text instead of a duplicate JSON copy.
Agents import library content with `write_library_entries`: up to 100 entries as the
lines a book prints, checked first, with problems located by line, and saved all or
nothing. `read_library_entries` returns the same text and `get_library_line_reference`
the accepted wording. The server also publishes its workflow skills, including the
library authoring guide, to clients that support skills over MCP.
Settings → **Experimental Features** includes an account-wide **MCP UI** toggle,
off by default. Its runtime gate hides UI metadata/resources when disabled;
ordinary tools keep working, and clients refresh tool discovery after changes.
Opted-in MCP Apps clients can render `get_character` as an embedded read-only character
sheet with Overview, Traits, Skills, Magic, and Inventory sections. It shares the
web app's presentation components and theme. Refresh rechecks access through the
same tool; limited viewers receive public identity only. The generic UI resource
ships separately from the PWA in `dist/mcp-ui/character.html`. Focused
`get_character_inventory_item` and `get_campaign_library_skill` reads render one
item/container subtree or campaign skill definition as a compact card, without
sheet navigation or unrelated collections. In the embedded sheet an inventory link
(from item spells or a powerstone) switches to Inventory, expands the container
holding the item and highlights it; only `#inventory-…` anchors resolve there, and
the panel stays read-only. They share authoritative calculations
and item disclosures, while enforcing the same
share gate and restricted-entry rules.
Character, campaign, encounter, adventure-log, invitation, notification, and
campaign-library reads offer bounded search/limit/offset controls, with library
section selection, so agents can avoid loading unrelated context. History feeds
remain cursor-paginated. Compatible clients also receive compressed MCP responses.
Character, campaign, encounter and adventure-log text filters, plus admin user
and campaign searches, treat `%`, `_` and backslash as literal characters rather
than SQL pattern syntax. These searches remain case-insensitive.

Reusable [Sunbolt workflow skills](../agent-skills.md) cover character advancement,
equipment and packing, campaign-library authoring, session wrap-up, and encounter
preparation. Clients can package these with their connected Sunbolt tools. Synthetic
behavioral evals check the skills against the emitted tool schemas; they do not
change server permissions or install a client plugin automatically.

## User-facing features

### Sourcebooks

Library entries link to campaign sourcebooks by UUID. Editing a book's title,
abbreviation or edition keeps its links intact. A sourcebook needs a title and an
**Abbreviation** line; entries then cite it as **Source: B223**. If books share an
abbreviation, the edition or title goes in brackets: `B (Fourth Edition Revised) 223`.
Definition keys are kept through edits and never shown in lines; **Add another
edition** in an entry's menu starts a second edition under the same key. Portable
YAML labels translate to/from
UUIDs at import/export, including nested pricing references. Migration 0068
backfills existing links; Dexie v17 upgrades cached and queued edits.
Each row under Sources shows how many accessible library entries cite the book,
across all categories. Counts update with local edits and ignore search and the
source filter.

### Library selection

Library autocomplete menus render above sheet navigation, outside their form's
stacking context (inside the enclosing native dialog when applicable). They stay
within the visual viewport, follow scrolling/resizing, and close when their
containing form is folded away.

### Table column filters

Every application data table uses the shared `components/ui/Table.tsx` framework;
the campaign library is a list, not a table.
Each filterable data column heading carries a funnel button (**Filter <column>**)
that opens a searchable checklist of exact values; right-click, Alt-click and
Shift+F10 on the heading remain shortcuts. Heading labels themselves only sort
(sortable columns) or do nothing.
Selected values within one column match any selection; filters across columns
combine. Numeric headings may use a range filter instead (slider from zero to the
column's highest value, with open ends), as Inventory's Qty, Wt and Cost do. Active filters appear as named, individually removable chips, and a table-level **Clear all filters**
control stays available even when no rows match. Counts combine search and column
filters (“N of M”), including the Inventory header. Clearing a column restores all
its values. Options include the source rows supplied by the table even when search
or folding hides them; paginated admin tables filter the currently loaded page.
Grouped summaries and their editors hide together without unmounting drafts.
Inventory filters open nested contents while active; weapon filters keep a weapon's
attack modes together. Search, sorting and folds still apply independently.

Filter selections are remembered only in device-local `localStorage`
(`gpc:table-filters:v1:*`), scoped by character/campaign/table identity, and cleared
on logout. No API, outbox or server preference is written. Storage failures
leave filtering usable and show a notice. The framework defaults to filtering on;
callers may set `filterable={false}` on `Table` or `TableHeader` (including
`SortableHeader`). Action and reorder columns remain plain headers without filters.
The portaled menu uses shared viewport collision handling, dynamic viewport size
limits, internal scrolling, Escape/outside dismissal and keyboard focus management.

### Public introduction

Unauthenticated visitors to `/` see `LandingPage`: character builds, loadouts,
public sharing, offline use, registration and sign-in. Real screenshots show
mobile combat, Kestrel's skills and armor, and the Lantern Coast roster.
The headline keeps its two phrases on separate lines at tablet and desktop widths.
The landing page and root README use the same canonical files in
`public/screenshots/`; see [capture instructions](../screenshots/README.md).

**Try without an account** opens `/preview` when the sample is ready. Guest
preview is on by default; set `PREVIEW_MODE_ENABLED=false` to opt out.
Visitors can explore the Lantern Coast campaign but cannot edit it. The persistent
read-only banner offers **Create your account** and **Exit preview**.
See [preview-mode.md](preview-mode.md).

Authenticated visitors retain the recent-character dashboard. Password and
passkey sign-in restore validated internal destinations, including their query
and sheet anchor; OAuth reauthentication retains its request query. Admin
destinations use their own allow-list.

### Accounts & authentication
- Email/password registration and login (`/register`, `/login`).
- **Passkeys / WebAuthn** as an optional second credential — register, list,
  and sign in with a passkey (`/auth/passkeys/*`). Ceremonies are verified by
  `@simplewebauthn/server` (origin/RP, challenge, type, flags, COSE algorithm,
  signature, and counter), not by an application-owned binary parser.
- **Re-authentication for sensitive actions**: when adding a passkey or creating an API key needs a recent sign-in, Settings shows an inline **Sign in again** notice that returns to the same section (`#passkeys` / `#api-keys`); nothing is retried automatically. Passkey, API-key and connected-app lists show loading, offline, error-with-Retry and stale states.
- **Password reset** by emailed token (`/forgot-password` → `/reset-password`). An invalid or expired token offers a direct path to request another link.
- **Public-auth rate limits**: durable Postgres counters bound registration by
  source IP and password login by source IP plus a normalized account budget
  consumed only by failed logins across source IPs. Recovery and passkey requests
  retain source and (when supplied) account budgets. Throttled requests return
  JSON `429` with `Retry-After`.
- **API keys** for programmatic access, created and revoked from Settings.
- JWT access tokens + rotating refresh tokens. Password changes and recovery
  advance a server-checked authentication version so every older JWT is rejected;
  recovery also revokes API keys and removes passkeys. Creating a new passkey or
  API key requires a primary sign-in within the last ten minutes. Refresh
  replacement is transactional and supports a bounded idempotent retry after a
  lost response. Nightly maintenance deletes expired refresh-token rows;
  unexpired revoked ancestors remain available for retry and replay detection.
- **Account suspension**: a suspended user is bounced to `/suspended`; admins
  can suspend / unsuspend / schedule purge.
- **Unsaved changes at sign-out**: logout and password change check queued
  edits, unsaved images, pending theme preferences, and queued account-setting
  toggles before ending the session.
  A confirmation offers **Keep editing** or explicit discard; cancel preserves
  the signed-in session and local work. Confirmed sign-out still purges all
  account data from this device.

### Character sheet (the core surface)

- **Race.** Overview Identity has one Race control, default Human. Campaign owners author racial templates, complete variants, alternate forms and additive lenses in Library → Races. Variants and forms are written as what differs from their race. Components keep stable keys through edits. Apply preserves personal purchases; owned attributes/effects/training and one printed Race cost survive library edits, deletion and campaign moves. Race-only skill projections are read-only. See [races.md](races.md).
Route `/characters/:id`. Sectioned sheet
(`src/client/features/characters/CharacterSheetPage.tsx`), destinations:
**Overview, Combat, Traits, Skills, Magic, Inventory, History**.
Overview is the default section when opening a character. Magic is hidden on a read-only
view of a non-magical character; owners always have it available to add magic.
Inventory items, traits, skills, and spells have stable ID-based URL anchors
(`#inventory-<id>`, `#trait-<id>`, `#skill-<id>`, `#spell-<id>`). Opening a
character URL with one of these hashes selects the matching section, opens its
panel, and scrolls to the highlighted entry. Notification links use `#history`
  to select and focus the History section. Inventory links reveal nested
items inside closed containers. Weapon names in Attacks, armor layers and DB
sources in Incoming attack, and equipment named in active defenses
link to their inventory entries without a page reload. Incoming attack lists innate
DR by contributing source name and source ID, combining declarations from the same
source. Trait contributions link to the owned trait row; the target is revealed
through search and column filters without automatically opening its editor.

**Share…** in a character card's `⋯` menu on the Characters page lets its owner
create and manage independent public links.
Anyone with a link can open a read-only sheet without an account. The page shows
saved character data as of that load and does not update until refreshed.
Its equipment can be searched, filtered to equipped gear or one item type,
grouped, sorted and folded without an account; the Plain HTML copy marks equipped
gear and container contents without any controls.
Notes render as sanitized Markdown, collections are compact tables, and
Equipment lays nested containers out in one indented table per location.
Section navigation is enhanced when JavaScript is available; **Plain HTML**
can be saved for offline reading, and both views print the complete sheet.
Revoking one link leaves the others alone. See
[campaign-content-sharing.md](campaign-content-sharing.md#public-character-links).

First-time users without characters see a **Create your first character** action;
the signed-in home (the Characters listing) omits generic onboarding and returning-user filler. Character
creation trims names, prevents duplicate pending submits, and preserves a new draft typed while an
earlier creation finishes.

The Characters listing (`/` and `/characters`), campaign overview roster, and GM
dashboard use the shared `CharacterCard` presentation. Each card shows its
portrait/name as a sheet link, the synced campaign name as a separate campaign
link when assigned (omitted inside a campaign's own roster and dashboard), and one
ST/DX/IQ/HT summary. All read from the local
mirror. Minimal campaign viewers see identity without attributes; masked rows
awaiting full rehydration also hide the attribute line. GM cards use effective
attributes and append live pools, secondary stats, conditions and skill lookup;
unavailable mechanics hide their numbers. GM name links open the sheet in a new tab.

- **Sheet navigation and icons.** A floating bottom daisyUI dock at widths of
  768px and above replaces the sheet tab bar, with etched outline icons, labels,
  entry counts, and a short underline in the theme's primary color. Below 768px
  a bottom-right FAB shows the active section icon and opens a balanced two-ring
  flower speed dial with 48px icon buttons for all available destinations.
  Each petal has a permanent label below
  its icon and a separate entry-count badge where applicable, with no tooltip.
  The wider rings keep labels apart and inside a 320px viewport;
  selecting a section closes the flower and focuses/scrolls its visible heading.
  Escape, outside click, and leaving the navigation close it. Closed petals are
  hidden from keyboard and assistive technology. Safe-area spacing and bottom
  content padding protect controls from the dock/FAB. The closed FAB stays below
  header popovers so pool labels and explanations remain readable; the open
  flower and its backdrop rise above the header. Navigation yields to modal
  dialogs. Reduced motion disables the flower entrance and sync rotation.
  `SheetNavigation.tsx` owns this responsive control. Overview appears first in
  the dock and mobile navigation and Overview is the initial view.
  `AppIcon.tsx` standardizes
  Lucide icons at a 1.75 stroke weight: swords, portrait, fingerprint, target,
  book, backpack and history for the sheet, with matching map, bell,
  sun/moon, edit, shield, and six-sided die icons across related controls.
- **Narrow-screen navigation.** The character sheet uses an icon-only navigation menu below
  1280px; the character name stays in the sheet heading. HP and FP sit together rather than
  stretching across tablet screens. On other pages, Characters and Campaigns remain named
  destinations; the account trigger becomes icon-only below 768px, with the account identity
  inside its menu. Escape closes the menu and returns focus to its trigger.
- **Compact combat view and folding.** Combat uses a smaller identity header.
  Other editable identity names use smaller display type below 640px so ordinary
  names fit on phones; unusually long names remain scrollable within the input.
  Read-only identity headings wrap long names within the content width.
  The Overview section places the sheet overview cards (attributes, secondary
  stats, status, ledger and encumbrance) directly under the
  Overview heading, above the non-collapsible Identity card; other destinations
  do not display them. Attributes, Secondary attributes, and Status stay expanded inside
  it, with one heading each. The Points card is a compact, non-folding card
  showing the total (a tooltip target listing every bucket and the cap) and
  **Available** points, which is negative when over the cap. The identity header has no separate points widget. Encumbrance is a
  non-folding stat card with its tier badge right-aligned in the header and only the carry bar
  inside (Move and Dodge live in Secondary attributes); it stretches so the two Overview columns
  end together. A hexagon beside a number opens the situations that would change it; see
  [Situations](active-effects-skill-procedures.md#situations). Skills, Traits, Inventory, and main Combat sections have keyboard-accessible
  folding headers: the title and chevron toggle them, not the empty header background. Magic collections instead have plain headings and compact tables. On Combat, Attacks, Incoming attack, and the optional Turn
  tracker fold independently. Incoming attack groups the body map, target/facing
  controls, active defenses, DR, and damage application in one open-by-default
  section. Main section headers use matching outline icons where the
  icon identifies the content. `FoldSection` saves
  open/closed preferences per character/section in device-local `localStorage`
  (`gpc:fold:*`), never the server. Content stays mounted while folded so drafts,
  pending saves, roll state and selections survive folding. Storage failures do
  not prevent folding. The point ledger, defense breakdowns, and the full DR
  details start folded. The armor body map is the single all-location DR overview.
- **Markdown descriptions.** Library entries render sanitized CommonMark/GFM
  descriptions; the entry editor uses the shared formatting toolbar and
  raw-markdown mode. Character skill copied notes have expandable markdown
  descriptions. Trait notes render markdown for readers and offer a markdown
  preview beside the compact source editor for owners. Only safe links retain
  link styling and navigation after sanitization.
- **Overview section's Identity panel.** Name, height, weight, age, **birthdate** (free-form
  text, e.g. "3/7/0402"), campaign assignment, and
  a **Description** field (stored in the existing `appearance` column). No
  per-character "player" field is
  tracked — the character's owner (the authenticated user who created
  it) is the player. **Tech level** is likewise not set per character:
  it's read-only here, sourced from the parent campaign (or an em dash
  when campaignless). Description opens as sanitized markdown with clickable
  links. Owners use its pencil **Edit description** action to open the editor;
  **Done editing description** commits the current draft and returns to the
  rendered view. The editor stays mounted once opened so closing it preserves
  its draft and source/rich mode. Rollbacks flash the description in either mode.
  Description is edited with the same
  WYSIWYG **markdown editor** (`RichTextEditor`/`Markdown`,
  `src/client/components/markdown/`) used by the adventure log, with a
  raw-markdown/source toggle and sanitized rendering. Links use a themed dialog
  (never `window.prompt`) and the source mode has a working formatting toolbar; see
  [interaction-design.md](interaction-design.md#rich-text-editing). It has no separate
  Notes destination or duplicate editing surface.
- **Campaign assignment.** Overview shows the campaign as a link with an editor-only
  edit pencil, or **No campaign** when unassigned. The pencil first opens the
  library-link warning; **Continue** replaces the link with the campaign dropdown
  and a cancel action. Choosing a different campaign or **No campaign** then opens
  **Are you sure?**, naming the old and new campaign. Only **Change campaign**
  enqueues the local-first patch and returns to the link. First assignment uses
  the same steps; unchanged selections do not prompt. Canceling the warning
  retains the link; canceling the final confirmation retains the dropdown and
  original assignment. Editing clears when the displayed character, its campaign,
  or write access changes. Names and choices come from Dexie for offline use.
  `src/client/features/characters/CampaignAssignmentControl.tsx` owns this flow.
- **Attributes, Secondary & Status cards.** ST/DX/IQ/HT drive HP, FP,
  Will, Per, Basic Speed, Basic Move, Dodge, basic **thrust/swing
  damage** (B16 table, shown as "Thr / Sw"), etc. The **Secondary attributes** card
  surfaces the six secondary stats (HP, Will, Per, FP, Basic Speed, Basic
  Move) with their effective values and per-stat ✦ temp-modifier
  popovers; amber values, deltas and ✦ buttons appear only for an active temporary boost, never for permanent purchases. The **Status** card shows derived combat values not displayed
  elsewhere — Dodge, Basic Lift, and Thr / Sw; Parry + and Block + appear only when
  nonzero. The sheet has no separate All characters link; the global Character
  destination covers it, and a read-only badge sits beside the identity heading. Current HP/FP live in the
  persistent **Current Status** controls; the **Show status header** preference can
  also show posture, maneuver, and conditions there. The sheet's top row no longer duplicates the six secondary
  numbers. Temporary ST/HT boosts
  affect their normal derived values but not maximum HP/FP; only the
  dedicated temporary HP/FP modifiers change those maxima (M37). Basic
  Lift rounds to the nearest whole number once it reaches 10 (B15). All
  GURPS math is pure and shared (`src/shared/domain/`).
- **Points.** Live point totals vs the campaign point target (the header shows the total and **Available**, which goes negative when over), with
  disadvantage / quirk cap warnings. The disadvantage limit counts each negative
  purchase separately (low attributes, lowered secondaries, negative traits and
  language deficits); quirks have their own limit, racial costs are exempt, and a
  trait marked **Doesn't count toward disadvantage limit** (campaign-required,
  B11) still costs its points but is left out. Warning codes stay stable for API and
  dismissal persistence, while every active and dismissed warning is presented
  with a human-readable label; legacy unknown codes receive a readable fallback.
- **Offline mechanical definitions.** Trait/skill cursor rows carry validated
  `libraryMechanics` declarations with source ID, campaign, revision and explicit
  availability. Both player and GM readers derive from these durable rows, with
  no library HTTP request on their calculation path. Closing and reopening offline
  retains bonuses. Definitions are saved on owned Postgres rows as well as in Dexie.
  Deletion, renamed replacement and campaign transfer detach live links while
  preserving paid mechanics, selections and source/version provenance. Recreating
  the same name never reattaches old copies. Sheet rows show whether rules follow
  library updates or are retained; history records mechanics updates/detachment.
  Already unresolved legacy definitions pause calculated panels
  and rolls with an explanation; identity, trait, inventory and description editing remain
  available (inventory hides its unavailable Basic Lift/encumbrance classification).
  Library edits and YAML imports advance linked child revisions transactionally,
  so incremental HTTP pulls refresh definitions even after missed WS nudges or
  offline sessions. Library rows are themselves sync-backed, so every tab's editor
  and autocompletes follow committed cursor pulls through Dexie live queries.
  WS only accelerates that cycle. Cursor-only campaign touches do not clutter history.
  Already selected definitions are saved with speculative adds as local-only metadata,
  keeping those new copies usable offline; the server resolves its own version on replay.
  All six library reference types require an existing definition of the right kind
  in the character's campaign and current actor membership. REST and every sync
  write path share `services/libraryReferences.ts`. Removing a member detaches
  live references while preserving owned rules; unavailable sources produce visible
  rejections, including a toast and add-form flash for each character entry type.
  Inventory enchantment references use the same campaign check: the server replaces
  caller-supplied mechanics with the definition's current revision and complete owned
  snapshot. Definition edits refresh linked library/character items; deletion or
  campaign transfer clears only the live ID, leaving offline mechanics intact.
- **Active effects and skill procedures.** Timed active effects are behind the owner-only **Campaign settings → Rules → Experimental features → Enable active effects** (`experimentalActiveEffects`), off for new and existing campaigns. Disabled campaigns hide character instance management and ignore them while retaining stored data. Campaign owners can still write library definitions; situations (every "when" rule, switched beside the number it changes, in the header, or as chips in a roll), manual temporary stat modifiers and skill procedures remain available. When enabled, campaign-defined and custom effect instances retain their owned mechanics, offline sync, REST/MCP operations and typed capability/sense/resistance labels, and the Combat → Active Effects panel lets players apply library/custom effects, inspect notes and duration, deactivate, expire, detach or remove instances. Skills carry contextual modifiers, action previews and level-threshold benefits through owned snapshots, REST/MCP and YAML v15. See [the subsystem spec](active-effects-skill-procedures.md).
- **Temporary effects.** Per-stat ✦ modifier popovers are the single
  way to add temp modifiers, backed by a reserved `manual` sentinel
  entry in the `characters.temp_effects` JSONB list. There is no longer
  any named-effects list or add form — the `manual` entry is the only
  entry that ever gets written, keyed by axis (ST/DX/IQ/HT/HP/Will/Per/
  FP/Speed/Move). "Revert all temporary buffs" clears the whole list in
  one patch. Tracked distinctly from permanent edits; never counts
  toward point cost. (Legacy named effects from before the add form was
  removed still exist in the DB and contribute to derived totals, but
  have no UI surface — "Revert all" clears them too.)
- **Traits** (advantages/disadvantages/perks/quirks) with modifier math:
  percent modifiers sum, the net is clamped at the campaign's limitation cap
  (house rule `limitationCapPercent`, default -80%, B110), the result
  rounds against the character (B102), then flat modifiers add.
  Per-level mechanical effects scale by the purchased level, including zero;
  legacy null levels count as one. Flat effects apply independently of level.
  ST-based damage depends on linked library definitions; unresolved declarations
  pause the sheet's calculated panels and rolls as described above.
  `damage_thrust` and `damage_swing` are signed flat adds to the final
  ST-based dice, after temporary ST adjustments; active sources add together.
  The sheet and attack roller share these adjusted results, then weapon adds
  apply once. Fixed weapon dice (e.g. `2d+1 pi`) are unaffected; adds are not
  automatically converted into extra dice.
  Skill-target effects respect explicit specializations (case/whitespace
  normalized). Unqualified names cover every specialty; `*` matches any name
  or specialty in its own field. Legacy `Name (Specialty)` effects retain
  that restriction unless an explicit `skillSpecialty` overrides it.
  Campaign owners write effects as **Gives** lines on library traits, skills,
  races and active effects, such as `+1 to Thaumatology per level` or
  `+2 DR on the skull when facing the undead`.
  Character owners can expand **Effects** on any trait and use a row editor:
  add, duplicate, reorder and delete rows, choose flat or per-level scaling, and
  fill target-aware fields with inline previews and errors. They can remove
  individual effect rows or clear the trait's effects;
  an emptied section returns to its compact add control. Those declarations
  are saved on the owned trait through the local-first outbox; this is also
  where an effect can safely bind one exact inventory item.
  Item-aware targets cover weapon attack, Parry, Block, damage and Accuracy.
  Selectors are deterministic: an exact local inventory id for owned mechanics,
  or portable exact normalized weapon name, governing skill/specialty, or
  library-item provenance. Optional `Primary`/alternate-mode restrictions apply
  only to attack, damage and Accuracy; global item effects reach each mode once.
  The sheet presents traits in one compact searchable table that mirrors Skills:
  Trait, Type, Points, and Level headings sort in place, Type folds into the trait
  row on narrow screens. The trait name opens its read-only details; the pencil
  beside it opens the editor directly. Sort order is a device-only per-character preference.
  Adding is collapsed until requested, and one full-width row editor opens at a
  time. The summary row supplies the name, so the editor starts with its fields.
  Notes, source rules, modifiers, and custom mechanics remain available
  there; advanced sections appear only when configured or when an owner chooses
  to add effects. Read-only campaign viewers retain search, sorting,
  ordering, and configured details without seeing mutation controls. Unsaved
  custom-effect drafts stay mounted when their disclosure or row closes, when
  another row opens, and while search temporarily hides the row.
- **Skills** with attribute/difficulty relative levels. A skill
  copied from the library retains its specialization, learned tech level,
  description, source, and prerequisites (the latter three in notes).
  The sheet presents skills as one compact searchable table. Its Skill,
  Attr/Dif, Points, and Level headings sort in place; the narrower mobile table
  folds Attr/Dif into the skill row while keeping its visible headings clickable.
  Sort order is a device-only per-character preference, survives reloads, and clears on
  logout. The skill name opens its read-only details, the level rolls, and the pencil beside the name opens one full-width inline editor directly; the add form stays collapsed
  until requested. Hovering or focusing its points input previews the net level
  as points are typed, with an attribute/training/default/modifier breakdown and
  clickable contributor links. The tooltip wraps and scrolls within the viewport;
  previewing retains the input’s normal save and rollback behavior. The editor
  uses the summary row for context, without a repeated “Edit …” title. The same
  pattern applies to trait, spell, language and technique editors; inventory
  editors retain their category heading without repeating the item name. Source & rules is absent unless that skill has configured
  TL or owned mechanics to show. Read-only viewers keep search, sorting, custom
  presentation order, details, and rolls without receiving mutation controls.
  Library definitions explicitly declare whether specialization is forbidden,
  optional, or required and whether it is free-form or selected from a catalog.
  Catalog choices can override description, prerequisites, and defaults. The
  REST, sync, and MCP copy paths enforce the policy, canonicalize catalog names,
  and materialize the selected option's defaults and generated notes.
  Specialized skills use the compact `Name/Specialization` format consistently
  across sheet rows, rolls, history, combat bindings, and GM lookup. An applied
  skill modifier is marked by a small warning-colored `✦` beside the skill name;
  hovering, focusing, or tapping it opens the source breakdown in a tooltip rather
  than expanding the row. Long selected-library captions wrap inside the add form
  without displacing its controls. Learned TL is
  independent of later campaign TL changes. Skill **defaults** are copied
  declarations: attribute plus offset or another trained skill plus offset.
  An empty list means no default; absent/null legacy definitions mean unknown,
  shown with an explanatory tooltip and no invented roll target at zero points.
  Defaults are written on a library skill's **Defaults** line, in YAML/API, and in character REST/sync fields;
  skill-source declarations support exact, same-specialty, and any-specialty matching.
  Library skills also carry an explicit TL policy: not applicable, fixed, or
  required `/TL`. A required definition cannot be learned until the player
  chooses a concrete TL; fixed definitions canonicalize the learned value.
  The shared cross-TL helper applies the asymmetric IQ-based table: higher-TL
  use is -5/-10/-15 at +1/+2/+3 TL and impossible at +4, while lower-TL use is
  -1/-3/-5/-7 and then -2 per further TL; non-IQ technological skills use
  -1 per TL in either direction. Defaults may select exact
  skills, campaign-owned groups, or tags and may declare task, campaign-rule,
  character-fact, and same-specialization-dimension conditions. Unknown
  conditions remain visible candidates but never contribute an automatic level.
  Structured prerequisites form nested AND/OR trees over skills (level,
  relative level, points, and specialization), traits/levels, attributes, TL,
  campaign rules, and explicit GM permission. A campaign owner grants a named
  GM gate by adding the skill; that grant is retained in the owned snapshot so
  later point changes and offline warnings remain stable. Campaigns either block learning
  and point increases or allow them with persistent sheet warnings; unrelated
  later edits never delete an existing skill. Prose remains beside the typed
  rule for source fidelity. Known campaign rule expressions use schema defaults;
  unavailable campaigns and unknown rule keys remain unknown. All rule data is
  captured in the owned library snapshot so offline calculation and warnings
  match the server.
  Difficulty never decides whether a default exists, including Very Hard skills.
  Basic-attribute defaults cap their source ST/DX/IQ/HT at 20 before applying
  the listed penalty (B173). Purchased levels and learned-skill defaults remain
  uncapped. This schema treats Will/Per as secondary characteristics, so they
  retain their full value; Other retains its existing fixed value of 10.
  The best available candidate wins; learned sources include purchased buy-ups,
  while zero-point bridges are excluded. The shared resolver keeps an acyclic
  source dependency graph, accepts only level improvements and uses stable ID
  ordering for reciprocal ties. Reversing a bought-up pair requires redistributing
  actual points, as in B173. Purchased improvements use the
  difference in point cost above a skill default (B173 / official FAQ 3.3.1);
  only actual points count in the ledger. Talent is added after defaults, to
  its listed target skills only. A computed level is a
  tappable roll target: it opens the same roll sheet used everywhere
  else on the character (dispatch only, so read-only viewers can roll
  too); null-level rows stay plain text. On narrow screens, each skill
  becomes a labeled card row so its name keeps the full content width instead
  of being squeezed by the attribute, points, level, and action columns.
- **Points** with one bucket per source: attributes, secondary
  characteristics, advantages, disadvantages, quirks, languages, skills,
  spells, and techniques, plus a derived `unspent`
  (`campaign.pointTarget - total`; 0 when the campaign sets no target).
  Spells used to be folded into the skills bucket and languages into
  advantages; both now total the way a printed sheet does. Legacy
  `kind='language'` trait rows still bill to the languages bucket
  (migration 0028 moved the existing ones into `character_languages`);
  `cultural_familiarity` stays an advantage until it gets an entity of
  its own.
- **Techniques** (`character_techniques`, sync-backed): Martial Arts
  p. 87 techniques bought up from a named default skill. Difficulty is
  Average (+1 per point) or Hard (the first point buys nothing, then +1
  per point), clamped by an optional `maxLevel` cap. Each technique
  carries its **default line** (`defaultModifier`: how far below the
  governing skill the technique starts, e.g. -6), so a technique with a
  written penalty doesn't expose the full skill level as a roll target
  until points are bought up. The default skill
  is resolved by name against the sheet — bare name or
  `Name/Specialization` (while accepting legacy parenthesized references) — using
  the skill's *effective* level, so
  Talents flow through; an unresolvable default renders an em dash with
  a "Skill 'X' not on sheet" tooltip instead of guessing. The default
  line and points are editable per row. A resolved
  level is a tappable roll target like a skill's. Rendered on the Skills
  tab. The compact summary table shows points and roll levels beside the name;
  narrow rows place the governing skill, difficulty, and default line below it.
  **Add technique** opens a closed-by-default creation form, and each **Edit**
  action reveals labeled fields and confirmed deletion. Closing forms and row
  editors preserves their drafts. Shared table column filters remain available.
  Default-skill references use the shared React Aria skill combobox: suggestions
  combine the character sheet and campaign library, with the campaign entry
  taking precedence for the same name and specialization. Free text remains
  available for references not yet in either list. The same picker serves
  weapon governing skills and skill-targeted trait, active-effect, and
  enchantment rules; picking a specialized skill fills both fields where the
  rule stores name and specialty separately.
  Martial-arts **styles** live in the campaign library only
  (name + technique/perk/skill lists); a character adopts one by adding
  its pieces, so there is no per-character style row.
- **Languages** (`character_languages`, sync-backed) with independent
  **spoken** and **written** fluency (None / Broken / Accented / Native,
  plus `n/a` for sign languages, B23-24). Each half costs 0/1/2/3; the add
  form's **Free native language** choice deducts 3 per unused half (IQ 6+), so
  illiteracy is −3. Points auto-seed and stay overridable (−6 to 100).
  Cultural Familiarity is a trait priced by culture: home 0, same species 1,
  other species 2. They bill to their
  own **languages** bucket in the point ledger rather than inflating
  advantages, and the add form autocompletes against the campaign's
  language library. Rendered on the Skills tab under the skills table, with
  compact summary rows showing spoken/written fluency and points. **Add language**
  opens its closed-by-default creation form; **Edit** opens a labeled row editor
  with confirmed deletion. Closing either disclosure preserves drafts. Languages
  and Techniques use the shared filterable table and their outer fold heading
  without repeating inner titles. See [interaction-design.md](interaction-design.md).
- **Magic**: a full-width shared spell table, an **Item spells** table for
  spells granted by owned magic items, and a compact **powerstones** table, each
  with Inventory links where items are involved. There are no outer collection
  folds or nested description cards. The spell toolbar shows count, points and
  Magery level; only abnormal or unknown mana, or missing Magery, adds a notice.
  Spells show college/difficulty/points metadata, rollable level, casting time,
  duration, and Maintain/Cast buttons that carry the discounted upkeep and cost,
  with sorting and column filters. One search box above the Spells heading
  filters both spells and item spells. Names open read-only Markdown
  reference dialogs; pencils open retained inline editors. Recorded spell classes
  and resistance wording appear in references and public sheets, not in the
  spell table or casting controls. Picking a library spell copies both onto the
  owned spell. Sunbolt does not resolve resistance.
  Add spell starts closed. Spell anchors reveal filtered rows without opening editing.
  Below 640px names/levels remain aligned, time/duration become metadata, and
  right-aligned actions share a horizontal row. Item spells roll at the item's
  Power (−5 in low mana, M19). Using an item costs the same energy as a normal
  casting of its spell (M19), so **Cast N** opens the energy payment dialog at the
  item's recorded cost; always-on items cost nothing and have no cast action.
  Uncarried items and no-mana zones hold item casting. Magic items have no
  charges (a former "charged" mode had no rules basis and was removed).
  Cast/Maintain open a separate
  Source/Available/Spend payment table, whose confirmation names the energy spent.
  Rolling and energy payment remain separate, with no automatic spell resolution.
  Every dialog fits the dynamic viewport; long names wrap without page scrolling.
  Spells have no default: a 0-point (legacy) spell row has a null level,
  gets no energy discount, and its Cast/Maintain actions are held. The
  cast dialog suggests drawing from a single powerstone and warns when
  energy is allocated from more than one (B481).
  Very high mana retains normal up-front casting and maintenance costs.
  Mages (including Magery 0) receive a reminder to manually restore only
  personal FP spent casting on their own turn at the start of their next turn, capped at maximum FP;
  maintenance FP is not eligible for this recovery;
  there is no automatic or timed refund, and HP/powerstones never recover
  this way. Spell rolls promote every failure to critical and distinguish
  a rolled critical failure's spectacular disaster (B235), including after closing
  the roll sheet or reloading local roll history. Spell rolls wait until campaign
  mana is known, and changing campaign or mana context closes any pending roll.
  Each cast/maintenance gesture shares one audit batch across its
  FP, HP and powerstone deductions.
- **Inventory**: nested containers (drag-and-drop, touch-enabled; drop on a
  container row to nest, anywhere else in a list to move there),
  encumbrance, armor and weapon data, cost/weight rollups. Location determines what is carried:
  On the player, Stashed, or inside a container; nested contents inherit their
  root's carried/stashed location. Equipped means worn or wielded for use and
  is the only equipment status; there is no separate Worn toggle or badge.
  Equipped is valid only on the player: REST/MCP and sync reject equipping an
  item off the player (an equipped root item created without `worn` defaults onto
  the player), a move off the player unequips the item and its contents, and
  migration 0071 cleared earlier off-player Equipped flags.
  The **Add item** button opens the add form in a modal; its location defaults to
  On the player. The section is not folded, and the selection's bulk actions share
  the toolbar row with search and Add item. While items are selected that toolbar
  sticks below the sheet header, so **Move to** (On the player, Stashed or a
  container) moves rows from anywhere in a long list without dragging.
  **Loadouts** (beside Add item and in Combat by Attacks) previews weight,
  encumbrance, Move and Dodge. **Equip**, **Carry**, **Stash** and **Unchanged**
  instructions switch together; Equip and Carry can take part of a stack (2
  potions, 20 coins), splitting it and recombining it later. A loadout can
  include partial loadouts for shared gear. Complete loadouts unequip other items in place;
  partial ones leave them alone. Containers keep their contents except explicit
  overrides. Missing items and named stash retrievals prompt review. Restore
  toggles back and offers to keep later manual edits. Inventory shows the
  next weight threshold and supports reordering, creating, duplicating and
  updating loadouts, filtering and bulk assignment, and repairing missing gear.
  Read-only viewers cannot switch or edit. See [equipment-loadouts.md](equipment-loadouts.md). Every editable
  row has a **Select {item}** checkbox with Space / Shift+Space range selection over
  the visible rows; hidden rows are deselected and bulk **Delete** names what it
  removes. The add form's fields are labelled (**Weight (lb)**, **Cost ($)**).
  Collapsing a container or type section deselects what it hides, including a deep-linked
  item's highlight, and pressing outside the panel clears the selection and highlight. The top
  summary owns carried weight, Basic Lift and encumbrance (player-carried, excluding stashed
  items); the footer adds only the raw weight of all items and total cost.
  On the player and Stashed each sort independently by Item, Qty, Wt or Cost
  (price × quantity, including a container's contents); contents sort within their
  container, and each list's sort is remembered per character on this device and
  cleared on logout (`inventoryTablePreferences.ts`). The toolbar search matches item
  names case-insensitively; column filters select item types (the item categories
  plus Other) and Qty/Wt/Cost ranges. The Item type filter's **Group by type** switch shows
  a list as folding type sections instead of its container tree: presentation only, never
  API containers or drop targets, with each item once under its first category and its
  container named on the row (Stashed defaults to stash-location sections, with
  **No location** last, until the switch is turned on). Results retain the ancestor containers needed to locate matching
  nested items while hiding every non-matching sibling and descendant. Containers
  start collapsed; their expanded/collapsed choice is remembered per character and
  container in device-local `localStorage`, never synced. A collapsed container
  shows a category-style count badge for every recursively contained item.
  Filter-driven ancestor expansion is temporary and does not change the saved choice.
  A deep link opens its ancestors without locking them; collapsing one dismisses the link. Equipped
  armor and active innate DR are aggregated per hit location in Combat → Incoming
  attack. Each enchanted armor layer expands its base DR into nested enchantment
  contributions; highest-only conflicts are resolved across every equipped layer
  covering the selected hit location and retain suppressed sources visibly for an
  auditable total; the applied source needs no redundant "winning" badge.
  Non-overlapping armor
  resolves independently, so a stronger coif enchantment does not suppress boots.
  **Inline inventory editors** replace the item edit modal. Clicking a
  category icon (Armor, Weapon/Shield, Container, Powerstone, Magic item, or
  Enchantments) opens its editor immediately below the row; clicking that same
  icon again collapses it. The pencil opens basic item details in the same
  place. Category controls are separate from row selection and container
  expansion, and hidden editors retain their drafts while switching sections.
  Attack IDs stay internal; editors show **Attack name**, **Source reference**,
  and ordinary stat labels for each alternate attack. Enchantments identify their
  source and use readable stat-effect choices without revision/snapshot text.
  Range and magic activation choices use player-facing labels. **Recalculate price**
  opens the existing pricing dialog with labeled cost/weight results and units;
  trait pricing similarly uses **Recalculate points**.
  **+ Category**, in the pencil's item-details editor, adds another role
  without changing siblings, location or equipped state. Category removal has a separate inline confirmation; containers with
  contents must be emptied first. Read-only viewers see labeled category-icon tooltips and the existing Details action.
  Fields save on blur through `useDraftField` and the local outbox. JSON leaf
  edits merge with the latest stored item inside a Dexie transaction so rapid
  edits to different armor/weapon properties cannot overwrite each other.
  Item Tech Level, Superscience, and Legality Class copy from the library on
  acquisition and can be overridden at the end of **More options**. The campaign
  **Enforce Legality Class** toggle defaults on and hides LC when off without
  deleting saved ratings. These are item ratings, not purchase checks.
  **More options** reveals unused advanced fields. Any populated optional
  field is visible even with the disclosure closed, including numeric zero and
  checked flags; blank/unchecked fields can hide again after focus leaves.
  The field stays mounted in place so promotion does not steal focus. This
  applies to armor typed DR, crushing DR, defense bonus and notes;
  weapon ST, shield DB, structured ranged range (fixed yards or ST multiplier), ammo weight per attack mode, alternate modes and notes; powerstone and
  magic-item notes; enchantment details; and basic notes. Item details hold one **Location** select (On the player, Stashed
  with its stash location combobox, or In a container) sharing the bulk Move menu's checks
  and unequip rules. Linked
  items name their library item and offer **Unlink**. Enchantments edit full typed
  effects, levels, applicability and combining in a validated form; linked ones
  stay read-only until **Make independent** and preview **Review update** changes
  from a newer local library definition before applying them.
  Armor's **Flexible armor** and **Concealable inner layer** checkboxes are never
  hidden, because a valid inner layer needs both (B286).
  The inventory armor editor and the library's **Covers** line use the same multi-select body map,
  distinguishing explicit coverage from vitals covered through the torso.
  Custom locations remain editable, and one directional choice controls
  whether coverage is unrestricted, front only or back only. Weapons retain
  damage, reach, parry, governing skill, optional shield side, ranged stats,
  and alternate attack modes. Recorded ammo weight appears in attack details,
  including public shares, standalone HTML and print; it does not change item
  weight or encumbrance. Powerstones and magic items retain their charge/energy state
  and shared validation. Legacy enchantment rows remain display metadata, while
  typed campaign or character-local enchantments contribute attack, damage, Accuracy,
  Parry/Block/DB, DR, armor divisor, weight reduction, or skill modifiers only under
  their activation rule: equipment bonuses require available Equipped gear and
  sufficient per-spell Item Power under campaign mana. Unknown Power is inactive.
  Lighten affects equipped armor/shields; Hideaway removes contents weight only. Rows show the base-to-effective contribution breakdown,
  including inactive and highest-policy-suppressed effects.
  Library templates still populate the quick-add form, and its small optional
  category/equipped controls and location selector remain available; detailed editing uses the
  new item's category icons.
  Every category has its own icon. The Equipped icon left of an item's name
  toggles it directly, without opening the editor. Off-player and read-only
  rows explain the status instead. A container's single leading package-and-chevron control
  is both its identity and its expand/collapse button; its settings open from a gear
  category action. Each
  nesting level indents one step with a faint guide line under its parent's
  chevron; a collapsed container shows its contained-item count. Below 640px
  each item is a compact two-line row: name and category icons on the left, weight over
  quantity (shown only when above 1) and cost on the right, then the edit
  action. Indentation is bounded so deep trees keep room for names. Filtering
  retains matching items' ancestor context; closing containers preserves editor
  drafts. Desktop keeps its Item/Qty/Wt/Cost columns. See
  [interaction-design.md](interaction-design.md) for the shared presentation patterns.
  Implementation lives under
  `characters/sections/inventory/` (`InventoryItemEditor`, `ItemField`, `RangedRangeField`,
  `ItemLocationField`, `ItemLibraryLink`, `EnchantmentEntryDetails`,
  `EnchantmentMechanicsForm`, `inventoryMoves`, `inventoryEditorState` and
  `itemMutations`), with regression tests for disclosure, local saves, rollback,
  category changes, moves, enchantment effects and structured-data preservation.
  Encumbered Move
  floors at 1 through 15×BL; loads above 10×BL explicitly require carrying on
  the back and cost 1 FP/second (B353, B426). Above 15×BL ordinary carrying
  gives Move 0; hauling needs adjudication. Encumbered Dodge also floors at 1 (B17).
  The shared `inventoryAvailability` follows quantities and ancestor locations.
  `inventoryContainment` enforces container parents and prevents removing a
  populated Container category through REST or sync. Deleting a container
  promotes children while preserving root carrying and external location,
  including atomic local promotion and rejection recovery.
  `weaponDamage` caps ordinary melee ST at 3× MinST and uses purchased bow/
  crossbow ST; fencing Parry subtracts encumbrance. `armorLayering` checks
  flexible/concealable inner layers and applies the non-head DX penalty.
  Invalid layering makes automatic DR and injury application unavailable;
  warnings name the overlapping pieces and use friendly body-part labels.
- **Balanced Overview cards.** The sheet uses one column on phones and two
  columns from 768px, including wide desktops. Attributes and Secondary attributes
  align at both edges; Status starts immediately below Attributes. Secondary
  values use three columns at 360–767px and from 1024px up, and modifier
  groups wrap inside their cells. Utility disclosures retain their content height.
- **Concise interaction copy.** Sheet tables, editors, combat controls, inventory,
  settings, campaign pages and library authoring omit obvious click/save/close
  instructions and filler introductions. Labels and controls carry routine
  context; actionable errors, permission warnings, rule limits and non-obvious
  consequences remain. Settings has one **Show status header**
  switch in its **Character sheet header** card.
- **Current Status and Combat tab (live-gameplay surfaces)**. Combat follows
  Overview in the navigation
  (`src/client/features/characters/sections/combat/CombatTab.tsx`),
  consolidating everything a player touches mid-session onto one inline
  surface. There is no combat modal or separate live-gameplay route; the
  player taps between live combat and the editable sheet without a route
  hop. **Current Status** is persistent on every full character section (the
  privacy-preserving minimal view does not receive it). It always holds HP and FP.
  Posture, maneuver, and conditions share one off-by-default **Show status header**
  display preference in Settings (older per-control values migrate: any one on turns it on);
  they do not change the saved combat state or its effects on the rules. Settings
  are saved per signed-in user on this device. The status controls are portaled
  into the sticky global header. The compact and desktop toolbars never appear
  together, even at fractional widths under zoom. Below 1280px, the brand mark, HP, FP, sync status,
  notifications and an icon-only right-aligned navigation hamburger occupy
  separate, nonoverlapping tracks in one row; enabled optional controls form a
  second row. The mobile pool targets
  show current/max values above warning text in a flat, divided toolbar. The menu
  retains character, campaign, account, light/dark, and
  other navigation actions. From 1280px the status controls share the navigation row
  (see below).
  The measured complete header height supplies section scroll offsets, including
  when desktop navigation wraps. Attacks, the combined
  defense/armor workspace, the Solo tracker, and roll history use the Combat tab's
  full width. Sections stack on
  mobile instead of accumulating into two independent, uneven columns. Main combat
  sections fold independently, with responsive grids inside them.
  - **Current Status** — compact HP/FP controls show their current/max values and
    important warnings. Opening a pool reveals ±1 controls, reset, a range
    control, threshold/recovery guidance, death-check actions, and the FP-floor
    warning. Posture closes after a selection; conditions stay open for multi-selection until
    **Done**. The **Maneuver** picker previews Standard, Campaign and Custom choices without saving.
    **Declare** records the maneuver and variant; **Declare again** starts a distinct declaration,
    and **Clear** stops tracking it. Custom text does not activate a published maneuver.
    The collapsed condition summary shows
    the first active condition plus `+N`. All common-condition chips normalize
    legacy Capitalized entries so old data still lights the right chip. Below 1280px,
    HP and FP share the first row with navigation and sync actions; posture,
    maneuver, and conditions appear directly below them when the status header is shown.
    From 1280px the header is one 60px row on every character page: brand, nav, then
    HP, FP, sync, bell and the account menu (36px pool buttons keep the brand mark's
    sun anchor fixed). The status header's three triggers form a strip below that row
    and join the row itself when it has measured room for them; there is no strip when the
    preference is off. The
    condition editor suggests Reeling below one-third HP but never applies it.
    Each FP lost below zero also costs
    one HP, including a decrement crossing zero (B426); FP stops at −FP,
    after which loss is HP-only. Bumpers and spell spending reuse
    `applyFatigueLoss`. Bumpers compose with the latest local draft saves across
    inputs. Combined HP/FP edits enter one local transaction
    with a shared history batch; each field retains ordinary outbox coalescing,
    server settlement and rollback toast/flash behavior. One shared
    `usePoolBumpers` instance feeds Current Status, so rapid changes never race.
    The bar is always present on the full sheet and opens one editor at a time
    with threshold/recovery
    marks and visible labels positioned from their actual values on the scale.
    Close threshold labels use staggered lanes so they retain their exact anchors
    without colliding. Each popover also has touch-sized −1/+1 controls for precise
    common adjustments. Every gesture updates Dexie immediately against the latest
    durable pool value; the panel has no separate speculative counter. A refreshed
    200 ms deadline debounces only the network drain, allowing the outbox to
    coalesce rapid same-field changes without delaying or replaying the visible
    result. Slider targets are rebased inside the same transaction.
    The two triggers share one adjustment panel. On phones it is fixed and
    centered within the viewport; at 768px and above it is anchored below the
    active trigger. The desktop panel opens toward the available right side so
    FP cannot overflow the viewport's left edge. Escape or an outside tap
    dismisses it.
    Immediate threshold warnings are visible beside the pool values; exceptional
    and certain-death bounds are de-emphasized notes rather than primary controls;
    `useConditionsToggle` mirrors the same latest-intended-ref pattern
    so two rapid condition taps before Dexie re-renders don't coalesce
    into one outbox patch and drop the first tap.
  - **Incoming attack** — a foldable workspace with equipped armor,
    active global/location innate DR, and natural skull DR 2
    (`src/shared/domain/armorDr.ts`), complementing the Attacks card's
    hit-location aim presets. A rounded, generic SVG silhouette exposes all 15
    standard locations with clickable zones, keyboard selection, and linked
    DR labels. Each label is the single keyboard control for its region.
    Custom armor/innate locations have additional labeled buttons. The figure
    starts facing front; arrows turn it to either profile or the rear without
    changing the selected location. Occluded locations remain available by name.
    Damage-type and penetration controls update the whole map and the selected
    location's layer breakdown. The same location/facing selection supplies armor
    DB to Dodge, Parry, and Block, so the displayed defense scores and armor context
    cannot drift apart. Unprotected locations remain selectable; unknown
    protection is shown as unavailable, not zero. Torso armor also protects vitals;
    explicitly listing both never counts a layer twice. Per-damage-type DR overrides
    (`armorData.typedDr` — e.g. a hauberk with 6 vs cut, 4 vs imp) and
    the legacy crushing-specific DR are shown where they differ from the
    default. Every layer contributes its override or base DR, including
    crushing overrides. Unscoped innate DR excludes eyes (B46); an explicit
    eye effect can protect them. Scoped effects, including custom locations,
    never inflate the global `derived.traitDr` total; inactive effects do not
    protect. The global trait-DR breakdown lists only unscoped effects. While
    linked trait/skill definitions are unavailable (including a cold offline
    load), DR is marked unavailable and the damage dialog cannot apply HP loss.
    Known empty effect definitions remain distinguishable from missing entries.
    An **"Incoming damage…"** button carries the one selected location, facing,
    damage type, and penetration into a dialog that displays this context read-only
    and asks for basic damage. The injury equation's tooltip explains the damage
    type multiplier, location overrides and rounding. Failed active-defense rolls also offer **Incoming damage…**,
    which closes the roll sheet and opens that same dialog with the selected attack
    context. Successful defenses and other checks do not offer this action.
    **Armor penetration** starts collapsed and shows the chosen divisor or
    Ignore DR in its summary. The effective DR and injury multiplier stay
    visible, with calculation explanations under **Injury rules**.
    Presets include armor divisors and Ignore DR;
    custom types and divisors are edited in the workspace. The campaign's **House rules**
    setting `protectNaturalDr` defaults **on** for existing/new campaigns and
    campaignless characters: divisors above 1 (including Ignore DR) affect worn
    armor only; innate and natural skull DR remain intact. Turn it off for the
    standard GURPS calculation, including Penetrating Weapon (M63). All active
    `dr` effects are treated as innate protection; free-text trait names and
    enchantment notes never decide immunity. The selected DR, silhouette labels,
    and incoming-damage result share this policy. Fractional divisors below 1
    increase the complete DR; an unprotected target gets final DR 1 (B110/B379).
    Two default-on house-rule settings cover B286 armor layering:
    `armorLayeringLimits` (an outer layer over one flexible, concealable inner
    layer; off lets armor stack freely) and `armorLayeringDxPenalty` (−1 DX for
    layering outside the head). The J Talisar set turns both off.
    Presets include (0.5), (0.2), and (0.1). Skull DR 2 never protects against
    toxic damage (B399); torso-scoped innate DR also covers vitals (B47).
    Corrosion uses ×1.5 at face and neck, and damage-type aliases use the same
    wounding and typed-DR rules. Missing campaign house rules (including a
    pre-upgrade local mirror) make DR unavailable and block damage application
    until the campaign cursor refreshes. Saved rules remain usable offline.
    Vitals use ×3 for impaling and
    piercing, or ×2 for tight-beam burning (using burning DR), replacing the
    damage type's multiplier rather than multiplying it twice. Invalid damage
    and divisor inputs cannot be applied; fatigue damage is directed to FP.
    Hardened must be accounted for in the chosen effective divisor, and
    armor DR follows the selected incoming facing; Deflect DB applies to all defenses (M67). Facing defaults to
    **Front** and offers Front, Back, Left, and Right; there is no unknown state.
    Front-only/back-only layers do not protect either side. The shared hit-location
    and facing controls resolve physical shield DB; magical Deflect is
    independent of hit location and facing. A shield with an optional left/right side protects
    the front and its matching side; an unspecified legacy shield retains its
    prior behavior. That defense-only context feeds Dodge, Parry, and
    Block while remaining explicitly separate from damage resistance.
    The dialog
    (`IncomingDamageDialog.tsx`) resolves a hit against the
    character's own DR: basic damage − DR(location) with the resolver
    honoring the incoming type's typed override first, falling back to
    the crushing override (`drCrushing`, for `cr`) then the default `dr`
    (B378), dividing the complete protection (including natural skull
    DR) by an armor divisor when standard rules are selected → penetrating
    × wounding multiplier (B379/B398-400) =
    injury (`src/shared/domain/injuryCalc.ts`), applied to HP through
    the same shared `usePoolBumpers` instance as the rest of the tab.
    Limb/extremity HP loss is capped at the minimum crippling injury using
    maximum HP (B421): HP10 arms/legs cap at 6, hands/feet at 4. The full
    pre-cap injury remains visible and drives crippling/destruction hints;
    destruction requires at least twice the crippling amount. The hint describes
    severing for cutting damage and generic destruction for other damage types. Conditions
    remain manual. Torso, skull, and eye-to-brain injuries are uncapped.
  - **Active defenses** — a fixed list alongside the body map inside Incoming
    attack. Dodge, available parries and Block show their rollable scores
    directly. The governing skill opens the breakdown, including encumbrance
    where relevant. Unavailable options are grouped separately with a tooltip
    explaining each missing roll; the declared maneuver's restrictions
    and modifiers remain visible. A single Defense bonus
    disclosure identifies contributing equipment. Choosing a score records the
    defense in the workspace; changing location, facing or score, or applying
    injury, clears that selection. Situational modifiers and applying damage
    remain player decisions. A weapon's governing skill is
    resolved via `resolveWeaponSkill` (`src/shared/domain/defenseCalc.ts`):
    an explicit `weaponData.skill` binding (exact case-insensitive
    name match, shown as "Skill 'X' not on sheet" if missing) takes
    priority; unset falls back to fuzzy name-matching the weapon's own
    name against the sheet's skills. The ST-shortfall penalty (B270,
    −1/point under `stRequired`) is subtracted from the matched level
    before Parry is computed. **Block** is derived from an actually-
    equipped shield — an item whose `weaponData.db` (Defense Bonus) is
    set, picked by `pickShield` — not merely the presence of a
    "Shield"-named skill; that shield's DB then adds to Dodge, every
    Parry, and Block (B287), along with the single highest **armor DB** from
    available equipped armor (Deflect has no location/facing restriction, M67)
    (`armorData.db`, resolved by `resolveArmorDb`). DB is shown only in
    active defenses, not in damage or injury calculations. Every numeric
    defense opens the roll sheet. Active derived Parry/Block modifiers are
    added once after halving skill, through the shared defense helpers;
    Dodge already includes its derived modifier. Captions show these totals,
    including situations left on. Additional
    situational modifiers can still be supplied in the roll sheet.
    The shared `combatAdjustments.ts` layer halves current Move/Dodge below
    one-third HP and below one-third FP, cumulatively with rounding up
    (B419/B426; [official FAQ 3.4.5.7](https://www.sjgames.com/gurps/faq/FAQ4-3.html)).
    Encumbrance precedes these reductions; DB and situational defense modifiers
    follow them (B374). Low FP halves ST for direct rolls, not weapon damage or
    minimum-ST calculations (B426 and FAQ 3.4.1.9). Manual Reeling and Shock
    chips do not trigger a second numerical penalty. Recorded stun adds −4,
    and posture limits movement and defenses. Maneuvers can further limit
    movement and forbid defenses. They never restore a defense otherwise
    unavailable. All-Out Defense applies its declared variant, not a second
    picker. Increased Dodge permits half Move; other standard variants allow a
    step (B366). Double Defense needs a failed first defense against the same
    attack and a different legal defense; resolve it at the table when the
    sheet has no such context. Wait allows no movement until triggered
    (B366). Expanded Move and Attack distinguishes the attacking arm, shield
    or cloak, and attacks by another body part (MA107). Encounter rosters
    record baseline Move and Dodge with encumbrance, not temporary maneuver
    adjustments. A maneuver-dependent roll is no longer valid after redeclaration,
    even if the name and target stay the same.
  - **Attacks** — a ledger table with one dense row per attack mode, grouped by
    equipped weapon; the weapon name (linked to its inventory entry) starts its
    group beside the first mode. Each row shows the mode and governing skill with
    the final target in one roll button, the damage dice as a roll button, the
    damage type, and a **Reach / Range** column (the ranged stat line for ranged
    modes, reach otherwise). Damage-bonus effects such as enchantments are listed
    under the damage chip. A **Dual-Weapon Attack** chip lets the player choose two
    attacks from different weapons. Dual-Weapon Attack skill and the off-hand
    penalty are resolved separately; the defender's −1 applies only against
    the same foe (B417, MA83). Sequential All-Out Attack (Double) is not
    Dual-Weapon Attack. Move and Attack applies its final skill cap only to
    ordinary melee; ranged attacks use Bulk and lose Aim. Weapon, governing skill, and damage type headers are
    the only sort controls and toggle ascending / descending. Drag handles
    (including touch long-press) are always present; focused handles also move
    with the up/down arrow keys, and moving a weapon while sorted returns the table
    to custom order starting from the visible order. Below 640px each mode stacks
    under its weapon name with Reach / Range on a muted line, the damage chip shows
    the type, and Type is not sortable. Sort and
    custom weapon order are saved per character on this device, survive reloads,
    and are cleared on logout. These are presentation preferences, not inventory
    edits, and are not server-synced (`combat/attackTablePreferences.ts`). New
    equipped weapons append to custom order. Resolved damage dice (ST
    thrust/swing + the weapon's modifiers + weapon-scoped damage effects, or
    fixed dice + weapon-scoped damage effects) apply optional B269 **Convert damage
    adds to dice** last, including +3 to 1d-1. Its stored override defaults on for J Talisar and off
    otherwise; explicit false survives readback/import. Per-die bonuses use the
    original basic dice. Types/divisors and separate modes remain independent;
    unsupported expressions and recorded weapon/enchantment data stay unchanged.
    The same dice power combat displays, previews and rolls. Damage chips are **tappable buttons that
    roll damage** (NdM+adds, B269, with the type/cut/imp/piercing
    1-point floor from B378), reach, an ST-shortfall warning line
    (B270, applied to the roll target), a ranged stat line (Acc/Range/
    RoF/Shots/Bulk/Recoil) when the weapon has one, and the resolved
    skill as a compact roll button. A mode with attack, Accuracy or damage
    effects, or an ST shortfall, has one **±** control whose viewport-bounded
    tooltip lists the Attack (including the ST arithmetic), Accuracy and Damage
    breakdowns with their source names. Attack rolls open separate range, Aim,
    hit-location and Other controls. Fixed-yard and ST-multiplier ranges use a
    structured weapon value. Enter exact yards or step between adjacent B550
    bands with chevrons. The range penalty explains the table lookup, and the
    sticky summary includes distance. The sheet shows known Min, ½D and Max,
    flags half damage at or beyond ½D, and blocks empty or out-of-range rolls.
    Unknown limits don't prevent a distance penalty. The last rolled distance
    carries across attacks on the open character sheet, even when a new mode
    requires a correction. Unrolled edits, Aim and Other don't carry over.
    Aim offers none, 1, 2 or 3+ seconds (Acc, Acc+1,
    Acc+2, capped at twice base Acc); the always-visible shared body map supplies
    hit-location penalties; compact screens place its location callouts in a
    touch-sized grid below the silhouette. Vitals and eyes are disabled for the current attack mode when
    its damage cannot target them. The default torso roll stays accessible
    without scrolling through the map. **Alternate attack modes** render as labelled
    table rows and retain independent range and Accuracy. Attack-mode effects
    apply to the matching mode; unmatched selectors are diagnosed visibly.
  - **Roll sheet** — an ephemeral bottom-sheet/dialog roller with two
    variants sharing one shell. Check rolls show the effective target and a
    `Roll vs N` action. Attack rolls combine range, Aim, hit location, rule
    bonuses and an Other modifier; the controls remain independently adjustable.
    Below effective skill 3, the attack action shows the calculated value and
    the minimum instead of allowing a roll (B345). Active defenses are exempt.
    Long roll labels wrap inside the sheet, and the Roll action stays reachable
    while controls and results scroll. Defense and skill
    rolls retain the generic modifier stepper and optional presets. Defense
    rows use the same success-roll evaluator as skills, an existing rules
    simplification.
    The **damage** variant (triggered by a `RollRequest.damage` payload,
    e.g. from an Attacks card damage chip) rolls NdM+adds instead of
    3d6-vs-target: the stepper adjusts flat adds, presets are hidden,
    and B269-enabled requests retain the pre-conversion damage so situational
    changes convert once after all adds,
    and the result shows the individual dice plus total with no
    success/crit call. The sheet's Skills and Magic tabs share the same
    roll sheet (`.RollSheet` / `RollableRow` live under `sections/`) so
    tapping a skill/spell level in those tables opens the identical
    roller. Checks and damage use the device's cryptographically secure Web
    Crypto generator, including offline. Rejection sampling gives each die
    face equal probability. Rolls remain local, not server-certified.
- **Warnings**: derived rule-violation banners the user can dismiss, restore, or
  permanently dismiss on this device. On phones they collapse to an icon beside the
  section heading.
  Overview groups active and dismissed warnings. Combat and Inventory show
  relevant encumbrance and armor warnings; Skills shows the armor DX penalty.
  Armor-layer warnings link the conflicting pieces and name affected body
  parts. Attribute warnings link to the corresponding score.
  Missing linked-rule notices name the owned traits and skills that pause
  calculations on player sheets, GM cards and encounter quick actions.
  Beyond the attribute-range and campaign-cap rules, this includes HP
  modifiers beyond ±30% of ST, FP modifiers beyond ±30% of HT (B16),
  and exceptional carrying above 10×BL (back carrying through 15×BL costs 1 FP/second).
- **History tab**: defaults to the per-character server audit log (see
  history-tracking.md) and provides a second **Roll history** sub-tab for browsing
  this character's rolls. Roll history is newest first and capped at 250 entries
  per character; adding a roll prunes the oldest entries beyond that limit. Check
  entries show target/dice/total/margin/crit and damage entries show dice/total/type.
  Entries persisted before damage rolls existed have no `kind` and deserialize as
  checks. Rolls live only in `localStorage` under
  `gurps:rollHistory:<characterId>`: they survive reloads but are never sent through
  the outbox, sync API, history API, or MCP. Sign-out calls `clearAllRollHistory` so
  account switching on the same device cannot expose prior roll labels.

Every editable input on the sheet is **draft-on-blur** and never silently
loses an edit; see `src/client/hooks/useDraftField.ts` and `AGENTS.md`
interaction rules. Older failures preserve newer raw text, durable-value readers
are scoped, and shared saver no-op checks use the current outbox transaction.
Committed queues retain their original field and session through navigation.
All production `useDraftField` save consumers use local-first writers; there
are no HTTP save consumers requiring a separate freshness protocol. Bespoke
trait, skill and spell fields share scoped row readers; nested inventory and
active-effect notes keep their individual draft identities while sharing the
existing whole-field rollback feedback. Invalid newer owned-effect drafts
survive older save/removal settlements.

### Campaigns
Routes `/campaigns`, `/campaigns/:id`, `/campaigns/:id/log`, `/campaigns/:id/group-gear`,
`/campaigns/:id/library`, `/campaigns/:id/history`, `/campaigns/:id/encounters`,
and `/campaigns/:id/gm` form one campaign workspace. Every destination uses the
same campaign identity header and sibling navigation. Below 1024px the
workspace heading and active tab replace the repeated campaign trail
in the sticky header. The workspace uses
the local campaign mirror as its fallback, so the navigation and sync-backed
library remain available offline.

The Overview (`/campaigns/:id`) holds campaign facts and the browseable character
roster rather than embedding unrelated tools in one long page. Every member
character in the campaign is listed there, regardless of the share gate; rows a
viewer only sees minimally deep-link to `/characters/:id`, which renders
`CharacterMinimalView`. Adventure Log and History have dedicated sibling routes.
Group gear appears between Adventure log and Library when the campaign enables it.
Encounters appears when the experimental turn tracker is enabled, and GM dashboard
appears for owners and managers. Campaign cards show stored covers when available, without a decorative cover
slot when no image is assigned. Cover uploads and their help live in the
Campaign section of the centered settings dialog. Rules and Members have separate
settings sections; switching sections retains drafts.

- Owner-editable **House rule sets** in campaign settings: None, J Talisar, or
  Custom. Named sets load their bundles; moving to Custom preserves all loaded
  values, and changing one option never resets its siblings. Every rule includes
  an in-app explanation. Natural DR penetration immunity remains enabled in the
  legacy/default Custom state. Settings save through the campaign REST path and
  are mirrored read-only with character mechanics.
- Create/edit campaigns with **point target, disadvantage cap, quirk cap,
  mana level, tech level**, the default-on **enforce attribute caps** rule,
  and the **share-character-sheets** toggle. Attribute-cap enforcement blocks
  purchased DX/IQ/HT above 20 and purchased Will/Per totals above 20; ST and
  temporary bonuses are exempt (B14-B16). Tech
  level is campaign-wide (not per character); every character in the
  campaign displays it read-only, resolved the same way `manaLevel` is.
- **Roles**: `owner` (GM), `manager`, `member`.
- **Membership management**: add/remove members, change roles, **transfer
  ownership**, delete campaign. Deleting moves the campaign to the **recycle
  bin** for 30 days (members lose access and its characters leave it); the owner
  can restore it, which re-attaches the characters. See [recycle-bin.md](recycle-bin.md).
- **Invitations**: invite by handle (email or display name), inbox and
  notification bell sharing one invitation row with **Accept**/**Decline**.
  Pending invitation cards wrap long campaign names on narrow screens. See
  [campaign-content-sharing.md](campaign-content-sharing.md).
- **Character-sheet sharing gate** (`shareCharacterSheets`): when off, only the
  owner (GM) and a character's own player see full sheets; other members get a
  "minimal view" (identity columns only — no stats, temp effects, HP/FP,
  traits/skills/spells/inventory/combat, or history). Enforced on the server
  sync emission, the local Dexie purge, and the UI discovery surfaces: minimal
  characters are **excluded from `/characters`** and browsable only from the
  campaign detail page; full-share and editable-manager rows remain listed.
  See campaign-content-sharing.md.
- **Library authoring guidance.** `/help/campaign-library` explains writing an entry, books and editions, player access, what is not automated, temporary effects, importing and bulk changes. It lists every line an entry can have, with examples taken from the reader itself. The **Library guide** link opens in a new tab.
- **Faithful library pricing and editions.** Sources and standalone modifiers share the local-first library. Complete definitions resolve bounded declarative points, percentage, cost and weight rules; character purchases retain pricing snapshots and require explicit re-resolution after source changes. Incomplete/example/reference records stay searchable but cannot be adopted. Source-qualified editions coexist, with campaign priority and preferred overrides. Items support independent stable weapon modes and simultaneous facets. See [calculation rules](library-calculation-rules.md).
- **New-campaign sourcebooks.** Campaign creation seeds 16 common GURPS Fourth Edition source records, including the combined Basic Set, Fourth Edition Revised (`B`) in place of the separate unrevised Characters and Campaigns books. Sources appear as a flat list. Library rows and entries contain no metadata badges. The owner can delete any source they want to exclude; existing campaigns are not changed.
- **Build templates**: occupational, cultural and dramatic templates that the campaign
  owner writes as printed lines in Library → Build templates, and that buy ordinary sheet
  entries after a reviewed preview. See [build-templates.md](build-templates.md).
- **Campaign library**: per-campaign catalog of sources, modifiers, races, traits, skills, spells,
  items, enchantments, active effects, languages, techniques, styles, maneuvers and build templates. It is
  **fully sync-backed**: every member browses it from Dexie (offline too), and
  the owner's creates, edits and deletes go through the outbox (edits are
  whole-entry patches, AGENTS.md S13) with the standard rejection toast and row
  flash. **Restricted** entries remain GM-only across library reads, export,
  sync and history. Purchases keep their saved rules; a restricted maneuver needs
  current access even after it has been declared.
  At `/campaigns/:id/library` the categories, a list and one entry sit side by side
  from 1024px; below that the list and the entry are separate screens. A name opens
  the entry to read, with its real rules; the pencil edits it. An entry is **edited as
  the page a book prints**: a name, one line per rule and a description, with no form
  behind it ([library-entry-text.md](library-entry-text.md)). **Write a rule** starts
  another line from a list of examples, names are suggested while typing, and wording
  that is not understood is marked with what to write instead. Reading and editing
  outline every phrase the app acts on; pressing one shows what it changes, by how much
  and when ([rules marks](interaction-design.md#rules-marks)). **Save** is always
  available and lists each problem as a link to its place. One button at the end names
  what players can do with the entry and opens the choices. **Add and
  start another** keeps the book and type; an entry's menu offers **Duplicate**, **Add
  another edition**, **Edit as YAML** and **Delete**. A rule no line can say shows a
  summary and is edited as YAML.
  Search covers the open category and links to the matches in the others, and a source
  filter narrows to one book. Categories list entries under foldable headings where
  that helps, such as items by category. `?section=`, `?q=`, `?open=` and `?edit=` make
  every state linkable. Drafts survive switching entries and categories, searching and
  reloading. **Select** changes the source or player access of several entries, or
  deletes them, after a review that names every change and what stays as it is; rules
  that name a moved entry follow it.
  Owners can write Active Effects while the experiment is disabled; instance
  management and their calculations remain gated.
  The character-sheet Languages and Techniques panels consume their definitions
  through autocompletes; styles remain library reference packages. See
  [interaction-design.md](interaction-design.md#campaign-library-workspace).
  The whole catalog is also **importable/exportable as versioned YAML**
  for sharing between campaigns. **Import & export** in the Library menu
  opens `/campaigns/:id/library-transfer` (Library stays the active
  workspace destination), which transfers the whole library or chosen sourcebooks,
  optionally with campaign settings on import. Import validates the chosen file and
  shows a confirmation that names what will be added, changed and removed before Merge
  or Replace; choosing a file alone never imports it. File import is the one
  online-only bulk library action; the page pulls its result into Dexie on success.
- **Group gear** (`/campaigns/:id/group-gear`): an optional campaign-owned shared
  inventory, enabled by **Campaign settings → Rules → House rules → General → Enable
  group gear** (off for None, on for J Talisar including campaigns without a stored
  value). Turning it off hides the pool and blocks changes without deleting entries;
  the settings dialog says so beside the setting or the preset that turned it off, and
  a deep link explains that it is turned off with a link to the campaign overview.
  Every member may add, edit, take and remove; guest previews read only. One shared
  table lists top-level bundles with **Qty**, gross **Wt (lb)** and **Value ($)**
  including contents, sortable headers, column filters, a name search that reveals
  nested matches, and whole-pool **Total weight**/**Total value**. Containers start
  collapsed and expand to read-only contents. The item name opens read-only details
  (preserved mechanics and contents); the pencil edits name, quantity, unit weight,
  unit cost and notes inline, with **Remove item** behind a named confirmation. **Add
  item** keeps an unfinished creation as a **Resume item draft**. **Take** moves an
  entry (or part of a splittable stack) into a character the viewer can edit, On the
  player or Stashed, with a **View item** toast link. Inventory links to the pool
  carrying the character as the preferred Take destination and adds **Move to →
  Group gear…** for exactly one selected item (**Give to group gear** names contents,
  unequipped items and affected loadouts). Group gear never counts toward a
  character's encumbrance or wealth. History filters it under **Group gear**. See
  [group-gear.md](group-gear.md).
- **Adventure log**: session log entries visible to **Campaign members** (default)
  or **Only me — <character>** (private, attached to an owned character), chosen
  with a **Visible to** dropdown, an optional **session number** (running
  session ordinal starting at 0, e.g. 13) and **location** (free-form text, e.g. "The
  Hollow Beneath Greymoor"), and optional **Points gained**. New campaign awards snapshot all current characters by default; **Choose characters** selects a subset. Awards raise each recipient's point cap above the campaign starting target, and edits/deletions adjust the existing credit rather than adding it twice. Campaign owners may award any character; members may award their own characters. The concrete **XP award** list remains available through REST/MCP. Campaigns without a starting point target remain uncapped.
  Opening the create form suggests session 0 when no numbered entries exist,
  otherwise one above the greatest posted session number; the suggestion is
  editable. The campaign-scoped `/campaigns/:id/log` page never shows a campaign
  selector because the route already fixes its campaign.
  The body is **markdown** (CommonMark + GFM) rendered through a sanitized
  pipeline that never interprets raw HTML or scripts. The create/edit form
  offers a Tiptap **rich text editor** with a raw-markdown toggle. Entries with
  GFM tables stay in Markdown mode so their table source remains intact; table
  previews scroll locally on narrow screens. Entries
  can be **edited or deleted** by their author or the campaign owner. Editing
  replaces the selected card in place, with Save changes and Close beside the draft.
  Create and edit forms keep a device-local working draft (**Resume draft**, discard
  confirmation, changed-elsewhere review; see
  [interaction-design.md](interaction-design.md#adventure-log-drafts)), and a shared-entry
  notification opens the log at `#entry-<id>`.
  Titles, author names, and locations wrap within their entry cards, including
  values without spaces, so narrow screens do not gain horizontal page overflow.
  Award summaries show the points per recipient (or the total for varied legacy awards);
  the character count opens a bounded, scrollable tooltip of the saved recipients
  and their amounts. Private badges name the attached character when available. See
  campaign-content-sharing.md.
  Campaign/library/log/history reads show a retryable error when their request
  fails, rather than presenting a failed request as an empty collection.
- **Campaign history view**: campaign-level audit log (settings, membership,
  library, log), plus an owner/manager roll-up across member characters. Audit
  summaries wrap long unspaced entity names within their rows without clipping.
  Category filters follow the current scope: Campaign, Members and Library for
  campaign events, and sheet categories for character events.
- **GM campaign dashboard** (`/campaigns/:id/gm`): an owner/manager live-session
  view with a responsive grid of compact, read-only character cards backed by
  the local Dexie character model, plus a five-second character-history feed.
   Newly observed changes remain highlighted for 30 seconds, and long unspaced
   character names in activity summaries wrap inside the feed. Cards open the
   full sheet in a new tab. The REST
   campaign mirror input stays stable across local subscription renders so
   the party query can settle instead of being invalidated by repeated mirror writes.
- **Experimental turn tracking**: the owner enables **Campaign settings → Rules →
  Experimental features → Enable turn tracker** (`experimentalTurnTracker`).
  Defaults off for existing/new campaigns; campaignless characters also hide
  their local tracker. Missing pre-upgrade/offline settings count as off.
  Disabling hides campaign encounter UI (including bookmarked encounter pages)
  and the character scratchpad without deleting data. This is a UI feature
  switch; existing encounter API permissions are unchanged.
- **Encounter tracker foundation**: the online-only REST aggregate under
  `/campaigns/:id/encounters` stores campaign encounter state, PC/NPC
   combatants, turn order, and timed effects. Members can read a privacy-aware
   projection (hidden NPCs and effects targeting them omitted; other players'
   copied PC combat fields masked when character sheets are not shared; hidden
   casters' effect ids masked), while
   owners/managers control the tracker. Encounter updates use optimistic turn
   concurrency and `encounter_invalidate` WebSocket nudges.
    - **Encounter tracker**: campaign pages list active and ended encounters;
     owners/managers can select PCs from the campaign roster, create and fully
     edit NPC combatants, reorder combatants (including Wait reslots), end
     combat. Add NPC uses a single inline form with name, maximum HP,
     **Hidden from players**, and optional **Additional details**. Existing NPCs
     open in an edit dialog. NPCs and players' own PCs share HP and condition
     controls; PCs also have FP controls. Drag the initiative handle or use its
     arrow keys to reorder, or choose Wait to move to the end.
     Owners/managers can advance turns while combat is active and maintain or
    acknowledge timed effects. After target and optional caster, the effect name
    accepts free text or suggests templates and the caster's known spells.
    Effect add/edit supports manual round/minute/hour/indefinite durations, maintenance
    costs, and optional PC-sheet links. Effect forms also use native modals above
    the sticky header, with internal scrolling and Escape dismissal.
    Expiry acknowledgement/removal confirms
     and, after the REST acknowledgement succeeds, clears linked sheet values through the character outbox. Members receive the server's privacy-safe
   projection; a player can use local-first HP/FP and condition quick actions
    only for their own PC. Each character's Combat tab also has its own
    device-only initiative scratchpad in Dexie, with local combatants and
    timed effects. Effects can use shared templates or manual round/minute/
    hour/indefinite durations, show expiry and maintenance prompts, and can
    be acknowledged or removed locally. The scratchpad is cleared at logout
    and never sent to the server.
- **Optional GM character editing**: an owner-controlled, default-off campaign
  setting lets owners and managers edit player-owned sheets through the normal
  local-first outbox. REST and sync use the same central write decision.

### Cross-cutting UI
- **Shared app mark**: the opaque charcoal-and-gold die/book mark is the favicon,
  installable-PWA artwork, and visible brand icon in player, admin, and error
  chrome. `BrandMark.tsx` owns the in-app rendering so those surfaces do not
  drift back to separate letter marks.
- **Navigational breadcrumbs** (persistent header): character detail shows
  `Characters › <character name>`. Campaign detail shows
  `Campaigns › <campaign name>`; campaign library, GM, and encounter routes add
  their page label. Global Log and Library pages resolve their `?campaign=`
  selection into `Campaigns › <campaign name> › Log/Library`. The first level
  returns to its collection and the named level returns to that entity's main
  page. When the campaign workspace is present, only the first level remains
  in the sticky header below 1024px.
  The single row of section tabs scrolls sideways and reveals the current tab on
  navigation and rotation. Campaign sub-navigation carries the current campaign into Log/Library.
  The window title shows `<name> · Sunbolt` while a character or campaign is
  open (`useEntityDocumentTitle`) and otherwise keeps the default
  `Sunbolt · A GURPS 4th edition companion`.
  Long account names stay truncated at every width so the user-menu
  trigger fits alongside the other header controls; the menu retains the account
  email within viewport bounds.
  The compact character menu starts with the signed-in user's name and email,
  omits the repeated character name, and holds the dark/light item next to
  Settings; the hamburger sits at the right of the compact bar and the brand mark
  at the left. The desktop account menu holds the same item. Header menus share
  `useDropdownMenu` (one open at a time, outside press or Escape closes and returns
  focus, navigation closes), and `useRouteFocusAndScroll` focuses the new page's heading
  and restores scroll on Back.
- **Logged-in home**: `/` renders the Characters listing with a "Welcome, <name>"
  line above **Your characters** (the viewer's own, with the create form) and,
  below a divider, **Shared with you**: readable characters
  owned by others, without owner actions. The header's Characters destination is active
  there and the menus no longer carry a separate Home link. The welcome line wraps
  long unspaced account names. The persistent header's destinations are Characters
  and Campaigns; Log and Library are reached from within a campaign.
- **Sync status indicator and log** (header): a quiet etched arrow orbit replaces
  filled success/warning badges. Synced uses a still outline gem and muted ink;
  a connected WebSocket fills the gem with success green while the orbit stays muted.
  Syncing rotates primary-colored arrows around the gem, which stays green while
  the WebSocket is connected; offline uses a neutral pause mark; errors
  use a copper exclamation and take precedence if the browser is also offline.
  Hover/focus text and the accessible name describe the state. An error always
  names its reason (in the tooltip and in a banner at the top of the log) rather than pointing at a toast that may never
  have existed. Clicking it opens the local sync log, with current unsynced
  changes, the latest 1,000 pushed/pulled changes and timestamps, repeatedly
  failing changes with diagnostics and an explicit revert action, plus a
  confirmed emergency action to abandon local changes and pull a fresh server
  copy. Every queued and journalled event **expands** (collapsed by default) to
  show what actually changed — field, before/after values, entity, operation,
  and the failure reason where there is one. Successful changes and their
  matching revision-only cursor acknowledgements share one item, with folded
  **Request** and **Response** sections beside one another. Browser campaign saves
  also retain their submitted request and matching cursor refresh; standalone pulls
  have Response only. Rapid HP/FP adjustments share explicit debounce-burst IDs;
  continuous successful uploads show one net change while retaining every raw
  request/response. Resets, damage applications, failures, and remote changes
  remain separate. Subject titles show names and link to existing entities;
  before/after focuses on changed fields and nested settings. Campaign creation,
  settings, ownership changes, deletion, and aggregate YAML imports journal their
  online-only writes. WebSocket status and its relative last-connection time
  stay separate from **Last sync** (the latest completed HTTP check, including empty
  background checks) and **Last changes** (the latest applied upload or downloaded
  data change). Both times survive journal pruning. The log's **Sync now** button
  runs an HTTP outbox/cursor cycle; successful empty checks refresh Last sync without
  changing Last changes. Failed or interrupted checks leave Last sync unchanged.
  Expected offline connection failures do not add sync-log entries, and older
  matching entries are hidden from the activity list. HTTP errors and rejected
  edits remain visible; unsynced edits keep their normal retry behavior.
  **Go offline** pauses network work on this device and across its tabs until
  **Go online** resumes it; the choice survives reload and has a distinct quiet
  slashed-orbit icon. Offline connection retries appear as waiting rather than
  repeated failures. Background reads pause and notifications name unavailable
  offline data without showing raw connection errors.
  Larger diagnostic payloads use device-local gzip storage and load when a
  change opens; closed rows/folds do not format their bodies. Debug
  downloads still export readable JSON.
- **Viewport-safe overlays**: trigger-anchored tooltips, popovers, and dropdowns
  share horizontal collision handling, measured visual-viewport width limits, and
  content wrapping so their full surface remains reachable on narrow screens and after
  resize or zoom. Width caps shrink during pinch zoom and recover on zoom-out;
  measurement listeners attach when a delayed panel mounts. The sync status
  tooltip and notifications panel use this shared behavior; the account and
  compact character/app menus clamp to the remaining
  visual viewport height and scroll internally, including after rotation or
  pinch zoom. HP/FP adjustment and posture/maneuver/conditions panels use the
  same remaining-height constraint. Temporary modifier popovers also correct
  vertical collisions so Clear and Apply stay reachable. Native dialogs center
  and cap their boxes within the visual viewport during zoom and panning while
  retaining the browser's modal focus trap.
  Growing overlays also clamp to dynamic viewport height and scroll
  internally where needed. A source guard rejects raw `data-tip` tooltips and
  anchored dropdown content that bypasses the collision helper.
- **Notifications**: the bell receives invitations/responses, membership/access changes,
  other-user character edits, points changes, campaign rules, shared logs and linked
  library updates. Character editing bursts group into one notice. Settings offers
  account-synced topic switches and two email switches (invitations and acceptance,
  both default on). Password/passkey/API-key security email is unconditional; no
  other topics support email. Desktop is per-user on this browser, default off,
  and only its explicit enable gesture can request permission. It delivers new
  notices while the app is open in the background; no closed-app push. The bell
  panel stays within the dynamic viewport. Server notification queues wake via
  Postgres `LISTEN/NOTIFY`, drain on startup/reconnect, and schedule pending email
  retries by their due time; empty queues have no processing timer. See
  [notifications.md](notifications.md).
- **New-version prompt**: a long-lived tab polls for a new build and offers a
  persistent "A new version of the app is available" toast with a Reload
  button. The message wraps while Reload and Dismiss remain readable and inside
  the toast on narrow screens. Never reloads on its own, including when sync
  requires a newer build; edits remain queued until the user chooses Reload (`SwUpdatePrompt`,
  `src/sw/registerSW.ts`). A required update uses the same toast with wording that
  says the app must update before it can sync, and the sync dialog replaces **Sync now**
  with **Reload** even after the toast is dismissed. Toasts are assertive for failures and
  polite for status, and pause on hover or focus.
- **Styled error recovery**: unknown routes and unexpected router/render errors
  use the app shell rather than React Router's developer fallback. The
  page offers home/reload actions and shows a unique error reference, server
  request ID when available, current-user ID when available, route, and time for
  support correlation without exposing raw error details.
- **Themes**: a dark/light item in the header menus (the account menu, or the
  compact character hamburger) switches mode per device (defaulting to the
  OS preference). The brand mark is always visible at the header's left. **Heliolance** is the default light palette;
  Settings → **Appearance** offers only the **Light theme** choice (Heliolance or
  **Daybreak Lens**); dark mode always uses **Corona Obsidian** and is not listed.
  Glass is concentrated in the header, section bands and sheet navigation rather than behind data rows. Palette preferences are saved
  to the account (`GET`/`PATCH /auth/preferences`, `users.dark_theme` /
  `light_theme`) so every device matches; changes apply immediately, are kept
  locally while offline and pushed when back online, and a server rejection
  rolls the picker back with a toast and flash. The app icon is a fixed image
  that does not change with the theme.
- **Installable PWA.** Stable root identity, standalone launch, labeled mobile/
  desktop installation screenshots, opaque general icons and a separate adaptive
  Android icon that preserves the emblem under launcher masks. Content-hashed
  installation-art URLs allow browsers to detect artwork updates. A 180px Apple
  touch icon and 32px favicon share the existing brand mark. Character edits work
  offline after the first online download; the built package has a mandatory
  integrity check and real-service-worker browser acceptance. See
  [architecture.md](architecture.md#pwa-installation-package).
- **Settings** page: theme palettes (synced), account-scoped device-local
  **Show status header** switch, notification controls, profile, password, passkeys, API keys. Long credential and
  connected-app names wrap inside their cards, with destructive actions stacked
  below them on narrow screens rather than overlapping the metadata.

### Admin (separate bundle)
A **separate Vite entry** (`src/client/admin/`, served at `/admin/*`) — not
part of the PWA bundle — for superusers: manage users (suspend/purge) and
inspect campaigns and uploaded images, take down images, and disable/re-enable
an uploader's uploads. Scheduling a purge requires confirmation, suspends the
account immediately and revokes existing JWT sessions, refresh tokens, API keys
and OAuth grants. Cancellation leaves the account suspended; unsuspension is
blocked until the purge is cancelled. Administrators cannot suspend or purge
themselves, and account actions serialize while the displayed state refreshes.
The player app's account menu shows a single **Admin** link (superusers only) to `/admin`, a landing page linking Users, Campaigns and Images; the admin header also links back to that Overview.

Admin routes are `/admin`, `/admin/users`(`/:id`), `/admin/campaigns`(`/:id`),
`/admin/media` and `/admin/login`; its header has a skip button, route focus/scroll
restoration and a guarded **Sign out** that wipes local stores without the sync
orchestrator (see [interaction-design.md](interaction-design.md#admin-app-navigation)).
The admin entry uses `AdminRequireAuth` and `/admin/login`, with sign-in returning
to the requested admin page. It does not start the player sync orchestrator or
wait for an IndexedDB bootstrap; expired or cleared sessions return to admin sign-in.
Password recovery from admin sign-in opens the player recovery entry through a
full navigation, so its form remains reachable across the bundle boundary.

The nightly job (`services/nightlyMaintenance.ts`) runs the recycle-bin sweep
(`services/recycleBin.ts`) after the account purge: characters and campaigns deleted
more than 30 days ago are hard-deleted, never earlier (see
[recycle-bin.md](recycle-bin.md)).

The same server runs `services/userPurge.ts` nightly at **03:00 UTC**, deleting
suspended accounts whose 30-day deadline has elapsed. No purge runs at startup;
overdue accounts are handled on the next nightly run. A database advisory lock
also covers expiry cleanup of `refresh_tokens`, including when no accounts are
due. An expiry index supports the sweep; revoked rows remain until their expiry
so rotation retries and replay detection retain their evidence. The lock
prevents concurrent sweeps; per-account transactions isolate failures, and row
locks/rechecks honor cancellation or rescheduling. The job deletes owned
characters/campaigns and their cascading children, credentials, memberships,
invitations and authored logs/effects. Other players retain their characters and
purchased library mechanics after an owned campaign disappears. Log deletions
in surviving campaigns reverse their earned-point awards, including recipients
who have since moved away; deleting an owned campaign preserves earned points
on surviving characters, matching ordinary campaign deletion. Remaining
campaign projections advance and post-commit WebSocket nudges accelerate sync.
Append-only audit history and sync tombstones are retained. Unattached images
are reclaimed by the existing media cleanup job; public cached copies may remain.
Failures are logged and stay scheduled for the following night.
Graceful shutdown cancels the next run and finishes the current account transaction.

Per architecture invariant, instance admin never ships in the
player client.

---

## Codebase map

```
src/
  build/pwaAssets.ts  Deterministic adaptive/Apple/favicon artwork and content-hashed installation URLs
  server/        Bun process — Hono routes, auth/OAuth, MCP, Drizzle, OpenAPI, WS
    index.ts     Bun.serve entrypoint; SIGTERM/SIGINT graceful drain (`shutdownServer`)
    telemetry.ts Optional OTLP SDK lifecycle and shared server instruments
    lifecycle.ts Draining flag (readiness 503, `Connection: close`) during shutdown
    https.ts     Production HTTPS redirects and HSTS
    routes/health.ts  Liveness, database/migration readiness and release probes
    routes/      One file per resource group (auth, characters, campaigns,
                 campaignLibrary, invitations, notifications, notificationPreferences, sync, syncWs,
                 history, admin, adventureLog, characterSubResources, characterLoadouts, apiKeys,
                 health, encounters, characterShares (owner-managed public links and the
                 anonymous /share/{token} page), preview — the guest-session entry).
                 characterSubResources.ts shares the five library-linked child
                 routes with the write helpers in services/characterChildren.ts.
                 campaignLibrary.ts wires shared/schemas/campaignLibrary.ts
                 (section schemas) and db/librarySections.ts (table bindings) to
                 campaignLibraryEntities.ts (DTO/insert/update mappers, natural key) and
                 campaignLibraryText.ts (entries as printed lines, for agents),
                 campaignLibraryLines.ts (line reference),
                 campaignLibraryDescriptions.ts (agent-facing descriptions),
                 campaignLibraryCrud.ts (generic POST/PATCH/DELETE route
                 registration + YAML upsert-by-key loop) consumed once per
                 entity kind.
    auth/        jwt, password, webauthn (passkeys), apiKey, session,
                 middleware, permissions (the authz helpers, incl.
                 tryLoadCampaignRole)
    oauth/       client configuration sync, PKCE authorization/grants,
                 opaque token rotation/revocation, discovery + consent routes
    mcp/         exact operation manifest/catalog, SDK transport, checked
                 snapshot, same-process shared-handler executor, workflow skills (skills.ts),
                 and MCP Apps resource discovery
    services/preview/  Read-only guest preview: guestAccess (the guest route
                 allow-list gate mounted before every router) and provision
                 (builds the preview campaign under system accounts)
    services/    syncDispatch (the write chokepoint), wsBus, characterSummary,
                 loadouts (loadout CRUD and the atomic equipment switch shared by REST and sync),
                 notificationEvents, notificationEmails, notificationMaintenance
                 (durable audit fan-out, invitation/security mail and lifecycle),
                 userPurge (nightly account deletion and refresh-token expiry cleanup at 03:00 UTC),
                 nightlyMaintenance (the 03:00 UTC scheduler for userPurge and recycleBin),
                 recycleBin (30-day soft delete, restore, purge and sweep for characters/campaigns),
                 publicCharacterPage/Parts/Styles/Markdown (server-rendered public share sheet),
                 publicCharacterInventory and publicCharacterInventoryScript (its Equipment
                 section and read-only browsing controls; the
                 pure inventory ledger is shared/domain/inventoryLedger.ts; it shares
                 stash grouping with the sheet via shared/domain/inventoryLocations.ts. The Markdown
                 pipeline shared/markdown/markdownProcessor.ts),
                 defaultCampaignSources (new-campaign GURPS 4e source list),
                 libraryReferences (transactional source authorization for all
                 six character reference types plus nested item enchantments), ownedLibraryMechanics (saved
                 declarations, live updates and detachment),
                 (incl. loadCharacterDetail, the shared character-detail
                 loader), characterAccess (resolveCharacterView, the
                 shared full/minimal/forbidden decision), patchSet
                 (buildPatchSet, the shared PATCH-body-to-`.set()` helper),
                 entityWrites (per-entity insert/upsert-values builders
                 shared by REST and the sync dispatcher — AGENTS.md S12),
                 adventureLogAwards (transactional recipient selection, award
                 credit deltas and authorization),
                 characterChildren (per-class configs plus insert/update/
                 delete for library-linked character children and the
                 child-table map used by the cursor and replay lookups)
    db/          schema.ts (Drizzle), seeds/ (Lantern Coast recipe, conservative content/equipment refresh and revision marker, REST/MCP adapters, synthetic baselines/data/accounts/tests),
                 migrations/ (hand-written SQL for
                 triggers), auditContext (withAudit), client, migrate, seed
    openapi/     app, emit, check (CI drift guard against docs/openapi.json)
  client/        React 19 PWA
    mcp-ui/      MCP Apps bridge, shared character composition, and focused item/library skill cards;
                 separate self-contained build via vite.mcp-ui.config.ts
    features/    Route-level screens grouped by domain (auth, characters,
                 campaigns, encounters, library, log, settings, history, home)
      campaigns/ Campaign workspace identity/navigation, overview, scoped
                 Log/Library/Import & export/History/Encounters routes, and GM dashboard
      library/   LibraryPage (categories, list and entry, search, selection, URL state),
                 LibraryList (grouped, foldable rows), librarySections (names, headings
                 and row facts of each category), EntryView (reading), EntryEditor
                 (editing as printed lines, Save, YAML), MarkedText (outlined rules and
                 their popover), RuleParts (what a rule means), RuleLine (one line with
                 marks and name suggestions), WriteRule (starts a line), AccessMenu,
                 CoverageFigure (body figure for Covers), ActionMenu, entryDraft (draft
                 fields, YAML form, copies, upgrade of older drafts), entrySummaries,
                 useEntryContext (names and books for the line reader), BulkReview and
                 libraryBulk (reviewed changes to selected entries), LibraryTransfer,
                 LibraryImportOptions and libraryImportReview (YAML import and export),
                 useLocalLibrary (Dexie reads + local-first outbox mutations with
                 pre-enqueue validation), useLibraryGroupFolds, librarySearch
                 (cached human-readable-field matcher), editorSchema, libraryFormErrors,
                 PricingResolver and RepriceEntry (purchases on the sheet), EffectsEditor
                 (row editor for a character's own trait effects), ActiveEffectForm (an
                 effect for one character, on EntryEditor), LibrarySkillDetails and
                 RaceSummary (read-only cards for MCP Apps and the race dialog)
      help/      CampaignLibraryHelpPage and campaign-library.md (in-app authoring guide),
                 LibraryLineReference (every line with examples, from entryText)
      characters/CharacterCard.tsx  Shared character cards for the listing/home, campaign roster and GM dashboard
      characters/SheetNavigation.tsx  Responsive desktop dock/mobile flower navigation
      characters/joinCharacterMechanics.ts, mechanicsUnavailableReason.ts and MechanicsUnavailable.tsx  Owned rule joins and named calculation blockers shared by player and GM views
      characters/sheetAnchors.ts, SheetAnchorLink.tsx and InventoryAnchorLink.tsx  Stable entry hashes and routed source/equipment links
      characters/sections/inventory/ InventoryGroup (flat types or nested locations),
                 inline category editors, field disclosure,
                                      structured Range inputs, transactional JSON-property mutations,
                                      inventoryMoves (the one move path for the Location select,
                                      bulk Move menu and drag and drop), enchantment effects form and
                                      update preview, library link/Unlink,
                                      (the category list behind tags and type filters is
                                      shared/domain/itemCategories.ts);
                                      LoadoutsMenu, LoadoutEditor, LoadoutPreview, LoadoutWarnings,
                                      loadoutMutations and loadoutPresentation (equipment loadouts;
                                      planning lives in shared/domain/loadouts.ts)
      characters/sections/inventoryTree.ts and inventoryTablePreferences.ts  Inventory tree filtering,
                                      per-list sorting, cost rollups and device-local sort choices
      characters/sections/  Sheet-panel form plumbing shared across
                 Traits/Skills/Spells/Languages/Techniques/Inventory:
                 LanguagesPanel and TechniquesPanel (compact summary tables
                 with retained Add/Edit disclosures),
                 TraitsPanel and traitTablePreferences (searchable/sortable
                 compact traits table, inline editor, and per-character
                 device-only sort/custom order),
                 SkillsPanel (searchable/sortable compact table and inline
                 editor), skillTablePreferences and tablePreferences
                 (per-character device-only sort/custom order),
                 RankedEntryTable (skills and traits), PointEntryTable (languages
                 and techniques), useSortableCharacterRows (also used by spells),
                 SheetCreationControls, useSheetCreationDraft and creationValidation
                 (add forms), CampaignLibraryPicker and useLibraryFetcher (local choices),
                 useAddEntityForm
                 (the add form), useEntityRowPatch (per-row field patch
                 dispatch, incl. useEntityEnumField for enum <select>s),
                 useConfirmedEntityDelete (row delete confirmation),
                 useClampedJsonbBumper (powerstone/magic-item charge
                  steppers), useTempEffects (the temporary-effects list
                  backing the Attributes panel's modifier popovers), shared
                 RollSheet/RollableRow/rollHistory (per-character
                  localStorage roll log) primitives, RollHistoryPanel (the History
                  sub-tab browser), and combat/
                  (CombatStatusProvider/CurrentStatusBar + CombatTab with
                   Defenses/Attacks/DrSummary cards, ArmorLocationMap +
                   IncomingDamageDialog)
    lib/statusBarPreferences.ts  Per-user, device-local Show status header switch
    lib/connectionState.ts, lib/networkErrors.ts  Device offline choice,
                 shared reachability and expected fetch-failure classification
    lib/theme.ts, lib/themeSync.ts  Dark/light mode (device-local) + synced
                 palette preferences store, server read/push and rejection toasts
    features/home/LandingPage.tsx  Public overview with canonical README screenshots
                 and the optional Try without an account action
    features/preview/PreviewEntryPage.tsx  `/preview`: starts a guest session (only the mounted run adopts a token)
    drafts/      Device-local explicit-save working drafts (`useWorkingDraft`, `DraftUi`, `draftStore`,
                 `useDraftIndicators`); `workingDrafts` Dexie table, never synced; lost access deletes drafts
    lib/localSessionCleanup.ts  Sign-out steps shared by the player and admin apps (no orchestrator import)
    lib/focusedFieldVisibility.ts  In-page field and caret visibility around sticky headers,
                 sheet navigation and the software keyboard, installed in main.tsx
    features/settings/SecurityListStatus.tsx, recentAuth.tsx  Security-list states and the
                 re-authentication round trip
    components/markdown/LinkDialog.tsx, markdownSourceEdit.ts  Themed link dialog and raw-mode formatting
    components/ui/PickerCombobox.tsx  Shared React Aria free-text picker (library autocomplete, skill reference)
    hooks/useRangeSelect.ts, useDropdownMenu.ts, useRouteFocusAndScroll.ts  Visible-row range selection,
                 header menu behaviour, route focus and scroll restoration
    lib/readState.ts  Paused-read vs failure vs lost-access classification for online reads
    features/library/libraryImportReview.ts, shared/domain/libraryImportConflicts.ts  Import review,
                 reviewed-snapshot expectations and conflict detection
    lib/guestSession.ts  Guest session state, renewal and local write refusal
    features/encounters/  EncounterPage (campaign tracker and effects), Initiative,
                 NpcForm, CombatQuickActions and PlayerCharacterQuickActions
    features/groupGear/  Group gear: GroupGearPanel (shared Table pool, search, totals,
                 removal), GroupGearRow (bundle rows, read-only contents and details,
                 inline useDraftField editor), Add/Take/Give dialogs, useTakeCharacters
                 (editable campaign characters via canEditCharacter), groupGearTree
                 (bundle rollups and nested search), per-campaign device-local sort;
                 page features/campaigns/CampaignGroupGearPage.tsx
    features/characters/WarningsPanel.tsx  Overview warning list, tab-specific notices and phone icon
    features/characters/permanentlyDismissedWarnings.ts  Per-user, device-local permanent dismissals
    features/characters/CharacterCardMenu.tsx, CharacterShareDialog.tsx  Owner's card menu (Share, Delete)
                 and public link management
    features/characters/CampaignAssignmentControl.tsx  Overview campaign link,
                 pencil warning, dropdown and final local-first confirmation
    features/settings/AppearanceSection.tsx  Settings theme pickers
    features/settings/NotificationsSection.tsx  Inbox/email controls and explicit desktop opt-in
    features/settings/ExperimentalFeaturesSection.tsx  Account-wide MCP UI opt-in
    lib/desktopNotifications.ts  Per-user browser opt-in, permission and delivery deduplication
    lib/editingFocusBounds.ts  Rich-text selection and textarea caret geometry for library focus scrolling
    components/ui/Table.tsx  Default-enabled client-only column filter framework:
                 Table, TableHeader, TableBody/TableRow, source-value labels,
                 grouped row hiding, portaled value checklist and persistence
    components/CharacterHeaderChromeContext.tsx  Mobile header controls passed
                 into the portaled Current Status row
    sync/        orchestrator, outbox, libraryDependencies, patchKeys,
                 syncLog/syncLogPayload (bounded journal and lazy gzip bodies),
                 syncLogPresentation (subject routes/names and focused diffs),
                 onlineMutationLog (explicit online campaign/import diagnostics),
                 gestureBatch (explicit IDs for rapid pool-control bursts),
                 state, flashBus, minimalViewSweep,
                 wsSubscriber — the local-first engine
    db/          dexie.ts, migrateSourcebookReferences.ts and syncEntityStore.ts — IndexedDB stores and shared
                 sync row lookup/writes and readLibraryRows (campaign-scoped
                 local library reads for editors, build plans and sheet pickers),
                  plus per-character device-only solo tracker scratchpads
    components/ui/AppIcon.tsx  Shared Lucide icon names, size and stroke conventions
    components/ui/BrandMark.tsx  Shared app mark used by player/admin/error chrome
    components/ui/SkillReferenceCombobox.tsx  Shared React Aria skill reference picker
                 and campaign-first suggestion merge
    components/ui/QueryReadError.tsx  Shared retryable online-read error
    lib/pendingToggles.ts  Session-scoped pending account-setting saves and explicit discard
    hooks/       useConnectionStatus (shared offline mode/reachability),
                 useDraftField (canonical draft-on-blur), useDraftToggle,
                 useUnsyncedChangesGuard (confirmed session cleanup),
                 useAppHeaderBottom (live sticky-header offset),
                 useFlashState (shared flash-pulse primitive the draft
                 hooks build on), useFlashGroup (visible summary feedback
                 for retained language/technique editor rollbacks), ...
    components/  Shared UI (FoldSection: device-persisted folding without unmounting,
                 sync indicator/log, notifications bell,
                 SwUpdatePrompt (new-build toast), ui/*, markdown/ —
                 sanitized markdown renderer + Tiptap WYSIWYG markdown
                 editor used by the adventure log)
    admin/       Separate admin SPA entry; AdminRequireAuth guards HTTP-only pages without player sync
  shared/        Pure TypeScript — runs in Bun, browser, AND service worker
    schemas/     Zod schemas — the wire contract (sync.ts is the sync protocol;
                 libraryMechanics.ts validates synced character-owned declarations)
    syncProtocol.ts  Sync protocol version + header; `/sync/*` answers 426 to
                 an outdated build, which pauses sync and offers a user-controlled Reload
    format/      number.ts — formatSigned/formatScaled, the shared
                 sign/scale number formatters used by both client display
                 code and shared warning text
     domain/      GURPS math (characterCalc, skillCalc, spellCalc, itemEnchantments, activeEffects, skillProcedures,
                  techniqueCalc (level from default skill + points offset for
                  A/H difficulty), encumbrance,
                  traitCost, modifierMath, poolBump, warnings, diceRoll (3d6 +
                   success-roll evaluation + NdM damage-dice rolling),
                   rangedRange (typed Range resolution, migration and B550 bands),
                   damageParse (weapon damage-string parsing/resolution +
                   the cut/imp/piercing 1-point damage floor), defenseCalc
                   (Dodge/Parry/Block, explicit-or-fuzzy weapon-to-skill
                   matching via `resolveWeaponSkill`, `skillDisplayName` for
                   specialization-disambiguated skill names, ST-shortfall
                   penalty, equipped-shield picking), combatAdjustments (pool,
                   posture, stun and maneuver limits on live defenses and Move), injuryCalc (incoming-
                   damage DR/divisor/wounding-multiplier resolution for the
                   Incoming attack panel's damage dialog), armorDr (armor + innate DR
                   aggregation per hit location + per-damage-type DR
                   resolution via `resolveDr` with typed → crushing →
                   default fallback, facing-aware DR aggregation, and the
                   maximum manual armor DB via `resolveArmorDb`, inventoryAvailability,
                   inventoryDefenseBonus, weaponDamage and armorLayering),
                   conditions (snake_case
                   condition normalization, tolerant of legacy Capitalized
                   entries))
     domain/entryText/  Library entries as printed lines: contract, sections (every line of each
                 category), entryText (whole entries and documents) and one file or folder per
                 kind of line; ruleText.ts beside it reads defaults, prerequisites, trait costs
                 and attacks. See library-entry-text.md
     domain/libraryReferences.ts, libraryGraph.ts, libraryIdentity.ts, rowKey.ts  References that
                 follow a moved entry, whole-library validation, natural keys, unused row keys
    constants/   attributes, skills, traits, combat (postures, common
                 conditions, maneuvers), hitLocations (+ aim penalties),
                 magic
    yaml/        library.ts + sourceReferences.ts — round-trippable campaign-library YAML codec
                 and portable source-key ↔ live UUID translation
    history/     summarize.ts — shared history one-liner formatter
  sw/            Service worker registration and app-shell precache. It never
                 caches authenticated API responses, does not replay the
                 outbox, and excludes API/MCP/OAuth/discovery routes from its
                 navigation fallback. Mutable worker/bootstrap/HTML entrypoints
                 are served no-store; hashed assets remain cacheable. Outbox
                 replay lives in the page orchestrator; see src/sw/registerSW.ts.
.agents/skills/  Project-local development skills; gpc-ui-design records established
                 UI expectations and is required by AGENTS.md before UI work
skills/          Portable Sunbolt workflow skills, client metadata, and synthetic eval cases
tests/
  skills/        Eval-grader regression tests, run by skills:check and CI
  acceptance/    Explicit full Lantern MCP seed check, outside normal CI discovery
  e2e/           Real browser acceptance, geometry and local-first interaction regressions
docs/
  specs/         These design specs
  screenshots/   Screenshot capture notes; canonical images are in public/screenshots/
  prototypes/    Standalone design studies, outside the app build:
                 armor-preview.html (interactive SVG armor-location proposal)
  openapi.json   Emitted OpenAPI contract (CI-checked; generation skips database maintenance)
  agent-skills.md  Skill packaging and independent behavioral-eval instructions
  mcp-tools.json Emitted MCP catalog (CI-checked; generation skips database maintenance)
public/
  screenshots/   Canonical app captures shared by the landing page and README
scripts/
  inline-mcp-assets.ts  Embed original MCP App script/style tags without reinterpreting bundled HTML strings
  gpc-skill-evals.mjs  Validate cases, prepare blind inputs, and grade model traces
  run-bun-tests.ts, run-client-tests.mjs  Test execution with native case reports and command wall timings
  start-built-test-server.ts  Compiled browser acceptance server with real notification processing
  check-pwa-package.ts  Mandatory post-build manifest/icon/precache/admin-isolation verification
  capture-screenshots.mjs  Refresh canonical captures from a seeded local app
  release-image.sh  Pin and verify a candidate image, then promote its tested digest
  seed-lantern-mcp.ts  NDJSON connector bridge for the shared Lantern recipe (one existing owner)
bootstrap/
  sample_library.yaml   Seeded into the "Sample" campaign
  lantern_coast.yaml    Original Lantern Coast library and four campaign sourcebooks; bootstrap/README.md lists seven demo accounts
  lantern_coast_art/    Six character portraits and an optional campaign cover
                        (both also build the guest preview; the runtime image copies them)
```

Read the top-of-file doc comments — most load-bearing modules
(`orchestrator.ts`, `outbox.ts`, `dexie.ts`, `syncDispatch.ts`,
`minimalViewSweep.ts`, `library.ts`) open with a precise description of their
contract and the bugs they exist to prevent.

---

## Architecture at a glance

- **One process, one origin.** The Bun server hosts HTTP + OAuth + MCP +
  WebSocket + OpenAPI + static client. Do not split it.
- **Postgres 18 only.** No SQLite, no cross-DB shims. IDs are `uuidv7()`
  server-defaults (the concrete PG18 dependency); the schema also uses
  `GENERATED ALWAYS AS … STORED` columns. `AGENTS.md` frames PG18 as headroom
  to "lean on" (e.g. `MERGE…RETURNING`); not all of that is used yet.
- **OpenAPI is the contract.** Every route uses `createRoute` from
  `@hono/zod-openapi`; CI fails on drift against `docs/openapi.json`.
- **Shared code is pure TS.** Anything in `src/shared/` must run in Bun, the
  browser, and the service worker — no DOM, no Bun globals, no DB clients, no
  env access.
- **Local-first always.** Every UI mutation for a sync-backed class writes
  IndexedDB + the outbox first. The server is a durable mirror, not the render
  path.
- **WebSockets are acceleration, not correctness.** WS frames only invalidate;
  the HTTP cursor pull + outbox replay is the source of truth.
- **History is a required baseline.** Every syncable entity participates in the
  append-only audit log via DB triggers.

Full detail: [architecture.md](architecture.md).

---

## Orientation notes for future sessions

The standard `bun run db:seed` refreshes the Sample library and creates a populated
Lantern Coast campaign with six separately owned characters (each with a portrait
when media storage is enabled), a Trail Scout build template with a choice
between Bow and Broadsword, two original maneuvers,
four original sourcebooks with distinct abbreviations, current pricing snapshots,
30 traits, 48 skills, 16 spells, seven techniques, three styles, five languages, three
races, 26 items, five shared session entries and three private journal entries
per character, and an experimental encounter. Fresh campaigns and the guest
preview use original, streamlined adventuring rules: Broadsword, Stealth,
First Aid, Combat Reflexes and Curiosity sit alongside the coast's local magic.
The missing keeper and the strange lights are the party's mystery, not a
prerequisite for understanding the rules. Library and sheet copy is written
in-world: a short description plus a Markdown list of what the sheet calculates,
times and penalties. Each fresh sheet has 12–15 skills and 6–8 traits and spends
all but six of its 250-point budget plus six earned points, within the campaign's
disadvantage/quirk caps. Iona (Selkie-blooded, with a seal form), Orin (Fogward
Shoalborn variant) and Mira (Human with the Tide-touched lens) show races. Each has legal two-layer body armor with a
layering DX penalty, head/limb coverage, typed DR and richer weapon modes. Examples
include separate front/back plates, a front visor, crushing-vs-cutting mail and
competing armor enchantments; the seed guide gives Incoming attack previews.
Synthetic enchanted purchases record item Power 15 so their bonuses function in
normal mana; equipment refresh preserves manually configured enchantments.
Skill procedures use supported task modifiers,
actions, prerequisites and level benefits; social privileges and physical outcomes
explicitly require manual adjudication. Active-effect
demonstrations remain stored with the active-effects experiment off. See the
[seed guide](../../bootstrap/README.md) for credentials and test cases. Creation is
transactional and serialized; existing Lantern campaigns are skipped by owner/name
so test edits survive reruns. Campaign/character fixtures use the normal API
handlers for validated writes, owned mechanics, history and revisions.
The explicit `bun run db:seed:lantern:refresh` upgrades recognized older defaults
once while preserving edits, deleted older content and play state; its transactional
revision marker makes subsequent runs no-ops, preserving later deletions too.
Equipment revision 3 updates unchanged V2 armor/weapon facets and adds layered
gear; an already-enriched V2 campaign receives equipment only, retaining later
skill/journal deletions. Content revision 4 upgrades unchanged V3 copy and builds,
adds the new definitions and assigns races to characters still on Human. Inventory quantities, containment and customized facets
are preserved. Revision 5 adds Kestrel Vale's sample loadouts (Field kit, Shore patrol, Travel) and equips
Field kit, her current set, unless she already has loadouts. Revision 6 adds
missing campaign maneuvers. Revision 7 replaces the rules for fresh campaigns
and the system preview only. Existing demos stop at revision 6 so their
purchases and weapons keep referring to the original rules.
Its YAML boundary resolves renamed books through surviving definition UUID links
and excludes unavailable sourcebooks rather than restoring them.
Ordinary seeding does not refresh existing Lantern campaigns.

Before a new development task on local `main`, fetch and fast-forward from
`origin/main` as prescribed in [AGENTS.md](../../AGENTS.md), preserving local
work. Re-read project instructions and relevant specs changed by that update.

The armor-location design study at [prototypes/armor-preview.html](../prototypes/armor-preview.html)
opens directly in a browser without dependencies or a build. It previews all 15
standard hit locations, character-relative left/right, linked silhouette/label
selection, sample DR breakdowns, keyboard controls, and the original Arcane dark/light palettes.
Three live head-shape alternatives (Rounded, Angular, Inset face) preserve the
separate skull, face, and eye targets; upper arms have clear shoulder gaps even
with their selection strokes visible.
Both eyes share the existing `eye` location. It uses a generic humanoid base;
custom body plans are not represented in its silhouette. The rounded design is
now integrated in the Combat tab with real armor data and incoming damage;
this standalone study retains illustrative data and alternative head designs.

Things that repeatedly surprise people working in this repo:

1. **Sync coverage is partial and deliberate.** The character family
   (`character`, `character_trait`, `character_skill`, `character_spell`,
   `character_language`, `character_technique`, `character_inventory`,
   `character_combat`, `character_loadout`) and all twelve `campaign_library_*` classes flow through
   the outbox; library edits are whole-entry patches (`AGENTS.md` S13) and the
   library YAML import is the one online-only library action. Campaigns
   are pulled into Dexie and only `coverAssetId` writes use the outbox; the adventure log, invitations, and
   notifications are still **online-only** React-Query/HTTP surfaces. The `entityClass` enum lists more than the orchestrator pulls —
   that's headroom, not coverage. The authoritative list is `ALL_ENTITY_CLASSES`
   in `src/client/sync/orchestrator.ts`. Confirm before assuming offline
   behaviour. (`AGENTS.md` S0.)

2. **Never write a second draft-on-blur pattern.** `useDraftField.ts` is
   canonical: it queues same-field edits, syncs per-field only when clean, and
   fires toast+flash on rollback. Extend it; don't fork it.

3. **A rollback is a UX event.** Any undo of a user-typed value must fire
   **both** a persistent toast (naming the field + reason) and an input flash.
   Toast-without-flash and flash-without-toast are both bugs. (`AGENTS.md` rule
   2 / S5.)

4. **Adding a syncable entity class touches ~6 sites** (schema enum, Dexie,
   orchestrator switches, outbox switches, server dispatcher + cursor reader,
   purge list) **plus** the history checklist (trigger, `SYNCABLE_TABLES`,
   `summarizeEvent`, `withAudit`). Only the client store map
   (`STORE_BY_ENTITY_CLASS`) fails typechecking on a miss; nothing else catches
   one — follow the `AGENTS.md` S6 and H1–H5 checklists end-to-end or you get
   silent data loss.

5. **REST and sync share primitives, not every handler.** Sync writes use
   `dispatchOperation()` in `syncDispatch.ts`; REST routes also perform writes
   directly using shared services. Trait, skill, spell, language and technique
   writes on both doors go through `services/characterChildren.ts`. Both must run inside `withAudit(...)` so DB triggers
   can attribute the change. History capture sits *below* both via Postgres
   triggers.

6. **The share gate is enforced three ways.** `decideCharacterAccess`
   (server, `sync.ts`) decides `full` vs `minimal` and the server
   `projectCharacterRow` ships only identity fields for minimal rows;
   `characterIdsToMinimize` + the orchestrator's character-row rewrite
   (`minimalViewSweep.ts` + `orchestrator.ts`) purges already-cached private
   child rows **and** rewrites cached character rows down to identity so
   stale `st`/`hpMod`/`tempEffects`/`activeConditionGroups` can't be recovered locally; and the
   UI discovery surfaces filter minimal rows off `/characters` and onto the
   campaign detail page. Changing one without the others reopens a leak
   hole.

7. **Dev + tests run in Docker.** There is no host `bun` requirement. The
   `scripts/dev-worktree.sh` wrapper gives each checkout a stable, isolated
   Compose project and host ports. The Compose `deps` service installs from
   the frozen lockfile while PostgreSQL starts; client tests can start with
   `deps` alone. `bun test` covers `src/server` +
   `src/shared`; the Compose `client-tests` profile runs the full Vitest
   suite under Node 22 and fails on zero discovered tests; Playwright
   covers e2e. `bun run check` = lint + typecheck + **`bun test`
   (server+shared only)** + OpenAPI and MCP drift checks — it does **not** run the client
   vitest or Playwright suites, so run those separately for client changes.
   Per-PR GitHub CI includes client tests and the production build, and
   runs the client job alongside server/build with only one PostgreSQL service;
   the existing required `build` check waits for both. Test commands retain timings
   under `.local/test-results/`, uploaded by CI. The complete Lantern MCP seed
   scenario lives in `tests/acceptance/lantern-coast-mcp.test.ts` and runs via
   `bun run test:acceptance:mcp-seed` as a mandatory agent pre-PR check outside CI.
   CI intentionally omits browser installation/automation. PR authors run relevant
   Playwright coverage locally, using `bun run test:e2e:built` after building for
   broad passes and `PLAYWRIGHT_REVIEW_ARTIFACTS=1` for required visual review;
   promotion to a named image release runs the
   delegated OAuth/MCP/offline Chromium acceptance against the selected source
   image before creating any release tags or aliases.

8. **When in doubt, read the file's top comment and the relevant `AGENTS.md`
   rule** before editing — most invariants are annotated at the call site
   precisely because they were broken once.

9. **Viewport-sized is not viewport-contained.** Anchored overlays use
   `useViewportBoundedOverlay` plus dynamic-viewport max dimensions and wrapping;
   test the open overlay's actual bounding box at narrow and breakpoint widths.
   Document `scrollWidth` alone cannot detect every clipped absolute overlay.

---

## Maintaining these docs (required)

These specs are a **living description of the current state**, not a
point-in-time design record. Keeping them accurate is a firm project
requirement — see the "Design specs are a maintained requirement" section in
[`AGENTS.md`](../../AGENTS.md). In short: any change that alters user-facing
features, the sync/sharing/history architecture, the codebase layout, or an
orientation note above must update the relevant spec **in the same change**,
and this overview's feature catalog and codebase map must not drift from
reality.
