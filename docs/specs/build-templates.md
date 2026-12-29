# Design Spec: Build Templates

A build template is a campaign-library entry that describes a **target character**: an
occupation, culture or dramatic role. Applying it buys ordinary sheet entries. Nothing
keeps enforcing it afterwards, and no book content ships with the app. The approved design,
rules and mockups are in [../proposals/build-templates.md](../proposals/build-templates.md);
this file describes what exists.

## Authoring

- Campaign → Library → **Build templates**, owner-authored like every library category:
  local-first, outbox, YAML (library version 17) and history.
- Entries are printed lines ([library-entry-text.md](library-entry-text.md)). `Plan` is one
  indented block; `Points` records the printed price; `Tags` groups the list. The registry
  is `src/shared/domain/entryText/buildTemplates/`; the plan editor is
  `src/client/buildTemplates/author/PlanField.tsx` (Enter keeps the indent, Indent and
  Outdent row buttons, insertable examples).
- A reference names a library entry by kind, key and exact edition. Changing a cited entry's
  key or book rewrites the plans that name it. A plan citing a missing or duplicated entry
  has no printed form and is edited as YAML.
- The list shows the printed points, or **Varies** when none is printed and the plan has
  choices.
- The wire shape is `buildPlan` in `src/shared/schemas/buildTemplate.ts`: a flat, ordered
  tree of `all`, `choose`, `spend`, `lens`, `buy` and `check` nodes.

## Player flow

Players open Overview → Points → **Build from template** (`/characters/:id/build`) on a
writable campaign character, pick a template and answer its choices. **Change line**,
**Skip** and **Add a purchase** record deliberate deviations. They review the exact cost,
then **Apply changes**. Reductions need the unchecked "still being created" confirmation,
which any change or reopening clears. Only active answers are submitted. Unfinished text
and inactive choices stay on the device. A refused application restores the sheet and
the submitted draft without replacing newer edits, with a toast and flash. Applying works
offline, but not while library edits are still waiting to sync.

The Lantern Coast’s **Trail Scout** example buys Stealth for 4 points,
Observation and Climbing for 2 each, and either Bow or Broadsword for 2.
Both paths cost 10 points on a new sheet. The template and its skills travel
together in the Shoalwatch Training Almanac (`LCST`).

## Evaluation

`evaluateBuildTemplate` (`src/shared/domain/buildTemplates/`) is pure and shared by device
and server. From the sheet, catalog, campaign policy and the player's answers it returns a
review (`blocked`, `unchanged` or `ready`) and the writes. It builds the plan first, then
compares it with the sheet, so an entry already owned is not charged twice.

- Every reduction or new negative purchase is creation-only: with zero earned points it
  needs a confirmation for that exact review; with any other earned points it is refused.
  There is no override.
  Losing a level or fluency counts even when the replacement costs more.
- Matching keeps personal names and the mechanics of purchases that do not change. A
  requirement (`Check`) never contributes points toward a spending choice. Secondary
  scores are priced against the primary scores the character will actually keep.
- The review's `basis` binds answers, resolved definitions, matches, policy and permanent
  sheet inputs. Callers never supply prices; the server recomputes everything.

## Applying

One application has one `applicationId`, one immutable receipt
(`character_build_receipts`) and one history batch.

- **Server** (`src/server/services/buildTemplateApply/`): REST
  `POST /characters/{id}/build-templates/preview` and `…/apply`, the sync operation and the
  MCP `preview_character_build` and `apply_character_build` tools share it. Apply locks the library, then the character,
  re-evaluates, compares the whole review and writes atomically. An identical retry is
  replayed, including after the template is deleted. Preview needs edit access and saves
  nothing.
- **Device** (`src/client/sync/buildApply.ts`): one Dexie transaction writes the purchases,
  receipt and one non-coalescing `character_build_application` create. See
  [offline-sync.md](offline-sync.md#build-template-applications).
- Working answers are device-local
  [working drafts](interaction-design.md#working-drafts-for-explicit-save-forms) keyed by
  account, campaign, character and edition.

A device refuses to preview or apply while a non-template library change of the campaign is
still queued, because the server derives some values the device cannot reproduce: a skill
or trait added offline can be built from only after it syncs.

## Who sees what

Public, printed and embedded sheets show the bought entries and ordinary totals, never the
template, answers or receipt. Minimal viewers receive identity only. Guests cannot write.
History shows a generic application event to other viewers. Full decisions require
current sheet editing rights and access to the original campaign and template. Only the
original campaign's current owner or the player who applied the build can see them;
an application made as campaign owner stays owner-only, even after ownership changes.
Deleting a restricted template does not make its earlier versions public.
