# Design Spec: History Tracking for Player & Campaign Sections

## Context

Sunbolt is a local-first PWA (React 19 + Dexie/IndexedDB) backed by a Bun/Hono/Postgres/Drizzle server. Alongside current rows, revisions, and deletion tombstones, the app records an append-only audit log. Players can review sheet edits and campaign owners can inspect campaign history.

Nightly account purges (`services/userPurge.ts`) run each account's deletion and
surviving-character library detachment through `withAudit` with an empty actor,
recorded as a null system actor. Purges retain append-only history and deletion
tombstones; campaign/character payload snapshots are not erased from the audit log.
Authored log deletions in surviving campaigns use `resolveLogAwards` to reverse
earned-point credit in that same audited transaction. Owned campaign deletion
retains surviving characters' earned points, matching the ordinary campaign path.

The **append-only history/audit log**:
- Captures every mutation to characters (attributes incl. **temporary stat boosts**, traits, skills, spells, inventory, combat) and to campaign-level data (settings, membership, library, adventure log).
- Surfaces a **History tab** on the character sheet. Its default Change history
  sub-tab shows one-line audit summaries and foldable detail for batched changes;
  a sibling Roll history sub-tab browses device-only rolls without adding them to
  the server audit log. The campaign page retains its campaign-level History view.
- Provides **local filtering & search** over loaded history.
  The Skills category includes skills, languages, and techniques; Magic includes
  spells. Failed page loads show an error and retry action instead of an empty
  history message.

- Becomes a **required baseline**: every new syncable table must participate in history capture, enforced by an automated test.
- Records nullable OAuth client and grant provenance for delegated writes; the UI
  renders `Player via Client` while retaining the player as the actor. The API
  fields are `agentClientId`, `agentGrantId`, and `agentClientName`.

Library trait/skill updates and deletions also update owned `library_mechanics`
and child revisions in the same audited transaction (`ownedLibraryMechanics.ts`,
migration 0036). Existing child history triggers record the old/new declarations
with the library writer as actor. Summaries distinguish a new source version,
retained rules after detachment, cleared rules, and unresolved copies. The campaign
library event records the definition edit too; transfers retain the source version.
Member removal detaches the removed member's library copies in its audited transaction,
so character history records retained rules and the actor who ended the live link.
Mechanical enchantment definition edits likewise refresh linked library-item and
character-inventory snapshots inside the definition writer's audit transaction.
The definition row records `campaign_library_enchantment` history, while affected
item rows record the exact old/new owned snapshot; deletion preserves mechanics and
records the live-ID detachment.

Maneuver library changes are recorded as `campaign_library_maneuver`. Members'
campaign history omits restricted definitions, including older entries for a
definition deleted while restricted. Character history summarizes accepted
declarations, but its summaries and expanded details never disclose a campaign
maneuver the viewer can no longer access. A campaign transfer clears the typed
declaration in the departing scope; legacy maneuver notes stay as written.

New audited changes also queue notification fan-out transactionally; other-user
character editing bursts become owner-targeted notices linking back to this
history. Own edits, private log entries and bookkeeping changes do not notify.
See [notifications.md](notifications.md) for recipients, preferences and delivery.

Chosen approach: **Postgres triggers** for capture, **paginated REST endpoints** for delivery, **indefinite retention**.

Campaign updates that change only `updated_at`/`revision` (library cursor bookkeeping)
remain in the append-only audit table but are excluded before pagination from the
campaign history feed. Actual campaign and library changes remain visible.

### Why triggers (the key architectural decision)
All *character* writes funnel through one server chokepoint — `dispatchOperation()` in `src/server/services/syncDispatch.ts`. But *campaign* writes (settings, membership, library, adventure log) go through separate REST routes (`campaigns.ts`, `invitations.ts`, `campaignLibrary.ts`, `adventureLog.ts`) and do **not** pass through sync. A database-trigger capture sits *below* both paths, so it records every write uniformly with no per-route bookkeeping. It also reuses machinery the codebase already trusts: the `bump_revision()` BEFORE-UPDATE trigger (migration `0002`/`0004`) and the `record_*_tombstone()` AFTER-DELETE triggers (migration `0003`/`0004`) on the same set of syncable tables.

