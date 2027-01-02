import { type ComponentProps, type ReactNode, useState } from 'react';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { Table, type TableValues } from '../../../components/ui/Table.tsx';
import type { DraftValues } from '../../../drafts/index.ts';
import { InlineCreation } from './SheetCreationControls.tsx';
import type { SkillSort } from './skillTablePreferences.ts';
import type { TraitSort } from './traitTablePreferences.ts';
import type { SheetCreationDraft } from './useSheetCreationDraft.ts';
import { type CharacterTableOrder, SortableHeader } from './useSortableCharacterRows.tsx';

export interface EntryDisclosure {
  mode: 'closed' | 'details' | 'edit';
  onMode: (mode: EntryDisclosure['mode']) => void;
}

const POINTS_AND_LEVEL = [
  {
    label: 'Points',
    sort: 'points',
    headerClassName: 'w-11 text-right sm:w-14',
    shortLabel: 'Pts',
  },
  { label: 'Level', sort: 'level', headerClassName: 'w-12 text-right sm:w-16', shortLabel: 'Lvl' },
] as const;

const layouts = {
  skill: {
    title: 'Skills',
    heading: 'Skills & abilities',
    columns: [
      { label: 'Skill', sort: 'name' },
      {
        label: 'Attr/Dif',
        sort: 'basis',
        headerClassName: 'w-0 px-0 text-center sm:w-20',
        hideButtonOnMobile: true,
      },
      ...POINTS_AND_LEVEL,
    ],
  },
  trait: {
    title: 'Traits',
    heading: 'Advantages, disadvantages & quirks',
    columns: [
      { label: 'Trait', sort: 'name' },
      {
        label: 'Type',
        sort: 'kind',
        headerClassName: 'w-0 px-0 text-center sm:w-32',
        hideButtonOnMobile: true,
      },
      ...POINTS_AND_LEVEL,
    ],
  },
} as const;

function headings<Sort extends string>(
  ordering: CharacterTableOrder<Sort>,
  columns: readonly Omit<ComponentProps<typeof SortableHeader<Sort>>, 'preferences' | 'onSort'>[],
) {
  return columns.map((column) => (
    <SortableHeader
      key={column.sort}
      {...column}
      preferences={ordering.preferences}
      onSort={ordering.sortBy}
    />
  ));
}

/** The panel supplies its own search rules and decides which filtered editors stay mounted. */
export function RankedEntryTable<T extends DraftValues & { name: string }>(
  props: {
    character: CharacterDetail;
    canWrite: boolean;
    hideHeading: boolean;
    defaults: T;
    renderForm: (creation: SheetCreationDraft<T>) => ReactNode;
    query: string;
    onQuery: (value: string) => void;
    filterRows: readonly TableValues[];
    searchRows: readonly TableValues[];
    children: (disclosure: (id: string) => EntryDisclosure) => ReactNode;
  } & (
    | { collection: 'skill'; ordering: CharacterTableOrder<SkillSort> }
    | { collection: 'trait'; ordering: CharacterTableOrder<TraitSort> }
  ),
) {
  const { character, collection, hideHeading, filterRows, searchRows, query, ordering } = props;
  const { title, heading } = layouts[collection];
  const plural = `${collection}s`;
  const inset = hideHeading ? 'pb-3' : 'px-4 pb-3 sm:px-5';
  const [expanded, setExpanded] = useState<{ id: string; mode: EntryDisclosure['mode'] } | null>(
    null,
  );
  function disclosure(id: string): EntryDisclosure {
    return {
      mode: expanded?.id === id ? expanded.mode : 'closed',
      onMode: (mode) => setExpanded(mode === 'closed' ? null : { id, mode }),
    };
  }
  return (
    <>
      <InlineCreation
        character={character}
        collection={collection}
        canWrite={props.canWrite}
        defaults={props.defaults}
        className={inset}
        header={(toggle) => (
          <header
            className={`flex items-center justify-between gap-3 pb-3 ${hideHeading ? '' : 'px-4 pt-4 sm:px-5 sm:pt-5'}`}
          >
            <div className={collection === 'trait' ? 'min-w-0 flex-1' : undefined}>
              {!hideHeading && (
                <>
                  <p className="label-eyebrow">{title}</p>
                  <h2 className="font-display text-2xl">{heading}</h2>
                </>
              )}
              <p className={`${hideHeading ? '' : 'mt-1 '}text-xs text-base-content/60`}>
                {filterRows.length} {filterRows.length === 1 ? collection : plural}
              </p>
            </div>
            {toggle}
          </header>
        )}
      >
        {props.renderForm}
      </InlineCreation>
      {filterRows.length === 0 ? (
        <p className={`pb-5 text-sm text-base-content/60 ${hideHeading ? '' : 'px-4 sm:px-5'}`}>
          No {plural} yet.
        </p>
      ) : (
        <>
          <div className={inset}>
            <label className="input input-sm flex w-full items-center gap-2 bg-base-200">
              <svg
                className="h-4 w-4 shrink-0 fill-none stroke-current text-base-content/50"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="6.5" />
                <path d="m15 15 5 5" />
              </svg>
              <input
                type="search"
                className="min-w-0 grow"
                aria-label={`Search ${plural}`}
                placeholder={`Search ${plural}…`}
                value={query}
                onChange={(event) => props.onQuery(event.target.value)}
              />
            </label>
          </div>
          <div className="border-t border-base-300">
            <Table
              preferenceKey={`${character.id}:${plural}`}
              filterRows={filterRows}
              searchRows={searchRows}
              className="table table-sm w-full table-fixed"
              aria-label={title}
            >
              <caption className="sr-only">Character {plural}. Sort with column headings.</caption>
              <thead>
                <tr>
                  {props.collection === 'skill'
                    ? headings(props.ordering, layouts.skill.columns)
                    : headings(props.ordering, layouts.trait.columns)}
                </tr>
              </thead>
              {props.children(disclosure)}
            </Table>
          </div>
          {searchRows.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-base-content/60">
              No {plural} match “{query}”.
            </p>
          )}
          {ordering.saveFailed && (
            <output
              className={`block pb-3 text-xs text-warning ${hideHeading ? '' : 'px-4 sm:px-5'}`}
            >
              This browser could not save the {collection} order. It will reset when you leave this
              page.
            </output>
          )}
        </>
      )}
    </>
  );
}
