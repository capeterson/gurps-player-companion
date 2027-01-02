# Sunbolt — agent notes

Compact, durable rules for anyone (human or agent) editing this repo. Keep
it short; add a section only when a rule has been broken at least once.

## Verify capabilities; make durable commitments

Do not promise future behavior without a durable way to uphold it. When asked
to prevent a recurrence, add an applicable rule or state the enforcement limit;
memory or a promise alone is not a rule. Before claiming a requested OMP model
is unavailable, inspect OMP's model list and try the exact provider/model ID
through OMP. Do not guess IDs or substitute another CLI's availability.

## Start development from current main

Before starting a new development task on local `main`, inspect the working
tree, run `git fetch origin`, then `git merge --ff-only origin/main` before
editing. Preserve existing local changes. If local commits have diverged or
uncommitted edits block the update, resolve that explicitly without resetting,
discarding, or automatically stashing the user's work. Re-read any project
instructions and relevant specs changed by the update.

## Sourcebook references follow GCS

Use the community-standard [GCS page-reference abbreviations](https://gurpscharactersheet.com/page_references)
for sourcebooks and citations. The combined Basic Set, including Fourth Edition
Revised, uses `B`; the separate Campaigns volume uses `BX`. Keep revisions
explicit in source identity and edition fields rather than inventing new
abbreviations.

## Keep private task artifacts local

Do not commit private plugin registrations, user-supplied character data,
one-off replication scripts, or generated replication manifests. Keep these
local and excluded from Git and Docker build contexts. Reusable regression
coverage uses synthetic fixtures without private data or environment-specific IDs.

## Design specs are a maintained requirement

`docs/specs/` holds the living description of this application's current
state. **Reading them first, and keeping them accurate, is a firm project
requirement — not optional documentation.**

- **Start here.** [docs/specs/overview.md](docs/specs/overview.md) is the
  orientation hub: user-facing feature catalog, codebase map, architecture
  summary, and orientation notes for new sessions. A fresh session (human or
  LLM) should read it before scanning the tree. The set is:
  - `overview.md` — product surface + codebase map + orientation notes.
  - `architecture.md` — stack, process model, request lifecycle, data model.
  - `interaction-design.md` — shared sheet UI patterns, summary tables, disclosures, draft lifetime and responsive layout.
  - `mcp-agent-access.md` — same-process MCP/OAuth subsystem and mandatory
    raw-API parity acceptance criteria.
  - `offline-sync.md` — the local-first / outbox / cursor / WS system.
  - `campaign-content-sharing.md` — roles, invitations, the share gate /
    minimal view, and the YAML library.
  - `history-tracking.md` — the append-only audit log.
  - `media-uploads.md` — portraits, campaign covers, object storage, public caching and offline uploads.
  - `active-effects-skill-procedures.md` — active effect instances and declarative skill procedures.
  - `races.md` — campaign racial templates, owned character race purchases, variants, forms, and lenses.
  - `library-calculation-rules.md` — source editions, bounded declarative pricing, completeness, purchase snapshots and weapon modes.
  - `library-entry-text.md` — library entries as printed lines: the registry shared by the editor, the guide and agents.
  - `notifications.md` — event recipients, inbox/email preferences, desktop opt-in and durable delivery.
  - `equipment-loadouts.md` — named equipment loadouts and the atomic
    Equip/Restore Last Equipped switch.
  - `build-templates.md` — campaign build templates, evaluation and the atomic,
    replayable application to a sheet.
  - `group-gear.md` — campaign-owned shared inventory and atomic transfers.
  - `json-fields.md` — catalog of every JSON/JSONB field and its Zod
    schema; a new JSON-typed field is incomplete without a schema and a
    catalog row.
  - `recycle-bin.md` — 30-day soft delete of characters and campaigns, restore,
    the nightly purge and the agent restriction on permanent deletion.
  - `preview-mode.md` — the read-only guest preview: guest tokens, the route
    allow-list, the database guard and system accounts.
- **These docs describe *what exists*; this file (`AGENTS.md`) prescribes
  *what you must keep true*.** When they disagree with the code, the code is
  the truth and the spec is a bug — fix it.
- When extending agent access, `mcp-agent-access.md`'s shared-handler,
  exact API coverage/exclusion, schema, authorization, audit, sync, and CI parity
  requirements are mandatory. Update mappings, tools, tests and specs together;
  do not mark MCP complete until its release gates pass.
- **Update the relevant spec in the same change** whenever you alter:
  user-facing features, the offline-sync architecture, campaign
  content-sharing behaviour, the history subsystem, the codebase layout, or
  any orientation note. A behaviour change that lands without its spec update
  is incomplete. In particular, `overview.md`'s feature catalog and codebase
  map must not drift from reality.
- **Adding a spec-worthy subsystem** (a new key area, not a small feature)
  means adding a new `docs/specs/*.md` and linking it from `overview.md`'s
  document map and this section.

## Isolate Docker Compose per worktree

An agent working in a Git worktree MUST create and use that worktree's own
Docker Compose stack. Give it a stable, worktree-specific project name (for
example with `docker compose -p <unique-worktree-name>`) so containers,
networks, and named volumes are never shared with another agent's stack.
Assign worktree-specific host ports as well, or omit host port publishing when
the services are accessed only inside Compose. Never recreate, migrate, stop,
or run tests in a stack belonging to another checkout; tear down only the exact
project created for the current worktree.

When the pull request a worktree's stack was created for is merged, tear that
stack down: from the worktree, run `./scripts/dev-worktree.sh down -v
--remove-orphans` (the same wrapper, so the project name matches) to remove its
containers, network, and named volumes. Confirm the merge first; a closed but
unmerged PR, or a worktree still in use for follow-up work, keeps its stack.
Also stop any temporary servers or databases started for that worktree outside
Compose. Never tear down a stack by guessing its project name or by pattern
across `gpc-*` projects; each belongs to a specific checkout.

## Interaction design rules

App updates MUST never force or schedule a page reload, including HTTP 426
sync-protocol rejections. Always offer the existing persistent toast with its
Reload button. Preserve drafts and queued edits until the user chooses Reload;
an incompatible build pauses sync while it waits.

### Start UI work with the project design skill

Read the [application-wide interaction standards](.agents/skills/gpc-interaction-standards/SKILL.md)
and [UI design skill](.agents/skills/gpc-ui-design/SKILL.md)
before implementing or reviewing UI changes. The design skill records the user's established
layout, copy, navigation and calculation expectations. Extend it with narrow
lessons from demonstrated regressions or explicit user decisions.

### Public character shares are part of UI completion

Every client UI change MUST consider its impact on the
[read-only public character sheet](docs/specs/campaign-content-sharing.md#public-character-links),
including shared data, calculations, and presentation. Before opening a PR,
update the share view where affected and verify the changed behavior there;
otherwise record why the share view is unaffected in the PR notes. Preserve
the no-JavaScript, saveable HTML and complete print views without bringing
in the PWA, IndexedDB, WebSockets, or background updates.

### Use the official daisyUI skills for UI work

For any UI work in this app, **strongly prefer installing and using the official
daisyUI skills from [saadeghi/daisyui](https://github.com/saadeghi/daisyui)**.
Use the installed skills when available; read the main skill and the relevant
component, usage, and color guides before editing HTML/JSX or styles. Build on
the app's existing daisyUI components and theme conventions.

### Responsive toolbars are mutually exclusive

Exactly one toolbar size may be visible at a time, including during resize and
at fractional CSS widths under zoom. Use complementary breakpoints, not paired
integer min/max limits. Check visible controls and sheet bounds in both resize
directions; never hide overflow to mask a second toolbar.

### One interaction per utility

Do not add multiple controls or displays for the same utility on a surface.
Before adding UI, check whether an existing interaction already handles the
task and extend that interaction when needed. Sortable column headers do not
need an additional order selector; graphical armor coverage does not need a
duplicate all-locations DR component. Keep content in its semantic category:
Move is movement, not a defense. Do not add unsolicited character-sheet
sections or replacement controls while simplifying an approved surface.

Library rows and details show their content without metadata badges. Do not
add source-key, completeness, role, restriction or preferred-edition badges
throughout the library UI.

Product copy explains useful choices and results. Do not append generic
assurances about sync, account persistence, or internal plumbing. Optional
explanations of these mechanisms require explicit user approval; default to
omitting them. Include technical details only when they explain a meaningful
decision or an actionable error/offline state.

### Library entries are lines, not forms

Library entries are edited as the lines a book prints
([library-entry-text.md](docs/specs/library-entry-text.md)). A new library schema
field is incomplete until one line in `src/shared/domain/entryText/` owns it, with
examples. No control anywhere may ask about the state of a field ("not specified",
"none", "set value", "use default"): an unwritten line means the rule is absent. Text
is understood or refused, never guessed. (Broken once: the form editor asked for the
state of every optional rule, and its Cost field could disagree with the price charged.)

### 1. Never silently discard user edits — queue them client-side

This is a **fundamental rule** for every editable input in the app, not
just the core attribute (ST/DX/IQ/HT) inputs that prompted it.

When a user makes multiple edits in quick succession to the same input,
or moves between inputs while an earlier save is still in flight:

- Each edit must be retained client-side until it is durably saved or
  the user explicitly supersedes it. Concurrent saves must not roll
  later edits back to a stale server value.
- Same-field edits **serialize**: while a save is in flight for field
  `X`, additional commits to `X` queue (latest value wins) and fire
  when the in-flight save settles. Different fields save in parallel.
- Do **not** wholesale re-sync a draft state from the server cache on
  every refetch — only sync per-field, and only when the user has not
  superseded that field with a newer local edit.

The canonical implementation lives in
`src/client/hooks/useDraftField.ts`. Reuse it. Do not write a second
draft-on-blur pattern; extract or extend the hook instead.

### 2. A rollback is a UX event, not a silent state change

Whenever the client undoes a value the user typed — server rejection,
network failure, optimistic-update bailout, or any client-side state
reconciliation — the app must do **both** of:

1. **Toast** the user with a message that names the field(s) and
   surfaces the underlying reason
   (e.g. `"Couldn't save ST — ST must be >= 1"`).
2. **Briefly highlight** the impacted input(s) so the visual jump back
   is unambiguous. The shared style is `.field-rollback-flash` plus
   `data-flashing="true"` (with `data-flash-parity` toggling on each
   re-trigger so the keyframe restarts). See
   `src/client/styles/theme.css`.

Both are required. A toast without the flash leaves the user hunting
for which input changed; a flash without the toast leaves them
guessing why.

### 3. Tests for the above

Any draft-on-blur input must have UI tests covering, at minimum:
- a save success (the value sticks),
- a save failure with rollback (toast appears, field is flashed),
- a slow save that lets a follow-up edit on a **different** field land
  without being clobbered when the first save returns,
- a slow save that lets a follow-up edit on the **same** field queue
  and fire after the first settles.

The `useDraftField` test file is the working reference.

### 4. Anchored overlays must stay inside the visible viewport

Every tooltip, popover, dropdown, toast, and other anchored overlay must remain
fully reachable within the dynamic/visual viewport at every supported width.
A viewport-relative width or `max-width` alone is not sufficient: an overlay can
still overflow when its trigger is near an edge or in the middle of a narrow
header. Use `useViewportBoundedOverlay` for trigger-anchored horizontal collision,
pair it with a `100dvw`-relative max width and content wrapping, and retain a
`100dvh`-relative max height plus internal scrolling when height can grow. Do not
add one-off pixel offsets for individual triggers.

`overlaySourceGuard.test.ts` rejects raw `data-tip` tooltips and anchored
`dropdown-content` that bypasses the shared collision helper. A deliberately
viewport-fixed, centered overlay may be added to its explicit exception list
only when it has dynamic-viewport bounds of its own.

Any new or changed overlay needs browser coverage that opens the real interaction
and asserts its bounding box is inside the viewport. Responsive changes must test
the reported width and relevant breakpoint boundaries (just below, at, and above),
with long representative content. A page-level `scrollWidth` assertion is useful
but does not replace overlay geometry assertions because absolutely positioned
content may be clipped without increasing document width. Visually inspect the
open overlay at the affected sizes before handoff.

## Architecture invariants

- **Local-first always.** Every UI mutation writes IndexedDB first and
  appends to the outbox. Online mode is local-first plus active sync
  and WebSocket updates; offline mode pauses sync without changing the
  UI data path.
- **One process.** The Bun server hosts HTTP, WebSocket, OpenAPI, and
  static client. Do not split into separate API/web services.
- **Postgres 18 only.** No SQLite. No cross-DB shims. Lean on PG18
  features (`uuidv7()`, virtual generated columns, MERGE…RETURNING).
- **Shared validation is pure TS.** Code in `src/shared/` must run in
  Bun, the browser, and the service worker. No DOM, no Bun globals,
  no DB clients, no env access.
- **OpenAPI is the contract.** Every Hono route uses `createRoute`
  from `@hono/zod-openapi`. CI fails on drift between routes and
  `docs/openapi.json`.
- **No instance admin in the PWA.** Admin UI lives in its own build
  entry (`src/client/admin.html` → `/admin/*`), never in the PWA
  bundle, and never participates in the PWA (no service worker, no
  manifest — `vite.config.ts` strips both from the admin entry). It is
  served by the same Bun process; the admin API is `/api/v1/admin/*`
  gated by `requireSuperuser`. (This bullet used to say "separate
  process"; the code chose a separate *bundle* instead — the invariant
  that matters is bundle isolation from the PWA.)
- **WebSockets are acceleration, not correctness.** The HTTP sync
  cursor + outbox replay is the source of truth.
- **Every JSON/JSONB field has a Zod schema.** The DB can't enforce
  shape inside `jsonb`, so every such field gets a schema in
  `src/shared/schemas/`, is validated through it at every write
  boundary, has a `$type<>` on its Drizzle column, and has a row in
  `docs/specs/json-fields.md`. A new JSON-typed field without all four
  is incomplete. (Broken once: `notifications.payload` shipped with no
  schema; emitter and consumer drifted on blind casts.)
- **The share gate applies to EVERY payload carrying character data.**
  `shareCharacterSheets=false` must mask private fields on *every*
  surface that emits character rows — detail, **list**, sync cursor,
  history — not just the obvious one. (Broken once: `GET /characters`
  leaked ST/DX/IQ/HT to fellow members while the detail and sync paths
  masked them.) Use `decideCharacterAccess` for the decision; never
  re-derive it ad hoc.

## Guest preview access is an allow-list

Guest preview tokens reach only `GUEST_ALLOWED_OPERATIONS` in
`src/server/services/preview/guestAccess.ts`; every other route, including any
new one, refuses them. Never widen guest access by prefix, method or a
per-route exception. Add an entry only for a read that cannot change server
state, and keep `preview.integration.test.ts` passing: it sends a guest token to
every operation. Guests must never write data, settings or credentials. System
accounts (`users.system_role`) must never join, own or be invited to a campaign
outside preview provisioning. New client write paths must call
`assertWritableSession()` or go through the existing outbox/API helpers that do.

## Offline sync — extension rules

The offline sync system (Dexie + outbox + orchestrator + `/sync/*`) is
load-bearing for the entire UX promise: edits never disappear, the
indicator is honest, and rollbacks are visible. Future code that adds
or modifies sync behaviour MUST follow these rules. Each rule has been
broken at least once; assume the comment in the file already warns you.

### S0. Know what's actually sync-backed.

The outbox + cursor system covers the character classes (`character`,
`character_trait`, `character_skill`, `character_spell`,
`character_language`, `character_technique`, `character_inventory`,
`character_combat`, `character_loadout`), group gear (`campaign_shared_item`) **and every campaign-library class**
(`campaign_library_trait`, `_skill`, `_spell`, `_item`, `_language`,
`_technique`, `_style`, `_enchantment`, `_active_effect`, `_source`, `_modifier`, `_race`). The library is
local-first like the character sheet: every library read comes from Dexie,
and every library create/edit/delete goes through the outbox. Do not add a
React Query/HTTP read or a direct REST write for library entries in the PWA.
The deliberate exceptions are the **YAML import** (a server-side bulk
upsert/prune of up to 20 MB) and the **recycle bin's restore and Delete now**
(the bin's contents are not local data); both stay online-only REST calls
followed by a cursor pull. Deleting a character or campaign moves it to the
recycle bin (`docs/specs/recycle-bin.md`); every server query that reads
`characters` or `campaigns` must filter `deletedAt` or justify itself
(`recycleBinReadGuard.test.ts`). (Broken once: the library shipped as an online-only React Query
surface, so it was laggy, unavailable offline and outside the outbox.)

Campaigns are pulled through `/sync/cursor` for minimal-view sweeps and offline
lookups. Their `coverAssetId` field is the sole campaign outbox mutation; all
other campaign settings/membership mutations, adventure log
entries, invitations, and notifications are still online-only
HTTP/React-Query surfaces. The `entityClass` enum may list values the
orchestrator does not pull; that is headroom, not a claim of coverage. The
authoritative list is `ALL_ENTITY_CLASSES` in
[src/client/sync/orchestrator.ts](src/client/sync/orchestrator.ts).

When working on an existing surface, check whether it's sync-backed
before assuming offline behaviour. When migrating a surface onto the
outbox, follow the S6 checklist end-to-end.

### S1. Mutations on sync-backed classes go through the outbox. Always.

For any sync-backed class (S0), UI handlers MUST call
`enqueueFieldPatch` / `enqueueCreate` / `enqueueDelete` in
[src/client/sync/outbox.ts](src/client/sync/outbox.ts). Direct
`fetch('/api/v1/...')` for mutations on those classes is forbidden.
The orchestrator is the only module allowed to talk to `/sync/*`.
This is what guarantees:

- the local row and the queued op land in one Dexie transaction,
- the indicator counts the work,
- offline mode and online mode use the same code path,
- coalescing applies (rule S3).

If you find yourself wanting to write a new fetch in a mutation
handler for a sync-backed class, you are on the wrong path — extend
the outbox helpers instead. Surfaces that have not yet been migrated
(see S0) keep using React Query for now. Library entries use
`enqueueCreate` / `enqueueEntityPatch` / `enqueueDelete` with the campaign
id (S13).

### S2. Patches carry raw field values, never wrapped objects.

`attemptedValue` and `prevValue` on a `patch` op are the *bare value*
of `fieldPath`. The orchestrator's rollback path writes `prevValue`
straight back into the local row, so wrapping it as
`{ characterId, value }` corrupts the field on revert. Parent
character ids belong on the top-level `parentId` field of the
envelope, not nested inside the value.

### S3. Same-field commits coalesce; never stack pending patches.

The outbox has a `coalesceKey` index of `${entityId}|${fieldPath}`.
When a safe `pending` or server-confirmed `transient_retry` op already
exists for that key, `enqueueFieldPatch` deletes it and inserts the latest.
A delivery-uncertain retry (whole request failure, missing outcome, or recovered
`in_flight` row) MUST remain as an ordered predecessor, with newer intent held
behind it until it settles; deleting it or sending the successor first can replay
an older value over a newer one.

`create` and `delete` ops are never coalesced. Don't add a "merge two
creates" code path; it doesn't compose with parent/child ordering.

### S4. The server cursor never overwrites local intent.

`applyServerRow` skips any field that has a `pending`, `in_flight`, or `transient_retry`
outbox op for the same `(entityId, fieldPath)`. If you add a new
write-back path (a new entity class, a new bulk-apply path, a hot-path
optimisation), it MUST honour the same skip. The local user's typed
value wins until the server formally rejects it. Cursor rows/tombstones older
than the local revision are ignored, and acknowledgement revision stamps never
move backward. Re-syncing a whole
draft state from a server cache on every refetch is the bug this rule
exists to prevent.

### S5. Rollbacks must fire **both** a toast and a flash.

When an op is rejected, conflicted, stale-based, or unauthorized:

1. Persist a `RejectionRecord` in `rejectionToasts` and call the
   `RejectionNotifier` so the toast survives a reload, AND
2. Emit a `flashBus` event keyed by
   `${entityClass}:${entityId}:${fieldPath}` so the input that caused
   it pulses.

A toast without the flash leaves the user hunting for the field; a
flash without the toast leaves them guessing why. Inputs subscribe to
the flash bus through `useDraftField`'s `flashKey` option — pass it
whenever you build a new draft-on-blur input.

### S6. Adding an entity class is a multi-site change.

A new sync-participating entity class MUST be added to **all** of:

1. `entityClass` enum in [src/shared/schemas/sync.ts](src/shared/schemas/sync.ts).
2. A Dexie store + `LocalFoo` interface in
   [src/client/db/dexie.ts](src/client/db/dexie.ts), with `id` and
   `revision` columns. Add it to `ALL_STORE_NAMES` and give the class its
   store in `STORE_BY_ENTITY_CLASS`, or a library section its store in
   `LIBRARY_STORE_BY_SECTION` (exhaustive maps over every class, so a
   missing entry fails typechecking). That map drives the shared
   read/update/delete/stamp helpers in
   [src/client/db/syncEntityStore.ts](src/client/db/syncEntityStore.ts) and
   `SYNCED_ENTITY_CLASSES`, the list the orchestrator pulls.
3. The orchestrator's `mergeServerRow` switch, only when the class needs
   special parsing or keying (character active effects, trait/skill
   `libraryMechanics`, combat keyed by `characterId`, campaign
   definitions). Other classes use the generic merge.
4. `FIELD_PATCH_CLASSES` in `sync.ts` (shared by the outbox and the server
   dispatcher's validators) if the class takes per-field patches,
   `applyLocalCreate` defaults, and `parentIdFor` if the new class is a
   child entity.
5. The server dispatcher in
   [src/server/services/syncDispatch.ts](src/server/services/syncDispatch.ts)
   and the cursor reader in
   [src/server/routes/sync.ts](src/server/routes/sync.ts). An id-keyed
   character child also goes in `CHARACTER_CHILD_TABLES` (and, when
   library-linked, `LIBRARY_LINKED_CHILDREN`) in
   [src/server/services/characterChildren.ts](src/server/services/characterChildren.ts).
6. The purge list in `orchestrator.purge` so logout wipes it.
7. A tombstone trigger on the table, so deletes reach other devices.
8. Envelope `parentId`: the parent **character** id for character
   children, the owning **campaign** id for `campaign_library_*` classes.
   The dispatcher must authorize against that parent and verify the row
   actually belongs to it.

A class registered in the schema but missing from any of these is a
silent data-loss bug. There is no automatic registry; review the
checklist.

### S7. Speculative creates use client-generated UUIDs and `revision: -1`.

Optimistic creates write a Dexie row with the client's uuid and
`revision: -1`, post that same id to `/sync/operations`, and let the
server adopt it. Do not generate ids server-side and round-trip to get
them — the UI must render the new row immediately. The orchestrator
overwrites the sentinel revision when the server returns `applied`.

### S8. WebSocket frames carry no row data.

The WS push channel is invalidation-only — frames are
`sync_invalidate` nudges that prompt the orchestrator to drain or
pull. Do not add a path that streams entity payloads over WS, and do
not let the UI react to a WS frame except by triggering the standard
sync cycle. Correctness comes from the cursor pull and the outbox; WS
is performance only.

### S9. Logout purges every local store. New tables MUST be added.

`orchestrator.purge` clears Dexie on logout so account switching never
leaks rows into a `useLiveQuery`. Any new table you add MUST be
included in the purge transaction. The same applies to any new
per-user metadata key in `syncMeta`.

### S10. Use `useDraftField` for editable inputs. Don't reinvent.

[src/client/hooks/useDraftField.ts](src/client/hooks/useDraftField.ts)
is the canonical draft-on-blur pattern. It implements interaction
rules 1 and 2 (queue same-field commits, sync per-field from the
server only when clean, fire toast + flash on rollback, subscribe to
the flash bus). New editable inputs reuse it — do not write a second
draft pattern, and do not bypass it for "just this one place." If
the hook is missing a feature you need, extend it; do not fork.

### S11. Tests for any new sync surface.

A new outbox path, entity class, or draft input MUST have tests for:

- success (op applies, indicator returns to `synced`),
- server rejection (Dexie reverts, toast persisted, flash fired),
- a slow same-field follow-up (queues and fires after the first
  settles, with the user's later value winning),
- a slow different-field follow-up (lands without being clobbered
  when the first save returns),
- and for cursor-pull paths: a server row with a stale field for
  which the client has a pending outbox op (local value MUST be
  preserved).

The `useDraftField`, `outbox`, and orchestrator test files are the
working references.

### S12. Sync and REST are two doors to the same rows — keep their guards identical.

Every authorization check and validation that a REST route applies to
a write MUST also exist on the `/sync/operations` dispatcher path for
the same entity, and vice versa. The dispatcher is not "internal" —
it accepts arbitrary client-crafted envelopes with any entityId,
fieldPath, and value.

This rule was broken three ways in one review, so check all of them
when touching either path:

1. **Write authorization.** REST `PATCH /characters/{id}` calls
   `assertWrite`; the sync character-patch dispatcher didn't, letting
   any campaign member edit another member's character through /sync.
   Every dispatcher branch (create/patch/delete, including whole-body
   patches) needs the same `loadCharacterOr403` + `assertWrite` the
   REST route has.
2. **Cross-entity referential checks.** The REST inventory patch
   validates `parentId` with `assertParentBelongsToCharacter` + cycle
   check; the sync path had only the cycle check, whose per-character
   scoping silently passes a foreign parent. A scoped-lookup "not
   found" is NOT a substitute for an explicit belongs-to check.
3. **Writable-field parity with the client.** The sync whitelist is
   derived from the `xxxUpdate` schemas. If the client enqueues a
   fieldPath the schema lacks, the op is rejected server-side and the
   user's edit visibly rolls back on every attempt
   (`dismissedWarnings` shipped broken this way). When the sync
   surface needs a field REST handles via a bespoke endpoint, extend a
   dedicated sync-patch schema (see `characterSyncPatch` in
   `src/shared/schemas/character.ts`) — and grep the client for
   `fieldPath:` literals to confirm every one is writable server-side.

### S13. Whole-entry patches are for entities edited as one form.

Per-field patches (`enqueueFieldPatch`) are the default. Use a whole-entry
patch (`enqueueEntityPatch`: `fieldPath` omitted, `attemptedValue` = the
entity's full update body) only when the server validates fields together,
so applying them one at a time could land a half-edit. Campaign-library
entries are the current case: a skill's specialization policy and default,
or TL policy and TL, must change atomically. Whole-entry patches must keep
every guarantee field patches have:

- `prevValue` is the full pre-edit row. Coalescing replaces a safe pending
  patch for the same entity and carries the **oldest** `prevValue` forward.
  A delivery-uncertain predecessor stays queued ahead of the successor (S3).
- S4 applies to **every key in the pending body**: a cursor row never
  overwrites them until the op settles.
- A rejection restores exactly the changed keys (or the server's
  `latestEntity`), preserves a newer queued edit, persists the toast and
  flashes `${entityClass}:${entityId}:entry` (S5).
- `stale_base` re-sends only when the server has not changed any patched
  key since `prevValue`; otherwise it is a visible rollback.
- Validate with the shared create/update schema and cross-field checks
  before enqueueing. A draft the client can already tell is invalid must
  stay open in its form, not be sent and rolled back.

## History tracking is a required baseline for all new entities

Every new syncable entity class MUST participate in the history/audit log.
Adding a class without it silently loses history forever; retroactive backfills
are impractical. Follow this checklist in addition to S6:

### H1. DB trigger (server)
Add `AFTER INSERT OR UPDATE OR DELETE` trigger `record_history_trg` on the new
table in its migration, using the trigger function family from
`src/server/db/migrations/0013_entity_history.sql`:
- character-family tables → `record_character_child_history('<entity_class>')`
- campaign-family tables → `record_campaign_history('<entity_class>')`
- the root `characters`/`campaigns` tables use their own dedicated wrappers.

### H2. SYNCABLE_TABLES entry (shared)
Add `{ table: '<postgres_table_name>', family: 'character' | 'campaign' }`
to `SYNCABLE_TABLES` in `src/shared/schemas/history.ts`. Guard-1 CI test
(`src/server/db/historyTriggers.test.ts`) will fail until you do.

### H3. summarizeEvent case (shared)
Add a case to the `switch (entityClass)` in `summarizeEvent()` in
`src/shared/history/summarize.ts` so the history panel shows a human-readable
one-liner instead of a raw JSON blob. Add tests to
`src/shared/history/summarize.test.ts`.

### H4. withAudit on write paths (server)
All DB writes for the new entity (both through `/sync/operations` and any REST
routes) MUST run inside `withAudit(actorId, batchId, async (tx) => { ... })`
from `src/server/db/auditContext.ts`. Guard-2 source test
(`src/server/db/auditContext.test.ts`) fails if bare `getDb().insert/update/delete`
calls appear in mutating route files. Campaign-family REST routes that start a new
file must be added to the `MUTATING_ROUTE_FILES` list in the guard test.

### H5. batchId threading (client, if applicable)
For user gestures that enqueue multiple ops at once (e.g. bulk inventory
moves), generate a single `newBatchId()` from `src/client/sync/outbox.ts` and
pass it to every `enqueueFieldPatch` / `enqueueCreate` / `enqueueDelete` in
that gesture so the history panel can fold them under one expandable group.
A gesture that only ever produces a single op — e.g. the character sheet's
"Revert all temporary buffs", which clears the whole `temp_effects` list in
one field patch — doesn't need a `batchId`; it renders as a standalone
one-liner.

### Design spec
Full rationale and file index: `docs/specs/history-tracking.md`.
REST endpoints: `GET /api/v1/characters/:id/history`, `GET /api/v1/campaigns/:id/history`.

## Dev environment

- Bun is run inside Docker (see `docker-compose.dev.yml`). There is no
  host-level `bun` requirement.
- Bring up local Postgres + dev server from any worktree with
  `./scripts/dev-worktree.sh up -d --build`. Use `./scripts/dev-worktree.sh info`
  for its stable project name and host ports; pass all further Compose commands
  through the same wrapper. The default Compose name and ports in
  `docker-compose.dev.yml` are for the primary checkout only.
- Run the complete client suite with
  `./scripts/dev-worktree.sh --profile test run --rm client-tests`. Vitest
  requires real Node 22; Bun's `node` fallback cannot run it.
- Frontend HMR runs through the same Bun process via Vite middleware.
- Playwright starts Chromium with `--disable-dev-shm-usage`, so its
  shared-memory buffers live in `$TMPDIR` (default `/tmp`). On hosts where
  `/tmp` is a small or per-user-quota tmpfs, browser runs against the Vite dev
  server (hundreds of unbundled modules per page load) exhaust it after a few
  full navigations: module loads fail with `net::ERR_INSUFFICIENT_RESOURCES`,
  the page stays blank, and the browser can close mid-test, while the built
  server passes. Point `TMPDIR` at disk-backed storage for local Playwright
  runs (for example `TMPDIR=$HOME/.cache/pw-tmp`). Don't clear other people's
  or tools' files out of `/tmp` to make room.
  In Docker, prefer a worktree-specific named volume mounted at `/pwtmp` with
  mode `1777` and `TMPDIR=/pwtmp`; a host cache bind may be inaccessible to
  Chromium even when the runner is root. The Playwright config checks this
  before launch. On the first repeated browser timeout, inspect
  `DEBUG=pw:browser` output and crash metadata before retrying or rebuilding.
  A compositor `SIGTRAP` with `CoreDumping: 1` is a crash, not a stalled job;
  use `--ulimit core=0:0` on local diagnostic runners to surface it promptly.
  Do not overlap server/shared integration tests with OAuth/MCP browser tests
  on the same database: configured-client reconciliation changes global OAuth
  state. Run them serially. Stop this worktree's app service before database
  integration suites; its development notification worker can claim test history
  rows. Keep Postgres running and use `run --no-deps` for the test commands.
  Never add cooldowns without evidence they help.

## Test discipline

- **Use the cheapest capable subagent for CI runs and other babysitting work.**
  Always delegate test execution, the pre-push CI parity sequence, watching
  GitHub checks, long builds and image rebuilds, log scraping, and the
  triage of straightforward test failures to the lowest-cost agent tier. For
  pre-PR checks, slightly prefer the latest Codex Luna when both tiers are
  equally available; either Luna or Claude Haiku is fine based on availability
  and remaining usage. Do not use Sonnet or Opus for this routine work, and do
  not pin an iteration: use the latest available version. Escalate a single
  failure to a Sonnet-class (or Sol/Terra/Opus-class) subagent only when
  diagnosing it needs real debugging, and say why. The primary agent still
  selects the applicable tests, reviews the evidence, applies fixes, and owns
  final verification and PR readiness. If the cheapest tier is unavailable,
  state that explicitly and use the next cheapest subagent rather than
  silently skipping delegation.
- **Minimize public-auth registrations in browser tests.** Durable source rate
  limits are active during testing. A scenario that checks multiple widths or
  states MUST reuse one account and page within that scenario/worker instead of
  registering once per case. Prefer authenticated fixtures where isolation
  permits, but never share mutable accounts or pages across parallel workers.
  Create only the minimum users required for worker isolation and the behavior,
  and never clear the rate limiter or change a test to dodge it.
  **Local in-development runs may raise the limits.** For local debugging and
  local Playwright runs during development (including the pre-handoff browser
  pass), start a temporary server for your own worktree with raised
  `AUTH_RATE_LIMIT_*_MAX` values set through its environment, rather than
  waiting out rate-limit windows. Never commit raised limits (code, compose
  files, or config), and tear the temporary server down afterwards. **Never raise
  or bypass limits for CI, the image-promotion gate, or any production or
  shared deployment**; those always run with the real limits.
- **Test what the user sees.** UI regressions MUST assert the exact visible
  labels, controls, states, and interaction results involved. CSS classes,
  helper math, `data-*` markers, and hidden/proxy elements may support a test,
  but never substitute for assertions on the visible UI. Geometry bugs require
  browser-level visibility, bounding-box, alignment, containment, and overlap
  assertions as applicable.
- **Exercise boundaries and the supported domain.** Responsive tests cover the
  reported viewport and the relevant breakpoint boundaries (just below, at,
  and above). Value-sensitive math is checked across the schema-supported
  range, with rendered/browser cases for representative values; a fixture such
  as HP 15 must never become an assumed product maximum.
- Broad Playwright passes use the production build (`bun run build`, then
  `bun run test:e2e:built`) with the same worktree database and no existing server
  on its configured port. Success screenshots are opt-in review artifacts: set
  `PLAYWRIGHT_REVIEW_ARTIFACTS=1` for required visual inspection of UI changes.
  Failure screenshots and all assertions remain enabled in ordinary runs.
  The broad built command seeds the standard Sample/Lantern Coast fixtures first;
  externally managed broad runs must run `bun run db:seed` as well. Use the built
  test-server harness for real background notification delivery.
- **Visually inspect layout fixes.** For responsive or geometry changes,
  inspect screenshots or a headed-browser rendering at the affected sizes in
  addition to automated assertions before handoff.

## Pull requests

- Before opening a PR, fetch the remote and update the branch against its
  current merge target (normally `origin/main`). Resolve conflicts and rerun
  the appropriate validation before pushing and creating the PR; do not rely
  on a stale local target branch.
- **A focused test run is not the pre-push gate.** Before pushing any code
  change to a PR, read `.github/workflows/ci.yml` and run every applicable CI
  `run:` step locally, in workflow order, from the worktree's isolated Docker
  stack. At the time of writing that means `lint`, `typecheck`, `db:migrate`,
  server/shared `test`, the complete `test:client` suite, `openapi:check`,
  `mcp:check`, and `build`. Focused tests are useful while developing, but do
  not substitute for this full parity run. Do not push while any step is
  failing.
- **The full MCP seed recipe is an agent pre-PR check.** Run
  `bun run test:acceptance:mcp-seed` before opening a PR or pushing code changes
  to that PR, against the worktree's existing Postgres database. Run it
  serially with integration/browser tests, retain the production MCP rate budget,
  and record the tested commit and result in the PR validation evidence. This
  acceptance lives outside normal test discovery/CI; focused parity, OAuth and
  the named-image browser gate remain required.
- **A pending remote check is not completion.** After every PR push, watch the
  GitHub checks through completion and do not report the PR ready until all
  required checks are green and the PR is mergeable. If CI fails, inspect the
  exact job log, reproduce the failing workflow command locally, fix the root
  cause, rerun the full local CI sequence, push, and wait again. Do not treat a
  blind rerun of a flaky failure as validation; remove the nondeterminism or
  repair the underlying race.
- Browser automation is intentionally excluded from the per-PR GitHub CI job.
  When authoring a PR that can affect browser or runtime behaviour, agents MUST
  run the relevant Playwright coverage locally before handoff. Changes touching
  delegated OAuth, MCP, offline convergence, the service worker, or production
  serving MUST run `tests/e2e/mcp-oauth.spec.ts` with Chromium against both the
  development server and the production build; use `MCP_E2E_START_SERVER=1`
  and add `MCP_E2E_BUILT_SERVER=1` for the built pass.
- Named image promotion is the mandatory remote browser gate. The promotion
  workflow MUST run the delegated OAuth/MCP/offline Playwright acceptance test
  against the selected source image before it creates a git tag, image version
  aliases (including `latest`), or a GitHub Release. Do not bypass or reorder
  that gate.

## Database backend

- **Postgres 18 only.** Do not introduce any other backend. SQLite
  is explicitly out of scope and adding it will be reverted.
- IDs come from `uuidv7()` server-default. Never generate UUIDs
  application-side in the write path; use `RETURNING id`.
- Migrations are managed by Drizzle Kit and live under
  `src/server/db/migrations/`. Write idempotent migrations.
