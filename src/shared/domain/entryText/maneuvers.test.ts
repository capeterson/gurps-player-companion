import { expect, it } from 'bun:test';
import { libraryManeuverCreate } from '../../schemas/maneuver.ts';
import { readEntryDocument, writeEntryDocument } from './entryText.ts';
import { exampleLibrary } from './lineTests.ts';

it('round-trips an original maneuver, including every bounded rule and procedure field', () => {
  const stored = libraryManeuverCreate.parse({
    name: 'Lantern Guard',
    eligibility: 'Carry a lit lantern.',
    mechanics: {
      movement: { allowance: 'half', forwardOnly: false },
      attack: { mode: 'melee', skillBonus: -2, swingThrustBonus: 'defensive' },
      defense: {
        unavailable: ['parry', 'block'],
        bonus: { kind: 'dodge', amount: 2 },
        penalty: -1,
        retreat: false,
        source: 'not_attacking_source',
      },
    },
    procedures: [
      {
        phase: 'action',
        operation: 'resolve',
        relation: 'on_success',
        target: 'same',
        inputs: ['range', 'terrain'],
        guidance: 'Check the clear space — then continue.',
      },
    ],
    variants: [
      {
        key: 'short_route',
        name: 'Near Path',
        mechanics: { movement: { allowance: 'step' }, defense: { retreat: false } },
        procedures: [{ phase: 'trigger', operation: 'move', guidance: 'Follow the signal.' }],
      },
    ],
  });
  const { text, unwritable } = writeEntryDocument('maneuvers', stored, exampleLibrary);
  expect(unwritable).toEqual([]);
  expect(readEntryDocument('maneuvers', text, exampleLibrary)).toEqual({ ok: true, body: stored });
});

it('changes and removes individual mechanics without replacing siblings', () => {
  const stored = libraryManeuverCreate.parse({
    name: 'Lantern Guard',
    mechanics: {
      movement: { allowance: 'half' },
      attack: { mode: 'none' },
      defense: { unavailable: ['block'], retreat: false },
    },
  });
  const result = readEntryDocument(
    'maneuvers',
    'Name: Lantern Guard\nAction: No attack\nDefenses: No Parry\nRetreat: No retreat',
    exampleLibrary,
    stored,
  );
  if (!result.ok) throw new Error('Expected the edited entry to be understood.');
  expect(result.body.mechanics).toEqual({
    attack: { mode: 'none' },
    defense: { unavailable: ['parry'], retreat: false },
  });
});

it('refuses an ambiguous defense allowance and points to the exact words to change', () => {
  const result = readEntryDocument(
    'maneuvers',
    'Name: Lantern Guard\nDefenses: Dodge or Block',
    exampleLibrary,
  );
  if (result.ok) throw new Error('A defense allowance must not be interpreted as a prohibition.');
  expect(result.problems).toMatchObject([{ documentLine: 2, start: 10, end: 24, fixes: [] }]);
});

it('keeps an unprintable existing procedure when another printed rule changes', () => {
  const stored = libraryManeuverCreate.parse({
    name: 'Lantern Guard',
    procedures: [
      { phase: 'carryover', operation: 'ready', guidance: 'First signal.\n\nSecond signal.' },
    ],
  });
  const printed = writeEntryDocument('maneuvers', stored, exampleLibrary);
  expect(printed.unwritable).toEqual(['procedure']);
  expect(
    readEntryDocument('maneuvers', `${printed.text}\nMovement: Step`, exampleLibrary, stored),
  ).toMatchObject({
    ok: true,
    body: { mechanics: { movement: { allowance: 'step' } }, procedures: stored.procedures },
  });
});
