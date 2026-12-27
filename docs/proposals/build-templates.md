# Build templates for Sunbolt

Issue #275 · **Agreed V1 design, now implemented.** Current behaviour is described in [the spec](../specs/build-templates.md); this page records the design as agreed. [Open the static study](../prototypes/build-templates.html) and choose a screen. The illustrated controls do not save data. References use Basic Set printed pages.

## What changed and why

The old design could raise a score but could not build the Mage. It also treated suggestions as rules. A template now describes a **target character**. The player can keep an existing purchase, change the plan or follow it exactly. The sheet charges only for what changes. A loss during play must never fund a purchase, so reductions have a separate creation check.

## Requirements

### 1. Write a template as printed lines

The campaign owner writes occupational, cultural or dramatic templates in **Campaign → Library → Build templates**. Use the existing library editor, examples, marked phrases, edition picker and YAML action. `Plan` owns one indented block; `Points` optionally asserts its unmodified base price. Prose after a blank line gives customization or equipment advice, never purchases. Show **Varies** when the price depends on choices. Never grant a package discount (B445–449).

```text
Name: Harbor Runner
Points: 20
Plan: DX +1 or better
  Choose 1 advantage:
    Quay Sense (Tides) [HC8]
    Sure Footing [HC9]
  Spend −5 points on disadvantages:
    Night Watch [HC18]
    Guild Dues [HC19]
    Dock Oath [HC20]
Source: HC42
```

Here `DX +1` buys one level above 10. `+1 to DX` instead adds a level to the plan. Indent children two spaces more than their parent. Resolve each named entry by kind, key and exact edition. Offer corrections for ambiguity; never substitute a preferred edition. Preserve stable node keys through unambiguous edits. Round-trip or refuse, never guess.

### 2. Build the target before comparing it with the sheet

| Instruction | Meaning on the plan |
|---|---|
| `ST 9` | Absolute personal score, −10 points. |
| `IQ 13; Per 10` | Absolute Per requires a purchased adjustment of −3, worth −15. |
| `Per −1` | Buy one level below the planned IQ, whatever that IQ is. |
| `ST 10; −1 to ST` | The option spends −10 from the disadvantage pool and leaves ST 9. |
| `Per 13; +1 to +3 to Per` | Choose the increment once; +2 gives Per 15 and spends 10. |

Resolve primary scores before dependent scores. Derive HP, Will, Per, FP, Basic Speed and Move in dependency order. Keep quarter-speed units exact. A secondary that follows its base changes with it; an explicit score is a target. Apply options and lens increments to the **plan**, not repeatedly to the live sheet. Recompute downstream levels and limits. Never buy damage or Basic Lift separately (B14–17, B258–260).

### 3. Buy ordinary sheet entries

- **Traits:** fixed or player-selected levels, discrete variants, legal modifiers and pricing inputs. For starred disadvantages choose self-control 6/9/12/15 at ×2/1.5/1/0.5; drop fractions toward zero. Preserve a fixed number such as Honesty (6). Apply Magery limitations only above Magery 0 (B66–67, B120–121, B449).
- **Languages:** IQ 6+ to learn or claim the native allowance. Price each applicable half at 0/1/2/3 for None/Broken/Accented/Native. Deduct 3 per native half once, normally 6 for one language. Sign has one half; Deafness or Mute can split signed and written allowances across rows. Allow −6..100 points, not a second disadvantage row. Native fluency alone does not mean free (B23–25).
- **Cultural Familiarity:** one home culture free; others cost 1 or 2 as `cultural_familiarity` traits. For both allowances check the whole sheet, ask about ambiguous legacy rows and preserve saved prices (B23).
- **Training:** accept points, absolute level or relative level. Show difficulty, governing attribute, relative level, points and resulting level together. Price on the projected permanent sheet, including applicable Magery, default buy-up credit and specialty rules. A default alone is not training. Resolve specialty and learned TL; default to campaign TL where applicable. High/Low TL are traits; exceptional eligibility needs GM judgment, not a new personal TL system (B22–23, B168–173, B235, B448).

