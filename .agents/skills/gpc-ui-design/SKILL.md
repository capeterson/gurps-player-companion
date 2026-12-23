---
name: gpc-ui-design
description: Implement or review Sunbolt interface changes using the project's established layout, copy, navigation and calculation expectations. Use for sheet UI, forms, menus, tooltips and responsive visual regressions; exclude game-rule authoring and backend-only work.
---

# Sunbolt UI design expectations

Apply this project skill alongside the [application-wide interaction standards](../gpc-interaction-standards/SKILL.md)
and the installed official daisyUI guides. Read
[AGENTS.md](../../../AGENTS.md) and the relevant parts of
[interaction-design.md](../../../docs/specs/interaction-design.md) first.
Preserve the requested surface, existing controls and draft behavior. These
expectations come from observed regressions and explicit user preferences.

## Layout and visual hierarchy

- Compare neighboring card edges, row starts, spacing and content density.
  In Overview, keep paired stat cards aligned and avoid the empty hole caused
  by placing a short Attributes card beside a taller Secondary attributes card.
  Use available width to arrange the secondary values into fewer rows before
  adding empty height. Keep folded utilities at their content height.
- Select columns for the space the content actually receives, including nested
  card padding. More desktop columns are not automatically better. Prefer a
  readable two-column Overview over four narrow, uneven cards.
- Amber/warning color on a stat value, its delta or its ✦ button means an active
  temporary boost only. Permanent purchases and mods never change the color.
- Let numeric values and their modifier controls wrap as a group when necessary;
  never overlap adjacent values, clip controls or assume a sample value is the
  maximum supported value. Keep editable values close to their own action.
- Repeated cells keep each inline action in one position whether or not the
  value is modified. Put variable breakdowns (base, mods, temporary deltas) on
  their own line instead of between a value and its action, so actions line up
  across a card's rows and columns.
- Saving feedback must not reflow an editor or anchored popup during a click.
  Skill and trait editors show no saving indicator (saves are local); adding
  a caption on blur can move a contributor link between pointer down and up.
- Use the established daisyUI components, semantic theme colors, spacing and
  typography. Fix the layout structure rather than adding decorative cards,
  per-item offsets, arbitrary minimum heights or a new design system.
- Button labels such as Reload retain their natural width and stay on one
  line. Flexible messages shrink and wrap; actions and dismiss controls keep
  enough space. Small release labels belong beside the existing save/sync
  action as muted secondary text, using the actual release source.

- The character sheet is a gameplay surface. Character management such as public
  sharing and deletion belongs in the card's `⋯` menu on the Characters page.
  On phones, advisories stay a small icon until the player opens them
  (`WarningsPanel`); calculation blockers remain visible.

## Context and copy

- Calculation blockers name the affected owned entries and held results. Group
  overlapping armor pieces with their affected body parts, and use the shared
  `locationLabel` from `src/shared/constants/hitLocations.ts` rather than raw
  location keys. Missing linked-rule notices identify the affected traits/skills;
  bulk validation blockers identify the invalid rows instead of asking the player
  to search the whole sheet or library.

- A table row already identifies the entry. Expanded skill, trait, spell,
  language and technique editors start with labeled fields; do not repeat
  “Edit Diplomacy” or another title. Inventory keeps its category title without
  repeating the item name. Retain descriptive accessible names on controls.
- Remove captions that narrate obvious controls: “Fields save individually.
  Done closes the editor”, “Level opens a roll”, click/sort/drag instructions,
  and “Add your first below”. Empty states name what is missing.
- “Up to 250 rolls — saved on this device only and never synced.” is another
  example of bad UI text: routine storage limits and sync details do not help
  the average user make a choice or act. Omit this caption and equivalent wording.
- Do not reintroduce the declined notes about condition sources, multiple item
  categories, note-only enchantments, preview actions, device-only roll history,
  solo-tracker storage, desktop notification prerequisites or separate cover
  saves. Do not replace removed filler with equivalent wording elsewhere.
- Keep actionable errors, calculation results, necessary rule limits, permission
  restrictions and destructive-action warnings. Include technical details only
  when they explain a real choice or an actionable problem. If copy is genuinely
  borderline, show the exact wording to the user while completing clear edits;
  do not delay authorized fixes for routine copy approval.

## Library entries

- A library entry is edited as the page a book prints: a name, one line per rule and
  a description. Do not put a form, presence dropdown or panel of fields under or
  beside it. New rules get a line in `src/shared/domain/entryText/` with examples.
- No control may ask about the state of a field. “Not specified / None / Set value”,
  a “no default” checkbox and a three-way switch are the same rejected idea. An
  unwritten line means the rule does not exist; removing the line removes the rule.