The one thing triggers can't see on their own — *who* made the change and *which user gesture* it belongs to — is threaded in via Postgres session settings (`current_setting('app.actor_id', true)` / `current_setting('app.batch_id', true)`) set at the start of each request's DB work.

---

## Data model

### New table: `entity_history` (append-only)
Created in a new migration `src/server/db/migrations/0013_entity_history.sql`, mirrored as a Drizzle table in `src/server/db/schema.ts` (`entityHistory`).

Columns:
- `id` uuid PK default `gen_random_uuid()`
- `revision` bigint NOT NULL default `next_sync_revision()` (migration `0040`; originally `nextval('revisions_seq')`) — reuses the shared global sequence behind a transaction advisory fence so history is commit-ordered against other changes and paginates without late-commit gaps.
- `scope` text NOT NULL — `'character'` or `'campaign'` (the discriminator that keeps the two views separate).
- `entity_class` text NOT NULL — the existing `entityClass` enum from
  `src/shared/schemas/sync.ts`, including character children and campaign content
  such as `campaign_library_enchantment`.
- `entity_id` uuid NOT NULL.
- `op` text NOT NULL — `create` | `patch` | `delete` (matches `operationCommand`).
- `character_id` uuid NULL — set for `scope='character'` rows (the parent character), so per-character queries are a single indexed lookup. NULL for campaign scope.
- `campaign_id` uuid NULL — set when the change belongs to a campaign (the character's campaign, or the campaign itself / its children). Drives the campaign view and GM access scoping.
- `owner_user_id` uuid NOT NULL — denormalized character/campaign owner (same pattern as `entity_tombstones`), used for access scoping when `campaign_id` is null.
- `actor_user_id` uuid NULL — who made the change (from `app.actor_id`; null for system/migration writes).
- `batch_id` uuid NULL — correlation id grouping changes from one user gesture (from `app.batch_id`).
- `old_row` jsonb NULL — full pre-image (`OLD` on update/delete).
- `new_row` jsonb NULL — full post-image (`NEW` on insert/update).
- `created_at` timestamptz NOT NULL default `now()`.

Indexes:
- `(character_id, revision DESC)` — per-character history page query.
- `(campaign_id, scope, revision DESC)` — per-campaign view filtered to `scope='campaign'`, and GM "all characters in campaign" filtered to `scope='character'`.
- `(owner_user_id, revision DESC)` — fallback scoping for campaign-less characters.

We store full row images (not field-level diffs) because the one-line summary and the expanded detail are both **derived on demand** by a shared formatter; storing images keeps the trigger trivial and future-proof against schema changes.

---

## Capture: triggers + session-variable plumbing

### Migration `0013_entity_history.sql`
Modeled directly on `0003`/`0004`. Adds:

1. **`record_history()` generic trigger function** taking `TG_ARGV[0] = entity_class`, `TG_ARGV[1] = scope`. It:
   - Reads `actor := nullif(current_setting('app.actor_id', true), '')::uuid` and `batch := nullif(current_setting('app.batch_id', true), '')::uuid` (the `true` = "missing_ok" so it never errors when unset, e.g. during migrations/seed).
   - Resolves `owner_user_id`, `campaign_id`, `character_id` from `NEW`/`OLD`:
     - For `characters`: owner = `id`'s `owner_id`, campaign = `campaign_id`, character_id = `id`.
     - For character children (trait/skill/spell/inventory/combat): look up `owner_id`, `campaign_id` from `characters WHERE id = coalesce(NEW,OLD).character_id`; character_id = that `character_id`. (Combat is 1:1 keyed by `character_id`.)
     - For `campaigns`: owner = `owner_id`, campaign = `id`, character_id = NULL.
     - For campaign children (membership/library/adventure_log): resolve `owner_id`/`campaign_id` from the parent `campaigns` row via `OLD/NEW.campaign_id`; character_id = NULL.
   - Inserts one `entity_history` row with `op = lower(TG_OP)` mapped (`INSERT`→`create`, `UPDATE`→`patch`, `DELETE`→`delete`), `old_row = to_jsonb(OLD)`, `new_row = to_jsonb(NEW)`.
   - On the parent-lookup-returns-null case (parent already cascade-deleted), still insert with whatever is resolvable — mirrors the defensive handling in `record_character_child_tombstone()`.

2. **`AFTER INSERT OR UPDATE OR DELETE` triggers** named `record_history_trg` on every syncable table, each passing its `(entity_class, scope)` labels — the exact same 12-table list enumerated in `0002`/`0004`. Use three wrapper functions mirroring the tombstone trio: `record_character_history()` (the `characters` root), `record_character_child_history(entity_class)` (trait/skill/spell/inventory/combat — resolves owner/campaign from the parent `characters` row), and `record_campaign_history(entity_class)` (campaigns + children). **Use AFTER, not BEFORE** (unlike `bump_revision`) so the trigger sees the post-bump `NEW.revision`; the history row pulls its *own* separate `nextval('revisions_seq')` so one live update maps to exactly one distinctly-ordered history row.

### Setting `app.actor_id` / `app.batch_id` — MUST be transaction-local
**Critical constraint (verified against the code):** `getDb()` is a Drizzle instance over a shared `pg.Pool`, and the hot write path `patchEntity()` issues a **bare** `getDb().update(table)...` (syncDispatch.ts:719, 760) with *no surrounding transaction*. A bare statement borrows an arbitrary pooled connection for one statement. Therefore the GUC **must be set with `SET LOCAL` inside the same transaction as the write** — a non-`LOCAL` `SET`, or a `SET` run on a different pooled checkout, would either be invisible to the write or leak the actor id onto a pooled connection and mis-attribute the *next* request.

Add a helper `withAudit(actorId, batchId, fn)` in a new `src/server/db/auditContext.ts`:
```
db.transaction(async (tx) => {
  await tx.execute(sql`select set_config('app.actor_id', ${actorId}, true)`);   // true = LOCAL
  await tx.execute(sql`select set_config('app.batch_id', ${batchId ?? ''}, true)`);
  return fn(tx);
});
```
Wire it in at the write paths:
- **Sync path:** wrap the whole `dispatchOperationInner` body in `withAudit(ctx.userId, ctx.batchId)` and thread the resulting `tx` down — replace the bare `getDb()` writes in `patchEntity` and each `dispatch*` with the passed `tx`. The inventory create's existing nested `db.transaction` (syncDispatch.ts:464) collapses into this outer tx. Extend the dispatch context to `{ userId, batchId }`; `/sync/operations` (sync.ts) reads `op.batchId`. When an op has no `batchId`, default `app.batch_id` to the op's `clientOpId` so even singleton edits get a stable, non-null batch id.
- **Campaign REST path:** wrap each mutating handler's writes in `campaigns.ts`, `invitations.ts`, `campaignLibrary.ts`, `adventureLog.ts` in `withAudit(c.get('user').id, ...)`. (Prefer explicit per-handler wrapping over a global request-tx middleware — these handlers already issue multiple independent `getDb()` calls and a couple manage their own `db.transaction`, so a request-scoped tx retrofit is more invasive.) Authz *reads* (`loadCharacterOr403`, etc.) may stay on `getDb()`; only the **writes** must run on the audit `tx`.

Edge case: writes with no GUC set (DB seed, migrations, scripts) record `actor_user_id = NULL` — acceptable, attributable to "system".

### Batch grouping (foldable detail requirement)
A "batch" = the set of mutations from one user gesture (e.g. multi-select inventory move). Implement with a client-generated `batchId`:
- Add optional `batchId: uuid` to `operationEnvelope` in `src/shared/schemas/sync.ts` and to `OutboxEntry` in `src/client/db/dexie.ts`.
- `enqueueFieldPatch` / `enqueueCreate` / `enqueueDelete` in `src/client/sync/outbox.ts` accept an optional `batchId`; a new helper `runBatch(fn)` generates one id and tags every op enqueued within the callback. Wire the concrete multi-row gestures: the inventory bulk toolbar / drag-move in `sections/InventoryPanel.tsx`, and any bulk add-from-library flows that enqueue multiple creates. Single edits, including the Attributes panel's "Revert all temporary buffs" (`useTempEffects.ts`'s `clearAll()`, a single whole-array `enqueueFieldPatch` on `tempEffects`), omit `batchId` and render as standalone one-liners.
- The orchestrator already sends the full envelope; pass `batchId` through to the server, where `dispatchOperation` sets `app.batch_id`. History rows from one gesture therefore share a `batch_id` regardless of how the outbox coalesces/drains them.

