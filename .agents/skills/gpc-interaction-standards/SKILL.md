---
name: gpc-interaction-standards
description: Design, implement or review Sunbolt interactions across the player app, campaign workspace, account, admin and embedded views. Use for action semantics, draft retention and discard, validation, recovery, navigation, accessibility and destructive actions. Pair with gpc-ui-design for layout and visuals.
---

# Sunbolt interaction standards

Start with [AGENTS.md](../../../AGENTS.md), the [overview](../../../docs/specs/overview.md), [interaction design](../../../docs/specs/interaction-design.md) and [UI design skill](../gpc-ui-design/SKILL.md). These are acceptance criteria for changed flows, not a claim that every existing surface conforms.

## Choose the contract before designing the control

Trace the gesture from its visible entry point through validation, storage, feedback, recovery and return navigation. Identify the user's access, what survives closing, what is already committed and whether the operation requires connectivity. Extend the existing interaction rather than adding a second control.

| Label | Result |
| --- | --- |
| Add / Create | Create a new entity once. |
| Save / Save changes | Validate and commit an explicit document draft. |
| Done | Close an automatically saved editor; not an atomic Save. |
| Close | Hide the editor without losing unfinished work. |
| Cancel | Leave the intended operation without applying it. Canceling a confirmation preserves the underlying draft. |
| Discard draft / Discard changes | Abandon an unfinished creation / restore the latest saved version. |
| Delete / Remove | Remove an existing entity or association; name the affected object. |
| Undo | Reverse a completed action only when reversal is actually possible. |
| Retry | Repeat the failed operation in place without reloading. |

## Protect intent

- Individual field saves use `useDraftField` and the established local-first path. Escape cancels an uncommitted edit, not a queued change. Preserve same-field ordering and independent saves. Rollback requires a field-specific reason in a toast and a flash on the affected visible control or summary.
- For explicit Save and creation, keep a working draft separate from committed data, calculations, history and the outbox. Scope it by account, campaign, character, collection and target as applicable. Preserve incomplete input, selected definitions and options across folds, filters, navigation and reload. Never persist credentials or secrets. Protect pending work on sign-out; purge on confirmed sign-out or access loss.
- Dirty means different from the saved baseline. Use a subtle primary accent and **Unsaved changes** by the actions, a marked existing pencil with **Resume editing <name>** when collapsed, and **Resume draft** in place of Add for unfinished creations. Mark relevant folded destinations without changing entry counts. No global draft dashboard, per-field dots, amber draft warnings or routine saving captions. Saved summaries continue to show committed values.
- Clear only the submitted snapshot on success. A later edit must survive an older success or failure. Guard keyboard and pointer submission alike. On concurrent updates merge independent changes; preserve overlapping changes for explicit review with saved and draft values. Discard restores the latest saved state, never deletes pending outbox work. Confirm meaningful loss by name; focus **Keep editing**, and let Escape keep the draft. No prompts for clean forms or non-destructive navigation.

## Validate and recover

Preserve raw text. Distinguish blank from zero. Never silently substitute, truncate, round or clamp a submitted value. Use shared schema limits, identify the invalid field and correction inline, associate errors programmatically, reveal folded ancestors and focus the first problem on submit. Block the operation until valid. Do not rely on a toast for an editable validation problem.

Distinguish first load, successful empty, no combined matches, offline without data, stale cached data, failed read and lost access. Use `QueryReadError` where appropriate. Retain authorized results on transient failure, mark stale information where freshness matters, and offer Retry. Never present a failed read as empty or an online-only write as queued. Updates only offer user-initiated Reload; an incompatible build must explain paused sync and keep recovery reachable after dismissal.

## Match protection to consequences

Routine reversible changes need no confirmation. Offer reliable Undo for easily reversible removal; otherwise confirm costly or permanent loss by name with a safe default. Verify recipient identity and privilege for access changes. Show affected items, settings and additions/updates/removals before consequential bulk operations. Selection follows visible, ordered rows after search, filters, grouping and folds. Excluded categories must remain unchanged at apply time, not merely in a preview snapshot.

## Make the complete workflow accessible

- Persistent visible labels and units, contextual accessible names, visible focus, meaningful programmatic states and announced async outcomes. Never rely solely on color, hover, drag or keyboard modifiers.
- Support keyboard, mouse and touch through completion. Keep active suggestions visible; stale results cannot be selected. Escape dismisses the innermost overlay and restores useful focus. Follow the shared viewport collision and native-dialog patterns.
- Navigate to the named destination, reveal it through folds and filters and focus it. Preserve Back context, deep links, text selection and intentional focus. Give combined search/filter results an accurate count and a way to remove filters hidden at the current width.
- Prefer semantic theme tokens and legible secondary text. Keep compact glyphs inside adequate hit areas. Keep layouts stable during saves. Write copy about choices, consequences and corrections, not implementation details.

## Prove the behavior

Exercise the visible controls and resulting data, including close/reopen, navigate/back, reload, invalid values and boundaries, slow success with newer typing, failure/retry, concurrent change, permission loss, keyboard-only and touch operation where applicable. Use synthetic data, the existing isolated test stack and scoped browser scenarios. Inspect the actual surface in relevant themes and breakpoint boundaries. Check focus, containment and overlap, not just CSS or scroll width. Update the living specs with any behavior change.
