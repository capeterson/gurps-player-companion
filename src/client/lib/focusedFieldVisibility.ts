import { editingFocusBounds } from './editingFocusBounds.ts';

/** Input types that do not take typed text or show a caret. */
const NON_TEXT_INPUT_TYPES: Record<string, true> = {
  button: true,
  checkbox: true,
  color: true,
  file: true,
  hidden: true,
  image: true,
  radio: true,
  range: true,
  reset: true,
  submit: true,
};

/**
 * Page-provided distances from the layout viewport top to the first unobscured
 * content line, in px. Pages with sticky chrome below the app header set one on
 * an ancestor of their editors: the library toolbar (`--editing-scroll-offset`)
 * and the character status bar (`--sheet-sticky-offset`).
 */
const TOP_OFFSET_PROPERTIES = ['--editing-scroll-offset', '--sheet-sticky-offset'] as const;

/** Floating UI that may sit over a field without being page chrome. */
const OVERLAY_SELECTOR =
  'dialog, [popover], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], .modal, .toast, .dropdown-content';

const EDGE_GAP = 8;
/**
 * Height changes below this, measured from the size the field was last placed
 * for, are browser toolbars showing or hiding while the user scrolls; following
 * them would pull the page back to the field. Measuring from that settled size
 * rather than the previous event catches keyboards that animate in small steps.
 */
const KEYBOARD_MIN_HEIGHT = 100;
/** Zoom scale changes below this are rounding, not a zoom the caret must follow. */
const SCALE_EPSILON = 0.001;
/** Quiet period after which a followed resize (keyboard, rotation) is settled. */
const RESIZE_SETTLE_MS = 300;
/** Room for the visible label above a single-line field. */
const LABEL_SPACE = 24;

/** A control that takes typed text, so the software keyboard covers part of the screen. */
export function isTextEntry(element: EventTarget | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element instanceof HTMLTextAreaElement || element.isContentEditable) return true;
  return element instanceof HTMLInputElement && NON_TEXT_INPUT_TYPES[element.type] !== true;
}

/** Selects take no caret, but they are still edited in place; buttons and links only by keyboard. */
function needsVisibility(element: HTMLElement) {
  if (isTextEntry(element) || element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLButtonElement || element instanceof HTMLAnchorElement)
    return element.matches(':focus-visible');
  return false;
}

function isPinned(element: Element) {
  const position = getComputedStyle(element).position;
  return position === 'fixed' || position === 'sticky';
}

/** Fields inside overlays, dialogs and pinned chrome scroll with them, not with the page. */
function scrollsWithPage(element: HTMLElement, main: HTMLElement) {
  if (element.closest(OVERLAY_SELECTOR)) return false;
  for (let node = element.parentElement; node && node !== main; node = node.parentElement) {
    if (isPinned(node)) return false;
  }
  return true;
}

function pageTopOffset(element: HTMLElement) {
  const style = getComputedStyle(element);
  for (const property of TOP_OFFSET_PROPERTIES) {
    const value = Number.parseFloat(style.getPropertyValue(property));
    if (Number.isFinite(value)) return value;
  }
  const header = document.querySelector('.app-header');
  return Math.max(0, header?.getBoundingClientRect().bottom ?? 0) + EDGE_GAP;
}

/** Pinned page chrome (not a transient overlay) painted over `x, y` instead of the field. */
function pinnedChromeAt(x: number, y: number, field: HTMLElement): DOMRect | null {
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null;
  const hit = document.elementFromPoint(x, y);
  if (!hit || field.contains(hit) || hit.contains(field) || hit.closest(OVERLAY_SELECTOR))
    return null;
  for (let node: Element | null = hit; node && node !== document.body; node = node.parentElement) {
    if (isPinned(node)) return node.getBoundingClientRect();
  }
  return null;
}

/**
 * Narrow the clear area so it excludes fixed chrome the page did not declare,
 * such as the sheet dock or its corner navigation button, probed along the
 * field's top and bottom edges across its visible width. Chrome in the lower
 * half of the visible area bounds it from below, otherwise from above, so a
 * field or caret completely under the chrome still moves clear of it.
 */
function clearOfPinnedChrome(
  field: HTMLElement,
  bounds: DOMRect,
  area: { top: number; bottom: number; left: number; right: number },
  middle: number,
) {
  const xs = new Set(
    [bounds.left + 1, bounds.left + bounds.width / 2, bounds.right - 1].map((x) =>
      Math.round(Math.min(Math.max(x, area.left), area.right)),
    ),
  );
  const ys = new Set([Math.round(bounds.top + 1), Math.round(bounds.bottom - 1)]);
  let { top, bottom } = area;
  for (const x of xs) {
    for (const y of ys) {
      const chrome = pinnedChromeAt(x, y, field);
      if (!chrome) continue;
      if (chrome.top + chrome.height / 2 >= middle)
        bottom = Math.min(bottom, chrome.top - EDGE_GAP);
      else top = Math.max(top, chrome.bottom + EDGE_GAP);
    }
  }
  return { top, bottom };
}

/**
 * Scroll the focused field's editing point into the clear area. Returns
 * whether it scrolled, so the caller can check the new position once more for
 * chrome that only covers it after the move.
 */