- An outline in an entry means the app acts on that phrase. Never outline text the app
  only shows. A pressed rule shows parts with one-word captions and at most a
  “Shown only: …” line: no legends, badges or explanatory sentences. Line labels are
  small capitals in the display face, because bold body text reads as Markdown.
- Start a line from examples, not from a blank field. Say what to write when wording
  is not understood, offer likely corrections, and never guess between two meanings.
- Save stays available. Take the author to the first problem and link the rest;
  do not disable the button or show a “save incomplete” state.
- Player access is one sentence with the buttons that change it, not status fields.
- YAML is an action in the entry's menu, shown inline only for a rule no line can say.
- A change to several entries starts from selected rows and shows every result by
  name before it is made.

## Navigation and calculations

- Overview campaign names are navigation links with an adjacent edit pencil.
  The pencil opens the library-link warning before revealing campaign choices;
  retain a separate final confirmation before applying any changed assignment.
  `CampaignAssignmentControl` owns the flow, including cancel and stale-context
  handling, so routine campaign navigation cannot accidentally open editing.
- App updates never reload the page automatically, even when the server refuses
  an old sync protocol. Use the existing persistent `SwUpdatePrompt` toast with
  its Reload button; preserve drafts and queued edits until the user acts.
- Keep destination menus for navigation. The brand mark is always shown at the
  header's left on every page and width; the Sunbolt sun glow is anchored on it
  (`--sun-x`/`--sun-y`, re-measure when header padding changes). The compact
  character hamburger is icon-only and right-aligned in the header's far right,
  after sync and the bell; its menu starts with account name/email and omits the
  character name already shown as the page heading. The light/dark control lives
  inside the header menus (this hamburger and the desktop account menu), never as
  a bar button.
- Toolbar sizes are mutually exclusive. Use `< 1280px` and `>= 1280px` for the
  sheet, including fractional widths under zoom. Check one visible brand, one
  navigation trigger and no horizontal sheet overflow when resizing both ways.
- On character pages from 1280px the header is one 60px row (brand, nav, HP, FP,
  sync, bell, account). Keep controls in that row at or below 36px tall and never
  move the brand mark: the Sunbolt sun glow is anchored at 42/30px and breaks if
  the mark shifts. Posture/Maneuver/Conditions (one **Show status header**
  preference) sit inline when the measured row has room, otherwise in a strip below.
  The row must never wrap (the character name truncates first).
- Header controls never sit on opaque or semi-opaque fills that hide the Sunbolt
  spell. Mark the current destination with an edge (glass-rim outline; an
  underline on phones) and keep hover tints faint; only open menus are opaque.
- Extend the existing interaction for a utility. Follow AGENTS.md's rule against
  duplicate sorting, coverage, movement or other controls.
- Collection rows use one vocabulary: the name reads details, the level or
  score rolls, the pencil edits immediately, and contributor names navigate.
  Do not add a separate disclosure column or require opening details to edit.
- Use `HitLocationMap` for targeting and armor coverage. Keep the figure and
  its callouts one keyboard interaction per location, not a second selector.
  Incoming attacks start from the front; turning the figure changes direction,
  never the character-relative identity of a selected limb.
- When editing skill points, preview the net skill value and its actual
  contributors as the draft changes. Include the winning default, training,
  governing attribute and relevant adjustments; do not present a partial sum
  as the final value or save a draft just to preview it.
- Link named contributing skills, traits, equipment, races, active effects and
  attributes to their real sheet targets with the shared sheet-anchor helpers.
  A click should reveal the destination through folds and filters. Preserve
  useful source links instead of substituting plain names or metadata badges.
- Use the shared viewport-bounded overlay helper. Tooltip content must scroll
  when necessary; every contributor link must remain reachable, and the popup
  must avoid its input, fixed header and sheet navigation.

## Review before handoff

For a geometry fix, open the real interaction with representative long names,
unmodified and modified values, and collapsed/expanded disclosures. Cover the
reported viewport and just below/at/above the changed breakpoints. Check visible
card alignment, control containment and overlap; document scroll width alone
does not prove a layout works. Inspect screenshots at affected sizes as well as
browser assertions, in the relevant existing light and dark themes.

Reuse synthetic fixtures and one authenticated account/page across widths.
Delegate test execution as required by AGENTS.md. Select tests for the changed
behavior, preserve save/rollback coverage, and update the living specs in the
same change. A CSS-class assertion or a test matching this skill's wording is
not a substitute for a visible interaction or geometry check.

## Growing this skill

Add a narrow, reusable expectation after a demonstrated regression or explicit
user decision. Explain the failure it prevents and point to a maintained shared
primitive or meaningful regression test when one exists. Revise stale guidance
instead of accumulating contradictory rules; keep screenshots and private
character examples out of the skill. New user instructions take precedence.
