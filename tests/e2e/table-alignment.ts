import { type Locator, expect } from '@playwright/test';

/**
 * Visible text geometry of a table's heading labels and single-line summaries.
 * Decorative glyphs, column filter funnels and visually hidden (1px) text are
 * not labels.
 */
async function measure(table: Locator) {
  return table.evaluate((element) => {
    const textLines = (cell: Element) => {
      const lines: DOMRect[] = [];
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || parent.closest('[aria-hidden="true"], button[aria-label^="Filter "]')) {
          continue;
        }
        const box = parent.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        lines.push(
          ...[...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1),
        );
      }
      return lines.sort((a, b) => a.top - b.top);
    };
    const labels = [...element.querySelectorAll('thead th')].flatMap((heading) => {
      const first = textLines(heading)[0];
      return first ? [{ label: heading.textContent?.trim(), bottom: first.bottom }] : [];
    });
    const rows = [...element.querySelectorAll('tbody > tr:first-child')].flatMap((row) => {
      const [nameCell, ...valueCells] = [...row.children];
      if (!nameCell) return [];
      const nameLines = textLines(nameCell);
      const name = nameLines[0];
      // Wrapped names and visible sub-lines center as a block.
      if (!name || nameLines.some((rect) => rect.top >= name.bottom || rect.bottom <= name.top)) {
        return [];
      }
      const middle = name.top + name.height / 2;
      const offsets = valueCells.flatMap((cell) => {
        const value = textLines(cell)[0];
        return value ? [value.top + value.height / 2 - middle] : [];
      });
      return offsets.length ? [{ name: nameCell.textContent?.trim(), offsets }] : [];
    });
    return { labels, rows };
  });
}

/**
 * Labels in one heading row share a line, including headings whose filter funnel
 * wraps below the label in a narrow column.
 */
export async function expectHeadingLabelsShareLine(table: Locator) {
  const { labels } = await measure(table);
  expect(labels.length, 'visible heading labels').toBeGreaterThan(1);
  const line = labels[0]?.bottom ?? 0;
  for (const { label, bottom } of labels) {
    const offset = Math.abs(bottom - line);
    expect(offset, `${label} sits on the heading row's label line`).toBeLessThanOrEqual(1.5);
  }
}

/**
 * A row whose summary is a single line of text keeps that name on the same line
 * as the row's values (points, level chip), whatever the height of its pencil.
 * Returns how many single-line rows were compared.
 */
export async function expectSingleLineNamesMeetValues(table: Locator) {
  const { rows } = await measure(table);
  for (const { name, offsets } of rows) {
    for (const offset of offsets) {
      expect(Math.abs(offset), `${name} sits on its row's value line`).toBeLessThanOrEqual(1.5);
    }
  }
  return rows.length;
}