function placeEditingPoint(active: HTMLElement): boolean {
  const visual = window.visualViewport;
  const viewportTop = visual?.offsetTop ?? 0;
  const viewportBottom = viewportTop + (visual?.height ?? window.innerHeight);
  const labelSpace =
    active instanceof HTMLInputElement || active instanceof HTMLSelectElement ? LABEL_SPACE : 0;
  const left = (visual?.offsetLeft ?? 0) + EDGE_GAP;
  const right = left + (visual?.width ?? window.innerWidth) - 2 * EDGE_GAP;
  const bounds = editingFocusBounds(active);
  const { top, bottom } = clearOfPinnedChrome(
    active,
    bounds,
    {
      top: Math.max(viewportTop + EDGE_GAP, pageTopOffset(active) + labelSpace),
      bottom: viewportBottom - EDGE_GAP,
      left,
      right,
    },
    (viewportTop + viewportBottom) / 2,
  );

  if (bounds.top >= top && bounds.bottom <= bottom && bounds.left >= left && bounds.right <= right)
    return false;

  // A whole editor can intersect the screen while its caret is clipped.
  // Native scrolling of the editing point can also pan a pinch-zoomed
  // visual viewport when the layout document has no horizontal overflow.
  const marker = document.createElement('span');
  marker.setAttribute('aria-hidden', 'true');
  Object.assign(marker.style, {
    position: 'absolute',
    pointerEvents: 'none',
    visibility: 'hidden',
    left: `${bounds.left + window.scrollX}px`,
    top: `${bounds.top + window.scrollY}px`,
    width: `${Math.max(1, bounds.width)}px`,
    height: `${bounds.height}px`,
    scrollMarginTop: `${Math.max(EDGE_GAP, top - viewportTop)}px`,
    scrollMarginBottom: `${Math.max(EDGE_GAP, viewportBottom - bottom)}px`,
    scrollMarginInline: `${EDGE_GAP}px`,
  });
  document.body.append(marker);
  try {
    marker.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  } finally {
    marker.remove();
  }
  return true;
}

/**
 * Keep the focused field, caret or keyboard-focused action of an in-page
 * editor clear of the sticky app header, page chrome (the library toolbar,
 * the character status bar and dock) and the software keyboard. It reacts
 * only to focus, typing and caret moves in a text field, and to viewport
 * resizes from the keyboard, rotation, browser zoom or a zoom scale change,
 * and scrolls the minimum needed, so reading and panning stay free and a zoom
 * moves the view only when it leaves the editing point hidden. One document-level
 * installation serves every page; dialogs and overlays keep their own viewport
 * handling. Returns the uninstaller.
 */
export function installFocusedFieldVisibility(): () => void {
  let frame = 0;
  const keepVisible = () => {
    cancelAnimationFrame(frame);
    // Wait two frames: viewport resizes and caret moves settle layout first.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !needsVisibility(active)) return;
        const main = active.closest('main');
        if (!main || !scrollsWithPage(active, main)) return;
        // A second pass finds chrome that covers the field only after it moved.
        if (placeEditingPoint(active)) placeEditingPoint(active);
      });
    });
  };

  // Typing and caret moves matter only while a text field has focus, so the
  // document-wide selection listener is attached for that time alone.
  let tracking = false;
  const track = (next: boolean) => {
    if (next === tracking) return;
    tracking = next;
    if (next) {
      document.addEventListener('input', keepVisible);
      document.addEventListener('selectionchange', keepVisible);
    } else {
      document.removeEventListener('input', keepVisible);
      document.removeEventListener('selectionchange', keepVisible);
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    track(isTextEntry(event.target));
    keepVisible();
  };
  const onFocusOut = (event: FocusEvent) => {
    // Focus moving to another element reports it in focusin; leaving to the
    // page body has no focusin.
    if (!event.relatedTarget) track(false);
  };

  // Follow the keyboard, rotation, browser zoom and zoom scale changes, not
  // toolbar slides or panning. Visible height times scale is unchanged by
  // pinching, so the keyboard is measured apart from the scale itself.
  const viewportSize = () => {
    const visual = window.visualViewport;
    const scale = visual?.scale ?? 1;
    return {
      width: window.innerWidth,
      height: (visual?.height ?? window.innerHeight) * scale,
      scale,
    };
  };
  let settled = viewportSize();
  let following = false;
  let settleTimer: number | undefined;
  const onResize = () => {
    if (!following) {
      const next = viewportSize();
      if (
        next.width === settled.width &&
        Math.abs(next.scale - settled.scale) < SCALE_EPSILON &&
        Math.abs(next.height - settled.height) < KEYBOARD_MIN_HEIGHT
      )
        return;
      following = true;
    }
    // Keep following every step of an animated resize until it settles.
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      following = false;
      settled = viewportSize();
    }, RESIZE_SETTLE_MS);
    keepVisible();
  };

  track(isTextEntry(document.activeElement));
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  return () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(settleTimer);
    track(false);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    window.removeEventListener('resize', onResize);
    window.visualViewport?.removeEventListener('resize', onResize);
  };
}
