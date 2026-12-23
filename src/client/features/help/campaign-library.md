## Start small

A campaign library holds the definitions your players reuse: traits, skills, spells, equipment, races and the rest. An entry describes the rule. A character's copy records that character's own choices, points and quantities.

Everyone in the campaign can browse the library. Only the **campaign owner** can change it; being a campaign manager is not enough.

Write the entries you need for the next session first. Try each on a test character before the session, especially one with levels, options or a bonus.

## Write an entry

An entry is written the way a book prints it. Copy the lines you have, and leave out the ones you don't:

> **Surgery** · IQ/Very Hard · B223
> **Defaults:** First Aid−12, Physician−5, Physiology−8, or Veterinary−5
> **Prerequisites:** First Aid or Physician

- Choose **Write a rule** and type the start of its name, or paste a line such as **Defaults: IQ−5** and press Enter. On a phone, tap a suggestion above the keyboard. **Examples** shows how to write the current rule.
- Names that aren't in the library are marked, with likely corrections. Put a name in "quotes" to keep it anyway.
- A line you don't write doesn't exist. To remove a rule, delete its line. If the book says **Default: None**, write **None**.
- If a line can be read two ways, you're asked which one you mean. Nothing is guessed.
- **Save** lists anything that still needs fixing. Select a problem to go straight to it.
- **Close** or the back arrow keeps unfinished writing for later. **Discard changes** goes back to the saved entry.

Describe the rule in your own words below the lines. The description is for people: writing "+1 to Dodge" there changes nothing on a sheet. Write it as a **Gives** line instead.

## See what the app understood

- A **solid outline** is a rule the app uses. Press it to see what it changes, by how much and when. While you write, Alt+Down does the same.
- A **dashed outline** was not understood. The wavy line is under the words to fix.
- A **dotted underline** is still being typed.
- Everything else is text. The app does nothing with it.

## Every line you can write

These are all the lines, with examples you can copy. The same examples appear beside the entry while you write.

## Books and editions

Add each book once under **Sources**, with its title and abbreviation, such as **B** for the Basic Set. Then cite it in any entry as **B223**. If two books share an abbreviation, add the edition in brackets: **B (Fourth Edition) 223**.

When two books define the same thing, keep both. **Add another edition**, in an entry's menu, makes the second one. Write **Edition: preferred** on the one players should be offered first. Otherwise the source with the lower **Priority** number comes first.

**Duplicate** is different: it makes a separate entry of its own, such as a masterwork version of a sword.

## Who can see and use an entry

The button at the end of each entry says what players can do with it. Open it to change that.

- **Hidden** keeps it to you. Characters who already have it keep it.
- **Needs review** lets players read it, but nobody can add it to a character yet. Use this while you are still checking a rule.
- **Reference only** is for examples and background that nobody should ever add.

If a player can't find something, check this first, then the edition and the filters in their picker.

## What the app works out

The app uses the lines for costs, levels, defaults, prerequisites, bonuses, armor and attacks. It does not read the description, and it leaves these to you and the GM:

- **Spell prerequisites** are text only. They are shown, not checked.
- **Spell durations** don't start a timer. The caster chooses the energy to spend when casting, so explain variable costs in the description.
- **Skill actions** show the roll, time and results. They don't spend resources or apply the outcome to anyone.
- **"When" lines** apply only when the player says so: press the situation in a roll, or switch it on beside the number (⬡) to leave it on. Use the same words in every entry that shares a situation. A change to the time is shown, not worked out.

Some imported rules are too complicated for a line, such as a price worked out from several choices. The entry shows a summary and keeps the rule exactly. **Edit as YAML** in the entry's menu changes it.

## Temporary effects

Temporary effects are experimental. The campaign owner turns them on under **Campaign settings → Experimental features**. While they are off, you can still write them, but characters can't use them.

An effect says how long it **Lasts** and what it **Gives**. If it is applied twice, only the highest bonus counts, unless you write that bonuses add up. Players apply effects from **Combat → Active Effects**. Applying one doesn't use up the item it came from.

## Bring in a whole book

Copying many entries by hand is slow. If you use an AI assistant connected to Sunbolt, ask it to add entries from material you supply. It writes the same lines you would, and has every line checked before anything is saved. Ask it to hold entries for review, then read through them yourself.

Only add material you have the right to use, and describe rules in your own words with a page reference.

To change many existing entries at once, choose **Select** above the list. You can change their source, change who can use them, or delete them. You see every result before it is applied.

## Import and export

Open **Import & export** in the Library menu. **Export YAML** copies the whole library or the books you choose. Entries without a book are left out of a book export. An export is not a backup of characters or campaign settings.

Importing needs a connection. Choose the file, then how to apply it:

- **Merge** adds new entries and updates matching ones. It never deletes.
- **Replace** also deletes entries that are missing from the file. With books selected, it only affects those books.

Entries match by their YAML `key`, their book and, for traits, their type. Read the review before you confirm: it lists what will be added, changed and removed.

## Change something players already have

Changing an entry doesn't change what a character paid. Rules linked to the entry can be updated from the character sheet, and prices are recalculated only when you ask: open the trait or item on the sheet and choose **Recalculate points** or **Recalculate price**.

Before a correction that affects everyone, try it on one character.

## If something looks wrong

**You can't add or edit:** only the campaign owner can. Check that you are in the right campaign.

**A bonus is missing:** look for a **Gives** line. For equipment, check that the item is equipped, and that its "when" situation is on (⬡ beside the number).

**A price didn't change:** characters keep the price they paid until it is recalculated.

**A change came back undone:** the server refused it. The message says why; fix that and save again.
