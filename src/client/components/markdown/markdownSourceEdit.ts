/**
 * Pure helpers for the raw-markdown editor: link address validation, link
 * detection/replacement and the toolbar's inline/line formatting. Each edit
 * takes the text and a [start, end) selection and returns the new text with
 * the selection that should be restored.
 */

export interface SourceEdit {
  text: string;
  start: number;
  end: number;
}

export type LinkAddress = { href: string; error?: undefined } | { href?: undefined; error: string };

const ALLOWED_SCHEMES: Record<string, true> = { http: true, https: true, mailto: true, tel: true };

/** Normalise a typed link address, or explain why it cannot be used. */
export function normalizeLinkAddress(input: string): LinkAddress {
  const trimmed = input.trim();
  if (trimmed === '') return { error: 'Enter a link address.' };
  if (/\s/.test(trimmed)) return { error: 'A link address cannot contain spaces.' };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1]?.toLowerCase();
  const hostWithPort = /^[^/:?#]+:\d+(?:[/?#]|$)/.test(trimmed);
  if (scheme && !hostWithPort) {
    if (!ALLOWED_SCHEMES[scheme]) {
      return { error: 'Use an http, https, mailto or tel address.' };
    }
    if (scheme === 'mailto' || scheme === 'tel') {
      return trimmed.length > scheme.length + 1
        ? { href: trimmed }
        : { error: 'Enter a link address.' };
    }
    return isWebUrl(trimmed) ? { href: trimmed } : { error: 'Enter a valid web address.' };
  }
  const href = `https://${trimmed}`;
  return isWebUrl(href) ? { href } : { error: 'Enter a valid web address.' };
}

function isWebUrl(href: string): boolean {
  try {
    const url = new URL(href);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

const LINK_PATTERN = /\[((?:\\.|[^\]\\\n])*)\]\(([^)\s]*)\)/g;

export interface SourceLink {
  /** Offsets of the whole `[label](href)` token. */
  from: number;
  to: number;
  label: string;
  href: string;
}

function unescapeLabel(label: string): string {
  return label.replace(/\\([[\]\\])/g, '$1');
}

function escapeLabel(label: string): string {
  return label.replace(/([[\]\\])/g, '\\$1');
}

function escapeHref(href: string): string {
  return href.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** The markdown link the selection touches (caret inside, or overlapping). */
export function findSourceLink(text: string, start: number, end: number): SourceLink | null {
  for (const match of text.matchAll(LINK_PATTERN)) {
    const from = match.index;
    const to = from + match[0].length;
    const touches = start === end ? start > from && start < to : start < to && end > from;
    if (touches) return { from, to, label: unescapeLabel(match[1] ?? ''), href: match[2] ?? '' };
  }
  return null;
}

/** Replace the selection (or the link containing it) with `[label](href)`. */
export function applySourceLink(
  text: string,
  start: number,
  end: number,
  link: { href: string; label: string },
): SourceEdit {
  const existing = findSourceLink(text, start, end);
  const from = existing?.from ?? start;
  const to = existing?.to ?? end;
  const token = `[${escapeLabel(link.label || link.href)}](${escapeHref(link.href)})`;
  const next = text.slice(0, from) + token + text.slice(to);
  return { text: next, start: from + token.length, end: from + token.length };
}

/** Replace the link containing the selection by its label. */
export function removeSourceLink(text: string, start: number, end: number): SourceEdit {
  const existing = findSourceLink(text, start, end);
  if (!existing) return { text, start, end };
  const next = text.slice(0, existing.from) + existing.label + text.slice(existing.to);
  return { text: next, start: existing.from, end: existing.from + existing.label.length };
}

/** Toggle an inline marker (`**`, `_`, `~~`) around the selection. */
export function toggleInlineMarker(
  text: string,
  start: number,
  end: number,
  marker: string,
): SourceEdit {
  const n = marker.length;
  const wrapped = text.slice(start - n, start) === marker && text.slice(end, end + n) === marker;
  if (wrapped) {
    return {
      text: text.slice(0, start - n) + text.slice(start, end) + text.slice(end + n),
      start: start - n,
      end: end - n,
    };
  }
  const selected = text.slice(start, end);
  if (selected.length >= 2 * n && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(n, selected.length - n);
    return {
      text: text.slice(0, start) + inner + text.slice(end),
      start,
      end: start + inner.length,
    };
  }
  return {
    text: text.slice(0, start) + marker + selected + marker + text.slice(end),
    start: start + n,
    end: end + n,
  };
}

export type LinePrefix = 'heading' | 'bullet' | 'ordered' | 'quote';

const PREFIX_PATTERN: Record<LinePrefix, RegExp> = {
  heading: /^## /,
  bullet: /^[-*+] /,
  ordered: /^\d+\. /,
  quote: /^> ?/,
};

const LIST_MARKER = /^(?:[-*+]|\d+\.) /;

/** Toggle a block prefix on every line the selection touches. */
export function toggleLinePrefix(
  text: string,
  start: number,
  end: number,
  kind: LinePrefix,
): SourceEdit {
  const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  // A selection ending right after a newline does not include the next line.
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const nextBreak = text.indexOf('\n', probe);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(lineStart, lineEnd).split('\n');
  const pattern = PREFIX_PATTERN[kind];
  const target = lines.filter((line) => line.trim() !== '');
  const remove = target.length > 0 && target.every((line) => pattern.test(line));
  let counter = 0;
  const out = lines.map((line) => {
    if (remove) return line.replace(pattern, '');
    if (line.trim() === '' && lines.length > 1) return line;
    counter += 1;
    const stripped = line.replace(
      kind === 'bullet' || kind === 'ordered' ? LIST_MARKER : pattern,
      '',
    );
    switch (kind) {
      case 'heading':
        return `## ${stripped}`;
      case 'bullet':
        return `- ${stripped}`;
      case 'ordered':
        return `${counter}. ${stripped}`;
      case 'quote':
        return `> ${stripped}`;
    }
  });
  const block = out.join('\n');
  return {
    text: text.slice(0, lineStart) + block + text.slice(lineEnd),
    start: lineStart,
    end: lineStart + block.length,
  };
}

/** Toggle a fenced code block around the selection (or an empty block). */
export function toggleCodeFence(text: string, start: number, end: number): SourceEdit {
  const selected = text.slice(start, end);
  const fenced = /^```[^\n]*\n([\s\S]*)\n```$/.exec(selected);
  if (fenced) {
    const inner = fenced[1] ?? '';
    return {
      text: text.slice(0, start) + inner + text.slice(end),
      start,
      end: start + inner.length,
    };
  }
  const lead = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
  const trail = end < text.length && text[end] !== '\n' ? '\n' : '';
  const open = `${lead}\`\`\`\n`;
  const next = `${text.slice(0, start)}${open}${selected}\n\`\`\`${trail}${text.slice(end)}`;
  return { text: next, start: start + open.length, end: start + open.length + selected.length };
}
