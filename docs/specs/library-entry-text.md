# Library entries as printed lines

A campaign library entry is read and written the way a rulebook prints it: a name,
one line per rule, then a description.

```
Name: Surgery
Rating: IQ/Very Hard
Defaults: First Aid−12, Physician−5
Prerequisites: First Aid or Physician
Source: B223

Treats wounds that first aid cannot.
```

`src/shared/domain/entryText/` is the one registry of those lines. The library
editor, the in-app guide and agents all use it, so they accept and refuse the same
writing. It is pure TypeScript with no DOM, database or network access.

## Principles

1. **Understood or refused, never guessed.** A reader accepts text only when it
   means one thing. Anything else is a problem with an exact range, a sentence that
   says what to write, and one-click corrections where one is likely. A name the
   library lacks is refused unless it is in double quotes.
2. **The stored rule is the truth; the line is a view of it.** A line is printed only
   when it reads back as the same rule. Otherwise the rule is kept exactly as stored
   and edited as YAML. An unchanged line returns the stored rule itself, so ids, keys
   and other details the text does not show survive an edit.
3. **Unwritten means absent.** There is no "none" or "not set" state, and no control
   asks about one. The exceptions are printed by books: `Defaults: None` says the
   skill has no default, while a missing Defaults line means it is not recorded.
   A new skill without that line stores unknown defaults (`null`), not an empty list.

## The contract

`contract.ts` defines `EntryLine`:

| Member | Purpose |
|---|---|
| `id`, `label` | Stable id for drafts and problems; the label people see and write. Both are unique within a category. |
| `owns` | Schema fields this line answers for. Each field of a category has exactly one owner. A line that shares a field, such as `Covers` with `DR`, owns nothing. |
| `required` | The line is always present; the value is its text in a new entry. |
| `repeats` | Several may be written, such as one per attack. |
| `block` | The text may run over several rows. |
| `suggests` | Categories whose names are offered while typing. |
| `examples` | A few texts to copy, usually one to four, each with a sentence saying what it means. A line with none only keeps older data readable and is never offered. |
| `rules` | Finds the stored rules behind the line. None means the line is unwritten. |
| `write` | Prints one rule, or returns null when no text says it exactly. |
| `read` | Reads text over the stored rule it was printed from, or refuses it. |
| `fields` | Turns all rules of this kind into schema fields. An empty list clears them. Called only when the rules changed, or a field in `follows` did. |
| `follows` | Fields of earlier lines the rule builds on, as a race's variant builds on the race. |
| `absent` | Fields a new entry needs when the line is not written and the schema has no default. |
| `check` | Finds a contradiction with the finished entry's other lines, such as a limitation that raises the cost. What an untouched stored entry says always fits. |
| `continues` | Finds the stored rule a rewritten line continues, such as the attack of the same name. |

An `EntryContext` supplies the names, sourcebooks and stored entries of the library
being written in. Pass only rows the reader may see.

`entryText.ts` works on whole entries:

- `writeEntry` prints an entry's lines and lists the ones that are `unwritable`.
- `readEntry` reads them over the stored entry, reports every problem, then validates
  the result with the category's create schema. It returns no body while a problem
  remains.
- `writeEntryDocument` and `readEntryDocument` use the plain-text form shown above.
  Later rows of a block line are indented. A blank line, or a `Description:` label
  (`Notes:` for a sourcebook), starts the description. Labels ignore case and a final
  "s". A rule below the blank line is reported rather than taken as description.
  Without its stored entry, a document creates new ids and keys.

Names hold 160 characters and one row of a line holds 21,000. A sourcebook's prose is
stored as `notes`; every other category uses `description`. `UNPRINTED_FIELDS`
(`key` and `extraction`) belong to no line and are edited only as YAML.

## Where the lines are

