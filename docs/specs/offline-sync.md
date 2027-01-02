# Design Spec: Offline Sync

The offline-sync system is load-bearing for the entire UX promise: **edits
never disappear, the status indicator is honest, and rollbacks are visible.**
This document describes how it works today. The **extension rules** (what you
must keep true when touching it) are `AGENTS.md` S0–S11 and the tenets in the
README — this spec is the descriptive companion; read both.

## Service-worker boundary

The service worker owns the app-shell precache, navigation fallback and bounded
CacheFirst caches for public immutable image variants (see [media-uploads.md](media-uploads.md)); it
does not cache authenticated API data or replay the outbox. Its navigation
fallback excludes `/api/*`, `/admin/*` and `/admin.html`, `/media/*`, static
asset/screenshot/package URLs, `/mcp`, `/.well-known/*`, and OAuth paths other
than `/oauth/consent` so those requests always reach the Bun server (or the
normal static precache where applicable). Root and query-string variants retain
the same boundaries. Missing package assets return uncached 404s, not HTML. The mutable
`sw.js`, registration bootstrap, manifest, HTML shells, and unversioned app-icon
files are served with browser/CDN `no-store` headers, while content-hashed assets
remain cacheable.
Generated installation icons use content-hashed URLs, are included in the shell
precache, and change URL when their artwork changes; the manifest itself remains
uncached. See [architecture.md](architecture.md#pwa-installation-package).
This prevents a deployed but edge-cached old worker from serving the player SPA
for a newly introduced server route.

## Scope — what is actually sync-backed

The outbox + cursor system covers the **character family**, **group gear** and
the **campaign library**:

```
character  character_trait  character_skill  character_spell
character_language  character_technique  character_inventory
character_combat  character_loadout
campaign_shared_item

campaign_library_trait  campaign_library_skill  campaign_library_spell
campaign_library_item  campaign_library_language  campaign_library_technique
campaign_library_style  campaign_library_enchantment
campaign_library_active_effect  campaign_library_source  campaign_library_modifier
campaign_library_race  campaign_library_maneuver  campaign_library_build_template

character_build_application (create only; see Build template applications)
```

A maneuver declaration and its display label are one combat-field change. The
local mirror resolves an authorized cached definition and protects the pair
until its ordered outbox intent settles. The server verifies the observed
definition revision, character campaign assignment, selected policy source,
and prior declaration before deriving its own snapshot. An edit or deletion
does not rewrite an accepted maneuver. A transfer or known loss of access
invalidates old campaign choices; they are not retried as Custom text or a
Standard option. A refusal of a particular definition removes that guide and
its queued repeats but keeps independent later choices. Loss of character
write access withdraws the character’s pending declarations.

Everything else is either read-only in the local store or fully online:

- **Campaigns** are pulled through `/sync/cursor` (rows land in
  Dexie so the minimal-view sweep can evaluate `shareCharacterSheets` and
  character inputs can resolve campaign names and the default-on
  `enforceAttributeCaps` rule offline). Only `coverAssetId` mutations go through
  the outbox; other campaign settings and membership writes still use REST.
- **Recycle bin**: deleting a character goes through the outbox like any delete,
  but the server moves it to the recycle bin instead of removing it. A bin is an
  access contraction (the row leaves `accessible` and is pruned locally, with no
  tombstone) and a restore an access expansion (cursors reset, full backfill).
  Restore and Delete now are online-only REST calls followed by a pull. See
  [recycle-bin.md](recycle-bin.md).
- **Online-only** (HTTP + React Query, no offline support): adventure log,
  invitations, notifications, settings, admin, and the library **YAML
  import** (see [Campaign library](#campaign-library)).
- **Theme palette preferences** are outside the outbox but local-first: the
  choice applies and persists in `localStorage` (`gpc.themePreferences.v2`, with a
  `pending` flag) immediately. The solar-glass cutover discards earlier palette and device-mode settings, including pending palette writes, without touching the character outbox. `src/client/lib/theme.ts` pushes new preferences to
  `PATCH /auth/preferences` one request at a time (latest wins). Network
  failures stay pending and retry on `online` or the next server read; a
  server read never overwrites a pending choice; an explicit rejection rolls
  back with a toast and flash. Logout drops unsent choices.

Delegated MCP calls are online server operations. They never fabricate Dexie
rows or enter a browser outbox, and they cannot see unsynced browser edits.
They use the same handlers, revisions, tombstones, history, and post-commit
invalidations as REST. Browsers converge through the ordinary cursor pull;
pending local fields remain protected and replay or conflict normally even
when a WebSocket nudge is missed.

Character calculation never depends on live library rows. Trait/skill rows persist `libraryMechanics` in Postgres and
Dexie: source ID, source campaign, source revision, raw effect declarations, and
an optional `detached` flag. Effect declarations include deterministic weapon
selectors and are resolved against the same mirrored inventory rows in local and
server builds; unequipped rows do not match. `effects: []` is known empty; `effects: null` is
unresolved. Server and client derive from the same owned copy; the cursor reads
it after the character share gate without fetching live source data. The field
is read-only and never accepted as an outbox patch or caller-supplied snapshot.

Character traits carry a writable `disadvantageLimitExempt` flag (campaign-required
disadvantages that don't count toward the limit).
Character traits additionally carry writable `customEffects`. The trait editor
commits the validated whole array as a normal coalesced `character_trait` field
patch, so exact inventory-item bindings work offline and receive the standard
rejection toast and rollback flash. The shared detail builder merges these after
the read-only library declarations on both server and client.

Inventory rows keep mechanical enchantments inside the existing sync-backed
`enchantments` field. A linked instance carries a campaign definition UUID plus
the authoritative source revision/name/source and complete typed mechanics;
character-local instances omit the UUID. The pure shared item resolver consumes
only this owned snapshot, so DR, DB, attack/damage/Accuracy, Parry/Block, armor
divisor, weight reduction, and skill effects remain identical offline. The item
field still uses the normal coalesced outbox patch, pending-field protection,
rejection toast, and row flash. Campaign enchantment definitions themselves sync
like every other library entry. Library edits refresh linked inventory
snapshots and their revisions in the same audited transaction; delete/transfer
clears live IDs without deleting the snapshot. An optimistic offline campaign
transfer performs the same nested-ID detachment in its character/outbox
transaction and restores it on rollback only when no later item edit superseded
that field. Editors and delete rollback snapshots always use the raw Dexie base
row, never the derived base-plus-enchantment detail value.

Selecting an already loaded definition also seeds validated local-only declarations
into the speculative create row, in the same Dexie transaction as its outbox entry.
They survive offline reloads and are excluded from the operation envelope; the server
captures its own authoritative source version. A rejected create removes that copy,
persists the rejection notice, and flashes the corresponding add form. Invalid local
metadata aborts the transaction without leaving a row or queued operation.

Explicit-save form drafts (`workingDrafts`, Dexie v19; see
[interaction-design.md](interaction-design.md#working-drafts-for-explicit-save-forms))
are a separate device-local store: never in the outbox, the sync envelope, history
or the server. They are in `ALL_STORE_NAMES`, so logout purges them, and the
unsynced-changes guard counts them as unsaved work. The cursor `accessible` sweep
(`sweepDraftAccess`, run beside the library prune) **deletes** drafts for
campaigns, characters or library entries the account can no longer read and records
the lost scopes in `syncMeta` (`drafts:revokedScopes`, cleared by the purge), so a
still-open editor cannot write a draft back. Regaining access does not restore a
deleted draft. Local creations the server cannot list yet (revision < 0) are kept.
A downgrade to minimal view also removes that character’s drafts. Losing a
campaign revokes its entire scope; a restricted or deleted library entry is
revoked individually. Draft cleanup runs in the same transaction as the prune
or cursor page, so a failed cleanup retries with that pull. Stale sessions
cannot overwrite or clear newer drafts. `settleOpenDrafts` flushes open editors
before sign-out checks.

All six source reference types are authorized through the same transactional
resolver for REST and sync creates and patches (including whole-body patches).
Missing, foreign, wrong-kind or no-longer-authorized definitions are rejected;
create rollbacks flash the actual trait/skill/spell/language/technique/inventory
add form as well as persisting the toast. Member removal retains detached copies.

The declarations live in existing character stores, so normal logout/account
switch purge and minimal-view cleanup remove them with their owning rows. Cursor
application validates them transactionally while preserving pending local fields;
readers also verify the source ID/campaign against current local intent. Dexie v9
clears only trait/skill cursors once so existing installations backfill on their
next online pull. Until then unresolved linked calculations show an unavailable
state. A failed pull retains the last valid declarations. Library definitions use
a live-link policy: `services/ownedLibraryMechanics.ts` validates and updates owned
declarations in the audited library writer's transaction, scoped to characters in
that source campaign. This also advances child revisions and records actual old/new
mechanics in history. CRUD and YAML merge/replace share the same helper. Migration
0036 replaces 0035's revision-only triggers and backfills owned copies while sources
still exist; already dangling/foreign references stay visibly unresolved.
Normal incremental HTTP pulls therefore detect definition changes without WS,
including when a client reconnects after multiple edits. Source revisions travel
with declarations; array length is never used as a freshness signal.

After commit, `services/libraryInvalidation.ts` sends a row-free `sync_invalidate`
nudge to the campaign owner and members. `wsSubscriber.ts` only triggers the ordinary
sync cycle. All library CRUD/import transactions also advance the campaign revision.
Library rows themselves arrive through their own cursor classes, and every reader
(the library page, character-sheet autocompletes, the skill-reference combobox) uses
Dexie live queries, so each tab updates as soon as any tab commits a pull, with or
without WS. Migration 0035 indexes
library references and advances existing linked children to repair pre-fan-out cursors.
A durable function-comment marker makes this repair idempotent on SQL replay; an
advisory transaction lock serializes concurrent repair attempts. Cursor-only campaign
audit rows remain stored but are filtered out of the user-facing history feed.
Failed nudges do not fail committed
writes. The cursor retains its existing membership/share gates. Existing history
triggers record affected child refreshes under the library writer's audit context;
the campaign library event records the definition edit too. Before a definition is
deleted, owned copies retain its last validated declarations/version and detach the
live ID. Campaign deletion also detaches surviving characters before source rows
cascade away. A renamed replacement or recreation gets a new ID and never rewrites those
copies. Campaign transfers through REST or sync detach all six library reference
types; traits/skills retain their authorized saved declarations and provenance.
Missing snapshots remain explicitly unresolved after transfer. Variant, modifier,
level, skill specialty, and paid-point selections are unchanged. Sheet rows label
live versus retained rules and their version; history names updates and detachment.

`ALL_ENTITY_CLASSES` in `src/client/sync/orchestrator.ts` uses
`SYNCED_ENTITY_CLASSES` from `src/client/db/dexie.ts`: the classes with a
local store. Separately, `FIELD_PATCH_CLASSES` in `src/shared/schemas/sync.ts`
defines which classes can accept individual field edits. Both the outbox and
the server validator map use this set. The `entityClass` enum in
`src/shared/schemas/sync.ts` intentionally lists **more** classes than the
orchestrator pulls — that is migration headroom, not a claim of coverage
(`AGENTS.md` S0). **Always confirm a surface is sync-backed before assuming it
works offline.**

## Components

| Piece | File | Role |
|---|---|---|
| Local DB | `src/client/db/dexie.ts` | IndexedDB stores + the `outbox`, `syncCursors`, `syncMeta`, `tombstones`, `rejectionToasts`, bounded `syncLog`, and separately loaded gzip `syncLogBodies`. The UI's source of truth. |
| Outbox helpers | `src/client/sync/outbox.ts` | `enqueueFieldPatch` / `enqueueCreate` / `enqueueDelete` — write the local row and the queued op in **one Dexie transaction**. Coalescing lives here. |
| Orchestrator | `src/client/sync/orchestrator.ts` | Long-lived singleton: drains the outbox, pulls the cursor, applies outcomes, bootstraps, emits sync state, handles online/offline + backoff + multi-tab locks. The only module that talks to `/sync/*`. |
| Sync state | `src/client/sync/state.ts` | `SyncStateStore` the indicator subscribes to. |
| Flash bus | `src/client/sync/flashBus.ts` | Rollback pulse events keyed `entityClass:entityId:fieldPath`. |
| WS subscriber | `src/client/sync/wsSubscriber.ts` | Consumes `sync_invalidate` nudges → triggers a pull. |
| Minimal-view sweep | `src/client/sync/minimalViewSweep.ts` | Purges private rows from Dexie when share access downgrades (see campaign-content-sharing.md). |
| Draft hook | `src/client/hooks/useDraftField.ts` | Canonical draft-on-blur input; queues same-field edits, syncs per-field when clean, fires toast+flash on rollback. |
| Sync log UI | `src/client/components/SyncStatusIndicator.tsx`, `SyncLogView.tsx` | Clicking the toolbar status opens pending changes and the latest 1,000 push/pull events, grouping each successful push with its matching revision-only cursor response. Items expand (collapsed by default) to focused before/after values, metadata, and adjacent folded Request/Response payloads. Subject names link to existing local entities using supported sheet anchors or library section/open routes. The dialog shows independent WebSocket status, relative last-connected time when disconnected, and separate Last sync/Last changes times. **Sync now** explicitly runs the HTTP outbox drain and cursor pull; every completed successful check, including empty automatic polls, updates Last sync, while only applied uploads or downloaded data changes update Last changes. A red badge shows its reason in a banner here. Operations failing at least four consecutive attempts are promoted in red with folded raw diagnostics and an explicit local revert action. In short viewports the dialog uses more of the available height and compacts its footer actions to preserve reading space for the scrollable log. A "Download sync debug log" button (`src/client/sync/debugDump.ts`) exports the outbox, rejection records, sync-log journal, and cursors as a JSON file for bug reports. |
| Server dispatch | `src/server/services/syncDispatch.ts` | `dispatchOperation()` — the single server write chokepoint for character ops. |
| Sync routes | `src/server/routes/sync.ts` | `POST /sync/operations` (drain) and `POST /sync/cursor` (pull). |
| WS route | `src/server/routes/syncWs.ts` + `services/wsBus.ts` | Invalidation push channel. |

## Data flow

```
  ┌──────────┐   write     ┌────────────┐   drain    ┌──────────────┐
  │  React   │────────────▶│   Dexie    │──────────▶│ /sync/       │
  │  + Zod   │   (1 txn:   │  (stores + │           │  operations  │
  │          │   row + op) │   outbox)  │◀──────────│              │
  └──────────┘             └────────────┘   pull    └──────┬───────┘
       ▲                          ▲     /sync/cursor       │
       │ useLiveQuery             │                        │
       │                          └────────────────────────┘
       │                            WS sync_invalidate
       │                                     │
       └─────────────────────── flashBus ◀───┘
                  (rollback toast + flash)
```

1. **Write.** A mutation handler for a sync-backed class calls an `enqueue*`
   helper. Handlers **never** `fetch` directly (`AGENTS.md` S1). The enqueue
   writes the local row and the outbox entry in a single Dexie transaction —
   the edit is either fully applied locally *and* queued, or neither. The UI,
   reading via `useLiveQuery`, re-renders immediately.
   `enqueueFieldPatches` queues a gesture's related field edits in a single
   transaction across their stores and the outbox. HP/FP fatigue updates use
   this path and share a history `batchId`; each op still carries its bare field
   value and settles independently under the existing server protocol.
   Absolute combat draft saves and relative HP/FP bumper gestures also read
   and write through this transaction scope. HP/FP draft inputs opt into
   commit-time local enqueue in `useDraftField`: storage serializes their
   writes immediately, while the hook processes every result in order so a
   successful intermediate value remains the rollback baseline. On failure,
   the input reads its durable value to include successful edits from other controls.
   Shared character/owned-row draft savers check unchanged values within the
   same transaction as enqueueing, against the local row's current intent.
   A stale displayed value cannot suppress a deliberate return to an older
   value, including when a different value is already queued. Reads that fail
   leave the text retryable rather than proving a no-op. This includes
   same-field edits committed while an earlier save is still pending.
   Bespoke trait/skill/spell fields use the shared scoped row saver too.
   Active-effect note edits address one effect by identity, then read/modify/write
   the current whole array within the existing transaction. Draft scope keys
   distinguish nested item paths and effect entries even when rollback events
   use one top-level field key. Readers never substitute render-time item or
   loadout values when the corresponding stored row has disappeared.
   Bumpers use the latest local values, including another input’s edit before React
   renders it. Every floating HP/FP popover gesture writes the combat row and
   outbox immediately in that transaction; the panel renders only the resulting
   Dexie value and never maintains a second speculative counter. Range changes
   pass an absolute target that is converted to a delta inside the transaction, so
   consecutive slider events cannot calculate from a stale render. Each gesture
   refreshes a 200 ms outbox drain deadline. Same-field coalescing therefore sends
   one quiet-period result without delaying local durability, and interaction
   timestamps still preserve the two-press soft-cap override. A local
   gesture failure emits a visual-only flash plus a field-specific toast
   without reverting another input’s newer unsaved draft.
   Inventory multi-select equip/wear/move actions and bulk deletes use the same
   all-or-nothing helpers with one history `batchId`. Moves (bulk menu, drag and
   drop, and the item editor's Location select) share `inventoryMoves.ts`, which
   reads the stored tree, applies the server's self/container/cycle checks and
   enqueues the unequips before the location fields in one transaction.
   Moving from a carried container to the player sets the root's carried
   location before detaching so replay never briefly stashes and unequips it. The
   Location select is a `useDraftField` keyed on `worn` that also flashes on
   `parentId`/`externalLocation` rollbacks. An enchantment's effects form and
   **Make independent**/**Update** actions replace one entry of the `enchantments`
   field through the same transactional helper, after validating the whole
   effects draft with `enchantmentMechanics`; the update preview reads linked
   definitions from the local library store. **Unlink** enqueues `libraryItemId`
   before `pricingResolution` so the server never checks pricing against a link
   being removed. A storage failure rolls
   back every local row and queued op; the panel reports the error and retains
   its selection so the gesture can be retried. Inventory inline inputs use
   `useDraftField` with commit-time enqueueing. Their JSON property updates
   read the current item, merge the edited property, validate, and enqueue the
   whole top-level field inside one Dexie transaction (`itemMutations.ts`).
   Different properties therefore compose even before React refreshes. Fields
   subscribe to the top-level field's rollback key; collapsed rows also flash.
   Category additions/removals use the existing multi-field helper and shared
   history batch, retaining unrelated categories and carrying state.
2. **Drain.** The orchestrator selects and marks pending outbox ops `in_flight`
   in one short Dexie transaction (`claimDrainableOps`), then sends only those
   claimed rows (up to `DRAIN_BATCH_SIZE`) to `POST /sync/operations`. A
   client operation and history batch id is always an RFC 4122 UUID, including
   in browsers that expose `crypto.getRandomValues` but not `randomUUID`, and
   in older environments without Web Crypto. Before claiming, the client
   recognizes malformed operation/batch ids produced by the former short
   `Math.random` fallback, re-keys them transactionally, clears their validation
   retry backoff, and sends them without requiring another player edit. A
   `navigator.locks` lease serializes the normal drain across tabs (lock order
   is always DRAIN → CURSOR); the atomic claim is the storage-level guard that
   prevents duplicate sends even when a lock is unavailable or two callers
   race. Outbox wake signals are latched while a drain request is in flight, so
   follow-up edits queued during that request start the next drain immediately;
   they cannot lose the signal and wait for the five-second safety poll. A future
   local debounce deadline schedules the next wake precisely and suppresses an
   otherwise pointless cursor pull while the gesture is still coalescing.
3. **Dispatch.** The server processes each op **independently** — one bad op
   never poisons the batch. HTTP status is always 200; per-op outcomes live in
   `outcomes[].status`. Optimistic concurrency uses `baseRevision`; a mismatch
   returns `stale_base` plus the latest entity. Retrying a field patch preserves
   an explicit `null` previous value as the server-confirmed empty field; it must
   not fall back to the optimistic local value. This allows repeated revision
   retries when adding armor or another previously empty optional field, while
   still rejecting a conflicting change to that field from another writer.

   Rapid same-entity edits (e.g. add an item, then mark it as a weapon, then
   tweak its stats) get enqueued client-side with the **same** `baseRevision`,
   since nothing has been acked yet to advance it. Applying such a burst
   straight through would stale-base every op after the first, one per drain
   round trip. `createBatchRevisionChains()` in `src/server/routes/sync.ts`
   fixes this with a **batch-local revision fast-forward**: it tracks, per
   `${entityClass}|${entityId}`, the `(firstBase, latest)` range produced by
   `patch` ops already applied earlier in the *same request*, and rewrites a
   later op's `baseRevision` to `latest` when its original base falls in
   `[firstBase, latest)`. Those intermediate revisions were produced by this
   same client's own prior op in the burst — not a conflict — because
   per-field coalescing (S3) guarantees no two ops in one burst patch the same
   field, so array order is exactly this client's intended order. `create`
   outcomes never seed or extend a chain (a *replayed* create can return a
   revision that already embeds a foreign write, which would be unsafe to
   fast-forward past); `character_combat` has no `baseRevision` check at all
   (unconditional upsert), so the fast-forward is inert for it. A foreign
   write landing mid-batch still pushes the DB revision above the chain's
   `latest`, so the rewritten base is still stale and `stale_base` fires
   normally — the client's `stale_base` self-heal (below) remains the
   fallback for that case and for bursts spanning more than one 50-op batch.

   One request also shares a `DispatchBatch` (`createDispatchBatch()` in
   `src/server/services/syncDispatch.ts`) across its ops. Child-class ops reuse
   the parent character's access decision instead of reloading it per op; a
   failed lookup is not cached, and every `character`-class op clears the
   cache because ownership, campaign assignment or attributes may change.
   Applied ops record their invalidations, and after the loop
   `publishBatchInvalidations` resolves recipients once per affected character
   and campaign and sends each recipient one merged `sync_invalidate`.

   Database revisions are also commit-safe across requests. Migration `0040`
   routes every sync-visible INSERT default, UPDATE trigger, DELETE tombstone,
   and history revision through `next_sync_revision()`. Its transaction-scoped
   advisory fence is acquired before sequence allocation, so a cursor can never
   observe revision N+1, persist that high-water mark, and miss an older
   transaction that commits revision N afterward. Child stale-base checks read
   and lock the target row on the same transaction as the update; two requests
   presenting one base revision therefore produce one apply and one stale result.
4. **Apply outcome.** The orchestrator stamps the new revision on `applied`,
   reverts + toasts + flashes on rejection, and adopts `latestEntity` on
   conflict/stale (then flashes).
   A rejected field patch cannot overwrite a newer queued edit. Reconciliation
   preserves that edit, repairs its rollback anchor to the last confirmed value,
   and keeps other pending fields when adopting a returned server row. The
   earlier failure still produces its persistent toast and flash; the local
   journal records an unchanged value when the newer intent is preserved.
5. **Pull.** `POST /sync/cursor` returns rows + tombstones since each class's
   cursor position, plus the authoritative `accessible` id sets. The server
   batches tombstones in one query across the requested cursors, capped per
   cursor and scoped to the viewer as owner or through a currently accessible
   campaign. Upserts and tombstones share a database snapshot and merge in
   revision order before the per-class page limit is applied. Multi-class pulls
   with campaign or full character access can read upserts on up to four pooled
   connections using the same PostgreSQL snapshot when the rest of the pool is
   idle. Concurrent traffic uses serial reads. Pages are assembled in request order.
   The orchestrator
   merges rows into Dexie, where it **never overwrites a field with a
   pending/in-flight outbox op** and **never writes a row while
   a pending/in-flight/transient-retry whole-entity delete for that same class
   and id is queued** (`applyServerRow`, `AGENTS.md` S4). This prevents a
   bootstrap/from-zero cursor pull from resurrecting a row the user deleted
   locally before the server acknowledges or rejects that delete. The explicit
   conflict/reconciliation path may bypass this protection when it must adopt
   the server's authoritative row. Incoming rows and tombstones older than the
   local row/tombstone revision are ignored, and acknowledgement revision stamps
   are monotonic. This prevents a cursor request that began before an upload from
   briefly restoring its captured pre-upload value after that upload settles.
   Periodic
   pull runs every `PERIODIC_PULL_MS` (30s); WS nudges pull sooner. The drain
   loop's own five-second safety wake pulls only when no pull has completed in
   the last `IDLE_LOOP_PULL_MIN_INTERVAL_MS` (15s), so an idle tab pulls about
   every 15s rather than every 5s. A reconnect or WS nudge keeps the five-second
   loop pulls going for the next 15s (the first pull after reconnecting can
   precede the data). The pull after each drain, "Sync now" and bootstrap are
   unchanged. Because WS is
   acceleration only (S8), a tab whose socket is down converges within the
   interval bound.

## The protocol

Defined in `src/shared/schemas/sync.ts`, validated identically on both sides.

- **Entity classes** — the closed enum above.
- **Operation commands** — `create` | `patch` | `delete`.
- **Envelope** (`operationEnvelope`): `clientOpId`, `entityClass`, `entityId`,
  `command`, `fieldPath?`, `attemptedValue`, `prevValue?`, `baseRevision?`,
  `parentId?` (parent character id for child classes, owning campaign id for
  `campaign_library_*` classes — kept top-level so
  `attemptedValue`/`prevValue` stay **raw field values**, `AGENTS.md` S2),
  `validationVersion`, and optional `batchId` (groups one user gesture for the
  history fold).
- **Outcome statuses** — `applied` | `rejected` | `conflict` | `unauthorized` |
  `suspended` | `stale_base` | `transient`.

Whole-body patches validate every supplied field through the same per-field
authorization and cross-entity checks as `fieldPath` patches. Inventory parent
changes additionally share a transaction and character-row lock with the REST
tree mutations, so a crafted envelope or concurrent reparent cannot create a
foreign link or containment cycle.

Inventory containment also has an explicit client replay dependency. A child
create whose body names a speculative container, or a `parentId` patch naming
one, stays out of the drain while that container has an unsettled create. The
container must be acknowledged and removed first; a transient parent outcome
therefore cannot turn its dependent into a permanent not-found rejection in
the same request.

Same-field replay also retains an explicit predecessor only when delivery is
uncertain. If a whole operations request fails or returns no outcome, the server
may already have applied that operation; a newer local value stays
queued behind the original retry until it settles. An explicit server
`transient` outcome is known not to have applied and remains safely coalescable.
Legacy retries with no delivery metadata are treated conservatively and upgraded
into the same chain before selection. This prevents an older retry from replaying
over a newer value. It is a client replay-order guarantee, not server exactly-once
execution: `/sync/operations` does not persist outcome receipts by `clientOpId`.

### Sync protocol version

An installed PWA can stay offline across several deploys and return with outbox
operations, and a Dexie layout, written by an older build. `src/shared/syncProtocol.ts`
defines `SYNC_PROTOCOL_VERSION` (8) and `MIN_SUPPORTED_SYNC_PROTOCOL` (7).
Version 8 adds build template applications. Version 7 adds campaign maneuver
declarations; older clients could mistake a campaign or Custom label for a
standard maneuver. Version 6 added stack quantities, included loadouts and
switches that split or recombine inventory rows. Version 5 added packing
instructions and partial loadouts. Stored and queued records of both remain valid, so no data rewrite is
required. Version 4 added `campaign_shared_item`; 3 added `character_loadout`
and `characters.lastEquipmentSwitch`.
`lib/api.ts` sends `X-GPC-Sync-Protocol` on every request; a missing header counts
as protocol 1 because clients before the header spoke it.

A middleware in `routes/sync.ts` checks the header on every `/sync/*` route
**before** authentication or body parsing, and echoes the server version:

- older than the minimum, or malformed → **426** `{ error: 'client_outdated', … }`.
  No operation is read, applied or rejected. The orchestrator restores each
  claimed op's pre-claim status and attempt count (no delivery uncertainty, no
  rollback, no rejection toast), journals the reason, shows it on the indicator,
  pauses drain and pull until the user reloads, and calls `requestClientUpdate()`
  to show the persistent new-version toast with a **Reload** button (see
  [architecture.md](architecture.md#stale-build-discovery)). The requirement is
  latched: dismissing the toast does not clear it, and the sync dialog replaces
  **Sync now** with **Reload** until the user acts. Activation and reload
  happen only after that explicit action; there is no automatic or timed reload.
  The current build then sends the preserved ops.
- newer than the server (a rolling deploy or rollback reached an older replica)
  → **503** with `Retry-After: 5`, handled as an ordinary whole-batch failure.

Bump `SYNC_PROTOCOL_VERSION` whenever the envelope, a sync-backed field's value
shape or the cursor row shape changes. Raise `MIN_SUPPORTED_SYNC_PROTOCOL` when
the server can no longer interpret the old shape, and ship a Dexie version upgrade
in the same change that rewrites queued `outbox` rows (and stored rows) into the
new shape; the reloaded build runs that upgrade before it sends anything.

### Outcome → local effect

| Outcome | Local effect |
|---|---|
| `applied` | Stamp `newRevision` onto the row, drop the outbox op. |
| `rejected` | Revert the field/row; persistent toast + input flash. |
| `unauthorized` | Same as rejected; toast names the permission failure. |
| `conflict` | Server returns `latestEntity`; client adopts it, then flashes. |
| `stale_base` | Same as conflict — `baseRevision` was behind the server. If `latestEntity` shows the field unchanged, the client re-enqueues the op with the fresh revision instead of rolling back (the self-heal below); the server's batch-local fast-forward means a same-client burst now settles in one round trip rather than needing this self-heal per op. |
| `transient` | Backoff with jitter, retry **forever** — capped at 60s while fresh, relaxing to a ~5-min cadence after `MAX_ATTEMPTS` (8). Never gives up. |
| `suspended` | Permanent fail; toast surfaces the reason. |
| network error | Whole batch moves to `transient_retry` without reverting local edits; loop retries quietly and connectivity shows offline. Expected browser connection failures do not append `failed` or `retrying` journal entries. |
| HTTP 502 | Treated like a connection failure: the batch retries with backoff, connectivity shows unavailable, and no `failed`/`retrying` journal entry or red badge is produced. Other 5xx codes are still journalled. |
| HTTP 426 (outdated build) | Batch restored exactly as queued; sync pauses and a persistent toast offers Reload when the user is ready (see *Sync protocol version*). |

## The session must survive a server outage

Online account-setting toggles remain outside the outbox. Their pending queues
are scoped to a login session and counted by the existing discard guard.
`apiFetch` accepts an internal expected-session fence for those writes: it
refuses dispatch under a replacement login. Token rotation and ordinary
navigation preserve the original session's queue; discarded or replaced
sessions cannot apply a late response to the settings cache.

Every stored token pair carries a cross-tab session id and rotation version.
`refreshTokens()` captures that identity before sending and may replace or clear
the pair only while it is still current. A response from before logout or a new
login is discarded, and an old authenticated request is never retried with a
new account's credentials. Refresh rotation is serialized across tabs with the
Web Locks API. A waiter re-reads storage after acquiring the lock and reuses a
newer pair already written by the winner instead of replaying the consumed
refresh token; browsers without Web Locks still serialize callers in one tab.
Each stored refresh token also owns a stable rotation request id. The server
locks the parent, inserts its sole live descendant, and records consumption in
one transaction. A lost response may recover that exact descendant with the
same request id for 30 seconds; any different or later reuse revokes the whole
token family. A failed replacement insert rolls the consume back with it.

A read-only guest preview session ([preview-mode.md](preview-mode.md)) stores an
empty refresh token. On expiry the same serialized path requests a new guest
token instead, and a `404` ends the session. Guest sessions pull through the
ordinary cursor but never open the WebSocket. After pruning a retired preview,
the pull updates the still-current guest session's campaign ID from its sole
accessible campaign. The outbox, entity-patch and image-upload helpers refuse
to run, so no guest edit is written to Dexie or queued.

`refreshTokens()` in `src/client/lib/api.ts` clears the token store **only** on
a `401`/`403` from `/auth/refresh` — a definitive rejection of the refresh
token. A `5xx`, a reverse-proxy/tunnel error (Cloudflare `52x`/`530`), or a
transport failure leaves the session intact and reports
`{ kind: 'unavailable' }` so the caller retries later.

It returns a typed `RefreshResult` rather than a boolean so `apiFetch` can
**surface the outage instead of the 401 that triggered the refresh**: for the
`unavailable` case it reconstructs the refresh's own response (or rethrows its
transport error). Collapsing both to the original 401 would have the
orchestrator journal "HTTP 401 — token expired" during a total origin outage,
pointing the user at their account rather than at the server — defeating the
diagnostics above.

The failure is captured as **plain data** (`status` / `bodyText` /
`contentType`), not as the `Response` object. Concurrent 401s all await the one
`refreshInFlight` promise and so share one result; handing them a single
`Response` would let the first `parse()` drain its body and leave every other
caller throwing "body already read" instead of the real status. Each caller
builds its own `Response` from that data.

This is load-bearing, not a nicety. Clearing on any non-OK response means one
badly-timed outage signs the user out permanently, and it does so **invisibly**:
the local-first UI keeps rendering Dexie data, so nothing looks wrong, while
every orchestrator cycle bails at its `!tokenStore.read()` guard without
touching the indicator — freezing the badge on whatever it last showed, with no
toast. (Observed in production during an HTTP 530 origin outage.) The
orchestrator now also reports a session that disappears *after* bootstrap
(`reportSessionLost`, latched so it fires once per loss) as a named indicator
error plus a journal entry.

That report keys off `currentUserId`, which `SyncBootstrapGate` seeds via
`orchestrator.setCurrentUser()` on **every** authenticated mount — not only at
bootstrap. The gate calls `bootstrap()` only when the `bootstrap:<userId>` flag
is absent, so on an ordinary reload (the common path) `currentUserId` would
otherwise stay null for the whole session, silently disabling both the
lost-session report **and** the minimal-view share sweep, which has the same
guard.

`setCurrentUser` also drives **rejection housekeeping** (prune + replay), once
per signed-in session, for the same reason: it used to live only inside
`bootstrap()`, so on an ordinary reload an undismissed rollback toast did not
survive — the exact thing persisting it was for — and `pruneRejectionToasts`
never ran, letting the pile-up it prevents come back. It waits for a notifier:
`SyncProvider` registers one in a mount effect that can land *after* the gate
sets the user, so `setRejectionNotifier` flushes any replay that was waiting
(replaying into a null notifier would silently drop every toast).

## Local sync log and recovery

The `syncLog` Dexie store is a device-local operational journal, separate from
the server-side entity history. Successful outbox outcomes are recorded as
`push` with `result: 'synced'`, cursor changes as `pull`, and explicit user
rollbacks as `local` with `result: 'reverted'`. Four more `result` values are
diagnostics-only, logged by `applyOutcomes` in the orchestrator:

- `requeued` — the `stale_base` self-heal deleted a stale op and re-enqueued it
  with the server's fresh revision (see the batch-local fast-forward above;
  this is the trace of "burst of edits kept stale-basing" for a debug dump).
- `rolled_back` — a `rejected`/`unauthorized`/`conflict`/`suspended` outcome
  reverted the local row; `details` carries the raw server outcome.
- `retrying` — an op transitioned into `transient_retry`, either because the
  server returned a transient outcome or anomalously omitted that operation
  from its outcomes. Logged **once per failure streak** (on the transition into
  retry, not on every subsequent retry attempt) so a stubbornly-failing op
  can't flush the 1,000-row journal; the live retry state (attempt count,
  backoff timing) is always visible via the outbox rows themselves.
- `failed` — a **whole-cycle** failure: the drain POST or the cursor pull
  itself errored (5xx, reverse-proxy/tunnel response, or application error), so no
  individual operation has an outcome to report. These carry no `entityClass` /
  `entityId` / `command`; `reason` names the failure including its HTTP status
  and `details` carries the raw error.

Expected browser connection failures (`Failed to fetch`, Firefox's
`NetworkError when attempting to fetch resource.`, and Safari's `Load failed`)
are normal for offline PWA use. Both single and batched journal writes omit their
`failed` and `retrying` entries, and the dialog filters matching historical
entries without loading compressed bodies or deleting old debug records. HTTP
error responses, other application errors and rejected edits remain recorded.
Connection failures do not set a red cycle error or promote an operation into
the dialog's **Repeatedly failing** section. The queued row instead says
**Waiting for connection**, without its raw network message. HTTP and validation
failures keep their diagnostic/revert affordances. Retry/backoff, delivery
uncertainty, queued values, cursors and successful-sync timestamps are preserved.

### Intentional offline mode

The sync dialog has one **Go offline** / **Go online** action. The choice is
device-local (`localStorage` key `gpc:offline-mode:v1`), survives page reloads,
and propagates through storage events to other tabs on this origin. A browser
`online` event never overrides an explicit offline choice. Sign-out, account
changes and signed-out mounts clear it so it cannot block the next account's
first download. A storage failure leaves the previous choice intact and the
control reports the problem.

`lib/connectionState.ts` supplies a shared immutable snapshot of the manual
choice, device connectivity and observed API reachability. `canAttemptNetwork`
blocks work during intentional/device offline periods; an unreachable origin
still permits normal orchestrator probes so automatic recovery remains possible.
`useConnectionStatus` renders that snapshot. Intentional offline mode pauses the
HTTP outbox, cursor pulls, media uploads/warming, WebSocket connections, theme
preference sends and page-side service-worker update checks. The PWA's React
Query online manager also pauses polling and retries. Authenticated API requests
share the network gate and abort signal; pausing an outstanding upload returns
its operation to delivery-uncertain retry, preserving predecessor ordering and
all local intent. Request cancellation for session teardown remains distinct.
Static shell assets and native image caches retain their existing browser paths.
The separate admin entry does not enable this PWA API gate and keeps its
independent online-only behavior.

The icon's quiet slashed orbit identifies **Offline mode — sync paused**; ordinary
device/reachability offline uses its existing pause mark. **Go online** restores
HTTP replay, cursor pulls and live updates without a destructive reset.
**Sync now** and destructive resync are unavailable while offline. A never-
bootstrapped device with a retained offline choice can choose **Go online** in
the first-download recovery screen.

An observed fetch failure uses `NetworkUnavailableError`, preserves authentication,
and marks reachability offline until the next received HTTP response. These
failures do not generate a sync-error banner or manual-sync error toast. Other
errors stay actionable. Online read errors use a neutral offline state instead
of raw network-error alerts; an unopened notifications cache says
**Notifications unavailable offline** rather than claiming it is empty.
Debug exports include the connection snapshot as well as physical `onLine`.

The journal is pruned to the newest 1,000 records, eventually: writes never count or trim inline, but schedule a debounced prune (2 s trailing, 10 s max wait), and each cursor page's pull entries are written in one batch. The journal can briefly exceed 1,000 rows during a burst; per-row inline pruning once stalled large library pulls for tens of seconds between pages. `push` and `local` entries snapshot
the outbox's `previousValue` / `newValue`. Pull entries compare the row in
Dexie immediately before and after applying the cursor change and snapshot only
the data fields that actually moved; this means a pending local field protected
by S4 is not falsely reported as overwritten. A single changed field is stored
as a normal field/value pair, multiple changed fields as small before/after
objects, and cursor creates/deletes as bounded whole-row snapshots. Revision and
timestamp bookkeeping remains in `details`, not in the user-data diff. If only
that bookkeeping moved (or every incoming data field was protected), the UI says
that no data fields changed locally. All snapshots pass through `snapshotValue`,
which caps **strings as well as objects** at `SYNC_LOG_VALUE_MAX_CHARS` — `notes`
/ `appearance` / trait descriptions accept 20,000 characters, so exempting
strings would let a few edits retain tens of MB. This lets the log show *what
changed* instead of just "character inventory patch". Legacy pull entries lack
the `appliedFields` marker and are labeled as values not recorded by the app
version that downloaded them; their old values cannot be reconstructed.

The sync-log view combines a successful outbox push with revision-only cursor
acknowledgements, matching the exact entity class, entity id, and acknowledged
revision. Outbox acknowledgements must occur after the push. Browser REST campaign
saves can receive their cursor echo before the REST promise settles, and can change
local data when the response has not yet been mirrored: these exact-revision echoes
also fold into the upload. Their changed-field names remain visible as **Local
refresh**, and Response retains their before/after snapshots. Unrelated revisions,
entities, and legacy pulls without an `appliedFields` marker remain separate. Grouping
changes presentation only; the journal/debug export retain individual events.

Rapid HP/FP steps and slider updates share an explicit burst `batchId` within
that control's trailing 200 ms debounce window, assigned at interaction time
before any asynchronous local write. Every pool surface uses `usePoolBumpers`,
including encounter player controls. Different controls/fields, reset/Max,
Apply damage, and account sessions close or separate bursts. Existing safe
pending coalescing still preserves the original value and sends the latest value.
When a burst spans multiple actual uploads, the sync view folds only successful
numeric patches with matching batch/entity/field and a continuous value chain
into one first-before/latest-after change. Each original Request and Response
remains in its corresponding folding section. Failures, remote changes, and
value discontinuities break groups; old events without burst IDs remain separate.
Draft-only steppers already save once on Apply; autocomplete/search debounces
are reads. No time-only grouping or new write path is introduced.

Each current subject title includes its captured name and links to the actual local
entity when it still exists and access permits. Character traits, skills, spells,
and inventory use their supported sheet anchors; languages, techniques, and combat
link to the parent sheet. All library categories use the library's
`?section=&open=` routes. Deleted subjects remain readable without dead links.
Names are captured before truncation/compression, and are scrubbed with the values
when character/campaign access is revoked. Reserved protocol classes are explicitly
mapped but do not imply additional outbox coverage.

Before/after focuses on changed fields, including changed keys within JSON objects
such as house rules; arrays remain atomic values. Forward whole-entry patches do
not claim omitted top-level fields were deleted. Rejection/local-revert snapshots
continue to describe the local row's actual movement. Bookkeeping and unchanged
values do not clutter the diff. Request and Response preserve independent bounded
submitted/returned diagnostics rather than rebuilding them from focused values.

**Request**, immediately left of **Response**, records the exact submitted operation
from an outbox batch (including its original base revision, client operation id and
batch id) or an online campaign request's method/path/body, without credentials.
Submitted bodies/operations retain up to 12,000 characters with explicit truncation
markers; normal before/after and response snapshots keep the existing 2,000-character
limits. Earlier successful uploads retain the legacy reconstructed operation fold
with an explicit note that the original request was not retained. Standalone pulls
have Response only. Rejected/retried uploads retain their actual Request independently
of rollback values. Both folds start closed, wrap/scroll within dynamic viewport
bounds, and honor access gates before loading compressed bodies or exporting.

Browser campaign creation, settings PATCH, ownership transfer and deletion now journal
their online requests as uploads without changing their REST-only data path. YAML
import records one aggregate upload with its submitted options and result; cursor
changes remain individual downloads because the import result has no per-row revision
acknowledgements. External API/MCP edits appear as downloads on this device; it cannot
recover their original requests or fabricate missing historical settings uploads.
Diagnostic failures never turn a successful server save into a reported save failure,
and delayed responses are fenced against logout/account changes.

The connection summary observes the existing WebSocket subscriber independently of
HTTP sync: Connecting, Connected, Disconnected/Reconnecting, Offline, or Not connected.
A silent WebSocket upgrade times out after 10 seconds and enters the existing
reconnect backoff/cooldown; late events from that socket cannot alter the newer
connection or its timestamp. A failed socket does not make working HTTP sync fail.
Last connected is the last
successful socket-open time, persisted under an account-scoped `syncMeta` key and
shown relatively when disconnected; an unknown time says **Not yet connected**.
**Last sync** is the last completed successful HTTP cursor check, whether automatic,
bootstrap, or explicit **Sync now**, even when no rows changed. It advances only after
all pages and access reconciliation complete; failed, skipped, or interrupted checks
do not advance it. **Last changes** separately records the latest applied upload or
downloaded data change, including aggregate online campaign/import writes. Empty
checks, revision-only echoes, retries, rollbacks, and failures do not advance it.
Both use monotonic account-scoped metadata that survives journal pruning; logout/resync
purges these timestamps and the socket timestamp with all local stores. The legacy
sync timestamp remains a valid Last sync value; Last changes uses a separate key and
falls back to successful changed journal entries, so old empty manual checks are never
mislabelled as data changes. Relative times refresh every 30 seconds while the dialog
is open and retain exact timestamps on the corresponding `time` elements. Unknown
times show **No successful sync recorded** and **No changes recorded** respectively.

**Compressed diagnostic bodies.**

New large journal payloads (`previousValue`, `newValue`, and `details` together)
are gzip-compressed through native `CompressionStream` into binary
`Uint8Array` records in the separate Dexie v15 `syncLogBodies` store, keyed by
the journal id. The journal keeps only metadata plus a payload reference and
the revision/applied-field summary needed for grouping. The list query never
loads the binary bodies. Payloads below 1,024 UTF-8 bytes stay inline; larger
ones use gzip only when it saves more than 128 bytes. Missing native stream
support or compression failures keep the inline representation. Existing
inline records remain readable without a migration/backfill.

Compression preserves the 2,000-character snapshot caps and is performed
before the journal write transaction, with at most eight concurrent streams
per cursor page. Journal writes inside an existing IDB transaction stay inline
so stream awaits cannot auto-commit an outbox reconciliation. Metadata and
bodies commit together, and pruning, access redaction, emergency resync, and
logout remove the corresponding bodies too. Logout/resync invalidate any
unfinished compression writes before clearing stores, so they cannot recreate
records after the wipe.

Closed change rows mount no detail content. Opening one reads/decompresses
its body with `DecompressionStream`; closing it releases the loaded content.
Request/Response JSON is formatted only while its fold is open. Decode errors
show a readable message rather than breaking the log; reopening retries.
Decoding validates the diagnostic envelope and caps its output at 64 KiB.
The debug download decodes accessible bodies sequentially into ordinary JSON,
records missing/corrupt bodies as unavailable, and rechecks access after
decoding. It never exports compressed bytes or reads restricted bodies.
Implementation: `src/client/sync/syncLogPayload.ts` and shared envelope/metadata
schemas in `src/shared/schemas/syncLog.ts`.

**Rollback entries record the direction the local row actually moved.** A
rejected patch moves the row *away* from the refused `attemptedValue` and back
to what `revertLocal` restored — `prevValue`, or the server's `latestEntity`
field when one came back. `rollbackSnapshot()` is the single place that decides
this; recording it the other way round would show the user their rejected edit
as the final value and the restored one as discarded. The user-initiated
`revertFailedOperation` follows the same rule, including its superseding-edit
branch: when a newer same-field op is preserved the row lands on *that* value,
not `prevValue`, and the journal has to say so or it contradicts what the sheet
visibly shows.

**The share gate reaches this journal too.** A GM or manager editing a player's
sheet records that player's values here, and a `conflict`/`stale_base` outcome
can carry a whole `latestEntity` row in `details` — so the journal is one of the
surfaces `AGENTS.md`'s share-gate invariant covers.
`redactSyncLogForCharacters()` deletes stored bodies, clears `previousValue` / `newValue` / `details`
and sets `redacted: true` on every entry whose `entityId` **or `parentId`**
matches a character being minimized or pruned; both
`enforceMinimalViewLocally` and `pruneInaccessibleLocally` call it. `parentId`
is stored on child-class entries precisely so this match can find them. The row
survives with its metadata, and the UI says the values were removed.
Downloaded campaign snapshots follow the same rule through
`redactSyncLogForCampaigns()` and a durable revoked-campaign ledger. Campaign
access pruning records the id before deleting the local row, so the dialog and
debug dump still fail closed if the best-effort snapshot scrub fails.

**The outbox needs the same gate applied at read time.** Queued ops are
deliberately *not* swept on a downgrade — the op is the user's own unsent intent
and still has to be delivered, and `pruneInaccessibleLocally` explicitly refuses
to prune an entity with unsettled local ops. So every surface that *prints*
outbox values applies the decision itself, through the single shared predicate
`isOutboxAccessRestricted()` in `minimalViewSweep.ts` (it lives beside the sweep
it mirrors because it was briefly duplicated in the dialog and the dump, and
those must not drift). `SyncLogView` and `maskRestrictedOps()` in `debugDump.ts`
both call it.

Build the access snapshot with **`characterAccessFrom()`** — never by hand
(it takes the character rows *and* the revoked ledger below).
A character stops being fully visible two ways, and both must be in `masked`:
`minimalViewMasked` (share gate flipped off) and **`accessRevoked`**. The second
covers a character the cursor's authoritative `accessible` set says is gone but
that `pruneInaccessibleLocally` deliberately *kept*, because an unsettled outbox
op still references it: that row is present and unmasked, so without the marker
the share gate would read it as fully accessible. It is cleared as soon as
access returns (unconditionally, before the prune's early return, or a character
could never recover).

A masked character always restricts. A **missing** character row means different
things depending on the op:

- **child op** (`parentId` set) — the parent going away is access loss, whatever
  the command. `delete` matters most: `enqueueDelete` stores the *entire*
  removed row in `prevValue`, so a GM deleting another player's trait leaves
  that whole row queued.
- **root `character` op** — the row is *expected* to be gone after a local
  delete, and a speculative create may not have landed, so only a `patch`
  implies lost access.

The debug dump matters most here: it is a file the user hands to someone else.

**Written records get a read-time check too**, via `isRecordAccessRestricted()`.
`redactSyncLogForCharacters` only scrubs at rest when a sweep runs, and a sweep
only runs after a successful cursor pull — so a revert performed **offline**
writes a fresh snapshot after the last sweep, with no later pull to clean it up.
Both `SyncLogView` and the debug dump re-check journal entries and rejection
records against the live masked set (the `Request` and `Response` folds are gated the same
way; a `conflict` outcome can carry a whole `latestEntity` row). A **child**
record whose parent character is missing is restricted: `pruneInaccessible-
Locally` matches dirty ops by `entityId` only, so a queued *child* op does not
protect its parent row from being pruned, and reverting that child offline then
writes a fresh snapshot naming a character the viewer can no longer see. A root
record's own entity may legitimately be long deleted, so there only an active
mask restricts — *unless* the id is in the revoked ledger.

**The revoked ledger makes the deleted-row case fail closed.**
`rememberRevokedCharacters()` records revoked ids in `syncMeta`
(`REVOKED_CHARACTERS_KEY`, capped at `REVOKED_CHARACTERS_RETENTION`), written
**before** the best-effort redaction at both revocation points. The prune
deletes the character row first, and `redactSyncLogForCharacters` is
deliberately best-effort — diagnostic housekeeping must never break a sync
cycle — so if it fails on quota or an aborted transaction, the row is gone,
nothing is marked, and a read-time check would see "unknown character" and fail
**open**. The ledger outlives the row and closes that path.

**`humanName` is private content too**, on every surface — it reads
`skill "Stealth"` / `item "Hidden Blade"` and it is the row's visible *title*.
Hiding the before/after values while still printing the label defeats the point,
so a restricted outbox op or journal entry falls back to its generic class label
in the dialog and has `humanName` stripped in the export. Rejection records get
`parentId` and the same treatment on both sides: scrubbed at rest by the sweep,
re-checked at export time.

**Rejection replay is account-scoped.** Records carry `userId`, and replay emits
only the current user's. Rows with no `userId` predate the field and are never
replayed.

**And the local database itself is claimed by one account.**
`src/client/sync/activeUser.ts` records which user Dexie belongs to, in
localStorage so `SyncBootstrapGate` can read it **synchronously on first render**
and block before anything paints. On a mismatch the gate purges and re-bootstraps
from zero. Sign-out already purges, so the UI path was safe; the gap is a session
that ends *without* one — a refresh-token rejection just clears the tokens — after
which signing in as a different, **already bootstrapped** account would find its
`bootstrap:<userId>` flag set, render immediately, and show the previous user's
characters, outbox and journal as the new user's own. Worse, the share-gate
snapshot is derived from those same stale character rows, so they read as present
and unmasked, i.e. fully accessible. `purge()` clears the claim.

Journal writes are best-effort:
quota or IndexedDB failures never block outbox settlement. Pending state is
never copied into the log; the sync view reads the authoritative outbox
directly, including attempt count and backoff timing. Actionable operation and
HTTP failures retain their raw diagnostics; network details remain in the
outbox/debug export rather than error text in the dialog.

**Every event in the dialog expands.** Queued outbox rows and journal entries
both render as a `<details>` disclosure, **collapsed by default**, holding
field, before/after values, entity class + id, operation, timing, attempt
count, and the failure reason. The summary line stays a scannable one-liner.

**Indicator presentation.** The header uses one outline arrow-orbit control:
muted outline gem when synced with no connected socket, a filled green gem when
synced with the WebSocket connected, primary-colored rotating arrows while syncing
around a gem that stays green while the socket is connected,
a neutral pause mark when offline, a slashed orbit for intentional offline mode,
and a copper exclamation for an error. Socket
connecting/reconnecting/stopped states retain the ordinary synced gem; HTTP sync
does not depend on socket connectivity. Only the gem gains success ink when connected;
the orbit stays muted and still when synced and rotates in primary ink while syncing.
Offline and error states replace the gem with their respective symbols.
A known actionable error retains priority during device/reachability offline;
its tooltip includes the reason and offline context. Intentional offline mode
keeps its own icon and leaves actionable errors available inside the dialog.
The icons preserve the outbox's ordering and retry guarantees. The control opens
the existing sync log in every state; reduced-motion users get static arrows.

**The indicator's `error` state always carries a reason.** `syncStateStore`
holds a `SyncErrorDetail { reason, at }` alongside the state; use
`setError(reason)` rather than `set('error')`. The reason drives the badge
tooltip and a banner at the top of the sync-log dialog, and is cleared
automatically when the store leaves `error` (a successful cycle). The old
tooltip — "see toast for details" — was a lie for every failure that produces
no toast. `setError` refreshes `at` even when the reason repeats, so the
dialog's "Last attempt" time stays true through a sustained outage.

**An outstanding failure outlives an empty outbox.** `refreshIndicator` runs
from the outbox `liveQuery` as well as from the cycle paths, so with no guard
*any* Dexie outbox change — including the delete that settles a successful
upload — would flip the badge to `synced` and drop the banner. The orchestrator
tracks `syncHealthy`, cleared by `markCycleFailed()` and set only by a cursor
pull that completes; `refreshIndicator` returns early while it is false, so
neither an emptied outbox (`synced`) **nor a fresh edit made during the outage**
(`syncing`) can drop the reason without a successful cycle.
(Per-operation rejections deliberately don't set it: those have their own
persistent toast, and the badge should follow the queue.)

**Every cycle-ending `catch` goes through `reportCycleFailure()`** — the cursor
pull, the drain POST, *and* `runLoop`'s outer catch (which covers
`recoverStaleInFlight`, `readDrainableOps`, `applyOutcomes` and Dexie faults).
It sets the named error and writes a journal entry for actionable failures;
expected browser connection errors instead update reachability, and it de-dupes via
a `WeakSet` so an error reported by the pull path and rethrown into `runLoop`
isn't logged twice. A bare `syncStateStore.set('error')` anywhere reintroduces
the unexplained red badge this design exists to remove.

**Download sync debug log.** The sync-log dialog's footer has a "Download sync
debug log" button (`buildSyncDebugDump()` in `src/client/sync/debugDump.ts`)
that assembles a JSON file for players to attach to bug reports: a metadata
header (timestamp, user agent, online state, derived userId, sync indicator
state, pending-op counts, per-store row counts), the full `outbox`,
`rejectionToasts`, readable `syncLog` journal (decoding accessible stored bodies),
and `syncCursors` tables. It deliberately
excludes every entity store (characters, traits, skills, inventory, etc.) and
the access/refresh tokens — a dump attached to a support request must not leak
other players' cached sheets or session credentials. Assembly is pure Dexie
reads with no network calls, so it works offline.

**Rejection records have a lifecycle.** `rejectionToasts` rows back the
persistent rollback toasts and are replayed on bootstrap so a failure survives a
reload. Dismissing the toast now writes `dismissedAt` through the toast API's
`onDismiss` hook (`markRejectionDismissed`) — previously "dismissed" meant only
"removed from React state", so every bootstrap replayed every rejection the user
had ever seen, and the table grew without bound for the life of the install
(observed: 38 open records spanning two months, none dismissed).
`pruneRejectionToasts` runs before each replay: it auto-dismisses records older
than `REJECTION_REPLAY_MAX_AGE_MS` (7 days — a months-old rollback is noise, not
news) and trims the table to `REJECTION_RETENTION`. Auto-dismissed rows are
kept, not deleted; they remain the audit trail and stay in the debug dump.

After four consecutive attempts, a pending operation is promoted as a repeated
failure. The user may explicitly revert it under the same cross-tab drain lock:
patches restore `prevValue`, speculative creates are removed, and optimistic
deletes are reinserted. Reverting a speculative character also removes its
dependent child rows and operations. If a newer same-field edit supersedes the
failed attempt, that newer value remains queued and visible while its rollback
anchor is repaired to the last server value. The rollback produces a toast and
field flash. Reverting a speculative inventory container recursively removes
its locally-created descendants and their queued operations. The confirmed
“Abandon local changes and re-sync from server” recovery is unavailable while
offline; while online it wipes every local store, including this journal, and
bootstraps again from revision zero.

## Invariants that make it correct

These are the reasons the system holds together; each maps to an `AGENTS.md`
rule that has been broken at least once.

- **The local store is the render path** (tenet 1). React reads Dexie; the
  server is a durable mirror. A stale, offline tab keeps editing indefinitely.
- **No edit is silently dropped** (S1, rule 1). Row + op land in one
  transaction; the indicator counts the work.
- **Per-field coalescing, latest wins** (S3). The outbox has a `coalesceKey`
  index of `entityId|fieldPath`; a new pending patch for a key **replaces** the
  existing pending/`transient_retry` op rather than stacking — otherwise an old
  value could replay over a newer one. `create`/`delete` are never coalesced.
  The replacement op's `prevValue` carries forward the OLDEST coalesced op's
  `prevValue`, not a fresh read of the local row — the local row already
  reflects the deleted op's optimistic value, so re-reading it would anchor a
  later rejection's rollback to an unsynced intermediate value instead of the
  true last-synced one (`enqueueFieldPatch` in `outbox.ts`).
- **Server pulls never clobber local intent** (S4). `applyServerRow` skips any
  field with a pending/in-flight op for the same `(entityId, fieldPath)`. Never
  re-sync a whole draft from a server cache on refetch.
- **Rollbacks are visible** (S5, rule 2). A rejection persists a
  `RejectionRecord` (survives reload) *and* emits a `flashBus` event so the
  input pulses. Reconciliation, rejection persistence, and outbox removal
  commit atomically; if storage fails, the optimistic row and operation
  remain recoverable. Notification and flash follow the commit.
  Description drafts use `useDraftField`'s optional `readRollbackValue` to read
  that committed Dexie field after a rejection, including when a live query
  missed the brief optimistic value. Reconciliation waits for a local enqueue
  to settle and ignores reads superseded by newer typing or commits.
  **Toast + flash are both required.**
- **Speculative creates** (S7) use a client-generated UUID and `revision: -1`;
  the same id is posted to `/sync/operations` and the server adopts it. The UI
  renders the new row immediately; the sentinel revision is overwritten on
  `applied`.
- **WebSockets are acceleration, not correctness** (S8). WS frames carry no row
  data — they only invalidate. A client that loses WS forever still converges
  via the periodic cursor pull.
- **`character_combat` has no optimistic-concurrency check.** Its dispatcher is
  an unconditional upsert (last write wins) — it never checks `baseRevision`
  and can never return `stale_base`. This is pre-existing and out of scope for
  the batch-local fast-forward above, which is inert for combat patches.
- **Bootstrap before UI** (tenet 7). First login pulls the full snapshot into
  Dexie before first paint; a `bootstrap:<userId>` flag in `syncMeta`
  short-circuits it thereafter.
- **Logout purges** (S9). `orchestrator.purge` first invalidates and aborts the
  current session's requests, then acquires the global drain and cursor locks in
  that order before wiping every Dexie store. Late sync responses therefore
  cannot repopulate storage after logout. New tables and new `syncMeta` keys
  **must** be added to the purge.
  Before user-initiated logout or password change, `useUnsyncedChangesGuard`
  checks the outbox, media uploads, and pending theme preferences. Unsynced work
  requires explicit discard confirmation; **Keep editing** preserves the token
  and all queued intent so it can synchronize later. A failed storage check
  blocks cleanup. Confirmation is bound to the login session that requested it.

## Self-healing & pruning

Overview campaign navigation and assignment choices read `db.campaigns`, warmed
by the cursor and the online campaign refresher. The edit pencil first opens the
library-link warning, then reveals the dropdown; a separate final confirmation
precedes `enqueueFieldPatch`. Canceling either step never changes IndexedDB or the
outbox. The same flow works offline, and server rejection flashes the visible
campaign link or editor alongside the persisted rejection toast.

Campaign assignment patches detach all six child library references in the same
IndexedDB transaction as the parent edit and outbox operation. Trait and skill
declarations remain available as retained copies while offline, after reload,
including structured prerequisites, TL policy, group/tag provenance, and
conditional defaults plus durable GM-permission grants inside the validated
owned skill-rule snapshot,
and if an acknowledged transfer is followed by a failed cursor pull. Local-only
undo data on the operation restores links when the transfer is rejected or
explicitly discarded, preserves unrelated child edits, and follows coalesced
or queued campaign changes. Cursor pulls protect these child fields while the
parent transfer is pending. The same applies to trait/skill rows first downloaded
during that transfer when their provenance identifies the original campaign: their saved rules
are detached locally and their rollback data joins the durable operation. This
also survives an outcome received from a request sent before the child arrived.
Newer source declarations received from the original campaign update the durable
rollback state without replacing the visible retained copy. Rejection or an unsent
return therefore restores the latest received rules even after the cursor advances.
Child creates queued during an optimistic campaign assignment carry a local-only
`localWaitForCampaignAssignment` flag. They and their dependent patches/deletes wait
until that character's assignment settles, including backoff, reload and coalesced
assignments. They are never sent in the assignment's batch; an earlier operation
in the same batch can fail. Independent field edits continue draining normally.
Conversely, the assignment waits for child creates queued before it to settle,
so a delayed original-campaign create cannot be replayed into the destination.
Starting a fresh assignment atomically reclassifies surviving creates from the
previous assignment as earlier work. Automatic stale-base retries preserve the
existing dependency generation.
Dexie v10 backfills missing dependency flags in pre-upgrade outboxes before
draining. Explicit flags, validated source-campaign snapshots, and matching
transfer undo records take precedence over enqueue times. A create strictly
after the active assignments waits for acknowledgement. Earlier/equal timestamps
without provenance are ambiguous because retries/coalescing replace assignment
times: those additions and their assignment remain durable and paused. The sync
indicator names the hold; the sync log lets the user confirm the original or
destination campaign. Confirmation changes only queue ordering, never the saved
addition. Holds and confirmed ordering survive reload.
Proven campaign IDs also sequence intermediate additions between successive
assignments: a B-linked addition waits for A→B acknowledgement and precedes B→C.
If its prerequisite is rejected or superseded, the addition stays held with
recovery guidance until that campaign is reachable again.
New references without source-campaign evidence stay intact until authoritative
sync reconciliation; they may already belong to the destination campaign.
Resubmitting an already-null source reference does
not erase a retained declaration; new links to missing sources are rejected.

A lost-response create replay resolves the already-saved entity under current
write authorization even if its source or campaign membership has since gone
away. Concurrent campaign changes during source-scope locking produce a
transient retry, preserving the queued edit until its new scope can be checked.
The twelve REST child create/patch contracts declare the corresponding HTTP 503
JSON error response so API clients can retry the same edit.
Child creates and patches also recheck current write permission under these locks.
A staff-editing revocation or manager demotion yields an unauthorized outcome,
including for source-free edits, so normal rejection toast/flash and rollback apply.

The orchestrator recovers from partial/interrupted states rather than assuming
a clean world (see `orchestrator.recovery.test.ts`,
`orchestrator.selfheal.test.ts`, `orchestrator.prune.test.ts`,
`orchestrator.log.test.ts`):

- **Stale in-flight recovery** — ops stuck `in_flight` (e.g. a tab closed
  mid-drain) are recovered to drainable on the next cycle.
- **Access-loss pruning** — the cursor response's `accessible` id sets let the
  client drop rows it can no longer see. Tombstones alone can't reach
  ex-members (they're scoped to campaigns the viewer currently belongs to), so
  the explicit id sets close that gap. Revoking access fans out WS
  invalidations to all viewers.
- **Access-gain backfill** — the last authoritative access set is persisted per
  user. If character or campaign ids are added, the client first saves the new
  set, clears every entity cursor, and performs one from-zero pull. This makes
  old parent and child rows visible immediately and cannot loop on the same
  expansion.
- **Minimal-view sweep** — runs after every cursor pull and on bootstrap to
  purge private child rows for characters that dropped to `minimal` access
  (campaign-content-sharing.md).

## Adding a sync-backed entity class

This is a **multi-site change with no safety net** — a class registered in the
schema but missing from any site is a silent data-loss bug. Follow `AGENTS.md`
**S6** (schema enum → Dexie store+interface → orchestrator switches → outbox
switches → server dispatcher + cursor reader → purge list) **and** the history
checklist **H1–H5** (`AGENTS.md`), then add the S11 test suite (success,
rejection, slow same-field follow-up, slow different-field follow-up,
stale-field cursor preservation). The `useDraftField`, `outbox`, and
orchestrator test files are the working references.


## Campaign library

`LIBRARY_CLASS_BY_SECTION` in `src/shared/schemas/sync.ts` maps section keys
to wire classes and defines their protocol order. `LIBRARY_SECTION_BY_CLASS`
is its inverse. `LIBRARY_STORE_BY_SECTION` in `src/client/db/dexie.ts` binds
each section to its local store. `readLibraryRows` in `syncEntityStore.ts`
scopes reads to the campaign and normalizes legacy decimal strings for
the library, sheet pickers and build plans without changing cached rows.

All library classes are sync-backed. Their `campaignLibrary*` stores are indexed
by `campaignId`; Dexie v16 added races, v22 maneuvers and v23 build templates. Reads are local-first for every
campaign member: `/sync/cursor` emits each row's REST projection plus `revision`
for campaigns in the viewer's accessible set, and migration 0051 adds
`record_campaign_library_tombstone` so deletes (sync, REST, YAML replace) reach
other devices. Tombstones carry the campaign id, so members receive them; an
ex-member's rows are removed by the accessible-set prune instead.

Writes are owner-only on both doors. REST and `/sync/operations` call the same
`createLibraryEntry` / `updateLibraryEntry` / `deleteLibraryEntry` services in
`routes/campaignLibraryCrud.ts`, so schema validation, cross-field checks,
reference preparation, owned-snapshot refresh and campaign-revision fan-out
cannot drift (`AGENTS.md` S12). The envelope `parentId` names the campaign; the
dispatcher requires campaign ownership and that the row belongs to that
campaign. Creates adopt the client UUID (S7); a duplicate natural key is a
`conflict`; replayed creates and deletes are idempotent. A patch that changes an
entry's type, key or book also saves the entries that refer to it (see
[identity](library-calculation-rules.md#identity-sources-and-completeness)); they
reach every device, including the sender, through the cursor. Until then
`useLocalLibrary` applies the same rewrite to what it reads, so prices keep resolving
while the move waits in the outbox. An edit to an entry that names the moved one is
queued with the rewritten references, and `localSettledPrev` records how the server's
row will look after the move, so the edit is not mistaken for a conflict. Moving onto
another entry's identity is `rejected`.

Library edits are **whole-entry patches** (`AGENTS.md` S13): the entry's full
update body travels as one op without a `fieldPath`, because the server
validates fields together (a skill's specialization policy and default, or TL
policy and TL). `enqueueEntityPatch` coalesces per entity with the same
safe-coalesce and predecessor rules as field patches and records the full
pre-edit row as `prevValue`. A pending whole-entry patch protects every key of
its body from cursor rows (S4). Rejection restores the changed keys (or adopts
`latestEntity`), keeps a newer queued edit, persists the toast and flashes
`${entityClass}:${entityId}:entry`, the row's name cell. `stale_base` resends
against the new revision only when the server has not changed any edited key.
Create rejections flash the section's add button
(`${entityClass}:${campaignId}:create`). The page reads an entry's lines and validates
the result with the shared schemas, the specialization and race rules, and the whole
local library (natural keys and references) before enqueueing, so a draft the client
can already tell is invalid stays open.

A change to several selected entries is queued in one Dexie transaction with one
history batch id. Deletes in one gesture replay in order, each rule before the entry
it refers to, because the server refuses to delete a definition that a price or
modifier still names.

The YAML import stays an online bulk REST operation (up to 20 MB, server-side
upsert/prune in one transaction), on the campaign Import & export page. It carries
the reviewed `expected` snapshot; a 409 conflict rolls back and
the client pulls the cursor before asking for a new review. Sourcebook
replacement prunes only selected source-UUID entries after translating YAML labels. On success the page
triggers a cursor pull. A GM restriction change sends a removal event to
non-owner cursors; the client also purges cached restricted rows after an owner
loses ownership. When a member becomes campaign owner, the client rewinds its
library cursors once to backfill older Restricted rows that were previously
hidden.

### Campaign house rules

The read-only campaign mirror also carries `houseRules` for combat resolution.
Both the cursor pull and the character page's REST campaign-list refresh preserve
that complete settings object when writing Dexie; the REST mirror must never
replace a synced campaign row with a partial projection that makes known rules
appear unavailable.
No new outbox class or store is involved. Migration 0037 advances each existing
campaign revision once so clients with an old cursor receive the default-on
natural-DR policy. `buildCharacterDetail` marks missing campaign settings as
`houseRulesKnown: false`; the armor map and damage dialog hold calculations
until settings are available. Known settings survive reopening offline and
update reactively in player and GM views when the campaign cursor changes.

## Active effects

The owner-only `experimentalActiveEffects` campaign setting is an online campaign
PATCH, mirrored by REST/cursor into Dexie. Missing/false settings hide active-effect
controls and suppress their contributions in player/GM local builders,
matching the server builder. Disabled campaigns keep stored definitions and
instances; local instance mutations check the latest campaign row inside
their outbox transaction, and shared server REST/sync handlers reject dedicated
instance/definition writes while disabled. YAML archive transfer does not opt in.

`characters.activeEffects` is a validated root-field outbox surface, independent
of manual `tempEffects`. Its transactional helper composes current local arrays
before enqueueing. Situations left on (`activeConditionGroups`) use the outbox in every campaign. Existing character
cursor protection, toast/flash rejection, transfer undo, privacy masking and purge
apply. Campaign cursor rows additionally carry read-only active-effect definitions
for offline selection; calculation uses each instance's owned snapshot. Wall-clock
expiry is reconciled on reading/foreground return, never by an assumed closed-app
timer. [Detailed lifecycle](active-effects-skill-procedures.md).


## Pricing resolutions

Sources and modifiers use the same campaign-parent authorization, audited generic
CRUD, revision/cursor/tombstone delivery, outbox serialization and logout purge as
all other library rows. Pricing resolves from local definitions, never a PWA
direct HTTP mutation. Trait/inventory re-resolution uses an atomic whole-entry
patch for concrete values, chosen inputs and snapshots; pending keys remain
protected from cursor overwrites and rejection uses entry toast/flash behavior.
Definition changes do not enqueue character repricing. See
[library-calculation-rules.md](library-calculation-rules.md).

`libraryDependencies.ts` holds source-qualified references and character library
copies behind unacknowledged definition creates/preceding edits, even if the
prerequisite is retrying. Removing a definition also waits for preceding edits
that remove references to it. This preserves graph-valid replay while unrelated
entries drain in parallel. Resolver catalogs mark locally edited pricing rows as
speculative; snapshots bind their exact rule until a durable revision exists.

### First-download recovery

Before a device has a completed bootstrap, `SyncBootstrapGate` keeps character
and library views hidden. It now surfaces download failures with the underlying
reason and a **Retry download** action, and explains why first-time setup requires
a connection. A rejected session shows **Sign in again**, preserving the requested
route. Token changes are observed while the gate is closed; they no longer leave
an unauthenticated first load on an indefinite spinner. The gate does not clear
local data or change cursor/outbox recovery; previously bootstrapped offline views
continue to render normally.

## Image upload dependencies

`mediaUploads` stores pending original Blobs and `mediaManifests` stores authorized
URL metadata (Dexie v14). Downloaded image bodies use browser/Workbox caches, not
Dexie. Selecting an image atomically queues a parent reference patch and source;
`localMediaUploadId`/`localMediaReady` hold that operation until the separate media
drain has uploaded/processed the source. Other fields keep syncing. Transient
failures and lost replies retry one binary request with the same client upload ID, target,
digest and length; there is no separate initialization/status round trip. Source
bytes survive rejection for retry/export/discard and successful sources are removed
only after attachment acknowledgement. Logout/resync abort media work before
purging both account stores; public image caches deliberately survive. The sync
log provides an explicit source export separate from shareable debug data. Full
lifecycle, access and cache semantics are in [media-uploads.md](media-uploads.md).

### Sourcebook identity upgrade

Dexie v17 converts legacy `sourceKey` references in cached entries, nested pricing
rules/snapshots and queued attempted/previous values to campaign-scoped sourcebook
UUIDs. Queued source creates/renames supply both previous and new alias evidence.
Sourcebook rows no longer carry keys. An unresolved queued legacy reference keeps
its original intent locally, is held from replay, and is named in the sync log
with instructions to select a sourcebook and save again. Independent work continues.
Unresolved speculative additions can be explicitly reverted in the sync log and
recreated with a selected book; this never discards them automatically.
Sync protocol 2 rejects older clients before processing operations; upgraded
clients retain outbox IDs, ordering and delivery-uncertainty state.

## Racial templates

`campaign_library_race` and Dexie v16 `campaignLibraryRaces` use the same cursor/outbox/whole-entry path as other library definitions. Character race is one root `race` patch. Race/campaign patches preserve enqueue order across one another, and race selections depend on speculative race/lens writes. Cursor and minimal-view sweeps validate/scrub the owned snapshot while retaining public raceName. See [races.md](races.md).

### Inventory container deletion

Deleting an inventory container atomically promotes its direct children locally
and journals `localInventoryPromotionUndo` on the delete operation. Promotion
copies the deleted root's carried flag and external label when children become
roots; nested promotions retain ancestor location. REST and sync apply the same
`promotedInventoryLocation` rule under the character tree lock. Cursor pulls
preserve these local promotion fields while the delete is unsettled. Rejection
or explicit discard restores unchanged fields, preserves newer child edits, and
flashes affected rows alongside the deletion rollback notice. The client-only
journal has a shared Zod schema and never enters a sync envelope.

### Equipment loadout switches

`character_loadout` (Dexie `characterLoadouts`; v21 fills missing
`includedLoadoutIds` with `[]` and `mode` with `complete` on cached rows and
queued operations so first edits have a rollback baseline) is an ordinary character
child class with per-field patches of `name`, `mode`, `itemIds`,
`includedLoadoutIds` and `sortOrder`.
Instruction edits merge with stored `itemIds` in one Dexie transaction. One
bulk assignment is one patch; missing items are retained for explicit repair.
Mode and include edits retain their order across loadouts of the same character,
including retries; removing an inclusion can make a later mode change valid.

Equip and Restore Last Equipped are **one** `patch` of the character field
`lastEquipmentSwitch` (`enqueueEquipmentSwitch`). The record lists every changed
item's `before`/`after` equipped, location and quantity fields, plus rows a
split creates (copied locally from their source with `revision: -1`) and rows a
recombination removes. The enqueue transaction plans it from the stored
inventory, skips redundant reapplication of the active loadout, applies it
locally and adds the
op. The op is never coalesced (its coalesce key is unique) and replays strictly
in order with the character's inventory operations: `readDrainableOps` holds a
switch behind earlier unsettled inventory ops of that character, and inventory
ops behind earlier switches, and enqueue timestamps never tie between the two.
The server validates every `before` against its rows and applies the whole
switch in one transaction, or refuses it; an identical replay is acknowledged.
While a switch is unsettled, cursor rows for its items keep the switched fields,
including quantity, and rows it removed are not re-created (S4). Rejection
unwinds that switch and later switches of the character newest first. It removes
rows the switches created and restores rows they merged unless the server or
their source has since deleted them. Quantity edits and deletions that depend on
a reverted stack, transfers from a speculative remainder, and other queued
edits to a removed speculative row are withdrawn with their own notices.
Other fields retain newer independent edits with the restored rollback baseline.
Rejection restores the previous switch record, toasts and flashes affected
controls, and clears the `character` and `character_inventory` cursors to
reconcile with the server.
See [equipment-loadouts.md](equipment-loadouts.md).

### Build template applications

`character_build_application` is one `create` whose `entityId` is the application id,
`parentId` the character and value the `BuildApplyCommandV1`. Dexie v23 adds
`campaignLibraryBuildTemplates` and `characterBuildReceipts`. The enqueue transaction
re-evaluates the review and writes every purchase (child ids derived from the application
id), the receipt, the undo images and the operation together; it is never coalesced and
runs after every operation it was planned on. Receipts have no cursor rows. While it is
unsettled, cursor rows keep the fields it owns. On acknowledgement the device re-reads
any revisions those protections hid, so a later edit on another device survives a lost
reply. Rejection unwinds it and later
applications of the character newest first, keeps newer edits (which inherit the restored
baseline), withdraws edits of purchases it created, toasts, flashes and re-pulls. The
working answers return to the player. Local rollback rows are never exported in a
diagnostic dump. Both device and server require an identical authorized retry before
treating an application as already applied. The server replays that retry before it
checks for staleness. Protocol version 7 introduced these classes. See
[build-templates.md](build-templates.md).

### Group gear

`campaign_shared_item` uses Dexie v20 `campaignSharedItems`, keyed by entry id
and indexed by campaign and revision. Its outbox parent is the campaign, but
unlike the library all members may write. Ordinary creates, field patches and
deletes use the common path. A give is one create with `from`; a take is one
`take` patch with fresh inventory ids. Both sides and the outbox operation commit
together locally. Transfers serialize with affected inventory operations and pool
edits; a pending transfer protects its source quantity or removal from cursor pulls.

The local-only `localGroupGearUndo` journal restores given rows or removes
speculative taken rows on rejection. The client resets the inventory and pool
cursors for reconciliation, emits rollback flashes and persists the rejection.
For a lost response, the server recognizes the original destination insert by
actor, batch, class, destination id and parent in history even after removal.
Campaign access loss prunes pool rows and logout clears the store. See
[Group gear](group-gear.md).