Spell casting and maintenance generate one batch ID for the gesture and pass it
through both combat-pool deductions and every powerstone charge patch.

---

## Delivery: paginated REST read endpoints

Two new read routes (no client writes), using the same OpenAPI/zod pattern as existing routes and reusing access helpers from `src/server/auth/permissions.ts` and the scoping logic in `sync.ts` (`listAccessibleCampaignIds`, `decideCharacterAccess`).

- **`GET /api/v1/characters/:id/history`** (new handlers in `src/server/routes/characters.ts` or a new `history.ts` router): returns `entity_history` rows where `character_id = :id`, scope `character`, ordered `revision DESC`, with `?before=<revision>&limit=<n>` cursor pagination. Authz: `loadCharacterOr403` — owner OR campaign GM/member (respecting minimal-view; see Risks). The GM "view all characters in the campaign" requirement is satisfied because the campaign owner has `full` access to every member character (`decideCharacterAccess`), so the per-character endpoint works for them; the campaign History view (below) also offers a roll-up across all characters.
- **`GET /api/v1/campaigns/:id/history`**: returns rows where `campaign_id = :id` **AND `scope = 'campaign'`**, ordered `revision DESC`, paginated. Authz: `loadCampaignOr403` (member can read; only owner/manager-relevant rows as appropriate). The `scope='campaign'` filter is what **excludes character-level changes** from the campaign view, per requirement.
- **GM character roll-up (same endpoint family):** `GET /api/v1/campaigns/:id/history?scope=character` is available to campaign owners and managers, but each event must pass `decideCharacterAccess`. Managers with sharing and GM editing both disabled see only their own character events. Campaign owners retain full access; enabling sharing or GM editing grants managers the corresponding full access. The decision uses the event's recorded owner/campaign context, so deleted characters and departure mirrors with a null `character_id` remain gated. The GM dashboard polls this stream every five seconds and highlights newly observed rows for 30 seconds.

