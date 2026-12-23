# Books, skills, traits and what builds on them

Each block marked `entry` is a whole entry the server accepts, and together they are one valid batch. Blocks marked `refused` show common mistakes. The server's own list of lines comes from `get_library_line_reference`.

## Contents

- Books
- Skills
- Traits
- Modifiers
- Techniques, styles and languages

## Books

Use the usual abbreviation: B for the Basic Set, MA for Martial Arts. Look for the book first; new campaigns already have common ones. When another book uses the abbreviation, give an `Edition`, and cite it as `HBR (Second Printing) 12`.

```entry sources
Name: Harbor Rules
Abbreviation: HBR
Edition: Second Printing

House rules for ships and harbors.
```

A citation is the abbreviation and page, not the title:

```refused skills
Name: Knot Work
Rating: DX/Easy
Source: Harbor Rules, page 12
```

## Skills

```entry skills
Name: Knot Work
Rating: DX/Easy
Defaults: DX−4, Rigging−2
Source: HBR 12

Tying, splicing and undoing knots quickly.
```

```entry skills
Name: Rigging
Rating: IQ/Average
Tech level: chosen when learned
Specialties: choose Square, Lateen, or Junk
Defaults: IQ−5, Knot Work−4
Prerequisites: 1 point in Knot Work
Source: HBR 13

Setting and repairing the sails and lines of one kind of ship.
```

- “DX/E” and “DX/Easy” are the same. Write the attribute the source prints.
- `/TL` in a skill's name becomes `Tech level: chosen when learned`. Leave `/TL` out of the name.
- “You must specialize” is `choose`; “optional specialties” is `may choose`. Without a list, write `choose any`.
- Write every default the source prints, with its penalty. A default that depends on circumstances belongs in the description.

```refused skills
Name: Star Reading
Rating: IQ/Average
Defaults: IQ−5, any navigation skill
Source: HBR 14
```

When the defaults are unreadable, say so and leave the line out:

```entry skills
Name: Star Reading
Rating: IQ/Average
Source: HBR 14
Access: needs review

Missing: the defaults could not be read in the source. Finding a course by the stars.
```

## Traits

`Cost` is what the source prints. Disadvantages are negative.

```entry traits
Name: Sea Legs
Type: Advantage
Cost: 5 points
Gives: +1 to Rigging
Source: HBR 20

Never seasick, and steady on a moving deck.
```

```entry traits
Name: Storm Sense
Type: Advantage
Cost: 10 points + 5/level
Limitation: Only at Sea, −20%
Source: HBR 21

Feels storms coming, a day ahead for each level.
```

- Write a bonus as `Gives` only when it always applies as printed. A bonus with a condition the line cannot say belongs in the description. Then mention it in your report.
- An enhancement or limitation only this trait can have is a line of the trait. One that many traits share is its own modifier.

```refused traits
Name: Lucky Sailor
Type: Advantage
Cost: 5 or 10 points
Source: HBR 22
```

## Modifiers

```entry modifiers
Name: Needs Open Sky
Type: Limitation
Cost: −10%
Applies to: Storm Sense
Source: HBR 23

Does not work indoors or below deck.
```

A percentage needs its sign and its `%`. `Applies to` names traits exactly, or says `all traits`.

## Techniques, styles and languages

```entry techniques
Name: One-Handed Splice
Difficulty: Hard
Defaults: Knot Work−3
Cannot exceed: Knot Work
Source: HBR 15

Splicing a line while holding on with the other hand.
```

```entry styles
Name: Topman Training
Skills: Knot Work, Rigging
Techniques: One-Handed Splice
Source: HBR 30

How crews train their best climbers.
```

```entry languages
Name: Harbor Sign
Type: Sign language
Source: HBR 31

Hand signs used between ships.
```

For a spoken language, leave out the `Type` line.