### 4. Offer choices, pools and lenses

Support required groups, nested packages, count ranges, signed point pools and open picks. A package fills one slot. Each distinct purchase funds one allocation; count its qualifying target cost, including already met portions, not the sheet delta. An additive stat option contributes only its increment. A separate **Check** can reuse a purchase but never spends points or fills a slot.

Filter visible definitions by kind, name prefix, specialty, attribute, difficulty, group/tag or college where supported, and exact source edition. Use a curated list for a chapter subset, not a page parser. Allow multiple distinct specialties of one skill. Mage selects two 4-point spells and **ten more** 1-point spells. Investigator chooses two primary skills, then either a third or two further secondary/background skills. Both are ordinary choices, not deviations (B259–260).

A lens is an optional named package inside the plan. Select zero or more compatible lenses, enforce exclusions and include signed adjustments exactly once. Resolve conflicts explicitly. No reusable lens entity or template inclusion (B449).

<img src="../prototypes/build-templates/customize-desktop.png" width="70%" alt="Choosing a language, open skills and an optional lens"> <img src="../prototypes/build-templates/customize-phone.png" width="26%" alt="The customized choices on a phone">

### 5. Match without double charging

Open **Overview → Points → Build from template** on a writable campaign character. Select one plan. On a fresh build propose its targets, including reductions. Preserve intentional purchases by default. Offer **Keep mine** and **Use template value** where they differ. A higher score or more training normally suffices; a different variant, disadvantage or self-control roll does not. Do not infer intent from a score of 10. Never silently replace a variant, relink an entry or discard notes.

**Combine with current character** applies plans sequentially. Compare *pre-application* scores, including zero-cost ones. Keep the highest primary and secondary requirements and strongest compatible leveled requirement, not their sum. Reprice the merged result. Opposites do not cancel. Investigator followed by Mage keeps ST 10 (B259).

Use personal scores before race. Apply racial primary adjustments, rederive secondaries, then apply racial secondary adjustments. Credit compatible permanent racial traits and learned training; buy only the missing improvement. A racial bonus changes the level but supplies no training. Ignore temporary effects, equipment and switchable forms. Never change Race, ignore a taboo or assume a name proves equivalence (B261–262, B452–454).

<img src="../prototypes/build-templates/choices-desktop.png" width="70%" alt="Combining with Mara’s existing purchases"> <img src="../prototypes/build-templates/choices-phone.png" width="26%" alt="Combine on a phone">

### 6. Distinguish customization from a problem

**Skip**, **Swap**, **Adjust**, **Add** and **Keep mine** record deliberate differences, including a consciously changed allocation. Skipping a line never deletes an owned purchase. Show the difference and reprice it. An unanswered active choice, accidental shortfall, invalid purchase, unavailable required rule or unknown price blocks Apply. Inactive branches do not. Show prose prerequisites for table review, particularly spells; never claim to verify them. Enforce structured rules and campaign permissions on the finished sheet. Customization cannot waive them (B120, B169, B235, B258–260, B445).

<img src="../prototypes/build-templates/conflict-desktop.png" width="70%" alt="Resolve a variant and a short allocation"> <img src="../prototypes/build-templates/conflict-phone.png" width="26%" alt="Keep mine or use the template on a phone">

**Creation safeguard (Sunbolt policy).** Check every proposed reduction or new negative purchase, including lowered secondary adjustments, downgrades and the removed side of a replacement. A positive or zero net change cannot hide one. Already owned negatives do not trigger the check.

- **Zero earned points:** require one unchecked-by-default **This character is still being created** confirmation for the exact review. Clear it on any change or reopening.
- **Any nonzero earned points, including negative:** refuse those changes. No confirmation, GM bypass or API override. Let the player keep or omit them and review the remaining improvements. Recheck earned points under lock on replay.

Templates are creation aids. B290–294 does not make losses spendable. Sunbolt derives Available from the budget minus sheet value, so recording an in-play loss here would create spendable points. No lifecycle flag, advancement engine or XP changes.