| Path | Contents |
|---|---|
| `sections.ts` | `ENTRY_LINES`, each category's lines in printing order, and `ENTRY_SCHEMAS`, its create schema. |
| `common.ts` | Source, edition, access and tag lines, and small helpers. |
| `exactLine.ts`, `notes.ts`, `words.ts` | Print-only-what-reads-back wrapper, prose and choice lines, trailing notes, lists and quotes. |
| `traits.ts`, `traitOptions.ts`, `modifiers.ts`, `modifierCost.ts` | Trait type and cost, variants, enhancements and limitations. |
| `skills.ts`, `specialties.ts`, `procedures.ts`, `procedures/` | Skill rating, tech level, specialties, defaults, prerequisites, and the When, Action and Benefit lines. |
| `items.ts`, `items/` | Price, attacks, armor, containers and magic. |
| `effects.ts`, `activeEffects.ts`, `enchantments.ts` | Gives, Lasts, Grants, With other, Fits and Level. |
| `races.ts`, `races/` | Race parts, lenses, and variants written as differences. |
| `spells.ts`, `techniques.ts`, `styles.ts`, `languages.ts`, `sources.ts` | The remaining categories. |
| `../ruleText.ts` | Readers and writers for skill defaults, prerequisites, trait cost and attacks. |

## Rules that stay YAML

The entry shows a short summary in place of such a line, and **Edit as YAML** opens the
whole entry. Current cases:

- **Prices:** a trait or item formula with choices, tables or calls to other rules; a
  modifier cost with conditions, calls, rounding or limits the line would not show. If
  only an item's cost or only its weight is a formula, the other stays editable.
- **Bonuses and effects:** a weapon selector with an attack key but no attack name, or
  one that names a character's own inventory item; a capability with a condition label
  but no group.
- **Skill procedures:** conditions on campaign settings or on sheet values the lines
  have no words for; yes-or-no conditions on sheet values; a margin with the wrong
  sign; one rule that asks two different questions in the same words.
- **Items:** armor marked both front only and back only, or with a side but no body
  parts; an item marked as armor with no armor data; a shield side without a Defense
  Bonus; weightless capacity on something that is not a container; an attack the
  attack wording cannot express.
- **Races:** a variant whose race or own profile has two traits, or two skills, with
  the same name.
- **Text:** line breaks inside a one-row line, blank rows inside a longer one, tags or
  groups that contain a comma, semicolon or quote, and racial or modifier prose that
  contains `¶`, which those lines print for a line break.

When one of several repeated lines has no text form, `readEntry` keeps that rule in
its place while the others are edited.

## Who uses it

| Consumer | Use |
|---|---|
| `client/features/library/EntryEditor.tsx` | Edits an entry as its lines; `RuleLine` marks problems and suggests names, `WriteRule` starts a line. |
| `client/features/library/EntryView.tsx`, `librarySections.ts` | Read view, and some values in the list. |
| `client/features/library/entryDraft.ts` | One working-draft field per kind of line. |
| `client/features/library/libraryBulk.ts` | Wording of source and access changes. |
| `client/features/help/LibraryLineReference.tsx` | The guide's list of every line with examples. |
| `server/routes/campaignLibraryLines.ts` | `get_library_line_reference`: labels, examples and refused wording. |
| `server/routes/campaignLibraryText.ts` | `read_library_entries` and `write_library_entries`; see [MCP agent access](mcp-agent-access.md#library-entries-as-text). |

YAML import and export, REST and sync use the stored fields, not the lines. See
[interaction-design.md](interaction-design.md#campaign-library-workspace) for the
editor's behavior.

## Adding a field or line

1. Add the field to the create and update schemas. If it is JSON, follow
   [json-fields.md](json-fields.md).
2. Give it an owner: extend the line that already prints that rule, or add a line and
   place it in the category's list where a book would print it. Use book wording, a
   real minus sign (−) and no internal codes. Accept `-`, `–` and `−`.
3. Decide what the unwritten line means, and return that from `fields([])`. If the
   schema has no default, also return it from `absent`. If the column is neither
   nullable nor cleared by `fields`, check `entrySaveBody` in `entryDraft.ts`: a field
   left out of a patch keeps its old value.
4. Write one to four examples. If they name rules the example library lacks, extend it
   in `entryText.test.ts`.
5. Add tests beside the file: wording a GM would really type, wording that must be
   refused, and a seeded round-trip loop that never reads a rule back as a different one.
6. For wording that agents often get wrong, add it to `COMMON_MISTAKES` in
   `campaignLibraryLines.ts`, and update the
   [authoring skill](../../skills/gpc-library-authoring/SKILL.md) references.

A new category also needs entries in `sections.ts`, `librarySections.ts` and
`LibraryLineReference.tsx`.

`entryText.test.ts` fails when a field has no owner or two, when an example is not
understood, or when an entry in `bootstrap/*.yaml` does not print and read back.
