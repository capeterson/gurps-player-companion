# Design Spec: Technical Architecture

The shared character-sheet presentation and editing contracts are documented in
[interaction-design.md](interaction-design.md): summary tables, on-demand Add/Edit
disclosures, responsive layouts, preserved drafts, and accessible shared primitives.

Describes the current technical architecture of Sunbolt. For
the product surface see [overview.md](overview.md); for the two key subsystems
see [offline-sync.md](offline-sync.md) and
[campaign-content-sharing.md](campaign-content-sharing.md). Invariants you must
not break live in [`AGENTS.md`](../../AGENTS.md).

## Process & deployment model

**One process, one origin.** A single Bun process (`src/server/index.ts`,
whose `startServer` factory is also used by real HTTP/WebSocket tests)
serves everything:

- the HTTP JSON API under `/api/v1/*`,
- OAuth metadata, authorization, token, and revocation under `/.well-known/*`
  and `/oauth/*`,
- MCP Streamable HTTP (2026-07-28 and 2025-11-25) at `/mcp`,
- the WebSocket push channel at `/api/v1/sync/ws`,
- the OpenAPI document at `/api/v1/openapi.json` (non-production only),
- standalone, server-rendered public character sheets under `/share/*`,
- and, in production, the built React client + SPA fallback (`static.ts`).

