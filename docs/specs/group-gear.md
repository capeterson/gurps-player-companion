# Group gear

Group gear is one inventory per campaign. It is for unassigned loot, items
waiting to be sold and equipment that changes hands. A library entry describes
an item; a group gear entry represents actual stock. It belongs to no character
and contributes nothing to an individual sheet's carried weight, equipment or
wealth. Value is the recorded cost, not sale proceeds. Removing gear does not
credit anyone with money.

## Access

The owner chooses **Campaign settings → Rules → House rules → General → Enable
group gear**. None and campaigns without a preset start off. J Talisar starts
on, including existing J Talisar campaigns without an explicit setting. Choosing
Custom preserves the effective settings for editing. Disabling the feature hides
its controls and rejects changes, including queued changes; it does not erase
items or history. Re-enabling it reveals the same inventory.

Every member can add, edit and remove items, even without a character. Giving
and taking also require permission to edit the particular character in this
campaign. Sharing a character sheet does not grant editing permission. Giving
shares the item and its notes with the campaign, not the rest of the sheet.
See [campaign sharing](campaign-content-sharing.md#group-gear).

## Moving gear

- Open **Group gear** from the campaign or a character's **Inventory**. The
  latter prefers that character when taking items. Search also finds items
  inside containers. Totals include all bundles regardless of filters, counting
  each item once at its gross weight and value.
- **Add item** records loot directly. Close an unfinished creation and resume
  it later. Use the pencil to change the name, quantity, unit weight, unit
  cost or notes. Reduce quantity for partial sales or consumption; **Remove
  item** removes the entire entry and its contents after confirmation.
- To give gear, select one row in Inventory and choose **Move to → Group gear…**.
  Review what will move, including equipment and affected loadouts. Moving a
  nested container leaves its parent behind. A partial stack stays in place
  with its previous equipment and loadout state.
- **Take** moves gear onto the selected character or into Stashed, with new
  inventory ids. Nothing arrives equipped or in a loadout. The previous
  character's loadouts show missing references for removal or replacement,
  even if that character later takes the item back. Preserved item mechanics travel with the item. Only
  eligible library links still available in this campaign are restored.
- A pool entry has 1–1,000,000 units. Containers with contents and powerstones
  move whole. Up to 500 contained rows travel with their root, preserving their
  hierarchy. A request exceeding available stock fails rather than taking less.

## Convergence and audit

Each transfer is a single [offline operation](offline-sync.md#group-gear) and a
single audited transaction on the server. The server builds a give from the
stored inventory and checks the client's preview for changed notes and contents.
Concurrent takes serialize against the shared entry. They can still take the
requested amount if enough remains, but cannot substitute an edited item.
Removal checks the entire confirmed bundle, including the quantity. A refused
transfer rolls back both sides, explains the failure and pulls current stock. Campaign history
records the pool change; private inventory changes stay in character history.
See [history tracking](history-tracking.md#group-gear) and [interaction design](interaction-design.md#group-gear-table-and-transfers).