<img src="../prototypes/build-templates/lower-desktop.png" width="70%" alt="Lower ST and Per with a single creation confirmation"> <img src="../prototypes/build-templates/lower-phone.png" width="26%" alt="Review reductions on a phone">

<img src="../prototypes/build-templates/blocked-desktop.png" width="70%" alt="Earned points prevent reductions, with no override"> <img src="../prototypes/build-templates/blocked-phone.png" width="26%" alt="Blocked review on a phone">

### 7. Show the cost of the actual decision

Show printed base, customized cost, signed matches and the complete sheet before → after. Explain differences; never write a calculated balance. Show Available when a target exists (`target + earned − total`). Show cap usage before and after. Count each negative personal purchase separately, including low attributes, secondary adjustments and language deficits. Never net positives against them. Exclude racial and mandatory campaign disadvantages; respect explicit GM exemptions and the separate quirk limit. Fix the shared warning, not just the preview. An ordinary Mage uses **55**: 10 ST + 15 Per + 30 selected disadvantages (B11, B120, B162, B260, B452–454).

| Harbor Runner, unchanged plan 20 | Already met | Sheet | Change |
|---|---:|---:|---:|
| Fresh | 0 | 0 → 20 | +20 |
| DX 11 and Quay Sense (Tides) | 25 | 25 → 20 | −5 |
| Reapply | 20 | 20 → 20 | 0 |

