# Items, enchantments, spells and effects

Each block marked `entry` is a whole entry the server accepts, given the entries in `skills-and-traits.md`. Blocks marked `refused` show common mistakes. The server's own list of lines comes from `get_library_line_reference`.

## Contents

- Items
- Enchantments
- Spells
- Effects

## Items

An item is only what its lines say. A weapon needs an `Attack` line, armor needs `DR` and `Covers`, a pack needs `Holds`.

```entry items
Name: Boarding Hook
Category: weapon
Cost: $60
Weight: 3 lb
Attack: Swing: sw+1 cut, reach 1, parry 0, ST 10
Attack: Thrust: thr imp, reach 1, parry 0, ST 10
Source: HBR 40

A hooked blade on a short shaft.
```

```entry items
Name: Oilskin Coat
Category: armor
Cost: $90
Weight: 6 lb
DR: 1
Covers: torso, both arms and both legs
Armor: flexible
Source: HBR 41

Keeps out rain and light blows.
```

- Write one `Attack` line for each row of the weapon table, in the table's order.
- Copy damage as printed, such as `sw+1 cut`. Do not work it out for a ST.
- Weapon tables put the skill in a heading. Name it at the end of each attack when the library has that skill.
- When a ranged attack's ammunition weight and basis are stated, add a clause such as `Ammo weight 0.4 lb per full reload` to that `Attack` line. The other bases are `per projectile`, `per power cell` and `per pack`. Leave the clause out if either part is unknown. Do not infer it from Shots or add it to the item's `Weight` line.
- One price and one weight per item. When a table gives a price for each size, write one item for each size.
- For recorded equipment ratings, write `Tech level: 8–10` (or a single level), `Superscience: Yes` for a superscience marker, and `Legality class: 3` for LC 3. Omit an unrecorded rating. The marker does not require a tech level, and the campaign’s tech level is not a fallback.

```refused items
Name: Ship's Lantern
Category: gear
Cost: $20 to $60
Weight: 2 lb
Source: HBR 42
```

## Enchantments

```entry enchantments
Name: Surehold
Fits: weapons
Gives: +1 to hit
Source: HBR 50

The weapon never slips from a wet hand.
```

An item carries it with an `Enchanted with` line. The enchantment must be in the library or in the same batch.

```entry items
Name: Captain's Hook
Category: weapon
Cost: $900
Weight: 3 lb
Attack: Swing: sw+1 cut, reach 1, parry 0, ST 10
Enchanted with: Surehold, Power 15
Source: HBR 51
```

## Spells

```entry spells
Name: Calm Water
Difficulty: Hard
College: Water
Class: Area
Cost: 4 to cast, 2 to maintain
Time to cast: 3 seconds
Duration: 1 minute
Source: HBR 60

Flattens waves close to the caster.
```

Write one or more comma-separated classes in printed order, such as `Class: Regular, Resisted`. Omit the line if unrecorded. It does not choose targeting, cost, or a resistance roll.

Write `Resisted by: Will or HT, whichever is higher` when the source gives that wording. Keep any qualifications on the same line. Sunbolt displays this text without choosing a score or resolving a roll. The resistance wording and `Class: Resisted` are independent; omit either if unrecorded.

`Cost` takes one number for casting and one for maintaining. When the source gives a cost for each yard or each die, write the smallest cost and explain the rest in the description.

```refused spells
Name: Raise Wind
Difficulty: Hard
College: Air
Cost: 1/10 per yard
Source: HBR 61
```

## Effects

A temporary effect the GM or a player can put on a character.

```entry activeEffects
Name: Soaked and Cold
Lasts: 10 minutes
Gives: −1 to DX
Source: HBR 70

After a fall into cold water.
```
