import { type ReactNode, type Ref, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

function subscribe(notify: () => void) {
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', notify);
  viewport?.addEventListener('scroll', notify);
  window.addEventListener('resize', notify);
  return () => {
    viewport?.removeEventListener('resize', notify);
    viewport?.removeEventListener('scroll', notify);
    window.removeEventListener('resize', notify);
  };
}
/** How much of the page's bottom edge the on-screen keyboard covers. */
const covered = () => {
  const viewport = window.visualViewport;
  return viewport
    ? Math.max(0, Math.round(window.innerHeight - viewport.offsetTop - viewport.height))
    : 0;
};

/**
 * Help for the field being typed in, resting on the keyboard. `slot` receives
 * the field's own suggestions; `help` opens above them. `panel` receives what a
 * pressed rule means, which has the strip to itself. Nothing in it takes the
 * caret away.
 */
export function KeyboardStrip({
  slot,
  panel,
  help,
  children,
}: {
  slot: Ref<HTMLDivElement>;
  panel: Ref<HTMLDivElement>;
  help: ReactNode;
  children?: ReactNode;
}) {
  const bottom = useSyncExternalStore(subscribe, covered);
  return createPortal(
    <div
      data-keyboard-strip
      style={{ bottom }}
      className="library-strip fixed inset-x-0 z-40 border-t border-base-300 bg-base-200 px-2 py-1.5 shadow-lg"
      onPointerDown={(event) => event.preventDefault()}
    >
      <div ref={panel} className="library-strip-panel" />
      {help && <div className="max-h-[40dvh] overflow-y-auto px-2 pb-2">{help}</div>}
      <div className="flex min-w-0 items-center gap-2">
        <div ref={slot} className="flex min-w-0 flex-1 items-center gap-1" />
        {children}
      </div>
    </div>,
    document.body,
  );
}