Response shape: array of `historyEventOut` (new zod schema in `src/shared/schemas/history.ts`): `{ id, revision, scope, entityClass, entityId, op, characterId, campaignId, actorUserId, actorDisplayName, batchId, batchSize, summary, createdAt }`. `batchSize` is the server-computed total number of rows sharing the `batchId` within the requested feed scope, including rows outside the current page. The server **computes `summary` server-side** with the shared formatter (below) and joins `users.displayName` for the actor, so the list payload is small and never ships raw private `old_row`/`new_row` jsonb by default. The full field-level `oldRow`/`newRow` is returned **only** when the client requests `?detail=1` (used when expanding a batch) and only after the same authz/redaction check — minimal-view characters get no detail.

Client data access via **TanStack Query** (consistent with campaigns/notifications HTTP reads), with `useInfiniteQuery` for "load older". Filtering & search run **locally** over the loaded pages (see UI).

Campaign-feed authorization runs in SQL before the page limit and applies to
`batchSize` as well: hidden summaries, snapshots and counts never leave the
server, and a long hidden prefix cannot truncate pagination. Private adventure
logs are visible only to their author; either private before/after snapshot
hides the event from other viewers, including a later publication update.

---

## Shared summary formatter (reused by both views)

New module `src/shared/history/summarize.ts` — pure functions, unit-testable, no DB/UI deps:
- `summarizeEvent(event): { line: string; icon?: string; detail: FieldChange[] }` — produces the one-line summary and the structured field-level diff for the expanded view by diffing `oldRow` vs `newRow` keyed on `entityClass` + `op`.
- Examples it must handle:
  - Attribute change: `"ST 10 → 12"`, `"IQ 12 → 13"`.
  - **Temporary effects** (`characters.temp_effects`, a JSONB list since migration 0017): `"Temporary effect added: Might (ST +2, HT +1)"`, `"Temporary effect removed: Might"`, `"Temporary effects cleared"`, `"Temporary adjustment: ST +2"` (the reserved `manual` sentinel entry the ✦ popovers write to). Pre-migration history rows still carry the old per-stat scalar columns (`tempSt`, `tempDx`, …) in their jsonb snapshot forever — `TEMP_ATTR_LABELS` keeps those readable as `"Temp DX +2"` / `"Temp DX boost cleared"`.
  - Skill/spell/trait: `"Added skill Broadsword (DX/A)"`, `"Removed spell Fireball"`, `"Acrobatics points 2 → 4"`. Character-owned trait mechanics summarize as `"Weapon Mastery: 2 custom effects saved"` rather than dumping JSON.
  - Inventory: `"Added Torch ×2"`, `"Moved Sword into Backpack"`, `"Removed Rations"`.
    Changes to the legacy `worn` location flag show `"Carrying <item>"` or
    `"Stashed <item>"`; equipment changes show `"Equipped <item>"` or
    `"Unequipped <item>"`.
  - Campaign: `"Point target 100 → 125"`, `"Disadvantage cap changed"`.
  - Membership: `"Promoted Alice to manager"`, `"Removed Bob from campaign"`.
  - Library: `"Added library item Fine Sword"`.
  - Adventure log: `"Posted session log: The Caves of Chaos"`.

