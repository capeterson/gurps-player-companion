# Equipment loadouts

A loadout is a named set of equipment and packing instructions. **Equip** applies it
in one gesture and keeps the prior state as **Last Equipped**. GURPS action economy
(readying, donning) and physical access to a stash are decisions for the table.

## Behaviour

- **Complete** unequips unspecified items in place. **Partial** leaves them alone,
  so changing weapons doesn't require listing every piece of armor. An explicit
  **Unchanged** protects an item from a complete loadout's default.
- **Equip** brings an item onto the player for use. **Carry** brings it onto the
  player without equipping it. **Stash** takes it off the player and optionally
  specifies a named stash. Without a name an existing stash suffices. Merely
  unequipping gear does not remove its weight.
- Containers travel with their contents. Items already in a suitable container
  stay put. An explicit exception travels separately: equipping a sword while
  stashing its pack extracts the sword and leaves the rations inside. Nothing
  stays equipped off the player, even with **Unchanged**. Exhausted items
  aren't moved just to equip them.
- **Switching.** The Inventory toolbar and Combat by Attacks share a switcher.
  It previews carried weight, encumbrance, Move and Dodge and warns about
  exhausted, unavailable and missing items. The player reviews exceptions and
  retrievals from named stashes (including a container's location) before
  switching. A routine switch takes one action. Inventory and the editor
  show how close carried weight is to an encumbrance threshold. Calculation
  blockers take precedence over projections.
- **Restore** names the previous loadout when known, or says **Restore Last
  Equipped**. It returns moved items to their earlier containers and locations,
  restores the previous equipped set, and can toggle back. Invalid, missing or
  cyclic destinations are reported, never forced. When later manual changes
  would be overwritten, review them and choose whether to keep them (default).
  A repeated Equip on an already matching active loadout doesn't erase undo.
  A success notification summarizes the switch; its Restore action is tied to
  that switch only and superseded by the next one.
- **Active loadout.** The switcher names the last applied loadout, emphasized
  when its instructions match and de-emphasized when changed. Its tooltip
  identifies differences with links to inventory entries and counts missing
  references. Unrelated gear does not break a partial match.
- **Manage in Inventory.** Reorder by drag or ArrowUp/ArrowDown on a handle.
  **New loadout** captures current equipment in Complete mode. **New partial
  loadout** starts empty. The pencil opens the inline editor. Changes to the
  name, mode, instructions and stash locations save individually. Filter the
  tree by name, configured items or differences, inspect weights, locations and
  quantities, and assign instructions to visible or selected items together.
  Duplicate a loadout or review an update from current equipment. Missing
  entries remain until explicitly removed or replaced. Deleting a loadout
  leaves its inventory untouched. Read-only viewers cannot switch or edit.
- Limits: names 1–80 characters (duplicates allowed), 50 loadouts per
  character, 1000 instructions per loadout.

## Data model

- `character_loadouts` (migrations 0073, 0079; sync class `character_loadout`,
  Dexie `characterLoadouts`): `name`, `mode` (complete by default), `item_ids`
  (`loadoutItemIds`: UUIDs for Equip, or `{itemId, action, location?, name?}`;
  saved names identify missing gear), `sort_order`
  (double; moves write the midpoint between neighbors, renumbering only when the
  gap is exhausted), with revision, tombstone, history and preview-guard
  triggers.
- `characters.last_equipment_switch` (`equipmentSwitch`): kind, active and
  previous loadout ids and names, `previousEquippedIds` and each changed item's
  `before`/`after` equipped, worn, parent and external location. It is Last
  Equipped, the remembered active loadout and the switch's undo journal.

Planning and validation are pure shared code (`src/shared/domain/loadouts.ts`):
`planLoadoutSwitch`, `planLastEquippedRestore`, `equipmentSwitchProblem`
(every `before` matches, the recorded equipped set is current, parents are
containers of this character, no cycles, nothing equipped off the player),
`loadoutDelta` and ordering helpers.

## Writes

- **PWA.** Loadout create/patch/delete use the outbox. A switch is one patch of
  `lastEquipmentSwitch` planned and applied locally in one Dexie transaction;
  ordering, the S4 cursor guard and rollback are described in
  [offline-sync.md](offline-sync.md#equipment-loadout-switches).
- **Server.** `services/loadouts.ts` serves REST (`routes/characterLoadouts.ts`)
  and the sync dispatcher. Writes take the character's inventory lock, reject
  ids of another character's items, and apply a switch atomically or refuse it
  (an identical replay is acknowledged). REST/MCP equip and restore plan the
  switch on the server.
- **REST/MCP.** `GET/POST /characters/{id}/loadouts`,
  `PATCH/DELETE /characters/{id}/loadouts/{loadoutId}`,
  `POST …/{loadoutId}/equip`, `POST …/restore-last-equipped` (optional
  `preserveChanges=true`); MCP
  `get_character_loadouts` and the `character_loadout` task tool. See
  [mcp-agent-access.md](mcp-agent-access.md#equipment-loadouts).

## Sharing and history

Loadouts and Last Equipped are private sheet data: minimal viewers receive
neither (cursor, minimal sweep, 403 on the list), see
[campaign-content-sharing.md](campaign-content-sharing.md). The guest preview may
read the list. History summarizes loadout edits and folds each switch with its
item changes under "Equipped loadout Melee" / "Restored Last Equipped"; see
[history-tracking.md](history-tracking.md#equipment-loadouts).

## Tests

`shared/domain/loadouts.test.ts`, `routes/characterLoadouts.test.ts` (REST,
sync guards, stale/atomic switch, share gate, history batch), the MCP parity
matrix, `sync/orchestrator.loadouts.test.ts`,
`features/characters/sections/inventory/Loadouts.test.tsx`, and
`tests/e2e/inventory-loadouts.spec.ts` plus the guest preview spec.