Do **not** split this into separate API/web services (`AGENTS.md` — "One
process"). `createApp()` in `src/server/app.ts` composes it: CORS (if
configured) → OAuth and the per-resource sub-routers → the WS
handler (registered *before* `syncRouter` so its `requireActiveUser` guard
doesn't reject the token-in-query handshake) → raw bounded MCP transport →
OpenAPI doc → error handler →
static/SPA fallback (last, so it never shadows `/api/*`).

`createApp()` only builds the route graph. Media, notification and account-purge
maintenance start from the server entrypoints (`startServer` in `index.ts` and the
Vite dev entry) through `startBackgroundMaintenance`, beside the matching shutdown
stop. Seeds, refreshes and the OpenAPI/MCP check and emit commands reuse the app
in-process and exit once they close the database pool; `appLifecycle.test.ts`
guards this for a development-environment script. The OpenAPI and MCP commands
also use test configuration and `ENVIRONMENT=test`, so they need no database connection.

Notification maintenance shares this process and uses a dedicated Postgres
session on `DATABASE_URL` for queue `LISTEN/NOTIFY`. The connection must preserve
session state (direct Postgres or session pooling). Queue writes emit empty wakeups
after commit; startup and reconnect scan the durable backlog after registering
the listener. Empty queues do not poll; timers handle known queued work blocked
by another worker, email deadlines and failure retries. See
[notifications.md](notifications.md).

Every request receives a server-generated UUID in `X-Request-ID`; incoming
values are never trusted. Unhandled server failures log that request ID, the
verified user ID when authentication already resolved, the method, and the
pathname. The typed client preserves response-header request IDs on `ApiError`
without changing REST/MCP JSON-body parity. React Router uses the app-styled
`AppErrorPage` for unmatched routes and render/navigation failures; it shows a
client error reference, the server request ID when the error has one, and the
locally available current-user ID. Raw error details remain in the correlated browser
log rather than being rendered to the player.

The static handler marks `sw.js`, its registration bootstrap, the manifest, and
both HTML entrypoints `no-store` for browsers and CDNs; content-hashed assets
under `/assets/` use `Cache-Control: public, max-age=31536000, immutable`.
Only existing files with Vite's content-hash naming pattern get this policy;
missing package assets return uncached 404s instead of successful HTML, and SPA
fallbacks remain `no-store`. The service worker's
navigation fallback excludes `/api/*`,
`/admin/*` and `/admin.html`, `/share/*`, static asset/screenshot/package URLs, `/mcp`,
`/.well-known/*`, and every OAuth path except the player `/oauth/consent` page. This is
a routing boundary as well as an offline policy: a stale app shell must never
turn an OAuth authorization request or MCP discovery request into a React route.

The sole public-address setting is a bare `APP_HOSTNAME` (no scheme, port, or URL
components), required in production and defaulting to `localhost` otherwise.
`config.ts` validates it and `appUrl()` derives `https://<hostname>` in production
or `http://<hostname>:<PORT>` in development/test. OAuth metadata/audiences,
passkeys, email links, and HTTPS redirects all use this helper. Production ignores
the internal listening port in public URLs; local Compose binds and publishes the
same port so its derived origin matches the browser. Vite also honors `PORT`
for its listener and default HMR port.

In production mode, insecure requests redirect to that derived HTTPS origin, and
secure responses include HSTS. Forwarded protocol headers are honored only when
`TRUST_PROXY` is enabled. Health probes remain available over HTTP: `/api/v1/healthz`
checks process liveness, while `/api/v1/readyz` verifies PostgreSQL 18 and the image's
latest migration. Both expose the optional `APP_RELEASE` image identifier.
The Bun HTTP app and Vite development pages deny framing with CSP
`frame-ancestors 'none'` and `X-Frame-Options: DENY`. Built player and admin
pages default to denying resources, permit same-origin scripts, fonts, workers,
manifests, forms and API requests, and allow the configured sync WebSocket.
Styles may be inline. Images may also come from HTTPS, data and blob URLs.
Base URLs, embedded frames, plugins and inline scripts are blocked. Development
HTML allows Vite's inline refresh code. Public shares have a separate policy
allowing only their hashed script and no remote images or forms.

**Graceful shutdown.** On `SIGTERM`/`SIGINT`, `src/server/index.ts` calls
`shutdownServer`: it flips the draining flag in `src/server/lifecycle.ts` (so
`/readyz` returns 503 while `/healthz` stays 200, and every response carries
`Connection: close`), closes all `/sync/ws` sockets with code 1012 so clients
reconnect to the replacement, stops accepting connections, and waits up to
`SHUTDOWN_GRACE_SECONDS` (default 15) for in-flight requests — sync batches and
in-request media processing — and any running media-cleanup or account-purge work. Purge
scheduling stops and the sweep finishes its current account before stopping. Whatever is
still running at the deadline is force-closed (the outbox replays it), then the
database pool closes and the process exits. A second signal exits immediately.
Compose files give the app a 25 s `stop_grace_period` so Docker does not
`SIGKILL` it before the drain finishes.

Deployment is Docker Compose (`docker-compose.yml` for prod; `.dev.yml` for
dev; unraid variants included). Three services: `db` (Postgres 18), a one-shot
`migrate`, and `app`. `app` waits for `migrate` to exit 0. In dev, Vite (via
`@hono/vite-dev-server`) owns the SPA and HMR and serves the Hono API in the
same process. `src/build/devSyncSocket.ts` handles only `/api/v1/sync/ws`
upgrades on that port. It loads the same `dev-entry.ts` app as HTTP requests,
so the guest gate, token checks and in-process invalidation bus are shared.
Vite retains its separate `/vite-hmr` socket. Production uses Bun's native upgrade.
Vite dispatches `/share/*` to the same Hono handler without injecting its HMR
client. Shared sheets are uncached, complete HTML documents. The only script
is inline section navigation authorized by a CSP hash; it does not hydrate,
fetch, or open storage or sockets. The plain view omits it.
The production Dockerfile installs the frozen lockfile twice in isolated stages:
all dependencies for building, and `--production` dependencies for runtime.
The final image copies only the production dependency tree plus built output
and migrations; development/test tools such as happy-dom, Vite and Playwright
are absent. The image's health probe uses IPv4 loopback to match the default
`0.0.0.0` server listener, avoiding IPv6 `localhost` resolution failures.

### PWA installation package

`vite.config.ts` emits one manifest link in the player HTML. The manifest fixes
`id`, `scope` and `start_url` at `/`, preserving the previous inferred identity,
and uses standalone display without locking orientation. Existing mobile combat
and desktop campaign captures supply labeled narrow/wide installation screenshots.
The app is named `Sunbolt` (`short_name` the same, description "A GURPS 4th
edition companion"). The launch background and theme color is the icon's lapis
field (`#1c2350`), so the splash matches the artwork. The player and admin HTML
ship a light (`#f9f2df`) and a dark (`#16110d`) `theme-color` tag per OS color
scheme for the moment before scripts run; `lib/theme.ts` then sets every tag to
the selected palette's color and drops the media conditions.

`src/build/pwaAssets.ts` derives installation artwork from the opaque brand PNGs
in `public/` (the Sunbolt orb-and-beam mark on a flat lapis field, with all artwork inside the adaptive safe circle): unchanged 192/512px general icons, a separate 512px adaptive icon,
180px Apple touch icon, and 32px favicon. Adaptive artwork fits inside a centered
circle of radius 38% of the canvas, leaving margin inside Android's 40% safe zone.
Generated files use content-hashed `/assets/` URLs and immutable HTTP caching;
changed artwork changes the manifest URLs so installed browsers can detect it.
The same plugin serves these URLs under Vite development. Existing unversioned
brand PNGs remain available to visible branding and desktop notifications.

`build:client` runs `scripts/check-pwa-package.ts` after Vite: one manifest link,
stable identity, real decoded icon/screenshot dimensions, opaque icons, icon
precache coverage, and admin exclusion are build requirements. The opt-in
`tests/e2e/pwa-package.spec.ts` runs with `PWA_E2E=1` against the built Bun server
to exercise Chromium installability, real-worker offline launch and queued edits.
Development Vite intentionally does not install a worker. Native Android launcher
and iOS installation appearance still need device checks; browser emulation does
not verify OS packaging. See [the package audit](../pwa-package-audit.md).

## MCP and delegated authorization

[MCP agent access](mcp-agent-access.md) defines the `/mcp` Streamable HTTP
adapter and OAuth authorization server in this same Bun process. The SDK's
web-standard stateless transport serves MCP 2026-07-28 and 2025-11-25, and the
repository's workflow skills through the Skills extension. An in-process
executor sends a Request through the same OpenAPI handler graph; a private
object-identity capability supplies the trusted OAuth actor, so no token is
forwarded and external requests cannot inject one. App JWTs/API keys remain
distinct from audience-bound, scoped, revocable OAuth credentials.
Read results retain the canonical REST shape, as does the per-entry report of
`write_library_entries`. Other successful mutations are validated
against that full shape and then projected to the MCP-wide compact acknowledgement
(`acknowledged`, optional resource id/revision), preventing full character and
campaign schemas/results from being repeated across write tools. Error bodies are
not compacted. Successful payloads live only in `structuredContent`; text content
is a short status pointer rather than a duplicate JSON serialization. Collection
reads expose bounded search/limit/offset controls and campaign-library section
selection; outside the Vite development adapter, the MCP route also honors gzip
HTTP compression without relying on the runtime-optional `CompressionStream`
global.

Authorization-server discovery advertises Client ID Metadata Documents and a
Dynamic Client Registration endpoint. CIMD metadata retrieval pins a public DNS
address for an HTTPS-only, no-redirect, size/time-bounded request; DCR creates
public clients only and issues no secret. Operator-defined `OAUTH_CLIENTS` are an
optional compatibility path and do not disable self-registered clients.

Migration 0042 stores clients, grants, one-time codes, hashed access/refresh
tokens, and mutation idempotency outcomes. The outer idempotency transaction
and nested `withAudit` savepoints commit writes, cached outcomes, history, and
post-commit effects together. Audit context includes actor, OAuth client, and
grant. `docs/mcp-tools.json` and `mcp:check` guard exact route coverage and live
tool schema/catalog drift.
Migration 0044 records whether a client is operator-configured, CIMD-resolved,
or dynamically registered and stores CIMD cache expiry.

## Stack

| Layer | Tech |
|---|---|
| Runtime | Bun (≥ 1.1) |
| HTTP framework | Hono + `@hono/zod-openapi` |
| Validation | Zod — shared across server, client, and service worker |
| Database | PostgreSQL 18 + Drizzle ORM |
| Client | React 19, React Router 7, TanStack Query 5 |
| Local store | Dexie 4 package (IndexedDB), application schema version 23 |
| PWA | vite-plugin-pwa + Workbox |
| Styling | Tailwind 4 + daisyUI 5; Heliolance and Daybreak Lens light palettes, Corona Obsidian dark palette (`src/client/styles/theme.css`) |
| Auth | JWT (`jose`) + refresh tokens; WebAuthn passkeys verified by `@simplewebauthn/server`; API keys |
| Email | Resend |
| Tests | `bun:test` (server/shared), Vitest (client), Playwright (e2e) |
| Lint/format | Biome |
| Build/bundler | Vite 6 (client + admin entries and separate inline MCP Apps resource), `bun build` (server) |

## The three-layer source tree

The hard boundary is **`src/shared/` must be environment-agnostic pure TS** —
it runs in Bun, the browser, *and* the service worker. No DOM, no Bun globals,
no DB clients, no env access (`AGENTS.md` — "Shared validation is pure TS").
This is what lets the same Zod schema validate a request on the server and an
optimistic write in the client with a single definition. (Outbox replay itself
lives in the **page** orchestrator, not the service worker — see below.)

- **`src/shared/`** — the contract and the rules engine:
  - `schemas/` — Zod schemas = the wire contract. `sync.ts` is the sync
    protocol (entity classes, operation commands, outcome statuses).
  - `domain/` — pure GURPS math: `characterCalc` (derived stats),
    `skillCalc`, `spellCalc`, `traitCost`, `modifierMath`, `encumbrance`,
    `poolBump`, `warnings`, `attributeTooltips`. All unit-tested in isolation.
  - `constants/` — GURPS reference data (attributes, skills, traits, combat,
    hit locations, magic).
  - `yaml/library.ts` — the round-trippable campaign-library YAML codec.
  - `domain/entryText/` — library entries as printed lines, read and written by the
    editor, the guide and agents ([library-entry-text.md](library-entry-text.md)).
  - `domain/traitEffects.ts` — the pure shared resolver for global, skill, and
    deterministic item-aware weapon effects. Server and Dexie-built character
    details use this same path and annotate weapon selectors with zero/one/multiple
    equipped-row matches for UI diagnostics. It merges immutable owned library
    declarations with the character trait's user-authored `customEffects`.
  - `history/summarize.ts` — shared history one-liner formatter.
- **`src/server/`** — the Bun process (routes, auth, Drizzle, services, DB,
  OpenAPI).
- **`src/client/`** — the React PWA (`features/`, `sync/`, `db/`, `hooks/`,
  `components/`), plus a separate `admin/` SPA entry.
- **`src/sw/`** — service worker registration and app-shell precache. Authenticated
  API responses are not cached by URL. Mechanical declarations needed offline
  arrive with character cursor rows and persist in Dexie. It never caches mutations or replays sync ops —
  outbox replay is page-orchestrator territory (`src/sw/registerSW.ts`).
  It also owns **update discovery** — see below.

### Stale-build discovery

`registerType: 'autoUpdate'` only means a newly installed worker skips waiting;
it does **not** reload the page, and the browser only looks for a new worker on
a navigation. This app is a SPA whose router never navigates, so a tab left
open for days would keep running the JS it booted with — against freshly
precached assets — and never say so.

`registerSwLifecycle()` therefore polls `registration.update()` every
`SW_UPDATE_POLL_MS` (1h) and on focus / visibility / `online`, throttled to one
check per 5 minutes. It resolves its registration via `getRegistration()` and
falls back to `navigator.serviceWorker.ready`: on a **first visit** there is no
registration when this module runs (vite-plugin-pwa registers the worker on the
window `load` event), so keying off `getRegistration()` alone would leave that
tab with no timer and no listeners for the rest of its life. `ready` simply
stays pending when the app runs without a service worker (dev), which is the
correct no-op. When a new worker reaches `installed` **and the page is
already controlled** (so a first-ever install isn't mistaken for an update), or
when a worker installed by another tab is found parked in `registration.waiting`
at startup, or when one is found **already installing** at startup (a
navigation-triggered update can begin before the async registration lookup
resolves, firing `updatefound` with no listener attached and leaving `waiting`
still null — once autoUpdate activates it, no later `update()` call can recreate
the lost event), it dispatches `gpc:sw-update-ready` with a `reload()` callback
and latches it in `getPendingSwUpdate()` — the latch matters because
`registerSwLifecycle()` runs at module load in `main.tsx`, before React mounts.

`SwUpdatePrompt` (mounted inside `<ToastProvider>`, outside the router so it
survives navigation) turns that into a **persistent toast with a Reload
action**. The reload is always the user's call: never automatic, since swapping
the running bundle mid-edit is worse than being one build behind.

Dismissing the prompt calls `dismissPendingSwUpdate()`, which drops the
outstanding announcement so polling resumes — `checkForUpdate` short-circuits
while one is pending, so without this a single dismissal would latch the tab
closed against every future release. The *announced worker* is remembered
separately, so polling won't re-nag about the same build while a genuinely
newer one still gets through.

**User-controlled update for an incompatible build.** When the server refuses the build's
sync protocol (HTTP 426 from `/sync/*`, see [offline-sync.md](offline-sync.md#sync-protocol-version)),
the orchestrator pauses sync and calls `requestClientUpdate()`. It latches and
dispatches the same `gpc:sw-update-ready` callback as normal updates, so the
persistent toast always offers **Reload**. Repeated rejections do not stack
prompts. Detection, elapsed time, focus changes, input blur and worker activation
never reload the page. Only clicking Reload runs `registration.update()`,
activates the newest worker with `SKIP_WAITING`, waits for any focused editor's
blur commit to settle, and reloads. Queued edits remain intact while the user
continues working; sync stays paused until the user loads a compatible build.

## Request lifecycle

1. **Routing/validation.** Every route is declared with `createRoute` from
   `@hono/zod-openapi` (`AGENTS.md` — "OpenAPI is the contract"). Request params
   and bodies are validated by Zod before the handler runs; the same schemas are
   reused client-side. CI (`openapi:check`) fails on drift between the live
   routes and `docs/openapi.json`, so the emitted contract can't silently rot.
2. **Auth middleware.** `requireActiveUser` (`auth/middleware.ts`) resolves a
   bearer token — either a JWT access token or a `gpc_`-prefixed API key — into
   `c.get('user')`, and rejects suspended users. The same middleware has two
   other policies: `requireUser` allows suspended users, while `requireActiveJwt`
   requires an active JWT and refuses trusted internal execution. The WS channel authenticates
   via `?token=` query string because the browser WebSocket API can't set
   headers. If Bun declines an authenticated upgrade (including a disconnect
   during authentication), `/sync/ws` completes with HTTP 400 rather than
   falling through or reporting an internal error.
   `/mcp` resolves a scoped, audience-bound OAuth access token and
   supplies the same actor through a private Request identity capability.
   Before any of this, the guest gate (`services/preview/guestAccess.ts`) refuses
   every request carrying a read-only guest preview token unless it is on the
   guest read allow-list; see [preview-mode.md](preview-mode.md).
3. **Authorization.** Centralized helpers in `auth/permissions.ts`
   (`loadCampaignOr403`, `requireCampaignOwner/Admin/Member`,
   `loadCharacterOr403`, `assertWrite`, `requireSuperuser`) are the single
   source of permission truth — handlers call these rather than re-checking
   inline.
4. **Write path + audit.** All DB writes run inside
   `withAudit(actorId, batchId, fn)` (`db/auditContext.ts`), which opens a
   transaction and sets transaction-local `app.actor_id` / `app.batch_id` GUCs
   so DB triggers can attribute the change. Sync writes use `dispatchOperation()` in `services/syncDispatch.ts`;
   character and campaign REST routes also write using shared services and
   their own handlers. Both paths wrap in `withAudit`.
   In `routes/characterSubResources.ts`, `registerLinkedChild` gives traits,
   skills, spells, languages and techniques the same create, patch and delete
   lifecycle. It uses `services/characterChildren.ts` with the sync dispatcher.
   Each resource keeps its request schemas, insert projection and public errors.
   Inventory and combat have their own containment and state rules.
   Delegated mutations add a durable idempotency reservation and response in
   the same outer transaction and set OAuth client/grant audit provenance.
5. **Response / propagation.** Shared mutation middleware takes pre/post access
   snapshots and emits post-commit WebSocket `sync_invalidate` nudges for REST
   and delegated writes so every affected viewer pulls sooner.

## Library pricing and source editions

`shared/schemas/campaignLibrary.ts` defines each section's create, update and
output schemas in `LIBRARY_SCHEMAS`. The editor, text parser, server and OpenAPI
use those schemas. `server/db/librarySections.ts` binds sections to tables for
graph reads and CRUD. `routes/campaignLibraryEntities.ts` keeps the per-section
mappers, natural keys and ordering. The list, YAML export and build catalog
share the same viewer filter; owner-only validation reads the full graph.
YAML import and the Sample seed merge content through the same writer. Book
aliases resolve before content is saved, and omitted sections still differ
from explicit empty lists in replace mode.

The shared pure TypeScript calculation engine evaluates bounded declarative graphs with exact decimal arithmetic. Sources and modifiers join the existing library registry; campaign-scoped sourcebook UUID foreign keys keep live relationships independent of publication labels, while YAML translates portable keys at its boundary; metadata identifies canonical concepts and source editions independently of display names. Character pricing snapshots are immutable until explicit re-resolution, unlike live mechanics refresh. Typed rules, source evidence and snapshots are catalogued in [json-fields.md](json-fields.md). Full semantics and migration details: [library-calculation-rules.md](library-calculation-rules.md).

## Data model (Postgres 18)

**Postgres 18 only** — no SQLite, no other backend (`AGENTS.md` — "Postgres 18
only"). IDs are `uuidv7()` server-defaults; never generate UUIDs in the write
path except the deliberate speculative-create case (see offline-sync.md S7).
Schema is Drizzle (`src/server/db/schema.ts`). Migrations under
`src/server/db/migrations/` are **mixed**: drizzle-kit generates the plain
schema migrations (`db:generate`), while the trigger/sequence migrations
(`0002`, `0003`, `0004`, `0013`) are **hand-written SQL** — trigger logic is
not auto-generated by drizzle-kit. Every later migration that adds a syncable
table repeats that trigger set by hand (`bump_revision_trg`,
`record_tombstone_trg` for character-family children, `record_history_trg`);
see `0026_languages.sql` for the current template.

Tables (grouped):

- **Identity/auth**: `users` (including the CHECK-constrained `dark_theme` /
  `light_theme` palette preferences, validated `notification_preferences`, and
  the default-off `experimental_mcp_ui` account opt-in),
  `passkey_credentials`, `passkey_challenges`,
  `refresh_tokens`, `password_reset_tokens`, `api_keys`, and durable
  `auth_rate_limits` counters. Registration consumes a source-IP bucket only.
  Password login consumes a source-IP bucket before hashing; failed password
  checks also consume a normalized-account bucket shared across source IPs.
  Successful logins do not consume that account bucket. Password-reset and
  passkey-login challenge requests retain source and normalized-account budgets.
  Source checks run first; a blocked source never consumes account buckets.
  The counters are shared through Postgres, reset after their fixed window,
  and expired rows are deleted during subsequent limiter requests. Throttling
  returns JSON `429` with a `Retry-After` header. Source addresses come from
  Bun's server binding or Vite's incoming socket, with an `unknown` bucket
  when no peer is available; client-supplied `X-Gpc-Client-Ip` is ignored.
  `TRUST_PROXY` defaults true in production and false elsewhere. Trusted
  deployments use the final `X-Forwarded-For` hop from a proxy that appends or
  overwrites it with the verified peer;
  missing forwarding headers fall back to the socket peer. Expose the app only
  behind the trusted proxy or explicitly disable trust for direct hosting.
  The Bun fetch handler preserves its original Request and server binding so
  WebSocket upgrades continue to work.
  Access and refresh JWTs also carry the user's server-checked authentication
  version. Password changes and recovery increment it to reject every older
  JWT. Refresh rotation preserves the original primary-authentication time;
  passkey and API-key creation require that time to be no more than ten minutes
  old. Recovery revokes API keys and removes passkeys, leaving the new password
  as the account's sole credential. Refresh rows form token families. Rotation
  consumes the parent and inserts one descendant atomically; the same client
  request id can recover a lost response for 30 seconds, while conflicting or
  late reuse revokes every still-active token in the family.
- **Campaigns**: `campaigns`, `campaign_memberships`, `campaign_invitations`,
  `notifications`, `notification_history_queue`, `notification_email_queue`.
  Notification queues are processed within the same Bun server; see
  [notifications.md](notifications.md).
- **Characters (sync-backed)**: `characters`, `character_traits`,
  `character_skills`, `inventory_items` (self-FK for nesting),
  `character_spells`, `character_languages`, `character_techniques`,
  `character_loadouts`, `combat_states` (1:1 by `character_id`).
  `characters.last_equipment_switch` holds the latest loadout switch (see
  [equipment-loadouts.md](equipment-loadouts.md)).
- **Campaign content**: `campaign_library_sources`, `campaign_library_modifiers`, `adventure_log_entries`, `campaign_library_traits`,
  `campaign_library_skills`, `campaign_library_spells`,
  `campaign_library_items`, `campaign_library_languages`,
  `campaign_library_techniques`, `campaign_library_styles`,
  `campaign_library_enchantments`, the sync-backed group gear pool
  `campaign_shared_items` (see
  [campaign-content-sharing.md](campaign-content-sharing.md#group-gear)), plus
  online-only live-session `encounters`, `encounter_combatants`, and
  `encounter_effects`.
  `campaign_library_skills.specialization_policy` is JSONB validated by the
  shared discriminated-union schema; it stores free-form/catalog requirements
  and per-specialty rule overrides.
  Skill definitions also persist validated JSONB TL policies, recursive
  prerequisite expressions, defaults with three-valued conditions, and
  natural-name group/tag selectors. `domain/skillRules.ts` is the pure shared
  evaluator used by authoritative REST/sync writes and offline character detail.
  Enchantment definitions persist typed applicability, effect/level declarations,
  tags, and stacking policy. Item references carry the live definition UUID plus
  a revisioned owned snapshot; `domain/itemEnchantments.ts` resolves that snapshot
  identically in server and browser character-detail builds.
- **Sync/audit infra**: `entity_tombstones` (deletes for cursor backfill),
  `entity_history` (append-only audit log).

Key PG18 / trigger machinery, layered by migration:

- `bump_revision()` BEFORE-UPDATE trigger + a **shared `revisions_seq`**
  (migrations `0002`/`0004`) — gives every syncable row a global revision.
  Migration `0040` routes live-row defaults, updates, tombstones, and history
  through `next_sync_revision()`, which takes one transaction-scoped advisory
  lock before allocating. Transactions therefore become visible in revision
  order and a cursor cannot advance past an older uncommitted write.
- `record_*_tombstone()` AFTER-DELETE triggers (`0003`/`0004`) — deletes leave
  tombstones so `/sync/cursor` can tell a client to drop a row it no longer has
  access to.
- `record_history()` AFTER INSERT/UPDATE/DELETE triggers (`0013`) — the audit
  log; see [history-tracking.md](history-tracking.md).

## Client architecture

- **Router** (`src/client/main.tsx`): public auth routes + an authenticated
  shell (`RequireAuth` → `App`) wrapping the feature routes. TanStack Query
  provider + a `ToastProvider` wrap the tree.
- **Local-first data layer**: the UI reads from Dexie via `useLiveQuery` and
  writes through the outbox; the sync orchestrator is a long-lived singleton.
  This is the heart of the app — see [offline-sync.md](offline-sync.md).
- **Online-only surfaces** (adventure log, invitations, notifications,
  settings, admin, campaign encounters, and the library YAML import) use
  TanStack Query directly against the HTTP
  API. Query hashes include the current token-session id. Both the PWA and admin
  entry mount `SessionQueryCacheBoundary`, which cancels and clears all query and
  mutation state whenever login identity changes locally or in another tab.
  Authenticated HTTP responses are also session-fenced before parsing, so a late
  old-account response cannot repopulate the new session's cache. Default query
  options: `staleTime: 30s`, no refetch-on-focus, one retry.
- **Encounters** use query keys scoped by campaign/encounter. The existing WS
  subscriber dispatches `encounter_invalidate` frames to that query cache; the
   frame contains no combat data. The `soloEncounters` store (introduced in
   application schema version 6, currently schema version 23), keyed by
   `characterId`, is explicitly device-only and is included in the logout purge.
- **Shared data tables**: `components/ui/Table.tsx` owns exact-value column
  filtering and browser-only preferences. `TableHeader` extends sort interactions;
  `TableBody` / `TableRow` receive semantic `filterValues` rather than reading cell
  or editor DOM. `filterRows` supplies complete value options when mounted rows are
  limited by search/folding. Grouped details stay mounted while filtered. Table
  identity scopes storage and resets state when the owning entity changes.
  `filterable={false}` disables the default behavior per table/header; utility
  headers use ordinary `th`. Source guards require future data tables to use the
  framework. Admin pagination applies filters to the current fetched page.
  On the sheet, `RankedEntryTable` shares the skills and traits browsing
  layout, and `PointEntryTable` shares the language and technique row editors.
  `SheetCreationControls` owns the common add and discard interaction; each
  section still defines its own fields, calculations and save payload.
- **Draft inputs**: `useDraftField.ts` is the canonical draft-on-blur hook (do
  not fork it). It queues same-field edits, per-field syncs from the server only
  when clean, and fires toast+flash on rollback.
- **Admin** is a **separate Vite entry** (`src/client/admin/`) so admin code
  never ships in the player bundle (`AGENTS.md` — "No instance admin in the
  PWA"). Header links to `/admin/*` are hard `<a>` anchors, not SPA `Link`s, to
  cross the bundle boundary.
  `AdminRequireAuth` subscribes to session changes and redirects signed-out users
  to `/admin/login`; sign-in restores the requested admin route. It does not mount
  the player's `SyncProvider` or `SyncBootstrapGate`, so admin access never waits
  for a player-data download or starts the outbox/cursor/WebSocket subsystem.

The same Bun process schedules the nightly sweeps at 03:00 UTC with an unreferenced
wall-clock timeout (`services/nightlyMaintenance.ts`): due-account purges
(`services/userPurge.ts`) and the recycle-bin purge of characters and campaigns
binned for 30 days (`services/recycleBin.ts`, [recycle-bin.md](recycle-bin.md)).
Creating an app in the test environment does not start it. A PostgreSQL transaction advisory lock serializes sweep workers,
which also delete expired `refresh_tokens` using an indexed expiry cutoff even
when no accounts are due. Unexpired revoked rotation ancestors are retained for
idempotent refresh retries and replay detection.
Audited per-account transactions contain failures. Each account commits separately
so the sync revision fence is released between accounts. Accounts are locked and their
suspension/deadline rechecked before deletion. Owned campaigns use the same library
detachment behavior as ordinary campaign deletion, preserving other players' paid
mechanics. Explicit deletion resolves campaign-owner and encounter-effect RESTRICT
references; other user dependencies cascade. Audit/tombstone triggers remain active,
surviving campaign projections advance and invalidations publish after commit.
Unattached media is reclaimed by existing media maintenance. A stopped server misses
the nightly run; overdue accounts run on the next night after startup.

## Testing & CI

- `bun run test` — server + shared unit/integration
  (`sync.test.ts`, `syncDispatch.test.ts`, `historyTriggers.test.ts`, and the
  domain math suites). Server tests hit a real Postgres. Live-Postgres suites
  share `src/server/testConfig.ts`: they use `DATABASE_URL` when provided
  (Compose app container: `db:5432`) and otherwise default to the CI/host URL
  at `localhost:5432`. Non-auth route suites use fresh synthetic actors from
  `src/server/testFixtures.ts`, sharing one real password hash while exercising
  normal JWT authorization. OAuth cases reuse an app only for identical configuration;
  distinct configurations and startup tests retain separate app construction.
- `bun run test:client` — client component/hook tests (happy-dom DOM environment;
  `fake-indexeddb` for Dexie). Pure helper/source tests opt into Node with a
  `// @vitest-environment node` first line and skip the browser setup. Browser tests retain per-file isolation and
  `src/test/setupBrowser.ts` cleanup; timer-specific cases advance controlled clocks
  while leaving IndexedDB completion real. The development Compose `client-tests`
  profile runs these under Node 22; the Bun-only app container's `node`
  fallback is incompatible with Vitest and must not be used to claim a
  passing client suite. Zero discovered tests fail the full-suite command.
  A one-shot `deps` service fills the project-local dependency volume from the
  frozen lockfile; it runs in parallel with PostgreSQL startup, and client
  tests depend only on `deps`, so they do not boot PostgreSQL.
- `playwright test` — end-to-end. Broad local passes use the built app: run
  `bun run build` then `bun run test:e2e:built`, with the checkout's database/public
  origin configured and no other server on that port. Generic
  `PLAYWRIGHT_START_SERVER`/`PLAYWRIGHT_BUILT_SERVER` and the legacy MCP flags
  control managed server startup; externally managed candidate runs remain supported.
  Managed built runs set `ENVIRONMENT=test` so the compiled entry serves the built
  client; externally managed servers must use test or production mode as appropriate.
  The broad command first runs the idempotent standard `db:seed`, providing Sample
  and Lantern Coast fixtures without resetting the database or existing Lantern
  play state. `scripts/start-built-test-server.ts` runs the compiled server and the
  real notification worker in one Bun process so background-delivery browser checks
  work despite ordinary test-mode servers intentionally disabling maintenance.
  Built acceptance defaults to one browser worker because legacy scenarios mutate
  shared seeded actors; independent focused scenarios can explicitly select more.
  The MCP seed acceptance, integration suites and browser suites share one worktree
  database and run serially. Independent responsive scenarios reuse a worker-specific
  synthetic actor but retain fresh token sessions, browser contexts and entity rows.
  `PLAYWRIGHT_REVIEW_ARTIFACTS=1` enables success screenshots for required visual
  review; default runs retain failure screenshots and all geometry/UI assertions.
  Its configuration checks runtime `TMPDIR`
  permissions and a real write before Chromium starts, so an inaccessible
  shared-memory directory fails immediately. Docker browser runs use a writable
  worktree-specific disk volume. Server/shared integration tests and OAuth/MCP
  browser tests run serially when they share a database because configured-client
  reconciliation changes global OAuth state.
- `bun run check` = `lint` (Biome) + `typecheck` (`tsc --build`) + `bun test`
  (**server + shared only**) + OpenAPI/MCP contract checks. It does **not**
  run the client vitest or Playwright suites — run those separately for client
  changes. This is the baseline gate before finishing a change.
- `bun run test:acceptance:mcp-seed` — the complete authenticated Lantern Coast
  MCP/REST graph comparison in `tests/acceptance/lantern-coast-mcp.test.ts`. It is
  outside normal server/shared discovery and CI. Agents must run it before
  opening a PR or pushing code changes to that PR, recording the tested
  commit and result in the PR validation evidence. It retains the production MCP
  rate budget, real commits, full graph assertions and audit provenance; focused
  MCP parity and OAuth tests remain in CI.
- Per-PR GitHub CI runs lint, typechecking, server/shared tests, client tests,
  contract drift checks, and the production build. Server/build and Node 22 client
  jobs run independently; only the server job starts PostgreSQL. The existing
  required `build` check aggregates both and fails for failure, cancellation or
  skipped jobs. It deliberately does not
  install Playwright or a browser. PR authors run relevant browser automation
  locally. The heavyweight delegated OAuth/MCP/offline Chromium acceptance is a
  mandatory named-image promotion gate: it runs against the selected source
  image and must pass before any version tag, image alias, or GitHub Release is
  created.
  `scripts/release-image.sh` resolves the source once to a SHA-256 digest, pulls
  that digest and checks its OCI revision label against the release checkout.
  Migration, the candidate server and image alias publication all use the same
  pinned reference. Promotion currently accepts only one linux/amd64 runnable
  image (plus attestations); additional platforms need their own acceptance.
- Test commands save native Bun JUnit case durations and command wall-time JSON,
  Vitest case/file JSON and command wall time, and Playwright JSON in
  `.local/test-results/` (override `TEST_RESULTS_DIR` or
  `PLAYWRIGHT_JSON_OUTPUT_FILE`). CI uploads server/client reports on success or
  failure. Compare wall time separately from accumulated case/worker durations;
  explicit reporter flags remain available for focused client diagnostics. These
  artifacts remain excluded from Git and Docker build contexts.
- **Guard tests** enforce the extension invariants: `historyTriggers.test.ts`
  (every syncable table has a history trigger), `auditContext.test.ts` (no bare
  `getDb().insert/update/delete` in mutating route files). A forgotten step in
  the sync/history checklists fails CI.

## Configuration

- `src/server/config.ts` reads env (JWT secret ≥ 32 chars, DB URL, CORS
  origins, Resend key, environment, shutdown grace period). `.env.example`
  documents the surface.
- Seed: `bun run db:seed` (`src/server/db/seed.ts`) refreshes the Sample
  campaign library and creates the populated Lantern Coast fixture once.
  `seeds/lanternCoast.ts` uses the normal in-process API handlers for validated,
  audited campaign/character writes and owned library snapshots. The standard
  seed is atomic and advisory-lock serialized; Lantern identity is owner/name,
  and reruns preserve its play state. A fresh seed completes in seconds and exits.
  Fresh Lantern content includes 26 items
  with legal layered loadouts, typed/directional protection, multiple weapon modes
  and functional Power-15 enchantments. Ordinary adventuring skills and traits
  underpin the lighthouse mystery; linked equipment and racial training use
  those same skills. There are 30 traits, 48 skills, 16 spells, seven techniques,
  three styles, five languages, four modifiers and three races (two templates,
  one with a complete variant and one with an alternate form, plus an additive
  lens). The Trail Scout build template offers a choice of Bow or Broadsword.
  Six sheets with 12–15 skills and 6–8 traits
  each spend all but the six recently awarded points; three carry races. Five shared
  logs and three private entries per character. Optional portraits and a cover are
  uploaded through the normal media API from `bootstrap/lantern_coast_art/` when those
  files exist and media storage is enabled. `db:seed:lantern:refresh` is an explicit,
  conservative one-time upgrade of recognized older defaults. Existing player
  campaigns keep their original rules: only a fresh seed or a rebuilt guest
  preview gets the revised skills, traits and prices. The legacy refresh compares
  saved fields with the previous fixture, preserves edits/deleted older entries and
  play state, and skips missing or ambiguous characters. Revision 3 enriches only
  equipment in campaigns already at revision 2, preserving later skill/journal
  deletions. Revision 4 (`lanternCoastContentV4.ts`) compares against
  `lanternCoastV3Text.json`: it adds missing new definitions, replaces library and
  owned trait/skill copy, attributes, purchase points and appearance only where they
  still equal V3, and assigns races only to characters still on the Human default. Equipment facets
  are compared against the public synthetic V2 baseline; blank seeded item Power
  is completed while manual values survive. All writes
  use the normal validated APIs. Internal `demo_seed_updates` markers are written
  in the same transaction and prevent repeated refreshes from restoring later
  deletions; this bookkeeping table is not a syncable user entity. See [the seed guide](../../bootstrap/README.md)
  for fixture coverage, account credentials, and isolation tests.
- Guest preview: by default the server provisions a read-only copy of the
  Lantern Coast at startup under credential-less system accounts (`users.system_role`)
  and accepts guest sessions. Set `PREVIEW_MODE_ENABLED=false` to disable it. `bun run
  db:seed:preview` runs the same provisioning by hand. See
  [preview-mode.md](preview-mode.md).

## Active effects and skill procedures

The owner-controlled `experimentalActiveEffects` boolean defaults false, including
for existing campaigns. Shared detail builders gate active instances; UI reads the synced campaign preference. Disabled data remains stored,
with shared instance and dedicated definition writes gated across REST, sync
and MCP. Situations, manual stat modifiers and skill procedures are independent.

Campaign active-effect definitions use the generic library factory and an audited
Postgres table. Character instances use the root `active_effects` JSONB field and
its existing outbox/history lifecycle; validated read/modify/write transactions
retain concurrent local gestures. Skill procedures are JSONB on library skills and
part of their owned mechanics snapshots. All calculation is shared pure TypeScript.
See [active-effects-skill-procedures.md](active-effects-skill-procedures.md).

Adventure-log awards update the read-only `characters.earned_points` scalar in the log
write’s audited transaction. Full cursor rows carry this value into Dexie; the shared
detail builder adds it to the campaign starting target for cap, unspent points, and
warnings. No new sync entity/store is needed. `adventureLogAwards.ts` handles roster
snapshotting, authorization, delta updates, locks, and post-commit WS nudges.

## Optional image storage

Production portrait and cover bytes live in private S3-compatible storage, shared
by all app replicas. Development/test defaults to a local `.local/media` adapter
when no S3 connection is configured; local storage is rejected in production.
`media_assets` and `media_counters` hold metadata/reservations only.
Parent UUID fields `characters.portrait_asset_id` and `campaigns.cover_asset_id`
use existing revision/history infrastructure. `users.media_uploads_disabled` is
an operator control. Short database leases coordinate processing and cleanup;
object I/O happens outside audit transactions. Sharp emits sanitized WebP variants
and the same Bun process serves public immutable URLs, with optional CDN caching.
Garage's single-node Compose overlay can use Unraid bind-mounted storage; it does
not add an application service or put blobs in PostgreSQL. See
[media-uploads.md](media-uploads.md) and [../media-storage.md](../media-storage.md).

## Racial templates

Racial templates live in `campaign_library_races` (migration 0067), while `characters.race` stores one authoritative owned purchase. The shared race schema/domain and character detail builder drive both server and local calculations; no live library query is required to calculate an owned race. See [races.md](races.md).

## Observability

The production server optionally exports OpenTelemetry metrics, server request spans and structured application, authentication, email and activity events via OTLP. The SDK starts only when `SUNBOLT_OTEL_ENABLED=true` and flushes on graceful shutdown. Instrumentation avoids request URLs, bodies and identifiers in metric labels. Scope and Alloy configuration are documented in [observability.md](../observability.md).
