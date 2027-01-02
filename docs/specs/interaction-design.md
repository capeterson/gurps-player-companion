# Design Spec: Interaction Architecture

This document records the shared presentation and editing patterns of the
character sheet. It is a companion to [architecture.md](architecture.md) and
[offline-sync.md](offline-sync.md): presentation controls how users reach their
data, while the local mirror and outbox remain the data path. Languages and
Techniques apply these patterns alongside the Skills and Traits tables.

UI implementation and review starts with the project-local
[application-wide interaction standards](../../.agents/skills/gpc-interaction-standards/SKILL.md) and
[gpc-ui-design skill](../../.agents/skills/gpc-ui-design/SKILL.md), which records
the user's established expectations and lessons from observed regressions.

## Product copy

Labels, table headings and named controls supply routine interaction context.
Sheet editors and collection tables omit captions explaining clicks, sorting,
reordering, field-by-field saving or closing with Done. The same rule applies to
inventory, combat, settings, campaign pages and library authoring: omit filler
introductions and descriptions that repeat an adjacent label or control.

Keep actionable errors, permission and destructive-action warnings, rule limits,
and consequences not apparent from controls, such as replacing a pricing rule.
Routine captions about local storage, condition sources, category behavior,
spell/skill preview workflows and separate cover saves are omitted as well.
Help pages retain substantive guidance without generic introductory filler. Saving indicators,
accessible labels, keyboard shortcut titles, and calculation/source breakdowns
remain available where relevant.

The sync dialog offers **Go offline** / **Go online**, and the header identifies
an intentional pause with a quiet slashed sync orbit. Routine offline connection
failures are absent from activity rows, error banners and retry warnings; queued
edits say **Waiting for connection**. HTTP/validation failures retain their
actionable explanations. Online-only reads use neutral offline availability text
instead of raw connection-error alerts. See [offline-sync.md](offline-sync.md).

App updates always use the existing persistent toast with a **Reload** button.
The page never reloads automatically, including after a sync-protocol rejection;
the user chooses when to interrupt their work. Required updates pause sync and
retain queued edits until that choice. Required and optional updates share one
toast id and **Reload** button; a required update's wording says the app must
update before it can sync, and a later optional update never downgrades it.
Dismissing the toast does not forget a required update: the sync dialog then
replaces **Sync now** with **Reload** (**Reloading…** once pressed) and a short
note, also when the requirement appears while the dialog is open. Queued edits
stay in the outbox until the click.

Toasts announce by severity: failures are `role="alert"` in an assertive live
region, routine success and info messages are `role="status"` in a polite one.
Hover and keyboard focus each pause a toast's auto-dismiss timer, which resumes
with the time left; focus moving between the toast's own buttons keeps it
paused. Pushing a toast with an existing id restarts its countdown instead of
letting the old timer dismiss the replacement.

## Character cards

