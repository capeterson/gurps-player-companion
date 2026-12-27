/**
 * How each category's lines are set on the page. Reading and editing share it,
 * so an entry looks the same before, during and after a change. It arranges the
 * lines and prints their labels; what a line says is the shared line registry's.
 */
import type { EntryLine } from '../../../shared/domain/entryText/contract.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';

interface Together {
  /** Short lines that share one row, in this order. */
  readonly lines: readonly string[];
  readonly join: ', ' | '; ' | '. ';
}
interface Layout {
  /** Follows the name in brackets. The citation always closes the heading. */
  readonly heading?: string;
  readonly together?: readonly Together[];
  /** The bold words a line opens with; null where its own words suffice. Otherwise its label. */
  readonly leads?: Readonly<Record<string, string | null>>;
  /** Lines that open with a name of their own, which is set bold up to this mark. */
  readonly named?: Readonly<Record<string, ':' | ','>>;
  /** Lines set apart as entries within the entry. */
  readonly inset?: readonly string[];
}

const LAYOUTS: Readonly<Record<LibrarySectionKey, Layout>> = {
  sources: {
    heading: 'abbreviation',
    together: [{ lines: ['bookEdition', 'priority'], join: ', ' }],
    leads: { bookEdition: null, priority: 'priority' },
  },
  modifiers: {
    heading: 'category',
    together: [{ lines: ['cost'], join: '. ' }],
    leads: { cost: null, applies: 'Applies to' },
  },
  races: {
    heading: 'kind',
    together: [{ lines: ['points', 'attributes'], join: '. ' }],
    leads: {
      points: null,
      attributes: null,
      gives: 'Gives',
      removes: 'Removes',
      variants: null,
      forms: 'Form',
    },
    named: { variants: ',', forms: ',' },
    inset: ['variants', 'forms'],
  },
  traits: {
    heading: 'kind',
    together: [{ lines: ['cost'], join: '. ' }],
    leads: { cost: null, gives: 'Gives' },
  },
  skills: {
    heading: 'rating',
    leads: { gives: 'Gives', when: 'When', action: null, benefit: null },
    named: { action: ':', benefit: ':' },
  },
  spells: {
    heading: 'difficulty',
    together: [{ lines: ['cost', 'castingTime', 'duration'], join: '. ' }],
    leads: { college: null, cost: 'Costs', castingTime: 'Takes', duration: 'Lasts' },
  },
  items: {
    heading: 'category',
    together: [
      { lines: ['cost', 'weight', 'quantity'], join: ', ' },
      { lines: ['covers', 'armor'], join: '; ' },
    ],
    leads: {
      cost: null,
      weight: null,
      quantity: 'quantity',
      attacks: null,
      shield: null,
      dr: 'DR',
      covers: 'Covers',
      armor: null,
      lightened: 'Lightened',
      container: 'Holds',
      powerstone: 'Powerstone',
      casts: 'Casts',
      enchantments: 'Enchanted with',
    },
    named: { attacks: ':' },
  },
  languages: { heading: 'form' },
  techniques: {
    heading: 'difficulty',
    together: [{ lines: ['defaults', 'limit'], join: '. ' }],
    leads: { defaults: 'Defaults to', limit: 'Cannot exceed' },
  },
  maneuvers: {},
  styles: { leads: { techniques: 'Technique:' } },
  enchantments: {
    leads: { fits: 'Fits', gives: 'Gives', level: 'Level', repeats: 'With other' },
  },
  activeEffects: {
    leads: { lasts: 'Lasts', gives: 'Gives', grants: 'Grants', repeats: 'With other' },
  },
  buildTemplates: {},
};

/** Several clauses on one row stand close together; a single value has room around its mark. */
const SEVERAL: readonly string[] = ['attributes', 'armor', 'covers', 'duration'];

export interface PrintedLine {
  readonly line: EntryLine;
  readonly lead: string | null;
  readonly named: ':' | ',' | null;
  readonly inset: boolean;
  /** Printed alone among others on its row, so its mark is set a little wider. */
  readonly wide: boolean;
}
export interface PrintedRow {
  readonly lines: readonly PrintedLine[];
  /** Null when the row is one line with the page to itself. */
  readonly join: string | null;
}
export interface PrintedPage {
  readonly heading: PrintedLine | null;
  readonly citation: PrintedLine | null;
  readonly rows: readonly PrintedRow[];
}

function arrange(section: LibrarySectionKey): PrintedPage {
  const { heading, together = [], leads = {}, named = {}, inset = [] } = LAYOUTS[section];
  const all = ENTRY_LINES[section];
  const printed = (id: string): PrintedLine | null => {
    const line = all.find((item) => item.id === id);
    if (!line) return null;
    const lead = id === heading ? null : leads[id];
    return {
      line,
      lead: lead === undefined ? `${line.label}:` : lead,
      wide:
        lead === null &&
        typeof line.marks === 'function' &&
        !named[id] &&
        !SEVERAL.includes(id) &&
        (id === heading || together.some(({ lines }) => lines.includes(id))),
      named: named[id] ?? null,
      inset: inset.includes(id),
    };
  };
  const placed = new Set([heading, 'source', 'access']);
  const rows: PrintedRow[] = [];
  for (const { id } of all) {
    if (placed.has(id)) continue;
    const shared = together.find((row) => row.lines.includes(id));
    const ids = shared?.lines ?? [id];
    for (const item of ids) placed.add(item);
    rows.push({
      lines: ids.flatMap((item) => printed(item) ?? []),
      join: shared?.join ?? null,
    });
  }
  return { heading: heading ? printed(heading) : null, citation: printed('source'), rows };
}

const PAGES = Object.fromEntries(
  (Object.keys(LAYOUTS) as LibrarySectionKey[]).map((section) => [section, arrange(section)]),
) as Readonly<Record<LibrarySectionKey, PrintedPage>>;
export const printedPage = (section: LibrarySectionKey): PrintedPage => PAGES[section];

/** Where a line's own name ends, such as "Swing:" in "Swing: sw+1 cut". */
export function nameEnd(text: string, mark: ':' | ',' | null): number {
  const row = text.split('\n', 1)[0] ?? '';
  if (!mark) return 0;
  const at = row.indexOf(mark);
  return mark === ':' ? at + 1 : Math.max(0, at);
}

/** What follows one of several lines on a row: the join, or a full stop at the end. */
export function joinAfter(row: PrintedRow, text: string | null, last: boolean): string {
  if (row.join === null || text === null) return '';
  const mark = last ? '.' : row.join.trimEnd();
  return /[.!?]$/.test(text.trim()) && mark === '.' ? '' : mark;
}
