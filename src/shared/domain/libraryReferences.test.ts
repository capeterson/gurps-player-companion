import { describe, expect, test } from 'bun:test';
import type { CalculationDefinitionV1, RuleReference } from '../schemas/calculation.ts';
import type { LibraryGraphEntry } from './libraryGraph.ts';
import { followLibraryIdentity } from './libraryReferences.ts';

const OLD = '0193b3c0-f1f0-7000-8000-00000000a101';
const NEW = '0193b3c0-f1f0-7000-8000-00000000a102';
const calling = (reference: Partial<RuleReference>): CalculationDefinitionV1 => ({
  version: 1,
  inputs: [],
  tables: [],
  nodes: [
    {
      id: 'points',
      op: 'call',
      reference: { section: 'traits', key: 'magery', sourceId: OLD, ...reference },
      output: 'points',
      arguments: {},
    },
  ],
  outputs: [],
});
const magery: LibraryGraphEntry = {
  id: 'magery',
  name: 'Magery',
  key: 'magery',
  kind: 'advantage',
  sourceId: OLD,
};
const applies = (traits: Partial<RuleReference>[]) => ({
  universal: false,
  traits: traits.map((ref) => ({
    section: 'traits' as const,
    key: 'magery',
    sourceId: OLD,
    ...ref,
  })),
});
const referenceIn = (calculation: unknown) =>
  (calculation as CalculationDefinitionV1).nodes.map(
    (node) => 'reference' in node && node.reference,
  );

describe('followLibraryIdentity', () => {
  test('rewrites every kind of reference to the moved trait and nothing else', () => {
    const moved = { ...magery, sourceId: NEW };
    const graph = {
      traits: [
        magery,
        {
          id: 'edition',
          name: 'Magery',
          key: 'magery',
          kind: 'advantage',
          sourceId: NEW.replace('2', '3'),
        },
        {
          id: 'parent',
          name: 'Wizardry',
          kind: 'advantage',
          availableModifiers: [
            { name: 'Kept', category: 'limitation', costType: 'percent', costValue: -10 },
            {
              name: 'Shared',
              category: 'limitation',
              costType: 'percent',
              costValue: -20,
              calculation: calling({ kind: 'advantage' }),
            },
          ],
        },
      ],
      items: [
        { id: 'staff', name: 'Staff', calculation: calling({ key: '  MAGERY ' }) },
        { id: 'other', name: 'Other', calculation: calling({ sourceId: null }) },
        { id: 'item-ref', name: 'Item', calculation: calling({ section: 'items' }) },
      ],
      modifiers: [
        {
          id: 'only',
          name: 'One College',
          applicability: applies([{ kind: 'advantage' }, { key: 'luck' }]),
        },
        { id: 'elsewhere', name: 'Elsewhere', applicability: applies([{ kind: 'perk' }]) },
      ],
    } as unknown as Record<string, LibraryGraphEntry[]>;
    const before = structuredClone(graph);
    const followed = followLibraryIdentity(graph, 'traits', magery, moved);
    expect(graph).toEqual(before);
    expect(followed.map(({ section, entry }) => `${section}/${entry.id}`)).toEqual([
      'traits/parent',
      'items/staff',
      'modifiers/only',
    ]);
    const [parent, staff, only] = followed;
    expect(Object.keys(parent?.changes ?? {})).toEqual(['availableModifiers']);
    expect(parent?.entry.availableModifiers?.[0]).toEqual(
      before.traits?.[2]?.availableModifiers?.[0] as never,
    );
    expect(referenceIn(parent?.entry.availableModifiers?.[1]?.calculation)).toEqual([
      { section: 'traits', key: 'magery', sourceId: NEW, kind: 'advantage' },
    ]);
    // A reference without a type stays without one.
    expect(referenceIn(staff?.changes.calculation)).toEqual([
      { section: 'traits', key: 'magery', sourceId: NEW },
    ]);
    expect((only?.changes.applicability as ReturnType<typeof applies>).traits).toEqual([
      { section: 'traits', key: 'magery', sourceId: NEW, kind: 'advantage' },
      { section: 'traits', key: 'luck', sourceId: OLD },
    ]);
  });

  test('follows a changed key and type, and an entry that refers to itself', () => {
    const own = { ...magery, calculation: calling({ kind: 'advantage' }) };
    const after = { ...own, key: 'magery (revised)', kind: 'perk' };
    const [followed] = followLibraryIdentity({ traits: [own] }, 'traits', own, after);
    expect(followed?.entry.key).toBe('magery (revised)');
    expect(referenceIn(followed?.changes.calculation)).toEqual([
      { section: 'traits', key: 'magery (revised)', sourceId: OLD, kind: 'perk' },
    ]);
  });

  test('a rename or an ordinary edit moves nothing', () => {
    const graph = { traits: [magery], items: [{ id: 'i', name: 'I', calculation: calling({}) }] };
    expect(
      followLibraryIdentity(graph, 'traits', magery, { ...magery, name: 'Mage Gift' }),
    ).toEqual([]);
  });

  test('a lens follows the key of its race unless another edition keeps it', () => {
    const elf = { id: 'elf', name: 'Elf', key: 'elf', kind: 'race', sourceId: OLD };
    const lens = { id: 'lens', name: 'High', kind: 'lens', compatibleRaceKeys: ['Elf', 'dwarf'] };
    const after = { ...elf, key: 'wood elf' };
    const [followed] = followLibraryIdentity({ races: [elf, lens] }, 'races', elf, after);
    expect(followed?.changes).toEqual({ compatibleRaceKeys: ['wood elf', 'dwarf'] });
    const twin = { ...elf, id: 'twin', sourceId: NEW };
    expect(followLibraryIdentity({ races: [elf, twin, lens] }, 'races', elf, after)).toEqual([]);
  });
});