Both [fresh](../prototypes/build-templates.html#fresh) and [partial](../prototypes/build-templates.html#partial) reviews add Night Watch and require confirmation. Reapply does nothing: no receipt or history. Offsetting edits with zero net cost are real changes.

### 8. Apply once, including offline

Keep device-local [working drafts](../specs/interaction-design.md#working-drafts-for-explicit-save-forms) by account, campaign, character and edition. Preserve raw answers across navigation and reload. Recheck changed meanings, lost access and incomplete caches. Only **Apply changes** commits. Compare the exact reviewed choices, candidate matches, prices and dependencies again locally and under server locks. Reject a stale review as a unit.

Follow [loadout switches](../specs/offline-sync.md#equipment-loadout-switches) and [group gear](../specs/group-gear.md): one Dexie transaction, one ordered non-coalescing operation with before images, one audited server transaction. Store an immutable receipt even for stat-only changes. Recognize an authorized identical retry before stale checks. Protect pending fields, creations and removals. On rejection restore the whole change, preserve newer intent, recover answers, toast and flash. Other devices converge through ordinary cursor pages, not an atomic multi-page snapshot. No cursor manifests. Version changed wire shapes; raise the minimum only for proven incompatibility. A 426 pauses sync and offers Reload.

### 9. Keep all access paths equivalent

Owner-authored library entries sync through the outbox and round-trip through scoped YAML with portable source labels. REST, sync and MCP share authorization, validation and writes. Preview also requires edit access. Enforce source restrictions throughout; purge revoked drafts. History groups the receipt and purchases. Public HTML, print and embedded views show ordinary purchases and identical totals, never private decisions. Minimal viewers receive identity only. No guest writes, ongoing template enforcement, bundled book content, gear distribution or technique purchases.

### 10. Prove the printed examples

Use synthetic fixtures with the book’s arithmetic, not copied chapters. Build Investigator (including the trade), Mage and Soldier of Fortune at **100 each** (B259–260); Heroic Knight at **95** (B448–449); Warrior at **101**, with Heroic **−9** and Knight **+3** reproducing the same **95** and purchases (B449). Include fresh, partial, combined, racial, customized, rejected and reapplied cases. Compare itemized purchases, not totals alone.

## Implementation handoff

The [wire schemas](../../src/shared/schemas/buildTemplate.ts), [Plan line signatures](../../src/shared/domain/entryText/buildTemplates/contract.ts) and [evaluator signature](../../src/shared/domain/buildTemplates/contract.ts) are frozen. The examples above are acceptance criteria, not fixtures to special-case.

- `buildTemplates` is the library section. The ordered `all` root owns every line exactly once. One fixed value or singleton list needs no prompt. Repeated `select` answers under one `buy` have distinct IDs. Missing selections remain unanswered; `adjust_group` changes the requested amount, never the computed price. Keep inactive answers in the draft only.
- `EvaluateBuildTemplate` returns a review plus **internal** writes. Reserve child IDs once per occurrence. Bind the review to normalized inputs and resolved purchases, not timestamps or irrelevant catalog rows. Distinguish absent matches from an incomplete cache. A revision of −1 can become real only for identical content. The server verifies the reviewed IDs, policy, answers and result; it never applies caller-supplied prices.
- `blocked` explains what to fix. `unchanged` produces no command. `ready` has writes, with confirmation required exactly for creation-only changes. `applicationId` identifies one attempt across retries. Reuse with a different actor, character or payload fails. Receipts are private evidence, not a new character ledger.

### Parallel slices

Start **1–3** together. **4** uses 1; **5–6** can build adapters against the frozen types while 4 lands; **7** joins the real paths. Tests next to owned files belong to the same slice. Paths below are relative to `src/` unless noted. **7 alone** changes frozen contracts, shared registries and any integration file not assigned below.

| Slice / dependency | Exclusive files | Acceptance tests |
|---|---|---|
| **1. Ordinary purchases** | Existing `shared/schemas/{language,trait}.ts`, `shared/domain` calculation, detail and warning modules outside the new folders, existing language/trait editors and public sheet renderers | Native 0 vs additional 6, Accented 4, illiteracy −3, split sign, IQ 5/6, home vs paid culture, legacy prices. Verify cap 55, exemptions, quirks and unchanged Available math in sheet, share and print. |
| **2. Printed plans** | `shared/domain/entryText/buildTemplates/` except contract; template authoring components in `client/buildTemplates/author/` | Round-trip every target and example through the registry, preserve IDs on reorder, refuse malformed nesting, cycles and ambiguous editions with marked fixes. Check narrow editor, examples and draft recovery. |
| **3. Storage and library** | `server/db/` including all migrations, triggers and receipt storage; `server/services/buildTemplateLibrary/`, `server/routes/buildTemplateLibrary.ts`, `shared/yaml/` and server YAML adapters | PG18 migration replay; library create/edit/delete, tombstones and audited history. Export/import across campaign IDs, missing or restricted edition, replace/prune, owner vs member. Publish locked reads and receipt persistence for 5. |
| **4. Evaluation** · 1 | `shared/domain/buildTemplates/` except contract, including synthetic examples | All §10 itemizations. Test Mage ST 9, HP 10, Per 10 at IQ 13, learned spells, limited Magery; Soldier ST/HT and HP range; all self-control multipliers, fractions, open specialties, duplicate credit, signed pools, exclusions, opposing traits, racial training vs bonuses. Combine ST 10 with 9; reapply additive picks twice. |
| **5. Server operations** · 3, 4 | `server/services/buildTemplateApply/`, `server/routes/buildTemplateApply.ts`, template-specific MCP handlers and integration tests | Same preview/apply through REST, sync and MCP. Reject forged prices, foreign IDs, access loss, missing dependencies, stale choices and concurrent earned-point changes. Prove transaction rollback, one history batch, stat-only lost reply and replay after template deletion. |
| **6. Offline command** · 4, 5 for integration | `client/db/`, `client/sync/`, `client/buildTemplates/drafts/` | Atomic IndexedDB failure and success, reload offline, speculative rows, ordered lost-ack retry, cursor races and paged convergence. Reject all without clobbering newer edits; verify toast, flash, restored draft, logout purge and 426 without reload. |
| **7. Player flow and integration** · 1–6 | Remaining `client/buildTemplates/`, app entry points, shared schema/section/history registries, server router/dispatch/cursor, MCP mappings, generated contracts, `tests/e2e/` and `docs/specs/` | Exercise the study at phone, desktop and breakpoint edges. Test earned −1/0/+1, positive and zero net with reductions, confirmation reset, safe additions, no-op, explicit deviation vs unanswered. Verify guest/minimal masks, embedded and no-JS public views, OpenAPI/MCP parity, schema catalog, audit and sync guards. |
