import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import {
  createCampaign,
  editEntry,
  entryRow,
  expectInViewport,
  expectNoSidewaysScroll,
  importLibrary,
  line,
  openLibrary,
} from './library-editor';
import { attachReviewScreenshot } from './review-artifacts';

/** A rule of the entry being read. */
const rule = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name });
const breakdown = (page: Page) => page.locator('.rule-breakdown');

const LONG =
  'the lamps along the outer mole have been out since the last storm and the tide is high';
const LIBRARY = {
  skills: [
    { name: 'Broadsword', attribute: 'DX', difficulty: 'A' },
    { name: 'First Aid', attribute: 'IQ', difficulty: 'E' },
    {
      name: 'Surgery',
      attribute: 'IQ',
      difficulty: 'VH',
      defaults: [
        { kind: 'skill', name: 'First Aid', modifier: -12 },
        { kind: 'attribute', attribute: 'IQ', modifier: -9 },
      ],
      prerequisiteRules: {
        kind: 'any',
        children: [
          { kind: 'skill', name: 'First Aid', minimumLevel: 14 },
          { kind: 'attribute', attribute: 'IQ', minimum: 13 },
        ],
      },
      procedures: {
        modifiers: [
          {
            id: 'dark',
            label: LONG,
            when: [
              {
                input: { domain: 'task', key: 'dark', label: LONG },
                operator: 'equals',
                value: true,
              },
            ],
            value: { kind: 'fixed', value: -3 },
            appliesTo: 'task_roll',
          },
        ],
        actions: [
          {
            id: 'operate',
            label: 'Operate',
            roll: { basis: 'skill' },
            time: { amount: { kind: 'constant', value: 2 }, unit: 'hours' },
            outcomes: [{ on: 'failure', kind: 'note', text: 'The patient is injured.' }],
          },
        ],
        benefits: [],
      },
    },
  ],
  items: [
    {
      name: 'Boarding sword',
      category: 'weapon',
      cost: 600,
      weightLbs: 3,
      weaponData: {
        modes: [
          {
            key: 'swing',
            name: 'Swing',
            damage: 'sw+1 cut',
            reach: '1',
            parry: '0',
            stRequired: 10,
            skill: 'Broadsword',
          },
        ],
      },
    },
  ],
};
const WIDTHS = [320, 390, 639, 640, 641, 1023, 1024, 1025, 1280];

/** Where the breakdown lies against the rows of the rule it explains. */
const covers = (mark: Locator) =>
  mark.evaluate((element) => {
    const box = document.querySelector('.rule-popover')?.getBoundingClientRect();
    return (
      box !== undefined &&
      [...element.getClientRects()].some(
        (row) =>
          row.top < box.bottom - 1 &&
          row.bottom > box.top + 1 &&
          row.left < box.right &&
          row.right > box.left,
      )
    );
  });

/**
 * The furthest any letter of the drawn copy lies from the same letter of the
 * text area. The area's own letters are found by laying out its text again.
 */
const drift = (field: Locator) =>
  field.evaluate((element) => {
    const area = element as HTMLTextAreaElement;
    const copy = area.parentElement?.querySelector(':scope > .library-type:not(.library-measure)');
    if (!copy) throw new Error('Nothing is drawn behind this field');
    const probe = document.createElement('div');
    const style = getComputedStyle(area);
    for (const name of [
      'font',
      'fontKerning',
      'fontVariantLigatures',
      'letterSpacing',
      'wordSpacing',
      'lineHeight',
      'textIndent',
      'whiteSpace',
      'overflowWrap',
      'width',
    ] as const)
      probe.style[name] = style[name];
    const box = area.getBoundingClientRect();
    Object.assign(probe.style, {
      position: 'fixed',
      left: `${box.left}px`,
      top: `${box.top}px`,
      visibility: 'hidden',
    });
    probe.textContent = area.value;
    document.body.append(probe);
    const letters = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const found: (DOMRect | undefined)[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (let at = 0; at < (node.nodeValue?.length ?? 0); at++) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          found.push([...range.getClientRects()].at(-1));
        }
      return found;
    };
    const [drawn, typed] = [letters(copy), letters(probe)];
    probe.remove();
    // A name is set in other letters of its own; everything after it must agree.
    const from = copy.querySelector('.library-lead')?.textContent?.length ?? 0;
    let furthest = 0;
    for (let at = from; at < area.value.length; at++) {
      const [a, b] = [drawn[at], typed[at]];
      if (!a || !b || /\s/.test(area.value[at] ?? '')) continue;
      furthest = Math.max(
        furthest,
        Math.abs(a.left - b.left),
        Math.abs(a.top + a.bottom - b.top - b.bottom) / 2,
      );
    }
    return { furthest, height: Math.abs(copy.getBoundingClientRect().height - area.clientHeight) };
  });
/** Where every letter of the entry stands, apart from an open breakdown. */
const letters = (entry: Locator) =>
  entry.evaluate((element) => {
    const found: number[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const holder = node.parentElement;
      // A closed menu keeps its words in the page and moves them as it fades.
      if (
        holder?.closest('.rule-popover') ||
        !holder?.checkVisibility({ visibilityProperty: true })
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { left, top, right } of range.getClientRects())
        found.push(left + scrollX, top + scrollY, right + scrollX);
    }
    return found.map(Math.round);
  });
async function pressAt(page: Page, field: Locator, x: number, y = 14) {
  const box = await field.boundingBox();
  if (!box) throw new Error('The line is not on screen');
  await page.mouse.click(box.x + x, box.y + y);
}

