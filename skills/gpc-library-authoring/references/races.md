# Races and lenses

Each block marked `entry` is a whole entry the server accepts, given the entries in the other reference files. Blocks marked `refused` show common mistakes. The server's own list of lines comes from `get_library_line_reference`.

## Races

```entry races
Name: Tidefolk
Type: Race
Points: 24 points
Attributes: ST −1, HT +1
Traits: Amphibious [10], Night Vision 3 [3]
Traits: Keen Balance [15]
  Gives +1 to DX.
Skills: Rigging (IQ/Average) [2]
Feature: Skin shimmers in moonlight.
Source: HBR 80

Shore dwellers who are at home in the water.
```

- `Points` is the total the source prints. Compare it with the sum of the parts. When they differ, keep the printed total and tell the user.
- Put the points of each trait and skill in square brackets: `Night Vision 3 [3]`. Traits and skills of a race are written out here; they do not need to be in the library.
- Give the attribute and difficulty of a skill in parentheses.
- Something with no points and no game effect is a `Feature`.
- A trait that changes numbers says how on the next row, indented by two spaces.

```refused races
Name: Cliff Folk
Type: Race
Points: 5
  Attributes: ST +1
Source: HBR 81
```

## Variants and forms

A variant is written as what differs from the race. Its rows after the first are indented.

```entry races
Name: Reef Kin
Type: Race
Points: 15 points
Attributes: HT +1
Traits: Night Vision 5 [5]
Variant: Deep Reef Kin, 20 points
  As Reef Kin. Adds Dark Vision [5].
Source: HBR 82
```

Copy the variant's own printed total. Do not add it up from the race.

## Lenses

A lens is bought on top of a race, or on top of a human.

```entry races
Name: Storm-Marked
Type: Lens
Points: 5 points
Attributes: Will +1
Compatible races: Tidefolk, Reef Kin
Source: HBR 83
```

`Removes` names traits or skills of the race that the lens replaces.
