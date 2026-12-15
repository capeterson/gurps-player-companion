import type { ButtonHTMLAttributes } from 'react';
import { AppIcon } from './AppIcon.tsx';

/** Canonical handle for every explicitly reorderable control in the app. */
export function DragHandle({
  className = '',
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      draggable
      title={title ?? 'Drag to reorder, or focus and use the up/down arrow keys'}
      className={`btn btn-ghost btn-xs min-h-6 min-w-6 cursor-grab px-1 text-dim active:cursor-grabbing pointer-coarse:h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${className}`}
      {...props}
    >
      <AppIcon name="gripVertical" size={16} />
    </button>
  );
}
