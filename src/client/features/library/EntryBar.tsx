import type { ReactNode } from 'react';
import { AppIcon } from '../../components/ui/AppIcon.tsx';

/** Where an entry on a screen of its own goes back to. */
export interface EntryBack {
  /** The category it was opened from. */
  readonly label: string;
  readonly onBack: () => void;
}

/** The one header of an entry on a narrow screen: the way back and what can be done here. */
export function EntryBar({
  back,
  children,
  below,
}: {
  back: EntryBack;
  children?: ReactNode;
  /** Stays under the header, such as the list of things to fix. */
  below?: ReactNode;
}) {
  return (
    <div className="library-entry-bar">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          className="btn btn-ghost btn-sm mr-auto min-h-10 shrink-0 px-2"
          onMouseDown={(event) => event.preventDefault()}
          onClick={back.onBack}
        >
          <AppIcon name="chevronRight" size={16} className="shrink-0 rotate-180" />
          {back.label}
        </button>
        {children}
      </div>
      {below}
    </div>
  );
}