test('outlines and breakdowns fit the page at every width', async ({ page }, testInfo) => {
  test.slow();
  const campaign = await createCampaign(page, 'Rule marks');
  await importLibrary(page, campaign.id, LIBRARY);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 700 });
    await openLibrary(page, campaign.id, '?section=skills');
    await entryRow(page, 'Surgery').click();
    const entry = page.getByRole('article', { name: 'Surgery', exact: true });
    await expect(rule(entry, 'IQ/Very Hard')).toBeVisible();
    // The page slides in and its fonts arrive before letters can be compared.
    let last: number[] = [];
    await expect
      .poll(async () => {
        const [before, now] = [last, await letters(entry)];
        last = now;
        return before.length > 0 && before.join() === now.join();
      })
      .toBe(true);
    for (const name of [
      /^IQ/,
      /^First Aid−12/,
      /^First Aid 14\+/,
      /^the lamps/,
      /^Operate:/,
      /^failure/,
    ]) {
      const mark = rule(entry, name).first();
      const before = await letters(entry);
      await mark.click();
      await expect(breakdown(page)).toBeVisible();
      expect(await letters(entry), `${width}px: ${name}`).toEqual(before);
      await expectInViewport(page, page.locator('.rule-popover'));
      expect(await covers(mark), `${width}px: ${name}`).toBe(false);
      await expectNoSidewaysScroll(page);
      await page.keyboard.press('Escape');
      await expect(breakdown(page)).toBeHidden();
    }
    // Tab goes into what is open before it goes on to the next rule.
    await rule(entry, /^First Aid−12/).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(breakdown(page).getByRole('link', { name: 'First Aid' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(rule(entry, /^IQ−9/)).toBeFocused();
    await expect(breakdown(page)).toBeHidden();
    await entry.getByRole('button', { name: /^Edit Surgery/ }).click();
    const editing = page.getByRole('article', { name: 'Edit Surgery', exact: true });
    for (const label of ['Rating', 'Defaults', 'Prerequisites', 'When', 'Action']) {
      const { furthest, height } = await drift(line(editing, label));
      expect(furthest, `${width}px: ${label}`).toBeLessThanOrEqual(0.5);
      expect(height, `${width}px: ${label}`).toBeLessThanOrEqual(1);
    }
    await attachReviewScreenshot(page, testInfo, `library-rule-marks-${width}`);
  }
});

test('a press in the editor places the caret and explains the rule until something is typed', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Pressed rules');
  await importLibrary(page, campaign.id, LIBRARY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLibrary(page, campaign.id, '?section=items');
  const entry = await editEntry(page, 'Boarding sword');
  const attack = line(entry, 'Attack');
  const caret = () =>
    attack.evaluate((element) => {
      const { selectionStart, selectionEnd, value } = element as HTMLTextAreaElement;
      return { selected: selectionEnd - selectionStart, before: value.slice(0, selectionStart) };
    });
  await pressAt(page, attack, 150);
  await expect(breakdown(page)).toContainText('sw+1 cut');
  await expect(attack).toBeFocused();
  const { before, selected } = await caret();
  expect(selected).toBe(0);
  expect(before.length).toBeGreaterThan(5);
  await page.keyboard.type('Z');
  await expect(breakdown(page)).toBeHidden();
  expect((await caret()).before).toBe(`${before}Z`);
  await page.keyboard.press('Control+Z');
  await expect(attack).toHaveValue(/^Swing: sw\+1 cut, reach 1/);

  // Pressing blank paper, dragging and double-clicking only move or select.
  const box = await attack.boundingBox();
  if (!box) throw new Error('The attack is not on screen');
  await pressAt(page, attack, box.width - 4);
  await expect(breakdown(page)).toBeHidden();
  await page.mouse.move(box.x + 100, box.y + 14);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 14, { steps: 4 });
  await page.mouse.up();
  await expect(breakdown(page)).toBeHidden();
  expect((await caret()).selected).toBeGreaterThan(0);
  await page.mouse.dblclick(box.x + 150, box.y + 14);
  await expect(breakdown(page)).toBeHidden();

  // A name in it leads to its entry, and Back returns to the writing.
  await pressAt(page, attack, 230);
  await breakdown(page).getByRole('link', { name: 'Broadsword' }).click();
  await expect(page.getByRole('article', { name: 'Broadsword', exact: true })).toBeVisible();
  await page.goBack();
  await expect(attack).toHaveValue(/^Swing: sw\+1 cut, reach 1/);
});

test('on a phone the breakdown takes the strip above the keyboard', async ({ page }) => {
  const campaign = await createCampaign(page, 'Phone rules');
  await importLibrary(page, campaign.id, LIBRARY);
  await page.setViewportSize({ width: 390, height: 420 });
  await openLibrary(page, campaign.id, '?section=items');
  const entry = await editEntry(page, 'Boarding sword');
  await pressAt(page, line(entry, 'Attack'), 150);
  const strip = page.locator('[data-keyboard-strip]');
  await expect(strip.locator('.rule-breakdown')).toContainText('Shown only: reach 1');
  await expect(strip.getByRole('button', { name: 'Examples' })).toBeHidden();
  await expectInViewport(page, strip);
  const words = await line(entry, 'Attack').boundingBox();
  const above = await strip.boundingBox();
  expect((words?.y ?? 0) + (words?.height ?? 0)).toBeLessThanOrEqual((above?.y ?? 0) + 1);
  await page.keyboard.type('x');
  await expect(strip.locator('.rule-breakdown')).toBeHidden();
  await expect(strip.getByRole('button', { name: 'Examples' })).toBeVisible();
});
