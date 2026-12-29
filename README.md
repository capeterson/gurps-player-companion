# Sunbolt

*A GURPS 4th edition companion.*

**Your character sheet, combat companion, and campaign notebook — at the table or on the go.**

Keep your GURPS 4e characters ready for the next session. Roll attacks, see where your armor protects you, track spells and equipment, and share a campaign with your group. Choose Heliolance or Daybreak Lens for light mode, or Corona Obsidian for dark mode. Install the app on your phone, tablet, or desktop to keep character edits available offline.

To install on Android, open the app in Chrome and use **Install app** from the
browser menu (the wording varies by browser). Open your characters online once
before relying on offline access. After an artwork update is deployed, open the
installed app online and accept **Review app update** if Chrome offers it.
Only reinstall after all pending edits and images have synced; uninstalling can
remove device-local data. [Chrome's app-update behavior](https://developer.chrome.com/blog/improvements-to-web-app-updates)
explains why an existing installation can retain its previous icon.

**[Play on the official hosted instance → gurps.abundant.zip](https://gurps.abundant.zip)**

![Desktop armor view showing selectable body locations, torso DR 8 from layered armor, and active defenses.](public/screenshots/armor-desktop.png)

*Choose a hit location on the armor diagram to see its protection, defense bonuses, and incoming-damage options.*

## Try without an account

Choose **Try without an account** on the home page to explore The Lantern Coast.
Meet the six adventurers, open Mira Ashfall’s sheet to inspect Research and
Magery, or compare Kestrel Vale’s loadouts in Inventory. The adventure log,
campaign library and encounter are open to browse. The sample is read-only;
**Create your account** leaves the preview to start your own game.

## Keep the game moving

- **Combat at your fingertips.** Adjust HP and FP, choose maneuvers, record posture and conditions, and roll weapon attacks, damage, Dodge, Parry, or Block from the same sheet.
- **See what stops a hit.** Explore graphical armor coverage by location and damage type, including innate protection and enchantments. The incoming-damage helper previews penetration, wounding modifiers, and injury before you apply HP loss.
- **Roll with context.** Tap skill and spell levels to open the roller, add situational modifiers, and use hit-location or ranged-attack presets. Revisit recent rolls in the character’s device-local roll history.
- **Keep temporary bonuses separate.** Record temporary modifiers without changing permanent attributes or character points.

| Combat on your phone | Resolve incoming damage |
| --- | --- |
| ![Mobile combat sheet with HP and FP controls, a weapon attack list, and the section navigation button.](public/screenshots/combat-mobile.png) | ![Mobile incoming-damage dialog showing 10 cutting damage against torso DR 8 yielding 3 injury.](public/screenshots/damage-mobile.png) |

## A character sheet that does the bookkeeping

Build out attributes, advantages, disadvantages, quirks, skills, techniques, languages, and spells. Derived stats, skill levels, a live point ledger, and campaign-limit warnings help you keep the numbers straight.

![Kestrel Vale’s skill list with training costs and roll targets.](public/screenshots/skills-desktop.png)

- **Build from a template.** Choose a campaign starting package and review the point cost before adding it to your sheet.
- **Skills with room for your campaign.** Specializations, defaults, prerequisites, contextual modifiers, and authored skill actions keep the relevant rules beside the roll.
- **Magic with resources attached.** Track spell costs and maintenance, allocate casting energy, and manage powerstones and magic items.
- **Equipment that matters.** Organize nested containers with drag-and-drop, filter your pack, and track weight, cost, encumbrance, weapon modes, armor, and mechanical enchantments.
- **Loadouts.** Compare weight and Move before equipping a saved set, then switch back with Restore Last Equipped.
- **Portraits and campaign covers.** With optional object storage enabled, choose images online or offline; uploads queue on your device. Images use public links and persistent browser caching.
- **Notes and a change history.** Keep character notes in a rich text or Markdown editor and review saved changes in the History tab.

![Desktop inventory with equipped weapons, worn armor, and supplies organized in a nested trail pack.](public/screenshots/inventory-desktop.png)

## Bring your campaign together

Invite your players, set campaign point limits, tech level, mana, and house rules, and decide who can see full character sheets. GMs and managers get a party dashboard for checking characters during play; optional GM editing lets them help with player sheets.

Build a shared library of traits, skills, spells, items, enchantments, and active effects. Portable YAML import/export lets you reuse campaign content, including languages, techniques, and styles. Record adventures with formatted session notes, locations, points gained (for all characters or a selected subset), and campaign-wide or private visibility.

![Desktop campaign overview for The Lantern Coast, with its six-character roster, rules, and adventure-log navigation.](public/screenshots/campaign-desktop.png)

An **experimental turn tracker**, enabled in campaign settings, adds PC/NPC turn order and timed effects. A character also gets a personal initiative scratchpad when that setting is enabled.

## Keep playing when the connection drops

Once you have signed in and synced your characters, character-sheet edits save on your device first and sync when the connection returns. That includes traits, skills, spells, languages, techniques, inventory, and combat state. The sync indicator shows pending work and explains problems when a change needs attention.

Install the app from your browser for quick access. Campaign administration, adventure logs, invitations, and the shared encounter tracker require an internet connection.

## Connect your assistant

Connect a compatible MCP assistant to **`https://gurps.abundant.zip/mcp`** to work with your characters and campaigns. Approve its read, write, or management permissions through your account, and revoke access at any time in **Settings → Connected apps**. See the [MCP guide](docs/specs/mcp-agent-access.md) for client and protocol details.

*Screenshots use fictional demo characters and campaign content from the current app. [Capture details](docs/screenshots/README.md).*

---

## Set up and run your own instance

You only need **Docker with Docker Compose** on the host. Bun and PostgreSQL 18 run in containers.

### Local development

```sh
git clone https://github.com/capeterson/gurps-player-companion.git
cd gurps-player-companion
docker compose -f docker-compose.dev.yml up --build
```

Open **[http://localhost:3001](http://localhost:3001)** and create an account. The development Compose file supplies development credentials, installs dependencies in a shared volume, applies migrations, and starts the app with hot reload. No `.env` is required for this path.

For a Git worktree or another checkout on the same host, use the wrapper so
Compose gets a stable project name and separate host ports derived from that
checkout's path:

```sh
./scripts/dev-worktree.sh info
./scripts/dev-worktree.sh up -d --build
```

`info` prints the app URL and Postgres port for that worktree.
`GPC_APP_PORT` and `GPC_DB_PORT` can override the derived ports if either
is occupied. Pass other Compose commands through the same wrapper, including
`logs`, `exec`, and `down`, so they affect only that worktree's stack.

| Service | Local address / behavior |
| --- | --- |
| App and API | `http://localhost:3001`; container port `3001`. |
| PostgreSQL 18 | `localhost:5434`; database/user/password are `gurps`; container port `5432`. |
| Dependencies | One-shot `deps` service installs from the frozen lockfile in `bun_modules`, in parallel with database startup. |
| Migrations | One-shot `migrate` service waits for dependencies and a healthy database; the app waits for it to succeed. |
| Client tests | Optional `client-tests` service uses Node 22 and the same dependency volume; it starts without PostgreSQL. |

The default development Compose project is named `nimble-rocket-29ef18d6`;
the worktree wrapper gives each checkout its own name. Its `db_data_dev`
volume persists the database, and `bun_modules` holds dependencies.

Useful commands:

```sh
# Seed Sample plus The Lantern Coast and its six playable demo characters.
docker compose -f docker-compose.dev.yml run --rm migrate bun run db:seed

# Follow app logs.
docker compose -f docker-compose.dev.yml logs -f app

# Open a database shell.
docker compose -f docker-compose.dev.yml exec db psql -U gurps gurps

# Stop the stack and keep its data.
docker compose -f docker-compose.dev.yml down
```

The optional seed includes **Kestrel Vale, Mira Ashfall, Bram Stonebridge, Iona Reedwake, Sable Fenwick, and Orin Bellstrand**, each with 12–15 skills and 6–8 traits. Its original coastal catalog has 30 traits and 48 skills, linked equipment and magic, five shared session logs, three private journal entries per character, and an encounter. See the [seed guide](bootstrap/README.md) for credentials, mechanics and repeat-run behavior. Adding `-v` to `down` deletes the development database and dependency volumes.

After migrations, `bun run db:seed:lantern:refresh` conservatively enriches a recognized older demo once, preserving player edits and play state. In a worktree, run it through `./scripts/dev-worktree.sh run --rm migrate bun run db:seed:lantern:refresh`. Ordinary seed reruns continue to preserve existing Lantern campaigns.

### Production / self-hosting

Copy the environment example, generate a signing key, and edit `.env`:

```sh
cp .env.example .env
openssl rand -hex 32
```

Replace `JWT_SECRET` with the generated value. Set `APP_HOSTNAME` to **your own bare public hostname**, such as `gurps.example.com`, without `http://`, `https://`, a port, or a path. The app derives `https://gurps.example.com` in production; the internal `PORT` does not appear in public links. The official hosted instance is `https://gurps.abundant.zip`; a separate deployment should use its own address.

When upgrading, replace the former `APP_BASE_URL=https://gurps.example.com` setting with `APP_HOSTNAME=gurps.example.com`. The old variable is no longer read.

```sh
docker compose -f docker-compose.yml up --build -d
curl -fsS http://localhost:3000/api/v1/healthz
# {"ok":true}
```

Production exposes **port 3000**. The stack builds the app, applies migrations, and starts only after they succeed. Put it behind an HTTPS reverse proxy pointing at port 3000; forward WebSocket upgrades and leave `/api/*`, `/mcp`, `/oauth/*`, and `/.well-known/*` uncached. Keep the `db_data` volume backed up. To update, pull the latest code and rerun the build/start command.

The supplied Compose files set container variables explicitly: `.env` supplies `${...}` substitutions, **not every container setting automatically**. For options not forwarded in the file, add them to the app service’s `environment` in a Compose override and include that override with `-f`. The production file forwards `JWT_SECRET`, `APP_HOSTNAME`, `OAUTH_CLIENTS`, `TRUST_PROXY`, `PREVIEW_MODE_ENABLED`, and the `AUTH_RATE_LIMIT_*` settings; database credentials, ports, token lifetimes, and CORS are fixed in that file unless overridden.

### Environment variables

[`.env.example`](.env.example) is the starting template; [server configuration](src/server/config.ts) validates the following runtime settings.

| Variable | Default / requirement | Purpose |
| --- | --- | --- |
| `ENVIRONMENT` | `development` | `development`, `test`, or `production`. Production disables the API docs UI and live OpenAPI endpoint. Production Compose sets this to `production`. |
| `HOST` | `0.0.0.0` | Server bind address. |
| `PORT` | `3000` | Server listening port. Dev/test also uses it in the derived public URL, so host and container ports must match; dev Compose sets both to `3001` (the worktree wrapper chooses its own port). Production uses HTTPS/443 publicly and can map the internal port separately. |
| `DATABASE_URL` | Required | PostgreSQL 18 connection URL with session state preserved (direct connection or session pooling), required by notification `LISTEN/NOTIFY`. Compose uses `postgres://gurps:gurps@db:5432/gurps`; host tools for the dev database use `localhost:5434`. |
| `JWT_SECRET` | Required; at least 32 characters | Signing secret; placeholders are rejected. Generate with `openssl rand -hex 32`. |
| `JWT_ACCESS_TTL_MINUTES` | `15` | Access-token lifetime in minutes. |
| `JWT_REFRESH_TTL_DAYS` | `14` | Refresh-token lifetime in days. |
| `API_KEY_PEPPER` | Falls back to `JWT_SECRET` | Optional independent API-key HMAC secret, at least 16 characters. |
| `APP_HOSTNAME` | Required in production; `localhost` otherwise | Bare hostname for OAuth, passkeys, redirects, and emailed links. Derives `https://<hostname>` in production and `http://<hostname>:<PORT>` in dev/test. No scheme, port, path, or other URL components. |
| `CORS_ORIGINS` | `[]` | JSON array of allowed origins. Empty means same-origin only; both Compose files set `[]`. |
| `RESEND_API_KEY` | Unset | Enables Resend delivery for password resets and campaign invitations. |
| `RESEND_FROM_EMAIL` | Unset | Sender email for Resend; configure alongside the API key. |
| `RESEND_WEBHOOK_SECRET` | Unset | Signing secret for Resend delivery event callbacks; see [observability](docs/observability.md). |
| `OAUTH_CLIENTS` | `[]` | Optional JSON array of operator-defined public OAuth clients. Supported clients can register/discover themselves without an entry. See `.env.example` for the shape. |
| `TRUST_PROXY` | `true` in production, `false` otherwise | Trust the final forwarded IP/protocol hop behind a trusted edge. Explicitly disable for direct hosting. |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | `600` | Shared public-auth rate-limit window in seconds, from 1 to 86,400. |
| `AUTH_RATE_LIMIT_LOGIN_MAX` | `10` | Login-attempt limit per source IP and failed-login limit per normalized account across IPs, per window. |
| `AUTH_RATE_LIMIT_REGISTER_MAX` | `5` | Registration-attempt limit per source IP per window. |
| `AUTH_RATE_LIMIT_RESET_MAX` | `3` | Password-recovery attempt limit per window. |
| `AUTH_RATE_LIMIT_CHALLENGE_MAX` | `10` | Passkey-challenge attempt limit per window. |
| `AUTH_RATE_LIMIT_GUEST_MAX` | `20` | Guest preview sessions started per source IP per window. |
| `PREVIEW_MODE_ENABLED` | `true` | Offers **Try without an account**. The server provisions an isolated, read-only Lantern Coast campaign at startup and replaces it when the sample changes. Set `false` to disable provisioning and reject all guest sessions, including existing tokens. |
| `SHUTDOWN_GRACE_SECONDS` | `15` | On `SIGTERM`/`SIGINT`, how long (0–120) to let in-flight requests finish before forcing shutdown. Keep the orchestrator's stop timeout longer; Compose uses a 25 s `stop_grace_period`. |

Development HMR uses `VITE_HMR_HOST` (default `localhost`), `VITE_HMR_PORT` (defaults to `PORT`, set to `3001` by dev Compose), and `VITE_HMR_PROTOCOL` (`ws`, or `wss` for TLS). These control the browser’s hot-reload connection, not the public application URL. Test-runner overrides are documented in [playwright.config.ts](playwright.config.ts).

### Development checks and further reading

```sh
docker compose -f docker-compose.dev.yml exec app bun run check
docker compose -f docker-compose.dev.yml --profile test run --rm client-tests
```

The full Lantern Coast MCP recipe has a separate `bun run test:acceptance:mcp-seed`
command. Agents run it before opening a PR or pushing code changes to it;
focused MCP parity/security tests remain in CI. Test commands save timing reports
in `.local/test-results/`. For broad browser checks, build first and use
`bun run test:e2e:built` with the checkout's database and origin configured and no
other server on that port. This command seeds the standard Sample/Lantern Coast
fixtures without resetting existing Lantern play state, then starts the compiled
server with its real notification worker. Set `PLAYWRIGHT_REVIEW_ARTIFACTS=1` for success
screenshots when visually reviewing UI changes; failure screenshots remain on.

The first command runs lint, type checking, server/shared tests, and API/MCP
contract checks. The client test service runs Vitest with Node 22 and fails if
it discovers no tests; the Bun-only app image cannot run this suite correctly.
For a worktree, replace `docker compose -f docker-compose.dev.yml` in these
commands with `./scripts/dev-worktree.sh`. Browser tests use Playwright
against the running dev app; set `PLAYWRIGHT_BASE_URL` to the URL printed by
`info` and see [playwright.config.ts](playwright.config.ts).

Start with the [application overview](docs/specs/overview.md) and [contribution rules](AGENTS.md) before changing code. Detailed implementation notes live in the [architecture](docs/specs/architecture.md), [offline sync](docs/specs/offline-sync.md), [campaign sharing](docs/specs/campaign-content-sharing.md), and [history](docs/specs/history-tracking.md) guides.

### Optional photo storage

Use S3-compatible object storage for character portraits and campaign covers.
The [storage guide](docs/media-storage.md) includes a Garage-on-Unraid Compose
overlay using your existing disks, provider configuration, quotas and off-host
backup/restore procedures. Every app replica shares the bucket; image bytes never
live in PostgreSQL or a production app-server directory. Development and tests
automatically use ignored local storage when S3 is unconfigured; production
rejects that backend. Public immutable URLs
use native browser caching and bounded service-worker caches for offline viewing.
Queued sources can be exported from the sync log before clearing local data.

### Observability

Server owners can enable optional OpenTelemetry export to Grafana Alloy. See the [observability guide](docs/observability.md) for configuration, available signals, and privacy details.
