import { Fragment } from 'react';
import { accessLine } from '../../../shared/domain/entryText/common.ts';
import type { EntryContext, WrittenLine } from '../../../shared/domain/entryText/contract.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { useAppHeaderBottom } from '../../hooks/useAppHeaderBottom.ts';
import { useDropdownMenu } from '../../hooks/useDropdownMenu.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';
import { type EntryAccess, accessLabel } from './entrySummaries.ts';

const OPEN: EntryAccess = { restricted: false, status: 'complete' };

const GROUPS: readonly {
  title: string;
  choices: readonly { label: string; wanted: Partial<EntryAccess> }[];
}[] = [
  {
    title: 'Players',
    choices: [
      { label: 'Visible', wanted: { restricted: false } },
      { label: 'Hidden', wanted: { restricted: true } },
    ],
  },
  {
    title: 'Characters',
    choices: [
      { label: 'Can add', wanted: { status: 'complete' } },
      { label: 'Needs review', wanted: { status: 'needs_review' } },
      { label: 'Reference only', wanted: { status: 'reference_only' } },
    ],
  },
];

/** The entry's Access line: one button naming the state, with the choices in its menu. */
export function AccessMenu({
  line,
  context,
  className,
  declaration = false,
  onChange,
}: {
  line: WrittenLine | undefined;
  context: EntryContext;
  className: string;
  declaration?: boolean;
  onChange: (text: string) => void;
}) {
  const read = line?.text.trim() ? accessLine.read(line.text, context, undefined) : null;
  const access = read?.ok ? (read.value as EntryAccess) : OPEN;
  const menu = useDropdownMenu();
  const minimumTop = useAppHeaderBottom();
  const panel = useViewportBoundedOverlay<HTMLUListElement>(true, undefined, {
    constrainHeight: true,
    minimumTop,
  });
  return (
    <div data-entry-field="access" className={className}>
      <details ref={menu.ref} className="dropdown dropdown-top">
        <summary className="btn btn-ghost btn-sm min-h-10 gap-1.5 font-normal">
          <span className="sr-only">Player access: </span>
          <span aria-live="polite">{accessLabel(access, declaration)}</span>
          <AppIcon name="chevronDown" size={14} />
        </summary>
        <ul
          ref={panel}
          style={{
            maxHeight:
              'min(calc(100dvh - 1rem), var(--viewport-overlay-available-height, calc(100dvh - 5rem)))',
            transform: 'translateX(var(--viewport-overlay-shift-x, 0px))',
          }}
          className="menu dropdown-content z-30 mb-1 w-48 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2 shadow-arcane-lg"
        >
          {GROUPS.map((group) => (
            <Fragment key={group.title}>
              <li className="menu-title">
                {declaration && group.title === 'Characters' ? 'Declaration' : group.title}
              </li>
              {group.choices.map(({ label, wanted }) => {
                const chosen = Object.entries(wanted).every(
                  ([key, value]) => access[key as keyof EntryAccess] === value,
                );
                return (
                  <li key={label}>
                    <button
                      type="button"
                      aria-pressed={chosen}
                      className={`min-h-10 ${chosen ? 'menu-active' : ''}`}
                      onClick={() => {
                        menu.close(true);
                        onChange(accessLine.write({ ...access, ...wanted }, context) ?? '');
                      }}
                    >
                      {declaration && label === 'Can add' ? 'Can declare' : label}
                    </button>
                  </li>
                );
              })}
            </Fragment>
          ))}
        </ul>
      </details>
    </div>
  );
}
