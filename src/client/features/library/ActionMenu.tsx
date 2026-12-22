import { Link } from 'react-router-dom';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { useAppHeaderBottom } from '../../hooks/useAppHeaderBottom.ts';
import { useDropdownMenu } from '../../hooks/useDropdownMenu.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';

export type MenuAction = { readonly label: string; readonly destructive?: boolean } & (
  | { readonly onSelect: () => void }
  /** A place to go; a new tab keeps what is being written open. */
  | { readonly to: string; readonly newTab?: boolean }
);

/** The ⋯ menu for actions that are not worth a button of their own. */
export function ActionMenu({ label, actions }: { label: string; actions: readonly MenuAction[] }) {
  const menu = useDropdownMenu();
  const minimumTop = useAppHeaderBottom();
  const panel = useViewportBoundedOverlay<HTMLUListElement>(true, undefined, {
    constrainHeight: true,
    minimumTop,
  });
  return (
    <details ref={menu.ref} className="dropdown dropdown-end shrink-0">
      <summary className="btn btn-ghost btn-square btn-sm min-h-10 min-w-10" aria-label={label}>
        <AppIcon name="more" size={18} />
      </summary>
      <ul
        ref={panel}
        style={{
          maxHeight:
            'min(calc(100dvh - 1rem), var(--viewport-overlay-available-height, calc(100dvh - 5rem)))',
          transform: 'translateX(var(--viewport-overlay-shift-x, 0px))',
        }}
        className="menu dropdown-content z-30 mt-1 w-56 max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-2 shadow-arcane-lg"
      >
        {actions.map((action) => (
          <li key={action.label}>
            {'to' in action ? (
              <Link
                to={action.to}
                className="min-h-10"
                onClick={() => menu.close()}
                {...(action.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              >
                {action.label}
                {action.newTab && <span className="sr-only"> (opens in a new tab)</span>}
              </Link>
            ) : (
              <button
                type="button"
                className={`min-h-10 ${action.destructive ? 'text-error' : ''}`}
                onClick={() => {
                  menu.close(true);
                  action.onSelect();
                }}
              >
                {action.label}
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
