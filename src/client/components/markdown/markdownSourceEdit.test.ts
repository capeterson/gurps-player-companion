import { describe, expect, it } from 'vitest';
import {
  applySourceLink,
  findSourceLink,
  normalizeLinkAddress,
  removeSourceLink,
  toggleCodeFence,
  toggleInlineMarker,
  toggleLinePrefix,
} from './markdownSourceEdit.ts';

describe('normalizeLinkAddress', () => {
  it('adds https to bare hosts and keeps allowed schemes', () => {
    expect(normalizeLinkAddress(' example.com/a ')).toEqual({ href: 'https://example.com/a' });
    expect(normalizeLinkAddress('http://example.com')).toEqual({ href: 'http://example.com' });
    expect(normalizeLinkAddress('mailto:a@example.com')).toEqual({ href: 'mailto:a@example.com' });
    expect(normalizeLinkAddress('localhost:3000/x')).toEqual({ href: 'https://localhost:3000/x' });
  });

  it('rejects empty, spaced, unsafe-scheme and hostless addresses', () => {
    expect(normalizeLinkAddress('   ').error).toBeTruthy();
    expect(normalizeLinkAddress('exa mple.com').error).toBeTruthy();
    expect(normalizeLinkAddress('javascript:alert(1)').error).toBeTruthy();
    expect(normalizeLinkAddress('JAVASCRIPT:alert(1)').error).toBeTruthy();
    expect(normalizeLinkAddress('data:text/html,hi').error).toBeTruthy();
    expect(normalizeLinkAddress('mailto:').error).toBeTruthy();
    expect(normalizeLinkAddress('https://').error).toBeTruthy();
  });
});

describe('source links', () => {
  const text = 'see [the \\[docs\\]](https://example.com/a_(b)) now'.replace('a_(b)', 'a');

  it('finds the link under a caret or overlapping selection, not beside it', () => {
    const from = text.indexOf('[');
    const to = text.indexOf(')') + 1;
    expect(findSourceLink(text, from + 3, from + 3)).toMatchObject({
      href: 'https://example.com/a',
      label: 'the [docs]',
    });
    expect(findSourceLink(text, 0, from + 1)?.from).toBe(from);
    expect(findSourceLink(text, from, from)).toBeNull();
    expect(findSourceLink(text, to, to)).toBeNull();
  });

  it('replaces a selection or the whole existing link, escaping label and href', () => {
    expect(applySourceLink('go home', 3, 7, { href: 'https://e.com/a b', label: 'home' })).toEqual({
      text: 'go [home](https://e.com/a%20b)',
      start: 30,
      end: 30,
    });
    const from = text.indexOf('[');
    const edit = applySourceLink(text, from + 2, from + 2, { href: 'https://x.org', label: 'a]b' });
    expect(edit.text).toBe('see [a\\]b](https://x.org) now');
    expect(applySourceLink('', 0, 0, { href: 'https://x.org', label: '' }).text).toBe(
      '[https://x.org](https://x.org)',
    );
  });

  it('removes a link leaving its label selected, and ignores plain text', () => {
    const from = text.indexOf('[');
    const edit = removeSourceLink(text, from + 2, from + 2);
    expect(edit.text).toBe('see the [docs] now');
    expect(edit.text.slice(edit.start, edit.end)).toBe('the [docs]');
    expect(removeSourceLink('plain', 1, 2)).toEqual({ text: 'plain', start: 1, end: 2 });
  });
});

describe('toggleInlineMarker', () => {
  it('wraps, unwraps around the selection, and unwraps a selected wrapper', () => {
    expect(toggleInlineMarker('a word b', 2, 6, '**')).toEqual({
      text: 'a **word** b',
      start: 4,
      end: 8,
    });
    expect(toggleInlineMarker('a **word** b', 4, 8, '**')).toEqual({
      text: 'a word b',
      start: 2,
      end: 6,
    });
    expect(toggleInlineMarker('a **word** b', 2, 10, '**')).toEqual({
      text: 'a word b',
      start: 2,
      end: 6,
    });
  });

  it('places an empty selection between the markers', () => {
    expect(toggleInlineMarker('ab', 1, 1, '_')).toEqual({ text: 'a__b', start: 2, end: 2 });
  });
});

describe('toggleLinePrefix', () => {
  it('prefixes every touched line, numbering ordered lists and skipping blank lines', () => {
    const edit = toggleLinePrefix('x\none\n\ntwo\ny', 2, 10, 'ordered');
    expect(edit.text).toBe('x\n1. one\n\n2. two\ny');
    expect(edit.text.slice(edit.start, edit.end)).toBe('1. one\n\n2. two');
  });

  it('removes the prefix when all lines have it, and swaps a different list marker', () => {
    expect(toggleLinePrefix('- a\n- b', 0, 7, 'bullet').text).toBe('a\nb');
    expect(toggleLinePrefix('* a', 0, 0, 'bullet').text).toBe('a');
    expect(toggleLinePrefix('1. a', 0, 0, 'bullet').text).toBe('- a');
  });

  it('does not touch the line after a selection ending on a newline', () => {
    expect(toggleLinePrefix('a\nb', 0, 2, 'quote').text).toBe('> a\nb');
  });
});

describe('toggleCodeFence', () => {
  it('fences a selection on its own lines and unfences it again', () => {
    const fenced = toggleCodeFence('say hi now', 4, 6);
    expect(fenced.text).toBe('say \n```\nhi\n```\n now');
    expect(toggleCodeFence('```\ncode\n```', 0, 12).text).toBe('code');
  });
});
