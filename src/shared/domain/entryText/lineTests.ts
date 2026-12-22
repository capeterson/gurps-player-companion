/** Shared by the tests of single lines: a library to read in, and seeded random choices. */
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import type { EntryContext, EntryFields } from './contract.ts';

export function libraryOf(
  entries: Partial<Record<LibrarySectionKey, readonly EntryFields[]>>,
  sources: EntryContext['sources'] = [],
): EntryContext {
  return {
    sources,
    names: Object.fromEntries(
      LIBRARY_SECTIONS.map((section) => [
        section,
        (entries[section] ?? []).map((entry) => String(entry.name)),
      ]),
    ) as unknown as EntryContext['names'],
    entries: (section) => entries[section] ?? [],
  };
}

export function choices(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  const maybe = <T>(make: () => T) => (random() < 0.4 ? make() : undefined);
  const list = <T>(max: number, make: () => T) => Array.from({ length: int(0, max) }, make);
  return { int, pick, maybe, list };
}
