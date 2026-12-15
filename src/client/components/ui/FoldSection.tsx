import { type ReactNode, useId, useLayoutEffect, useState } from 'react';
import { AppIcon, type AppIconName } from './AppIcon.tsx';

interface FoldSectionProps {
  preferenceKey: string;
  title: string;
  icon?: AppIconName;
  summary?: ReactNode;
  /** Always visible at the right edge of the header, folded or not (e.g. a status badge). */
  titleExtra?: ReactNode;
  /** An unfinished creation draft exists for this collection (subtle pencil, announced). */
  hasDraft?: boolean;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  children: ReactNode;
  className?: string;
}

/** Device-only presentation preference. Hidden content stays mounted to retain drafts. */
export function FoldSection({
  preferenceKey,
  title,
  icon,
  summary,
  titleExtra,
  hasDraft = false,
  defaultOpen = true,
  forceOpen = false,
  children,
  className = '',
}: FoldSectionProps) {
  const storageKey = `gpc:fold:${preferenceKey}`;
  const readPreference = () => {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored === null ? defaultOpen : stored !== 'closed';
    } catch {
      return defaultOpen;
    }
  };
  const [preference, setPreference] = useState(() => ({ key: storageKey, open: readPreference() }));
  const open = preference.key === storageKey ? preference.open : readPreference();
  useLayoutEffect(() => {
    if (forceOpen) setPreference({ key: storageKey, open: true });
  }, [forceOpen, storageKey]);
  const id = useId();
  const draftId = `${id}-draft`;
  function toggle() {
    const next = !open;
    setPreference({ key: storageKey, open: next });
    try {
      localStorage.setItem(storageKey, next ? 'open' : 'closed');
    } catch {
      /* Storage can be unavailable; folding still works. */
    }
  }
  return (
    <section className={`card fold-section min-w-0 ${className}`}>
      <h2 className="fold-band">
        <button
          type="button"
          className="fold-heading"
          aria-expanded={open}
          aria-controls={id}
          aria-describedby={hasDraft ? draftId : undefined}
          onClick={toggle}
        >
          <span aria-hidden="true" className="text-muted">
            <AppIcon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
          </span>
          {icon && <AppIcon name={icon} size={18} className="text-muted" />}
          <span className="label-eyebrow">{title}</span>
          {hasDraft && <AppIcon name="edit" size={12} className="text-primary" />}
        </button>
        {titleExtra && <span className="ml-auto shrink-0">{titleExtra}</span>}
        {!open && summary && (
          <span
            className={`${titleExtra ? 'ml-3' : 'ml-auto'} min-w-0 text-right text-xs text-muted font-normal`}
          >
            {summary}
          </span>
        )}
      </h2>
      {hasDraft && (
        <span id={draftId} className="sr-only">
          Unfinished draft
        </span>
      )}
      <div id={id} hidden={!open} className="fold-body">
        {children}
      </div>
    </section>
  );
}