- `groupIntoBatches(events): HistoryGroup[]` — folds consecutive events sharing a **real** (multi-member) `batchId` into one group with a synthesized header line (`"Moved 4 items into Backpack"` when uniform, else `"4 changes"`), exposing children for the expand panel. A batchId counts as "real" when it has more than one member either in the loaded events **or in the server-provided `batchSize`**; every sync-backed write gets a non-null `batchId` (`dispatchOperation` falls back to `op.clientOpId` when the client didn't set one), so a lone field patch's singleton batchId does not, by itself, make it a batch. `batchSize` preserves the identity of explicit batches when pagination splits their members. Separately, consecutive plain-`update` events on the **same entity** by the **same actor**, neither carrying a real batchId, that land within 60 seconds of each other also fold into one collapsed group (a burst of quick unbatched edits to one item) — its header is a generic `"N updates to this item"` rather than the uniform-batch wording. Standalone events become single-item groups (rendered without a fold arrow).

Diff helpers live alongside (`diffRows(old, new, ignoreKeys)` ignoring `revision`/`updatedAt`/`createdAt`).

---

## UI

### Character History tab
- `'History'` in `SHEET_TABS` renders `sections/HistoryPanel.tsx`, which contains
  two sub-tabs. **Change history is the default** and preserves the existing
  server-backed audit view. **Roll history** mounts `RollHistoryPanel` and reads
  only the selected character's browser-local roll log.
- The Change history view:
  - `useInfiniteQuery` → `GET /characters/:id/history`; runs `groupIntoBatches(summarizeEvent(...))`.
  - Renders a vertical list reusing the row styling from `sections/SkillsPanel.tsx` (grid rows, border-b). Each group is one summary row: timestamp (relative), summary, actor name. Summary text wraps long unspaced entity names within its column, so the full event remains readable at narrow widths. The timestamp carries a `title` tooltip with the full localized date/time down to the second (`HistoryGroupRow.tsx`'s `formatAbsolute`), for when the relative label ("3h ago") isn't precise enough.
  - **Foldable batches:** groups with >1 child render a disclosure arrow, reusing existing expand patterns already in this file — the `▸`/`▾` toggle in PointsPanel (CharacterSheetPage.tsx:1062) and the `<details>` pattern in WarningsPanel (~:1303); expanding fetches `?detail=1` for that `batchId` and shows each child's `old → new` per field.
  - **Local filter & search:** a search box and category chips (Attributes, Traits, Skills, Magic, Inventory and Combat), plus operation chips (Added, Changed and Removed), filter the already-loaded list **in memory** without a server round-trip. Search matches the summary. "Load older" requests the next page.
- `RollHistoryPanel` renders check and damage rolls newest first, including their
  local timestamps. `rollHistory.ts` persists them per character in `localStorage`
  and prunes the oldest entries whenever a new roll would exceed 250. It never
  uses TanStack Query, the outbox, a sync entity, an API route, or MCP. Logout
  clears every roll-history key to prevent cross-account leakage on a shared device.

### Campaign History view
- Add a `History` section/tab to `src/client/features/campaigns/CampaignDetailPage.tsx` rendering a new `CampaignHistoryPanel.tsx`.
- Same component shell as `HistoryPanel`, but hits `GET /campaigns/:id/history` (scope `campaign` only — **no character changes**). For the campaign **owner**, optionally include a sub-toggle "Character changes" that switches to `?scope=character` (the GM roll-up). Reuses the same `summarizeEvent`/`groupIntoBatches`/filter/search code.
- Campaign-library rows render as closed-by-default accordions. Opening a row
  lazily requests its authorized detail snapshot and shows field-level before/after changes; a nested
  **Raw** disclosure shows the complete old/new JSON snapshots for diagnosing
  complex mechanics, prerequisites, effects, and other structured definitions.

The server-backed Change history and Campaign panels are read-only and share a
`useHistoryQuery` hook plus `HistoryList`/`HistoryGroupRow` presentation in
`src/client/features/history/`; the local Roll history panel deliberately does not
use that data path. Campaign history offers Campaign, Members, Library and Group
gear categories; the Library category covers all campaign-library entity classes.
Switching between character and campaign scopes clears an incompatible category
while retaining the operation and search filters. Details remain on-demand and
subject to the existing authorization checks.

---

## Required-baseline enforcement

A trigger fires regardless, but it only records a useful actor/batch if the write path set the GUC. So enforcement needs **two** guards, not one — covering both "table has the trigger" and "write path sets the actor".

1. **Single source of truth list:** the `entityClass` enum in `src/shared/schemas/sync.ts` already enumerates every syncable entity. Add a small `SYNCABLE_TABLES` map (entityClass → physical table name + family `character`/`campaign`) in one shared module; a test asserts the map covers every enum member, so adding an enum value without a mapping fails.
2. **Guard 1 — trigger coverage** (`src/server/db/historyTriggers.test.ts`, Bun, real PG like `sync.test.ts`): query `pg_trigger`/`information_schema.triggers` and assert **every** `SYNCABLE_TABLES` table has a `record_history_trg`. A new table without the trigger fails CI.
3. **Guard 2 — write paths set the actor**: (a) a behavioral test runs a representative mutation through `dispatchOperation` and through each REST campaign handler, then asserts the resulting `entity_history` row has a **non-null `actor_user_id`** (and shared `batch_id` for a batch); a forgotten `withAudit` wrapper yields a null actor and fails. (b) a cheap source-guard test greps the mutating route files (`syncDispatch.ts`, `campaigns.ts`, `invitations.ts`, `campaignLibrary.ts`, `adventureLog.ts`) and fails if any `getDb().insert/update/delete` write occurs outside a `withAudit(` scope.
4. **Convention doc:** add a "History tracking is required for new entities" section to `AGENTS.md`/`README` pointing at this spec, the migration template, and the guards. New entity classes must: add to the enum + `SYNCABLE_TABLES`, add the three triggers in their migration, wrap writes in `withAudit`, and extend `summarizeEvent`.

---

## Files to create / modify (summary)

Create:
- `src/server/db/migrations/0013_entity_history.sql` — table, indexes, `record_history()` + family wrappers, triggers on all 12 syncable tables.
- `src/server/db/auditContext.ts` — `withAudit()` transaction-local GUC helper.
- `src/shared/schemas/history.ts` — `historyEventOut`, query params.
- `src/shared/history/summarize.ts` (+ `summarize.test.ts`) — summary/diff/batch-grouping.
- `src/server/routes/history.ts` (or extend `characters.ts`/`campaigns.ts`) — the two read endpoints (+ GM roll-up).
- `src/client/features/history/{useHistoryQuery.ts, HistoryList.tsx, HistoryGroupRow.tsx}` — shared UI.
- `src/client/features/characters/sections/HistoryPanel.tsx`.
- `src/client/features/campaigns/CampaignHistoryPanel.tsx`.
- `src/server/db/historyTriggers.test.ts` (Guard 1, trigger coverage) + `src/server/db/auditContext.test.ts` (Guard 2, actor-non-null + source guard).

Modify:
- `src/server/db/schema.ts` — add `entityHistory` Drizzle table.
- `src/shared/schemas/sync.ts` — add `batchId` to `operationEnvelope`; add `SYNCABLE_TABLES`.
- `src/client/db/dexie.ts` — add `batchId` to `OutboxEntry`.
- `src/client/sync/outbox.ts` — thread `batchId`; add `runBatch()`.
- `src/server/services/syncDispatch.ts` — wrap dispatchers in `withAudit` and thread the `tx` into `patchEntity`/each `dispatch*` (replacing bare `getDb()` writes); carry `batchId` in the dispatch context. `src/server/routes/sync.ts` — read `op.batchId` into the context.
- `src/server/routes/{campaigns,invitations,campaignLibrary,adventureLog}.ts` — set `app.actor_id` on mutating handlers.
- `src/client/features/characters/CharacterSheetPage.tsx` — add `History` tab.
- `src/client/features/characters/sections/HistoryPanel.tsx` — host the default
  Change history and device-only Roll history sub-tabs.
- `src/client/features/characters/sections/RollHistoryPanel.tsx` and
  `rollHistory.ts` — browse and retain at most 250 per-character local rolls.
- `src/client/features/characters/sections/InventoryPanel.tsx` — wrap bulk moves in `runBatch`.
- `src/client/features/campaigns/CampaignDetailPage.tsx` — add History view.
- `AGENTS.md` / `README` — baseline convention.

---

## Risks & edge cases
- **Minimal-view leakage:** a non-GM member of a `shareCharacterSheets=false` campaign must NOT read another player's character history. The character endpoint applies the same `decideCharacterAccess` gate the sync cursor uses (export/share it from `sync.ts`); **deny history entirely (403/empty) for `minimal` access** — a member who can't see the sheet shouldn't see its change log. Owner + GM are always `full`.
- **`old_row`/`new_row` may contain private columns.** Never ship them by default — the list returns only the server-computed `summary`. Detail (`?detail=1`) is gated to `full` viewers and redacts the same private fields blanked by `projectCharacterRow` in `sync.ts`. Redact at read time, not at write time, so the rule can evolve without a backfill.
- **Combat `entity_id` caveat:** sync emits combat keyed by `characterId`, but the history trigger records `entity_id = combat_states.id`. Harmless — history is keyed/filtered by `character_id`, never by combat's own id. Don't try to correlate history `entity_id` with the sync `entityId` for combat. Combat upserts (`onConflictDoUpdate`) fire as INSERT or UPDATE; the `AFTER INSERT OR UPDATE` trigger captures both with no special handling.
- **Create-then-delete in one batch:** both rows recorded; grouping shows them folded. Summarizer should net them sensibly (or just list both) — keep it honest rather than clever.
- **Cascade deletes** (delete character → children): each child fires its own history row with parent lookup possibly null; resolve owner/campaign from `OLD` where possible, mirror tombstone defensive path. The parent-character delete row carries the campaign id for the campaign GM roll-up.
- **Write volume:** every write now also inserts a history row (one extra insert per mutation). Acceptable given current scale; the shared sequence + indexes keep reads cheap. Retention is indefinite per decision; revisit pruning if `entity_history` grows large. High-frequency combat tweaks (HP/FP/posture) could be noisy — consider (future) a per-entity-class "include in history" flag; out of scope now.
- **Migration ordering:** `0013` depends on `revisions_seq` (from `0004`) and the existing syncable tables — fine, it's the latest migration. Hand-write the trigger SQL like prior trigger migrations (they are not auto-generated by `drizzle-kit`).

---

## Verification
1. **Migration:** `npm run db:migrate` on a fresh DB; confirm `entity_history` + triggers exist (`\d entity_history`, `pg_trigger`).
2. **Unit:** `bun test src/shared/history` (summarizer over crafted old/new rows incl. temp-boost, add/remove/move, campaign settings, membership). `bun test src/server` for endpoint authz (extend `sync.test.ts` style) and the enforcement guards.
3. **Server integration:** with `app.actor_id` set, run a character field patch + a 3-item inventory batch through `dispatchOperation`; assert 1 + 3 `entity_history` rows, correct `actor_user_id`, shared `batch_id` for the three, correct `scope`/`character_id`/`campaign_id`. Run a campaign settings PATCH → one `scope='campaign'` row.
4. **Client:** Vitest for `HistoryPanel` (mock the query): Change history is the
   default, the Roll history sub-tab browses device-only entries, one-liners and
   batches still render, and local search/filter narrows the audit list without
   refetch. `rollHistory` drops the oldest entry on writes beyond 250; `runBatch`
   tags sync ops with one id.
5. **Access:** assert `GET /characters/:id/history` 403s for a minimal-view member and 200s for owner + GM; `GET /campaigns/:id/history` returns only `scope='campaign'` rows.
6. **E2E (Playwright):** GM opens campaign → History shows campaign changes but no character edits; GM opens a member character → History tab shows that character's edits; a multi-item inventory move appears as one foldable entry.
7. **Lint/types:** `npm run lint && npm run typecheck`.

## Active effects and procedures

The `campaign_library_active_effects` table has the campaign-family audit trigger
and `SYNCABLE_TABLES` registration. Applying, changing state, removing, or updating
character effects uses the existing character trigger with readable array-change
summaries. One array gesture is one outbox patch/history event; definition refresh
and detachment remain inside the library writer's audit transaction. Skill
procedure changes travel with the existing library and owned-mechanics audit rows.


## Source editions and pricing

Sources and modifiers are campaign-family audited classes with revision and
tombstone triggers (migration 0054), SYNCABLE_TABLES registration and dedicated
human-readable summaries. CRUD, sync and imports share withAudit transactions.
Pricing snapshots on character traits/inventory change only with a purchase or
explicit re-resolution; its values and snapshot form one row update/history
event. Library price edits never generate automatic character price updates.

## Adventure-log point awards

Adventure-log point awards share one server-generated audit batch across the entry
and recipient character updates. Character history labels `earned_points` as Earned
points; log entries retain concrete recipient snapshots. Editing or deleting an award
records the corresponding point credit adjustment through the existing triggers.

## Image references

Portrait/cover replacement and removal update parent UUID fields through
`withAudit`, so existing character/campaign history and revision triggers record
the action. Summaries name the portrait or cover; bytes, source names and public
URL tokens are not stored in parent history. Media asset/counter rows are internal
upload infrastructure rather than new syncable entity classes. Detached images
have bounded retention, so old history references are not a permanent photo
archive. See [media-uploads.md](media-uploads.md).

## Racial templates

`campaign_library_race` has revision, history and tombstone triggers; definition writes use existing audited library handlers. Character `race` changes use the existing root history trigger and summaries identify the before/after public race name. Restricted race definitions follow the library history visibility guard. See [races.md](races.md).

## Recycle bin

Moving a character or campaign to the recycle bin, and restoring it, are `update`
events that set or clear `deleted_at`; `summarizeEvent` reports them as "Moved … to
the recycle bin" and "Restored … from the recycle bin". Only the final purge is a
`delete` event. Notification fan-out treats a `deleted_at` transition as a deletion
or restoration. See [recycle-bin.md](recycle-bin.md).

## Equipment loadouts

`character_loadouts` has revision, tombstone, history and preview-guard
triggers (migration 0073); summaries read "Created loadout Melee", "Renamed
loadout Melee to Duel", "Changed items in Melee", "Changed loadout Melee to partial", "Reordered loadout Melee" and
"Deleted loadout Melee". A switch is one audit batch: the character's
`last_equipment_switch` update ("Equipped loadout Melee" / "Restored Last
Equipped") and every item row it changed share the sync op's batch id (REST
equip/restore pass a fresh batch id), and `groupIntoBatches` titles the fold with
the switch summary. The character History filter lists loadouts under Inventory.
See [equipment-loadouts.md](equipment-loadouts.md).

## Group gear

`campaign_shared_items` (sync class `campaign_shared_item`) is a campaign-family
table with revision, tombstone, history and preview-guard triggers (migration
0078). Its events are campaign scope; summaries read "Added 4 × Healing potion to
group gear", "Added Travel chest and 6 contained items to group gear", "Removed
Silver goblet from group gear", "Rope quantity 8 → 5", "Renamed Rope to Silk rope
in group gear", "Rope unit weight 0.5 → 1.5 lb" and "Rope unit cost $100 → $120".
A give or take is one audit batch: the shared row's insert, quantity change or
delete and every inventory row it removed, changed or created share the sync op's
batch id (REST give/take pass a fresh batch id). Campaign History matches the
opposite inventory movement for the same item and quantity in that actor's
transaction, campaign and batch. It shows one attributed event per gesture,
such as "Gave 4 × Healing potion from Elara to group gear" or "Took Travel chest
and 6 contained items from group gear for Rowan". A partial take reports the
amount moved, not the remaining stock. Rapid group gear updates stay separate
so a take is not hidden in a burst of edits.

Only the character's current public roster name is used. If the character has
left the campaign or been deleted, the transfer still appears without a name.
Inventory events, snapshots and character IDs stay out of the campaign feed,
including its details and batch counts.