The Characters listing (also the signed-in home), campaign overview roster, and
GM dashboard use `features/characters/CharacterCard.tsx`. Its shared shell:
portrait/name linked to the sheet, a separate campaign link (`showCampaign`,
off inside the campaign's own pages), and a
single compact ST/DX/IQ/HT line. Long character and campaign names wrap inside
the card. Grid breakpoints remain appropriate to each surrounding page; cards in
the same grid row share their top and bottom edges.

The roster evaluates the local share gate before displaying attributes, so
minimal viewers keep an identity-only card even before the masking sweep runs.
Masked rows awaiting rehydration also omit attribute placeholders. The GM
wrapper supplies effective attributes and appends pools, secondary stats,
conditions and lookup results inside the same shell. Its name link opens a new
tab; missing mechanics show the existing unavailable notice and hide numbers.
Long unspaced names in character change summaries wrap inside the GM activity
feed, including when it appears below the cards on narrow viewports.

## Deleting characters

Character cards on the Characters page carry a `⋯` menu (owners only) with
**Delete…**; the confirmation states that the character goes to the recycle bin and
is permanently deleted after 30 days, and the success toast offers **Undo** for
15 seconds (the countdown pauses on hover or focus). Offline there is no **Undo**:
the toast says the character was deleted on this device, to reconnect to finish,
and that once synced it can be restored from the recycle bin within 30 days. The
Recycle bin lives at `/recycle-bin`, reached from **Recycle bin** in the account
menu and the compact hamburger menu (see [recycle-bin.md](recycle-bin.md)).

## Sharing characters publicly

Owners reach **Share…** from the `⋯` menu on their card on the Characters page,
once the character has synced; the sheet, used for play, has no share control.
It opens a dialog with **Create share link**
and previous links. The dialog explains who can read the sheet before creation.
Active links can be opened or copied and have a separate **Revoke…** action;
the confirmation names the link by creation time and explains that opened
copies remain readable. Revoked links stay in the list without copy or revoke
controls. Management requires a connection. The public read-only sheet has no
editing or live update controls.
Its section links switch the visible section when JavaScript is available,
preserving deep links and Back/Forward. Without JavaScript, they jump within the
full page. **Plain HTML** opens a standalone copy for browser Save As; printing
from either view includes all sections and notes. The page has no folding
sections. Notes render as Markdown; collections are compact tables; Equipment
shows nested containers as indented rows under their container in one table per
location. See [campaign-content-sharing.md](campaign-content-sharing.md#public-character-links).

## Identity images and campaign settings

The Overview campaign is a wrapping link beside an **Edit campaign** pencil for
editors. Unassigned characters show **No campaign**. The pencil opens the existing
library-link warning; only **Continue** reveals the dropdown and its cancel action.
A changed selection opens **Are you sure?**, naming the original and proposed
campaign, before **Change campaign** queues the edit. Canceling that confirmation
keeps the dropdown on the original value; successful queueing returns to the link.
First assignment follows the same flow. Readers retain the link without a pencil.
Campaign names and options read the local mirror, and server rejection flashes
the visible campaign control. Both dialogs use the shared viewport-bounded
`ConfirmDialog`; editing and confirmations clear when the character, campaign or
write access changes.

The Overview Identity panel pairs a compact portrait or neutral silhouette with
the character name. Below 640px they stack to keep the name input readable;
wider layouts place them side by side. For character editors the portrait is a keyboard-accessible
button opening a centered native dialog. Image upload, removal, recovery controls
and file-sharing help belong inside that dialog. Closing it leaves local-first
image work intact; rollback feedback also flashes the visible portrait trigger.
Readers see the image or silhouette without editing controls. Shared notifications
portal into the active native dialog so rejection toasts remain visible and
dismissible above its backdrop; they return to the page when the dialog closes.
The notification stack is bounded by the dynamic viewport and scrolls internally
when multiple messages exceed its height. Toast messages wrap in a flexible
column, while an optional action (including the app-update **Reload** button)
and Dismiss each have their own content-sized column. Button labels stay on
one line and inside the toast at narrow widths.

Campaign settings uses a centered, wide native dialog with wrapping Campaign,
Rules, and Members section buttons. The header, section buttons and Save/Cancel
actions stay visible while the body scrolls. Sections remain mounted to retain
form drafts. Owner cover editing and image help live only in Campaign; covers in
workspace headers are display-only. Offline owners can enter the dialog to edit
covers, with unavailable online preferences disabled and member actions hidden.
Cover selection queues immediately and separately from the settings Save action.
At viewport heights of 500px or less, the fixed header compacts to the settings
label and a 44px Close control. The complete campaign name moves into the
scrollable body, which also contains a reduced cover preview so the labeled
upload input remains usable above the persistent Save/Cancel actions.

## Read first, edit on demand

A sheet collection shows its owned entries before asking the player to create
or edit anything. Compact summary rows keep names, useful mechanical values,
and actions available together. The toolbar shows a count and, where useful,
the total points. One explicit **Add language** or **Add technique** action
opens the creation form; it starts closed even for an empty collection. The
empty state names the missing collection and leaves that same Add action
available, rather than adding another creation control.

Each editable row has an **Edit** action that opens labeled fields below its
summary. The row supplies the entry name; inline editors do not repeat it
in an “Edit …” heading. Inventory editors likewise omit the repeated item name
while retaining their category title. **Done** closes the editor. These are
presentation actions: existing fields commit on blur, or on change for a select,
through `useDraftField`.
Done is not an atomic Save button. Deletion lives inside the editor and uses
the shared confirmation dialog. Canceling deletion preserves the entry and
its drafts. A read-only viewer sees summaries and may roll resolved technique
levels, without creation, editing, or deletion controls.

Languages show name, spoken fluency, written fluency, and points. Techniques
show name, governing skill, difficulty/default line, points, and the resolved
level. The level uses `RollLevelChip` and the panel's single `RollSheet`, as
Skills does. A missing governing skill leaves the level unavailable rather
than inventing a roll target. Library-derived level caps remain part of the
owned technique's calculation.

## Magic collections

Magic uses a full-width shared Spells table, then Item spells and Powerstones,
with matching display headings and without outer folds, nested cards, or
per-spell Description disclosures. One toolbar shows the spell count, points,
Magery level, and an owner-only Add spell action. Normal mana with Magery needs
no notice; abnormal or unknown mana and missing Magery show one alert above the
table. The retained add form starts closed, with the spell picker on its own row
and the remaining fields sharing one label baseline. One search box sits above
the Spells heading and filters both tables: known spells by name, college, and
notes, and item spells by spell name, item name, and notes. Each table shows its
own no-match row. Column headings sort and expose the shared exact-value
filters. Only the active sort column shows its direction (idle columns reveal it
on hover or focus), and right-aligned headings place the glyph before the label
so labels line up with their values. Sorting preferences are device-local and
cleared at logout.

Spell tables use fixed column widths. Summaries show the name with
college/difficulty/points metadata, rollable level, casting time, duration,
Upkeep and Cost. For owners, the Upkeep and Cost cells hold outlined **Maintain
N** and soft primary **Cast N** buttons carrying the discounted energy; a spell
without upkeep leaves its Upkeep slot empty, so Cast and Edit keep one column in
every row. Read-only viewers see the plain numbers. Time and duration move into
metadata below 1024px. Below 640px the name and level stay aligned and
Maintain/Cast/Edit occupy one right-aligned action row. Actions are compact with
a fine pointer and keep 44px targets on coarse pointers. Long names wrap; there
is no page-wide horizontal scroller. A free upkeep is 0, while absent upkeep is
an em dash. An unlearned legacy spell shows “Unlearned” in its metadata.

The name opens a bounded, read-only reference dialog with rendered Markdown,
prerequisites, duration, base-to-effective costs, and level modifiers. When
recorded, Class follows the college metadata and Resisted by displays the
printed resistance wording. Neither appears in the summary or Cast dialog.
The inline editor accepts the same comma-separated classes and plain-text
resistance as the library; clearing either field removes that fact from the
owned spell. Library changes do not update these owned values. The reference
dialog's compact close control stays pinned on an opaque surface that reaches the
dialog's inner top edge while the full spell heading and long reference content
scroll inside the dialog. The pencil
opens a labeled inline editor for name, difficulty, points, base cost, and
Markdown description/notes. Deletion lives in that editor and requires the
existing confirmation. Editors stay mounted when closed or filtered; Done
closes rather than atomically saving. Each field uses the canonical draft/outbox
path, and a hidden editor's rollback also flashes the visible summary. Spell
anchors reveal and highlight their row through filters without entering edit mode.

The level opens the existing Roll Sheet. Cast and Maintain open a separate
energy-payment dialog with Source/Available/Spend columns and an explicit Pay N
energy or Record free cast/maintenance action. Rolling and payment remain
separate; no automatic success resolution or maintained-spell tracker is added.
Below 640px, the available pool appears beneath its source name, leaving room
for readable names beside the Spend input. Short viewports scroll within the
dialog while keeping its payment and cancellation actions reachable.
Unknown campaign mana and unlearned legacy spells still hold casting. Existing
mana, failure-cost, powerstone, and fatigue rules are unchanged.

Item spells lists each owned magic item's spell, with the item as an Inventory
link and a rollable level at the item's Power, −5 in low mana (M19; Magery does
not apply). Using an item costs the same energy as a normal casting of its spell
(M19): the Cost cell holds **Cast N** with the item's recorded energy, opening the
shared energy payment dialog without the caster's next-turn FP recovery reminder.
An unrecorded cost shows an em dash; its dialog starts empty and asks for the
spell's normal cost rather than offering a free cast. Always-on items show "Always on" and have no cast
action. Items not carried, unknown mana, and no-mana zones hold casting. There are
no item charges. An empty Item spells section is absent.

Powerstones use a compact fixed-width table with a display heading and stored
energy total, Inventory links, a charge bar beside `current / max`, and a joined
drain/recharge/Max group that remains outbox-backed. Below 640px, adjustment
controls move to their own right-aligned row so long item names retain the
available width beside their energy.

Adventure-log Markdown tables keep a readable 36rem minimum width and scroll
horizontally inside the log body or raw-Markdown preview. This local scroller
keeps the final columns reachable on narrow screens without imposing wide
tables on other Markdown surfaces.

## Skill points preview

Hovering or focusing an owned skill's points input opens a scrollable tooltip.
While points are being typed, it previews the net skill level using the local
sheet builder without committing the draft. It lists the governing attribute
and its contributors, personal/racial training, the difficulty ladder, the
winning declared default (including TL penalties and virtual buy-up credit),
and active skill modifiers. An invalid draft shows the permitted points range.
The existing draft save, queue, rejection toast and flash remain on the input.
Saving is a local write, so the editor shows no saving indicator and nothing
moves when the input commits on blur; a contributor link stays under the pointer.

Contributing attributes, skills, traits, equipment, racial training and active
instances link to their sheet controls. Links select the matching destination
and reveal folded content; entry links retain the existing filter reveal.
The tooltip uses shared viewport collision handling, vertical scrolling and
content wrapping at mobile, desktop and short landscape sizes. It uses the
clearer space above or below the points input and avoids the fixed sheet
navigation, keeping the draft value and contributor links reachable.

## Calculation blockers

Calculation warnings identify the entries that require attention and the result
held unavailable. Armor-layer warnings group the overlapping inventory pieces
with their body parts, using the same friendly location labels as combat,
inventory and DR effect summaries. Missing linked-rule notices list the affected
owned traits and skills (including skill specializations) on sheets, GM cards,
encounter quick actions and calculation previews. Campaign house-rule failures
are identified separately. Modifier-group conflicts name the group and selected
modifiers.

Overview owns the full warning list, including dismissal history. Elsewhere,
show only active advisories that affect the current task: encumbrance and
armor in Inventory and Combat, and armor DX penalties in Skills. Attribute
labels and named armor pieces link to the affected entries. Keep calculation
blockers visible even when the related advisory is dismissed.

Below 768px advisories are one icon with their count at the right of the section
heading, muted when only dismissed entries remain. Selecting it expands the
**Warnings** section under the heading; selecting the section's heading returns it
to the icon. Focus follows the swap, and a rejected dismissal flashes the icon.
Each sheet visit starts with the icon. Calculation blockers never collapse.

Dismissed entries offer **Restore** and **Permanently dismiss**. The latter removes
the entry from the dismissed list and keeps that warning hidden for this user and
character on this device, even if it is restored elsewhere. A toast offers **Undo**.
The codes live in `localStorage` (`gpc:permanently-dismissed-warnings:<user>:<character>`)
and survive sign-out; the synced `dismissedWarnings` list is unchanged.

## Named protection sources

Incoming attack's **Protection before penetration** lists eligible innate DR by
its contributing source's actual name, with one row per source ID and source kind.
Multiple declarations from the same source are summed for the selected location;
inactive and out-of-location declarations are omitted. Trait, skill, and item
sources use the sheet's stable entry links; active-effect instances retain named
plain text. Armor layers and natural skull protection retain their existing rows.

A trait link selects the Traits destination, opens its folded panel, reveals the
owned row despite search/column filters, and highlights it. Editing remains an
explicit action. Trait and skill rows share one model: the entry name toggles a read-only view (rendered Markdown description, source rules and effects; a name with nothing to show is plain text), the level rolls, and for editors a pencil at the end of the name cell opens the form directly; selecting it again or Done closes the row. There is no leading chevron column, no Details/Edit text buttons and no actions column. The Description field is a Markdown editor. `SheetAnchorLink` shares the router-aware anchor behavior with
existing equipment links and supports ordinary anchors outside a router.

## One heading and one interaction per purpose

Overview's Attributes, Secondary attributes, and Status cards are always visible
directly under the Overview heading, with no outer disclosure. Each owns one
heading without an individual fold. The Identity card follows with an icon and
title but is not collapsible. Overview uses one column below 768px and two equal columns
from 768px, retaining two columns on wide desktops. Paired stat cards share top
and bottom edges, with Status starting one standard gap below Attributes.
Below 640px sheet gutters and stat card padding are 12px, with extra clearance
for display cutouts. On short screens under 480px high and 1280px wide the
regular sheet name uses the phone size. Below 768px the end of the sheet
reserves 5rem plus the bottom safe area for the navigation button.
Secondary attributes use three columns from 360–767px and from 1024px upward,
so wide paired cards display their values in two rows rather than leaving a hole
below Attributes. In Attributes and Secondary attributes each value shares its
line with its ✦ modifier button, which ends a capped cell width so the buttons
line up by column and row; a modified value's base and adjustment breakdown sits
on its own line below, so modifiers never shift the value or button. A value too
wide for its cell wraps the button below it rather than overlapping. On coarse
pointers the ✦ button draws a 32px box with an invisible 44px touch target, so
values keep room beside it in three-column phone cells.
The utility column holds the non-folding Points card (a header-only data card
whose total opens the bucket breakdown in a tooltip) and the non-folding
Encumbrance card (the same stat-card chrome, with its tier badge in the header
and the carry bar inside). Status uses single-line labels in two columns on phones, four in the
full-width card from 640px, two in the half-width card from 768px, three from
1024px and four from 1280px, so values such as Thr / Sw stay on one line; Parry + and
Block + are shown only when nonzero or when a situation would change them. In two
columns, Status and the utility column end on the same line: the Encumbrance
card stretches to fill the remaining column height while Points keeps its content height.

**Situations** use one sign, a hexagon, outlined when off and filled when on, and one
control per place:

- Beside a number, only when a situation could change it. It opens a small switch list
  and, when on, shows the arithmetic ("10 −1"). Amber means a situation is raising the
  number; a lowering one stays in the text color.
- In the header, a chip for each one left on; pressing it ends it. One sits in the header
  row, several take their own line. The Conditions menu lists all of them.
- In a roll, chips with their change ("in the dark −3", "dressing wounds level 11"). A
  number or a chosen amount opens a stepper inside its chip. A roll with nothing to say
  has no chips. No captions explain any of this.

Campaign settings has the owner-only **Enable active effects** experiment, off by
default. Disabled campaigns hide character activation, and members do not see the
library's Active Effects. Owners can still write effects there.
A rejected switch shows the toast and flashes both the sign and the header chips.

Identity's Description defaults to sanitized markdown with navigable links.
Owners open the existing rich/source editor through a labeled pencil action;
Done editing description commits through `useDraftField` and restores the
rendered view. Once opened, the hidden editor stays mounted to preserve draft
and mode. The visible description wrapper receives rollback flashes in both
view and edit mode. Read-only viewers receive no editing action.
Description rollback reconciliation reads the durable local field through
`useDraftField` rather than relying on a live query observing every intermediate
value. A newer draft or commit supersedes an in-flight reconciliation read.

`FoldSection` owns the panel heading, fold button, and device-local fold
preference. Only the title and chevron toggle a section; blank header space and
content do not. Native collapse headings and library group headings follow the
same rule. Languages and Techniques do not repeat their title as an eyebrow
and another large heading inside that section. Their inner toolbar carries
the count, points, and creation action. The existing Skills and Traits
collections are the references for table summaries and row disclosures;
older panels may still have their own inner title treatment.

The fold body supplies the only gutter: 0.75rem above and 1rem to the sides and
below. Panels placed inside it (Skills, Traits, Techniques, Languages, Warnings,
History) add no top or side padding of their own, so content never touches the
heading band and their left edges line up. A fold that is also a padded card
(Active Effects) keeps its own extra inset.

Sorting, filtering, creation, editing, and rolling are distinct actions. Do
not add a second selector for an action already served by a column heading,
or another display for the same mechanical utility. Keep movement in movement
and defenses in defenses. A collection redesign should reuse the existing
sheet destination rather than introduce another navigation surface. Magic
collections use plain headings; details and editors open only on explicit actions.

### Active defenses and damage

Incoming attack lists rollable Dodge, Parry and Block in that order. The
score rolls; the governing skill reveals the math, and the equipment name
links to Inventory. There are no sorting or reordering controls. Unavailable
defenses and defense bonus sources have their own disclosures. Hover, focus
or tap **Unavailable** to see why a roll is blocked, or the Incoming damage
equation to see the type multiplier and any hit-location override. Current
restrictions remain visible. Armor penetration defaults to normal and
collapses to its active selection. Injury rules expand beside the result;
invalid inputs and calculation blockers stay visible when details close.

### Hit locations

The body map owns location selection in Incoming attack, attack rolls and
armor coverage. Its anatomical regions and labeled buttons share one action
and one keyboard stop per location. At container widths up to 360px the
buttons form a touch-sized grid below the figure. Left and right always mean
the character’s own sides. Incoming attack starts at the front; turning the
figure updates directional protection and defenses, not the selected body
part. Attack rolls show targeting modifiers directly. Armor editors allow
multiple selections and distinguish inherited protection from explicit
coverage without adding locations to the saved definition.

## Tables are shared architecture

Use `components/ui/Table.tsx` for data tables. `TableHeader` supplies column
filters through one trailing funnel button per filterable heading; the label
itself never opens the filter. Sortable collections compose those with
`SortableHeader`. A heading
with `rangeStep` filters a numeric column with a two-thumb slider from zero to
the column's current highest value, plus exact minimum/maximum inputs; a thumb
left at either end leaves that bound open so new extremes are not hidden.
`filterLabel` names what a heading filters when it differs from the column
title (Inventory's Item heading filters **Item type**). A heading's `grouping`
adds a presentation-only switch above that filter's values (Inventory's
**Group by type**); the table owner decides what grouping renders. Filtering
preferences are device-local and scoped by character/campaign/table identity,
never server fields or outbox operations. Action columns are ordinary headers.
Labels in one heading row share a top line and type size, whether a heading
sorts or not; a funnel that does not fit beside its label in a narrow column
wraps below it rather than lifting the label above its neighbors. A summary
row's values center on its name block, so a one-line trait or skill name sits
level with its points and level beside the taller pencil.

Touch users can tap the padding around compact heading controls. Opening a
column filter focuses the panel instead of raising the software keyboard;
tapping its search field starts typing. Its choices and close action have
44px touch targets. Skill and trait pencils keep their 44px touch targets
on tablets as well as phones.

Wrap each summary and its editor in one `TableBody` with declarative
`filterValues`, so a filter hides both together and leaves draft state
mounted. Values describe the owned row, not text scraped from editor inputs.
The framework supplies the accessible filter menu and **Clear all filters**.
An **Active filters** group shows one chip per column filter (for example
`Type: Advantage, Disadvantage`, `Points: ≥ 6`, `(Blank)`); a chip removes only its
filter and returns focus to a remaining chip or heading button, including for
columns hidden at compact widths. Chips and Clear are at least 24px tall (44px on
coarse pointers). An owner that has its own search passes `searchRows` (the subset
of `filterRows` its search leaves in play) so counts and the no-match message
combine search and column filters (“No rows match the search and column
filters.”) while filter options still come from every source row. An owner that
shows its own count passes `onMatchCountChange`, and the table then omits “N of M
shown”. Inventory sums both tables for its header count and counts only directly
matching items, not the ancestor containers kept visible.

Languages have independent language, spoken, written, and points filters.
Techniques have technique, default skill, difficulty, default modifier,
points, and level filters. Compact layouts keep filters on their visible
columns; metadata columns and their filters appear at the wider table breakpoint.

## Draft lifetime and save feedback

For Languages and Techniques, closing an add form, closing a row editor,
filtering an entry, or folding a section hides its content without discarding
its mounted state. Reopening
returns to the draft. Pending saves can finish while a disclosure is closed.
State is scoped to the character, so switching characters cannot reuse the
previous character's form or row expansion state.

Creation forms use `useAddEntityForm` and snapshot guards: a successful create
clears only fields still matching the submitted value. Text typed while
creation is pending survives. A local validation error keeps the form and
typed value available for correction; it does not silently substitute another
value. Add submissions stay in the form for adding another entry.

Row fields use `useEntityRowPatch` and its shared `useDraftField` adapters.
Same-field commits serialize, different fields save independently, and server
refreshes cannot overwrite newer local intent. Save failures name the field
and reason in a toast and flash the affected field. Languages and Techniques
also flash the visible summary through `useFlashGroup` when a retained editor
is closed. Their add form and toolbar share the same creation flash state, so
a rejection stays visible after the add form closes. Sync rejection records
persist across reloads. These guarantees belong to the shared hooks and
outbox, rather than a second panel-specific save implementation.

The field hook keeps raw edit generations separate from its current durable
value. An older failure still toasts and flashes, but cannot replace newer
typing or a queued commit. Scoped readers refresh rollback knowledge without
letting a delayed read overwrite a later write; a failed read leaves text
available for retry. Shared character and owned-row savers compare no-ops in
the outbox transaction against current local intent. Committed queues retain
their original field and login session through navigation or an entity switch;
their old settlements cannot change the newly displayed field.

Trait effects/notes, skill specialization/notes/TL, spell cost/notes and combat
maneuver drafts use the same durable-reader contract as the shared row fields.
Nested inventory paths and active-effect notes have a draft identity separate
from their shared whole-field rollback flash key. Active-effect notes update
the current stored array transactionally; maneuver and nested inventory edits
keep commit-time enqueueing. Missing item, loadout or effect rows leave rollback
knowledge unresolved and preserve the retryable text.

The owned trait-effects editor also counts invalid nested edits as newer intent.
An older empty save or removal cannot close or rebuild that newer draft when
it succeeds or fails. Explicit removal closes only its own settled draft.

Add forms for skills and traits never substitute silent defaults: a blank name,
or points/level outside the permitted range, shows an inline alert and moves
focus to the offending field (skill points 0–1000, skill tech level 0–12, trait
points −1000 to 1000, trait level 0 to the trait's maximum or 99). The row points
editors enforce the same ranges, and a blank is never read as 0. Under a sheet
`FoldSection` the Skills and Traits panels pass `hideHeading` so the section title
is not repeated; standalone use such as the MCP viewer keeps its heading.

Numeric drafts keep their raw text. The energy-payment dialog requires whole
numbers, energy 0–999 and each source's spend between 0 and what that source holds;
an invalid or blank value is never read as 0 or clamped, an inline alert names the
problem and **Pay** is disabled. A blank energy field offers no **Record free cast**
until it holds an explicit 0, and a second **Pay** click while paying is ignored.
The solo tracker and active-effects forms validate names, whole-number durations of
at least 1 and maintenance values the same way and focus the first invalid field
(maintenance 0 is saved; blank saves none). Removing an active effect or tracker
effect offers an **Undo** toast that restores the whole instance at its old
position, and the buttons are named “Remove {effect}”.

Language creation keeps the fluency-based suggested points and explicit
override. Technique creation keeps its library default skill, difficulty,
default modifier, and optional level cap. Their controls clarify those values
without changing the shared calculation rules.

## Working drafts for explicit-save forms

Forms with an explicit Save (adventure-log entries, library entries, sheet
creation forms for traits, skills, techniques, languages, spells and items) keep
a device-local working draft in the `workingDrafts` Dexie table
(`src/client/drafts/`). Drafts are not sync-backed: they never enter the outbox,
`/sync`, history or the server. On a field saved automatically by `useDraftField`,
Escape cancels only uncommitted input, including in description, trait notes and
structured range fields. It never undoes a queued save. A working draft is
scoped by account, campaign, character, kind and target
(an edited entity or a creation slot), stores only the fields that differ from
the saved values, and survives reload and navigation. Editing back to the saved
value clears it. Guests and sessions with no account keep drafts in memory only.
An inactive editor reads no account or device storage. In particular, embedded
read-only MCP sheets work in an opaque sandbox: their row fields display the
supplied values without trying to refresh from IndexedDB or enqueue a save.

`useWorkingDraft` merges upstream changes to other fields automatically and
reports a conflict only where the draft and the saved row both changed the same
field; the conflict review offers **Keep mine** / **Use current** per field.
Committing refuses while conflicts are unresolved; a failed save keeps the draft
and form open. Edits made while a save is in flight remain as a draft rebased on
the saved values. Discarding asks **Discard changes to {label}?** with **Discard
changes** and **Keep editing** (Escape keeps editing) when the draft has changes.
Closing a creation form only hides it; **Discard draft** is the explicit action.
Draft rows show a muted **Unsaved changes** status and a subtle primary edge, and
a resume pencil is labelled “Resume draft: {label}”.

Draft kinds are lowercase dotted ids: `adventure_log.entry`, `library.<section>`
(for example `library.active_effects`) and `sheet.create.<collection>` (trait, skill,
technique, language, spell, item). A creation form owns one slot, `creationKey:
'new'`; an edit draft is keyed by the entity id.

**Closing and resuming.** Closing a form only hides it; the draft stays on this
device and the toggle or row pencil reads as resuming it (**Resume {noun} draft**,
**Resume draft: {label}**; the library's add button reads **Resume draft**). Reloading, navigating away, switching characters (each
character has its own creation draft) and returning all resume it. Pending
keystrokes are flushed on a short delay and on page hide or unmount. In log and
library editors, **Close** waits for pending changes to reach device storage;
if storage fails, the editor stays open so the user can retry or discard. Typing
during the initial read takes precedence over stored fields; submission waits
for that read to finish. Returning to a stored draft reloads the device copy.
If typing continues while a new adventure log entry is being created, the
newer text becomes an edit of that entry, not a second new entry. Saving
through a creation form submits, then clears only the fields whose live value
still equals what was submitted, so text typed during a slow save remains a
draft; a failed save keeps the form and draft. If the device cannot store a draft
the status reads “Unsaved changes — not stored on this device”, and a discard the
device cannot store keeps the form and draft open with an error toast.

**Raw text and limits.** Drafts keep what was typed, not a parsed value: a numeric
field holds its raw text (a partial value such as `1e` survives close and reload).
A library draft holds the text of each line, understood or not, and unreadable or
half-typed YAML. Validation errors are not stored. Range and format
limits (for example skill points 0–1000, trait levels) are enforced when saving,
never by clamping the draft, and a blank is never read as 0.

**Conflicts.** A draft stores only the fields that differ from the saved row and the
saved value each had when it diverged. Changes to other fields merge in
automatically; a field edited in the draft and changed upstream since it diverged
shows **Changed elsewhere — review before saving** with **Your draft** and
**Current** per field and **Keep mine** / **Use current**. Save is blocked until
each is resolved. A log-entry edit draft whose entry was deleted says so and offers
discard.

**Where drafts are shown.** Unfinished creation drafts are marked on the character
sheet by a small primary pencil on the destination that owns them (trait → Traits;
skill, technique, language → Skills; spell → Magic; item → Inventory) and, in the
sheet and mobile navigation, a hidden “Unfinished draft” description that leaves
names and counts unchanged. Collapsed Traits, Skills, Techniques and Languages
headings show the same pencil (`FoldSection` `hasDraft`); Spells and Items headings
do not. In a campaign the **Library** and **Adventure log** tabs show a dot (with
“(unsaved draft)” text for screen readers) when that campaign holds a library or
log draft, and library and log rows with a draft use the resume pencil.

**Access loss and sign-out.** When the sync cursor shows the account can no longer
read a campaign, character or library entry (membership ended, the entry became
Restricted), its drafts are **deleted**, not suspended, and the lost scope is
recorded so an editor that is still open ignores further edits instead of writing
the draft back. Regaining access does not bring a deleted draft back; the form
starts from the saved values. A draft for a locally created, not-yet-synced
campaign or character is kept. Signing out counts every stored draft, and any
change held only in memory (a guest, a failed write), as unsaved work in its
confirmation; **Keep editing** leaves everything in place, and confirming purges
them with the other local stores. Drafts are per account and session: a tab that
signed out or into another account stops writing.

## Adventure log drafts

Creating or editing a log entry uses a working draft. The form shows the draft edge
and status, **Close** (keeps the draft), **Discard draft**, and the discard
confirmation; an entry row pencil with a draft reads “Resume draft: …”, and a
stored new-entry draft shows **Resume draft**. A draft that conflicts with a newer
saved entry shows the **Changed elsewhere** review and blocks Save. If you keep
typing while a create is saving, the form continues as an edit of the created
entry so a second save cannot duplicate it. Point-award recipients default to a
snapshot of the roster taken when the form opened. Shared-entry notifications link
to `/campaigns/:id/log#entry-<id>`: the page reveals and focuses that entry, or
says it is no longer available.

## Recovery and read states

An online-only read that fails or is waiting for a connection shows
`QueryReadError` with **Retry**, not an empty state: the Encounter page, the
campaign encounter panel, the GM change feed and the history list distinguish
“could not load” from “nothing here”, and an encounter 404 still says it was not
found. When a refresh fails with data already loaded, the last authorized data
stays visible with a stale note (“Showing the last loaded round and turn order; it
may be out of date”). `lib/readState.ts` separates a paused read from a failure and
recognises 401/403/404 as lost access, where retained data is dropped. GM cards
with no combat data say “Combat state not loaded” rather than “No active
conditions”. Online-only encounter writes that fail for connection reasons toast
that they need a connection. Secondary GM text uses the semantic `text-muted`
token.

## Account security and settings

Creating a passkey or an API key needs a recent primary sign-in. A 403 for that
reason shows an inline notice with **Sign in again**, which goes to `/login` with
`reason: 'settings-reauthentication'` and returns to `/settings#passkeys` or
`#api-keys`, where the page scrolls to the hash. The API-key name is held in
`sessionStorage` across the sign-in with the account id and an expiry; it is
restored once, only for the same account, and discarded when expired or for another
account. The user presses **Create API key** again
and nothing retries automatically. Passkey removal uses a named confirmation and each
button is “Remove passkey {name}”. Passkey, API-key and connected-app lists share
`SecurityListStatus`: loading, offline, error with **Retry**, and a stale note when
a refresh fails over retained rows. Sign-in, registration, reset, forgot-password
and OAuth-consent errors are `role="alert"`; the login page explains a settings
re-authentication.

A guest start that finishes late or was abandoned never replaces an existing
session: only the currently mounted run adopts the token (including under React
StrictMode), and an already signed-in visitor goes home.
On the guest roster, character names open Overview and skill names jump to the
trained skill on that sheet. **Back to the party** in the read-only banner
returns to the current roster, including after a sample campaign replacement.

## Header menus, focus and sign-out

The header's destinations are **Characters** and **Campaigns** (the breadcrumb's
first level reads the same, then `›` the entity name and, in a campaign, the page
label). When the campaign workspace heading is present, the sticky header
omits the repeated campaign name and section below 1024px. Campaign sections occupy
one sideways-scrolling row. Navigation, changes to available sections and
resizing reveal the active tab without scrolling the document or overriding
manual scrolling through the tabs. Tabs and Settings are at least 44px high
on touch screens.
Both header menus (the account menu and the compact character hamburger)
and the notification bell use `useDropdownMenu`: opening one closes the others, an
outside press or focus closes it, Escape closes it and returns focus to the
trigger, and navigating (or choosing a menu link) closes it. The menu entry reads
**Sign out** (**Exit preview** for guests).

A **Skip to main content** button is the first focusable element in the player and
admin apps. It focuses `<main id="main-content" tabIndex="-1">` without adding a
history entry. `useRouteFocusAndScroll` makes a route change behave like a page
load: the new page starts at the top with focus on its heading (or the main
landmark), Back and Forward restore the earlier scroll position, and a same-path
change, a hash link, an open modal or focus already inside the page leave scroll and
focus alone.

The notification menu says “Loading notifications…” on its first load rather than
“You're all caught up.”; when a refresh fails or the device is offline, retained rows
keep showing with a note that they may be out of date.

Sign out (player and admin) goes through `useUnsyncedChangesGuard`, which counts
queued outbox work, media uploads, pending theme preferences, stored drafts and
memory-only drafts, and confirms before discarding them. The shared steps in
`lib/localSessionCleanup.ts` (revoke the refresh token, clear device-local
preferences and table filters) do not import the sync orchestrator: the player
app wipes Dexie through its fenced `orchestrator.purge()`, and the admin bundle
wipes it directly with `clearLocalStoresWithoutSync`.

## Admin app navigation

Served by the same process as a separate bundle: `/admin` (Overview), `/admin/users`
and `/admin/users/:id`, `/admin/campaigns` and `/admin/campaigns/:id`,
`/admin/media`, and `/admin/login` (sign-in returns to the requested admin page,
default `/admin/users`). `/login` redirects to `/admin/login`; any other
non-admin path leaves for `/` by a full navigation. **Back to app** and the brand
are hard links to `/`. The admin header has the skip button, route focus and scroll
behavior, and the guarded **Sign out** described above.

## Campaign invitations

The invite panel resolves an exact email first, then a unique display name
(case-insensitive). An ambiguous display name returns 409 asking for the
invitee's email, without naming candidates. Each send snapshots the trimmed handle
and role; Enter or repeated clicks while a send is in flight are ignored, and on
success the form clears only if the draft still equals the snapshot, so text typed
during a slow send survives. The success toast reads “Invited {name} ({email}) as
{role}”; an error keeps the draft.

## Rich text editing

`RichTextEditor` adds and edits links through a themed `LinkDialog` instead of
`window.prompt`: **Link address**, **Text to display**, **Apply**, **Cancel**, and
**Remove link** when editing. It renders in a portal so Enter never submits a
surrounding form, starts focus in the address, and returns focus and the selection
to the editor on close. Bare hosts get `https://`; only http, https, mailto and tel
are accepted and anything else shows an inline `role="alert"` error. In raw mode
the toolbar works on the textarea (bold, italic, strikethrough, heading, lists,
quote, code block, link) through `markdownSourceEdit.ts`, and the mode toggle is
labelled **Markdown** or **Rich text**. The rich surface and textarea share one
`id`, accessible name (`aria-label` or the new `aria-labelledby`) and visible focus
ring.

## Responsive layout and accessibility

Compact controls (drag handles, temporary-boost buttons, filter chips) have a 24px
minimum target, growing to 44px on coarse pointers. Meaningful secondary text uses
`text-muted` or `text-dim` at 12px or larger; only tight, non-essential labels
(status-bar range labels, chevrons, avatar initials, `.row.head`) stay at 10px.

The public landing hero scales its headline through the 640px breakpoint so
the two advertised phrases remain on their intended lines at tablet and desktop
widths. The desktop heading grows when its text column has enough room; short
landscape layouts keep the heading inside the initial viewport.

The editable identity name remains a single-line field, using 30px display type
below 640px and 48px from 640px up. Compact Combat retains its 24px name size.
Long editable names scroll within the input; read-only identity headings wrap
long unspaced names within the content width.

Library names, headings and row summaries wrap long unspaced text; fold chevrons,
counts, values and pencils keep their width. Sourcebook selection labels wrap long
unspaced titles beside fixed-size checkboxes within the import/export card.
Help and About prose wraps long external links inside its content column.
In-page editors keep the focused field or caret clear of the app header,
sheet navigation and software keyboard during typing, focus changes, rotation
and viewport resizing. Dialogs and popovers retain their own positioning.
Long rich-text and raw Markdown editors use the editing caret rather than the
whole editor's bounds, preserving the selection and draft while resizing, moving
the selection, and typing, including horizontal panning during pinch zoom.

Audit-history summaries and actor names wrap without truncation. On phone
widths, the actor uses an indented second line so the timestamp and summary keep
their reading width; wider rows keep the actor beside the summary.

Adventure-log titles, author names, and locations wrap within their cards even
when the text contains no spaces.

Long account names remain width-bounded in the shared header at all breakpoints;
opening the account menu must not horizontally scroll the page. The home welcome
line wraps unbroken account names.
Heliolance uses First Light: a narrow ivory beam with an amber edge. Daybreak Lens
bends two highlights through sea glass; Corona Obsidian casts a gold crescent with
a quieter violet afterimage. The spell sits behind the app header's translucent
reflection, and its trailing light fades so it does not compete with the controls.
Section bands and sheet navigation carry only a quieter reflection and a fine rim;
rows, forms, and open menus stay matte.
The current Characters or Campaigns destination has no fill, so the spell stays
visible behind the navigation: from 640px a fine glass-rim outline marks it,
and below 640px (where the labels have no padding and a 6px gap separates them,
keeping the phone header to one row at 320px) a 2px primary underline sits
under the label, while a soft veil fades the spell behind the labels. Hover uses
a faint foreground tint and keyboard focus an inset solid primary outline; open
menus stay opaque.
The brand mark (a link home, "Sunbolt home" in the compact bar) stays at the
left of the header at every width as the origin of the light. `--sun-x`/`--sun-y` in `theme.css` are set per header
state: 26/26px for the normal header below 640px, 42/30px from 640px, and
30/26px for the compact character bar below 1280px (matched with the
`:has(#character-status-header-slot > aside)` condition).
The compact character bar is, left to right: the brand mark, HP, FP, sync, the
bell (not for guests) and an icon-only hamburger at the far right ("Open
navigation for <character>"), each 44px. Its panel opens right-aligned and
viewport-bounded. It starts with the signed-in user's name and email, followed
by destinations, Settings, the light/dark item and Sign out, and does not repeat
the character name. The light/dark control is never a header button: it is a
menu item in that panel and in the desktop account menu (labelled for the mode
it switches to, e.g. "Dark mode").
The compact header shows the wordmark from 640px. HP and FP stay adjacent and each
tops out at 8rem. When the notification bell is absent its track takes no space.
On non-character phones the utility targets are 44px; below 768px the account trigger
is icon-only, with the account name and email in its menu. Escape returns focus to the trigger.
From 1280px a character page's header is a single 60px row: brand mark, Characters
and Campaigns navigation, then HP, FP, a divider, sync, the bell and the account menu
("Signed in as" shows from 1536px). The row never wraps: the navigation group
takes the leftover width (28rem minimum) and the character name truncates first;
HP, FP and the right-hand controls keep their natural width. The HP/FP buttons are 36px tall, the height of the navigation
links, so the row height and therefore the brand mark's centre (42/30px) never
change; do not raise them without re-measuring `--sun-y`. The **Show status
header** preference adds Posture, Maneuver and Conditions as one-line 36px
triggers. `CurrentStatusBar` measures the row: when the free width beside the
row's natural content holds all three (3 × 11rem + 2 × 0.5rem + the header gap, with
a 16px hysteresis), they sit inline in the row; otherwise they form a strip below it.
Natural content means the left group floored at its 28rem minimum and the character
name's untruncated width up to its `max-w-80` cap.
HP and FP count at their widest reachable state (an invisible probe: HP at "Stay conscious"
and −5×max, FP at "Exhausted" and −max; values written outside that range by other
clients can still exceed it), so stepping HP or FP never moves the strip between the row and
its own line.
The HP and FP adjustment panels offer ±1 buttons, a range control and Reset.
Keyboard order follows the visual order (the portal slot sits between the left and
right header groups; an inline strip is rendered before HP, and a strip on its own
line is portaled into a second slot after the right-hand group);
the strip is a labelled **Status header** group, outside the **Current Status**
landmark (HP and FP) when it sits on its own line. With
the preference off there is no strip. HP/FP and choice popovers open 13px below
their trigger, at the header's bottom edge, and may cover the strip.
The maneuver trigger shows the current declaration; opening it does not change it.
Browse Standard, Campaign or Custom, choose any required variant or Wait details,
then select **Declare** or **Declare again**. **Clear** stops tracking a maneuver.
An unfinished choice survives closing the panel or reloading, and rejection
names the problem in a toast and flashes the trigger. Read-only viewers can
inspect authorized guidance without declaring. Triggering Wait requires a fresh
answer about prior defense; after triggering, the picker names the actual
response and its limits separately from the next declaration. The sheet records
the standard Wait responses; enabled Martial Arts conversions to Committed or
Defensive Attack show table guidance instead.
**Incoming attack → Confirm defense facts** asks only about facts that affect
a roll, such as a prior firearm Dodge declaration, kick, or attacking source.
Unconfirmed defenses stay unavailable. These answers reset when the incoming
attack or maneuver changes. An open roll also stops being valid if a defense
fact, chosen attack pair or required weapon changes.
Below 1280px, large current/maximum HP and FP values may wrap between the two
numbers, and warnings wrap within their pool button so the adjacent header
controls stay clear; from 1280px the pool buttons stay on one line.

Add NPC is one inline form. Visibility is a first-class choice alongside
name and maximum HP. Expanding Additional details preserves those values.
PC and NPC cards use the same HP steps and condition toggles. One handle
supports both dragging and keyboard ordering; Wait moves to the last slot.
The effect name field offers templates and known spells from the chosen
caster alongside free entry. Picking a suggestion prefills editable fields.

Encounter NPC editing and effect forms open in the native dialog top layer, above the
sticky app header. Their height stays within the dynamic viewport, with internal
scrolling for long forms, and Escape closes the dialog and its controlled state.
Closed native dialogs are removed from layout, so their previous viewport
dimensions cannot widen the page.

Encounter initiative cards keep long unspaced combatant names within their grid
column at phone, tablet, and desktop widths; names wrap while the acting badge
and combatant controls remain available without page-wide horizontal scrolling.

Summary rows use a fluid name column and compact value/action columns. Long
names and references wrap rather than shrinking to a few letters or forcing
the whole page to scroll horizontally. At narrow widths, secondary metadata
can sit below the name with visible labels. Spoken and written language
fluency remain distinguishable. Technique points and roll levels remain easy
to scan beside the name; governing skill and default line remain readable.
Expanded editors begin with labeled fields, using the summary row for context.
Trait and skill editors show no saving indicator (saves are local; the sync
indicator and rollback toast cover the rest), and nothing is inserted into the
editor: committing an input on blur must not move the control the user is clicking. Trait modifier
names and descriptions wrap inside the expanded editor when they contain long
unbroken text.

Expanded editors use a responsive grid with full field labels such as
**Difficulty**, **Default modifier**, and **Points**. Creation uses the same
field treatment and a separate action footer. Inputs and grid children allow
shrinking (`min-w-0`, `w-full`) and summary text allows word wrapping. Use the
app's existing daisyUI components and semantic theme colors; avoid bespoke
palettes, nested decorative cards, and additional display fonts.

Inventory location uses the existing move/drop interaction, with On the player,
Stashed and nested containers. Dragging a row onto a container row nests it;
dropping it anywhere else in On the player or Stashed, including over a
non-container row, moves it to that list's top level. Only container rows are
row-level drop targets, so a list full of items never blocks a move between
lists. One **Add item** button at the right of the
inventory toolbar opens the add form in a modal dialog; a successful add closes
it. The form has one Location selector with those choices and defaults to On
the player. The selection summary and bulk actions (**N selected**, Clear,
Equipped, Move to, Delete) share that toolbar row with the name search rather
than adding another bar. While anything is selected, that toolbar sticks below
the sheet's sticky header and status bar, so selecting a row far down a long
list and choosing **Move to** never needs a drag or a scroll back to the top.
Selection, like a deep link's highlight, belongs to what is visible: collapsing a
container or type section deselects the items it hides and clears a deep link
inside it, and a press anywhere outside the inventory panel (portaled overlays
from the panel count as inside) clears both. A deep link reveals its target's
containers without locking them open. Inventory is not folded: the sheet tab already titles
it, so it renders without a `FoldSection` disclosure.
Each row an editor can change has a **Select {item}** checkbox beside its pencil
(Space toggles it; Shift+Space or Shift-click selects a range), in addition to the
existing row click and Ctrl/Cmd-click. Ranges follow the rows currently shown after
sorting, filtering, folding and grouping (`useRangeSelect(visibleIds)` reads the
list when the user acts); a Shift gesture whose anchor is hidden acts as a plain
click. Hiding a selected row by any means (column filter, search, fold, deletion)
deselects it, and search keeps selections that remain visible rather than clearing
them all. Bulk **Delete** confirms exactly the selection visible when it was pressed:
the title is **Delete {item}?** for one item or **Delete N items?**, the first five
names appear with quantities behind **Show N more** / **Show fewer**, and unselected
contents of deleted containers are listed with where they go (On the player,
Stashed, or another container). The add dialog labels every field persistently:
**Item name**, **Quantity**, **Weight (lb)**, **Cost ($)** and **Location**; the
library search placeholder is “Type to search the library”. The **Move to** menu's
Stashed entry has no extra tag. Carried contents inherit their root's
location. Equipped means worn or wielded for use and is valid only on the
player; the add form disables Equipped for a Stashed or stashed-container
location. The item-details editor has one **Location** select (On the player,
Stashed, or In each eligible container) that replaces the former External
location field: Stashed reveals its **Stash location** combobox (it suggests the character's
existing stash locations as you type but keeps any new value as entered), and the item itself
and its contents are never offered. Every move — this select, the bulk **Move to**
menu and drag and drop — goes through `inventory/inventoryMoves.ts`, which applies
the same patches, self/container/cycle checks and unequips anything the move takes
off the player. The row's Equipped button toggles the item directly, without
selecting the row. The editor has no second checkbox. Off-player and read-only
items explain their status instead (a legacy equipped item can still be unequipped).
There is no additional Worn control, filter or status badge. The stored/API `worn` field remains a legacy
root-location flag for compatibility, not an equipment status. Every applied
category has its own distinct icon (Armor, Weapon/Shield, Container, Powerstone,
Magic item, Enchantments); no category is hidden by a priority icon. Category
icons open the existing editor and reveal names/details on hover or focus through
`InfoTooltip`, portaled above the table so clipping ancestors cannot hide content.
The Equipped icon has a reserved slot left of the name so names stay aligned. A container's leading package icon and chevron form one control that identifies it and expands or collapses it; container settings open from a gear beside the name.
Read-only category icons retain labels and tooltips, with the existing Details action.
The move menu
wraps long container names, scrolls internally, and uses shared viewport collision
handling to stay below the sticky app header and within the visible viewport.

Inventory preserves its desktop columns and uses a compact two-line item row
below 640px: name and category icons on the left, weight over quantity and cost on the
right, then the edit action. Quantity 1 is implied rather than repeated, and
the units (`lb`, `$`, `×`) replace per-row column labels. Long names and icon
groups wrap at every width so the table also fits at the desktop breakpoint.
In the Inventory and Group gear **Add item** dialogs, phones reserve a line
above the actions for draft status so the message stays readable when
**Discard draft** appears.
Expanded inventory editors use the summary row for the item name and keep
the **+ Category** and **Done** actions inside the viewport. At the
desktop-table breakpoint, item names and category icons may flow onto separate
lines so a narrow item column does not compress an icon group into one icon per line.
Expanded editors contain their intrinsic inline size so their input grids do not
force a wider table; nested fieldsets and enchantment pickers can shrink within
the available editor width, including the 640px breakpoint. Long enchantment
references in row summaries also wrap without setting a minimum column width.

Each row leads with a 20px slot holding the container chevron (whose hit area
extends to a touch-sized target) or an item-type icon. Each nesting level
indents one step, and a faint guide line runs under every ancestor's chevron
through the full row height. The guides are CSS backgrounds derived from the
row's `--inventory-depth`, so they need no sibling bookkeeping and stay correct
while filtering or collapsing; depth is capped on narrow screens so deep trees
keep room for names. A collapsed container shows its contained-item count.
Containers carry only a faint tint, not another typeface or palette. The tree
is presentation over flat table rows, rather than an invalid nested table or a
second editing surface.

Character inventory alternate attack modes and the device-only solo tracker
generate client IDs through the shared safe ID helper, so creating them also
works on non-secure HTTP IP origins where `crypto.randomUUID()` is unavailable.
Long unspaced solo-tracker combatant names wrap inside the tracker, and armor
names in the protection-layer breakdown shrink and wrap beside their DR values.

Combat **Attacks** is a ledger: one dense row per attack mode, grouped by weapon.
The weapon name starts its group beside the first mode. The whole governing-skill
cell is the attack roll button (mode name, muted skill name, level in a tinted
chip); damage is a separate dice button, so levels and damage each scan down a
fixed column. Type and Reach / Range stay visible as muted text; a mode shows its
ranged stat line or, for melee, its reach. ST-shortfall and bow-ST warnings are a
short line under the affected attack. Each mode with attack, Accuracy or damage
effects, or an ST shortfall, gets one **✦** control: a portaled, scrollable
`InfoTooltip` with titled Attack, Accuracy and Damage breakdowns
(`ModifierTooltip`). Column headers are the only sort controls and handles are
always present; moving a weapon while sorted turns the
visible order into the custom order. Damage-bonus effects (enchantments such as
Flaming Weapon) are listed under the damage chip as signed lines (`+2 Flaming
Weapon`) in addition to the ✦ breakdown. The **Dual-Weapon Attack** chip above
the table turns on a checkbox per attack line; two lines from different weapons
may be chosen (a third, or a second line of the same weapon, is disabled), and
each line uses the trained Dual-Weapon Attack technique or defaults at −4
(MA83, MA127). A same-target attack gives the foe −1 to defend (B417);
it is not subtracted from the player's own defenses.
A character without Ambidexterity names which chosen attack uses the off hand and
that line takes a further −4 (B14, MA83) unless Off-Hand Weapon Training covers
its skill (MA50). The choice is turn-local, held in `DualWeaponProvider`, and
cleared by a new declaration or character. Below 640px the same table rows become a
grid: the weapon name and handle take the group's first line (a one-line name
centers on the handle's 44px coarse-pointer target), each mode keeps its
skill/level and damage/type chips on one line, Reach / Range drops to a muted
line beneath it, and the Type and Reach / Range headings are hidden, so Type is
not sortable there. The table elements keep their native roles at every width.

Inventory uses `useTableRowMatches` to share the table's existing predicate.
Search and column filters retain the ancestors of matching entries, and hide
excluded rows without unmounting their editors.

On the player and Stashed are sorted and filtered independently. Item, Qty, Wt
and Cost headings sort with `SortableHeader` (default Item ascending; a second
click reverses). Sorting reorders each level of the tree: a container moves with
its contents, and the contents of each container follow the same sort. Ties fall
back to item name. Each list's sort is a device-local preference per character,
cleared at logout. Cost shows and sorts by price × quantity; a container's cost
adds the full value of everything inside it (shown as “+ contents”, like
weight), and a multi-unit row shows its single-item price as “ea”. Wt sorts by
the weight the row shows. The Item heading's filter selects item types, derived
from the item category list (`shared/domain/itemCategories.ts`) plus **Other** for
items without a category, so a new category joins the filter automatically.
Equipped is not a type; it has its own icon. The same filter menu's **Group by
type** switch replaces a list's container tree with folding type sections
(category order, then Other). Each item appears once, under its first category,
wherever it is nested, with its container named (“in Backpack”) on the row.
Sections are a view only: they are never drop targets, move targets or API
containers. Like containers they fold with a chevron, show their item count when
collapsed, remember the fold per character, list and type on this device, open
while searching or filtering, and open to reveal a deep-linked item; searching
lists only direct matches. Each list keeps its own grouping choice as a
device-local preference cleared at logout, and sections follow the list's sort.
The Stashed list defaults to folding **stash location** sections (spelling-case variants
share one; alphabetical, **No location** last) holding the stashed root items and, in
tree order, their contents; the **Group by type** switch replaces them with type
sections. Location sections fold, remember the fold, open while filtering or revealing a
deep link, and deselect what they hide like type sections; they are never containers
or drop targets, so dropping anywhere in Stashed still moves an item to its top level.
Qty, Wt and Cost filter with the shared range filter. There is no separate tag selector in the toolbar. Below
640px the headings stay visible as one compact row so phones can sort and filter. Category chips remain the
route to category editors. **+ Category** lives in the item-details editor the
pencil opens, rather than repeating on every row.

The last controls under the pencil editor’s **More options** are **Tech level**,
**Superscience**, and, when the campaign enables it, **Legality Class**. A tech
level can be a number or range; the checkbox works independently of it. An
unrecorded Legality Class is distinct from LC 0. The ratings are not columns or
badges and appear only when recorded in expanded equipment details.

Inventory editor copy uses player-facing attack names and source references.
Primary and alternate attack IDs remain internal, are generated for new attacks,
and are preserved when names or stats change. Alternate attacks use plain stat
labels within numbered **Alternate attack** groups. Enchantments show their source
reference (or Campaign library/Character sheet origin), not snapshot revisions;
effect choices describe the affected stat. Each enchantment lists its effects in
readable lines. A campaign-linked enchantment shows its name and effects read-only
(the server rehydrates linked mechanics from the definition), keeps Item Power,
level, label and notes editable, and offers **Make independent** behind an inline
confirmation; independence keeps the current effects and opens them for editing.
When the local library holds a newer, different definition, the entry says
“<name> changed in the campaign library” and **Review update** lists what the
update removes and adds before **Update** applies it; an older library row is never
offered. Independent enchantments edit applicability, combining rule (add or
highest in a named group), any number of effects (skill effects use the skill
picker) and numbered levels with their own effects in one form validated by the
shared schema; an invalid draft stays open with field errors and is never queued.
Adding a custom enchantment opens this form directly. When levels exist,
**Enchantment level** becomes a select of those levels. Magic activation and range choices use
readable labels while retaining their stored enum values. Item pricing uses
**Recalculate price**, saved price/weight summaries, and labeled costs/weights with
units in the existing dialog; trait pricing uses **Recalculate points**. A linked
item names its campaign library item beside that summary and offers **Unlink**
(inline confirmation), which clears the link and its pricing record while keeping
the item's price, weight and categories. Linking an existing item is not offered.
Editors
omit generic save/persistence explanations.

Disclosures expose `aria-expanded` and `aria-controls`; row actions include
the entry name in their accessible label. Tables have accessible collection
names, and form fields have programmatically associated labels. Icon-only
actions keep a descriptive accessible name and a usable touch target.

The sheet and group gear use `CampaignLibraryPicker` for campaign choices.
It gives `LibraryAutocomplete` the local lookup and the section's labels and
summaries. `SheetEntryName` keeps the plain text field for standalone characters.
Governing skills use `SkillReferenceCombobox`. Both comboboxes build on
`PickerCombobox` (React Aria ComboBox).
Picking reports only through `onPick`, so a pick never clears the caller's
library link; the list stays closed after a pick, Escape or blur until the user
types or refocuses. Results for an earlier query stay visible but cannot be
selected while the current query loads; a failed lookup shows an error instead
of looking like “no matches”. Arrow keys wrap and move through long lists with
focus staying in the input. The list scrolls in either direction to keep the
announced option visible without moving the page. Library results rank prefix, then substring, then
tag, hide Restricted entries, show only the preferred edition until **Other
sources** is on, and label same-named entries by publication in an accessible
description. Their shared portals (into an enclosing dialog when there is
one) and viewport collision handling
keep suggestions above navigation and inside the visual viewport. A closed
form or folded section must not leave an autocomplete floating over the page.
See the overlay rules in [AGENTS.md](../../AGENTS.md): dynamic viewport size
limits alone do not establish containment.
The shared overlay hook measures available visual-viewport width before collision
handling; each overlay combines that cap with its existing width limit so pinch
zoom can shrink it and zooming out can restore it. Ref attachment installs the
measurement listeners even when a panel mounts after its parent hook. The
hook remeasures after an opening animation or transition so a scaled menu's
final edges, not just its initial bounds, stay inside the viewport.
Downward-opening panels can opt into the shared overlay hook's available-height
measurement. The notification bell, account menu, compact character/app menu,
and posture/maneuver/conditions panels use it to scroll within the remaining
visual viewport below either a single-row or wrapped mobile header, including
after rotation and pinch zoom. Menu items
remain in one column while their panel scrolls.

The closed mobile sheet-navigation FAB shares the desktop dock's layer below
the sticky header and its popovers. HP/FP endpoints and explanatory text remain
readable when a short landscape viewport places them over the FAB. Opening the
navigation raises its flower above the header and its dismissal backdrop;
native modal dialogs hide the sheet navigation.
HP/FP adjustment panels also cap their height to the remaining visual viewport,
with internal scrolling that keeps endpoints, explanations, and controls reachable
after pinch zoom and rotation.
Temporary modifier popovers also use shared vertical collision handling and
visual-viewport height caps below the sticky header so their Clear and Apply
controls remain reachable.
Native dialogs retain `showModal()` and its focus trap; the shared dialog hook
centers their grid within the visual viewport during zoom, panning, and resizing.
Dialog size preferences are capped by that visible area, with internal scrolling.

The shared `InfoTooltip` supports scrollable recipient lists in adventure-log
award summaries and the attachment visibility explanation. These tooltips retain horizontal collision handling, constrain
height and vertical position to the visual viewport below the sticky app header,
and allow pointer and keyboard scrolling. Hover, focus, or tap opens the list;
Escape dismisses it.

## Group gear table and transfers

Group gear (`/campaigns/:id/group-gear`, `features/groupGear/`) is one full-width
collection in the campaign workspace, never copied into a character sheet. Its tab
sits between Adventure log and Library and exists only while the campaign enables
the feature; a deep link to a disabled pool shows “Group gear is turned off for this
campaign.” with a **Campaign overview** link. With nothing cached offline the page says
“Connect to load group gear.” instead of an empty pool. A failed campaign read keeps
the cached pool and offers **Retry** unless membership was lost; a newer local
campaign revision takes precedence over stale settings. Membership of any role
grants the pool; guest previews read the table, search, filters and details without
mutation controls.

The pool reuses the shared `Table` with `SortableHeader` (Item, Qty, Wt (lb),
Value ($); alphabetical by default) and Inventory's row vocabulary, category icons,
container disclosure, tree guides and compact `<640px` rows. Each top-level bundle is
one `TableBody`, so column filters hide or keep a bundle with its editor and contents
and the count (“8 of 12”) counts bundles. The name search also matches nested names
and temporarily reveals the matching contents and their containers. Weight is the
gross stack plus contents; Value is unit cost × quantity plus contents. **Total
weight** and **Total value** always describe the whole pool. Containers start
collapsed with an item count; their read-only contents have no actions. Below 640px
**Take** and the pencil share a right-aligned line under the name and numbers. Sort
and filter choices are device-local and scoped to the campaign.

The name opens read-only details (unit values, notes, preserved armor/weapon/magic
data, enchantments and the nested contents list). The pencil opens Item name,
Quantity, Unit weight (lb), Unit cost ($) and Notes inline; each saves on blur through
`useDraftField` (flash keys `campaign_shared_item:<id>:<field>`, raw text kept,
quantity at least 1, never clamped). **Done** closes; **Remove item** sits apart and
confirms “Remove <name> from group gear?”, listing contained items with **Show
more**, focus on Cancel. Escape closes the editor and returns focus to its trigger.
Changing the bundle or its quantity invalidates an open removal confirmation.
After a row leaves the pool focus moves to the next row's name or the heading.
**Add item** opens the creation dialog (optional library pick with pricing choices,
Item name, Quantity, Unit weight (lb), Unit cost ($), Notes) backed by a campaign-scoped
`group_gear.create` working draft: closing keeps it, and the toolbar and workspace tab
show **Resume item draft** and the draft mark. Invalid fields show inline and focus
the first one.

**Take** opens **Take from group gear**: Character lists only campaign characters the
viewer may edit (`canEditCharacter`, duplicate names followed by the player), preferring
the sheet named by `?character=`, else a sole eligible character, else an explicit
choice. Splittable stacks (`canSplitStack`) show Quantity with “of N” and **All**;
containers and stateful items move whole. Location is **On the player** (default) or
**Stashed**; the dialog shows the transferred weight and, on the player, the
resulting encumbrance level, including container weight reductions. Success stays
in the pool and toasts “Took 4 × Healing
potion for Elara.” with **View item** to `/characters/<id>#inventory-<newId>`. With no
eligible character Take is omitted and the pool says once “You need a character you
can edit in this campaign to take gear.”

Inventory shows a **Group gear** link beside Loadouts and Add item and, in the bulk
**Move to** menu, **Group gear…** right after Stashed, enabled for exactly one
selected row. **Give to group gear** names the item and source character, the quantity
for splittable stacks, the complete nested contents, the items it unequips and the
loadouts that lose it (whole transfers only), and that campaign members see its notes;
**Cancel**/**Give**. Success toasts “Gave 4 × Healing potion to group gear.” and stays in
Inventory. A `SharedGearTransferError` (stale quantity, whole-only item, missing row)
appears inline in either dialog, which stays open. Both transfer dialogs are
single-column native dialogs with an internally scrolling body and a fixed action row.
Transfers use the confirmed quantity, not a later total. If the server refuses
a take, **Review** in the rejection toast returns to the campaign pool to review
the available stock; it never retries a smaller quantity automatically.

Turning group gear off in campaign settings (directly or through a preset) shows
“Existing group gear will be hidden, not deleted. Turn this back on to access it.”
beside the changed control. Campaign History filters these events under **Group gear**.

## Verification and file map

The MCP Apps character view (`src/client/mcp-ui/`) uses the same read-only
collection panels, stat cards, Markdown, and inventory rows as the web app.
`CharacterIdentityDetails` supplies identity fields to both the limited sheet
and embedded view. Read-only inventory rows have one **Details** action opening
`InventoryItemDetails`, with notes, effective armor/weapon blocks, container and
magic-item information. Editable rows retain their existing editing interaction.
The embedded shell receives authorized server snapshots through the MCP Apps
bridge rather than reading the PWA mirror; its refresh repeats the same read tool.
Focused item/container and campaign-library skill results use one compact card
without sheet navigation. Container contents reuse nested read-only inventory
rows, and a skill uses `LibrarySkillDetails`.
Its section controls wrap at narrow widths. It does not render a sheet dock or
app header, and all inherited overlays remain bounded to the iframe viewport.
In the embedded character view, an inventory link from item spells or a powerstone
switches to Inventory, expands the closed container holding the item, highlights
and scrolls to it (again on a repeated link), and clears the hash when dismissed;
the panel stays read-only. A link to an item the character lacks is ignored. Only
`#inventory-…` anchors are resolved there; skill, trait and spell anchors are not.

Panel tests assert visible summaries, Add/Edit disclosures, preserved drafts,
read-only behavior, create/delete payloads, validation, roll access, and the
save-success/rejection/concurrent-edit guarantees. Browser tests exercise the
actual sheet, long representative names, narrow widths and breakpoint edges,
and the geometry of open library, skill-reference, and filter menus. Screenshots
are inspected alongside bounding-box and overlap assertions.

| Primitive or surface | Implementation |
|---|---|
| Character cards across home, listing and campaign views | `src/client/features/characters/CharacterCard.tsx`, `src/client/features/campaigns/GmCharacterCard.tsx` |
| Sheet composition and panel folds | `src/client/features/characters/CharacterSheetPage.tsx`, `src/client/components/ui/FoldSection.tsx` |
| Table filters and grouped row lifetime | `src/client/components/ui/Table.tsx` |
| Skill/trait summary and editor references | `src/client/features/characters/sections/RankedEntryTable.tsx`, `useSortableCharacterRows.tsx`, `SkillsPanel.tsx`, `SkillPointsBreakdown.tsx`, `TraitsPanel.tsx` |
| Spells, reference and energy payment | `src/client/features/characters/sections/SpellsPanel.tsx`, `CastSpellDialog.tsx`, `spellTablePreferences.ts` |
| Magic tab, shared search, stored energy and item spells | `src/client/features/characters/sections/MagicSection.tsx`, `PowerstonesPanel.tsx`, `ItemSpellsPanel.tsx`, `magicActionStyles.ts` |
| Languages and techniques | `src/client/features/characters/sections/PointEntryTable.tsx`, `LanguagesPanel.tsx`, `TechniquesPanel.tsx` |
| Combat attack ledger and modifier breakdowns | `src/client/features/characters/sections/combat/AttacksCard.tsx`, `weaponEffectView.tsx` |
| Inventory responsive item layout | `src/client/features/characters/sections/InventoryPanel.tsx`, `InventoryRow.tsx`, `inventory/InventoryGroup.tsx`, `inventory/inventory.css` |
| Draft serialization and rollback feedback | `src/client/hooks/useDraftField.ts`, `src/client/features/characters/sections/useEntityRowPatch.ts` |
| Explicit-save working drafts | `src/client/drafts/` (`useWorkingDraft`, `DraftUi`, `useDraftIndicators`), `useSheetCreationDraft.ts`, `SheetCreationControls.tsx`, `creationValidation.ts` |
| Inventory range selection | `src/client/hooks/useRangeSelect.ts`, `InventoryPanel.tsx`, `InventoryRow.tsx` |
| Rich-text links and source-mode toolbar | `src/client/components/markdown/RichTextEditor.tsx`, `LinkDialog.tsx`, `markdownSourceEdit.ts` |
| Header menus and route focus/scroll | `src/client/hooks/useDropdownMenu.ts`, `useRouteFocusAndScroll.ts` |
| Read-failure vs paused-read classification | `src/client/lib/readState.ts`, `components/ui/QueryReadError.tsx` |
| Security list status and re-authentication | `src/client/features/settings/SecurityListStatus.tsx`, `recentAuth.tsx` |
| Toasts and update prompt | `src/client/lib/toast.tsx`, `components/SwUpdatePrompt.tsx`, `src/sw/registerSW.ts` |
| Visible rollback feedback for closed disclosures | `src/client/hooks/useFlashGroup.ts`, `useFlashState.ts` |
| Creation and confirmed deletion | `src/client/features/characters/sections/useAddEntityForm.ts`, `useConfirmedEntityDelete.tsx` |
| Library and governing-skill selection | `CampaignLibraryPicker.tsx`, `useLibraryFetcher.ts`, `src/client/components/ui/LibraryAutocomplete.tsx`, `SkillReferenceCombobox.tsx` |
| Campaign library workspace | `src/client/features/library/LibraryPage.tsx`, `LibraryList.tsx`, `EntryView.tsx`, `EntryEditor.tsx`, `BulkReview.tsx` |
| Lines of a library entry | `src/client/features/library/RuleLine.tsx`, `WriteRule.tsx`, `src/shared/domain/entryText/` |
| Anchored overlay containment | `src/client/hooks/useViewportBoundedOverlay.ts` |
| Shared theme and fold presentation | `src/client/styles/theme.css` |

For a future collection, reuse these primitives before adding a new control
or save path. Maintain this document when the shared interaction contract
changes; collection-specific behavior also belongs in the overview catalog.

## Account experimental features

Settings has one **Experimental Features** section with an **MCP UI** toggle.
The description explains the embedded character/item/container/skill cards.
Features start off. Loading, read-error/retry,
and rollback feedback use the standard settings patterns. `useDraftToggle`
retains rapid same-field changes and flashes the visible checkbox with a toast
on failure. This online account preference is outside the local-first sheet
and library outbox.

Account-setting toggle queues belong to their initiating login session.
Navigation and token rotation within that session preserve ordered follow-ups,
including after a failed save. A replacement login suppresses the old queue and
its response updates. Pending toggles join the existing sign-out/password-change
discard guard; explicit discard revokes queued intent, while a request already
sent may still finish on the server. A delayed desktop-permission result cannot
enable a discarded or replaced session's preference.

## Racial templates

Race uses one control in Overview Identity and a centered bounded preview/Apply dialog. Variants, compatible lenses and alternate forms compose a single purchase; Human is the baseline. Race-only skill projections are read-only. See [races.md](races.md).

## Campaign library workspace

The Library destination keeps the campaign breadcrumb and navigation, with **Import &
export** and **Library guide** in the Library menu. The list uses the available space
until an entry opens. From 1024px the categories, list and open entry sit side
by side: the search bar stays under the app header, and the categories and list
scroll on their own. Below 1024px the categories are a row that scrolls sideways and
the entry is a screen of its own, with a button named after the category that leads
back to the same place in the list; the campaign header gives way to it until the
entry closes. Exactly one of these layouts shows at a time.
`?section=`, `?q=`, `?open=` and `?edit=` make every state linkable.

**List.** A row shows the name, the one fact that tells entries of its category apart
and, for most categories, a price or size. Its name opens the entry to read; the pencil
edits. Entries that share a name also show their citation. Headings and their order come from
`librarySections.ts`; they fold per device, start open, and show every match while
searching. Search matches every word in the open category and offers links to matches
in the others under **Matches in N other categories**. Bulk actions span the workspace
above the selected rows. When filters hide an entry that was just
saved, the list says so and offers **Show it**.

**Reading.** An entry shows its lines as a book prints them, with its rules outlined,
then its description. Only the owner sees the Edition line, notes
kept from an import and, when access is limited, the player-access sentence.

### Entry lines

The editor is the entry: a name, one line per rule and a description, with no form
behind it. The wording, its limits and the rules that stay YAML are in
[library-entry-text.md](library-entry-text.md).

- **No control asks about the state of a field.** An unwritten line means the entry
  has no such rule. Emptying an optional line removes it once focus leaves. Required
  lines, such as an item's Cost, are always there.
- **Write a rule** at the end of the lines lists the kinds that can still be written,
  each with an example. A labelled rule can be typed or pasted there whole, including
  the continuation rows of a variant or form. Enter in
  a one-row line moves there.
- Names are suggested at the caret, or in a strip above the keyboard on a narrow
  screen. Arrow keys choose, Enter or Tab accepts, Escape dismisses. Text not yet
  assigned to a rule stays in the draft and blocks Save until resolved.
- When a race changes, each affected variant and form shows what it will inherit
  before Save. **Keep** writes the previous value into its own line.
- Wording that is not understood is explained in a few words below the line, beside
  buttons that show the likely corrections as they will read.
- A contradiction with another line is marked as soon as the line that causes it is
  left. Text left in **Write a rule** is marked too, since it blocks Save.
- The **Covers** line opens the body figure while it has focus. Text and figure change
  each other; while the text is unfinished the figure keeps the last coverage it
  understood.
- Examples for the current line sit beside the entry when it is wide enough;
  otherwise they appear below the rules or open from **Examples** on the keyboard strip.
- One button, in the footer beside **Close** and **Save changes** or at the end of the
  entry on a narrow screen, names what players can do: **Players can add**, **Needs
  review**, **Reference only** or **Hidden**. Its menu holds the two independent
  choices, **Players** (Visible, Hidden) and **Characters** (Can add, Needs review,
  Reference only). Reading shows the same words.
- **Edit as YAML**, in the entry's menu, shows the whole entry in place of the lines,
  naming books by portable labels. A rule no line can say shows a summary with the
  same action. **Edit as lines** returns; unreadable YAML stays until it is repaired
  or dropped with **Drop the YAML changes**.

### Rules marks

Reading and editing draw the same marks. What counts as a rule is in
[library-entry-text.md](library-entry-text.md#rules-marks).

| Look | Meaning |
|---|---|
| Thin solid rounded outline, faint fill | A rule the app acts on. The pressed one is heavier. |
| Thick dashed square outline | Not understood, with a wavy line under the exact words. |
| Dotted underline | Still being typed. It is judged when the caret leaves the clause. |
| Nothing | Text. An outline never means only "the app read this". |

Marks take no width or height, so the editor's drawn copy keeps every letter where the
text area has it. Line labels are small capitals in the display face and accent color,
never bold body text; a bar at the row's edge shows the line being written. Marks and
breakdown shapes differ without color.

- **Pressing a rule** opens its breakdown: filled pills for what it changes, square
  boxes for how much, pointed tags for when or against what, each with a one-word
  caption. Values the app never uses follow **Shown only:**. An arrow on a pill leads
  to that entry; from the editor the draft is stored first. No other explanation,
  legend or caption is added.
- **Reading:** a second press, a press elsewhere or Escape closes it. Enter and Space
  work too, and Tab then goes through its links before it reaches the next rule.
  Selecting words opens nothing.
- **Editing:** a press places the caret as always and opens the breakdown; typing
  closes it, and so do Escape and leaving the line. Alt+Down opens it at the caret.
  Blank paper, a drag, a double press and a Shift press open nothing. While names are
  suggested it stays closed.
- It lies below the rule, or above it when there is more room, and never over it. On a
  narrow screen the editor shows it alone in the strip above the keyboard.

**Saving.** **Save changes** and **Add {noun}** stay available. If something is wrong,
the caret moves to the first problem and a list above the buttons links to each one. A
save goes to the outbox as a whole-entry patch ([offline-sync.md](offline-sync.md#campaign-library)).
If the author keeps typing during a save, the newer text stays as a draft of the saved
entry. **Add and start another** keeps the book and the category's main grouping line,
such as an item's Category. **Duplicate** and **Add another edition** start a new
entry from a copy, which becomes a draft with the first change to it.

**Drafts.** Each kind of line is one draft field, so an edit from another device
conflicts only where both changed the same kind of line. **Close**, another entry,
another category and the back button all store the draft first. A category holds one
unfinished new entry; starting a different one asks before discarding it. A draft from
the older form editor opens as lines, or as YAML if it was incomplete.

On touch screens an existing entry opens without focusing a field, so the keyboard
does not cover it. A new entry starts in its name.

### Changing several entries

**Select {plural}** turns rows into checkboxes, with Shift for a range and **Select all
shown**. **Change source**, **Player access** and **Delete** each open a review in place of the
entry. It names every entry with its value before and after, lists the entries whose
rules will be updated because they name a moved one, and says which selected entries
stay as they are and why: already set, a same-named entry in that book, or a rule that
still refers to it. The change is one gesture: every entry is queued, or none. For
sourcebooks only **Delete** is offered.

### Importing a file

A chosen YAML file is reviewed against the library as it was when review began. The
confirmation names the entries and campaign settings that will be added, replaced or
removed. If the library changes in the file's scope before confirmation, here or on
another device, the import is refused with a message naming the changes, the preview
closes, and a cursor pull fetches the newer rows for a new review.
