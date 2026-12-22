import { type Locator, type Page, type TestInfo, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { addEntry, editEntry, line, nameField, saveEntry } from './library-editor';
import { attachReviewScreenshot } from './review-artifacts';

/**
 * Mobile in-page editing: the shared focused-field handler keeps the editing
 * point clear of the app header, page chrome and the software keyboard, and
 * the library list gives its space to the entry during a phone editing
 * session. Playwright has no software keyboard; shrinking the viewport height
 * by a keyboard's height resizes the visible area the same way.
 */

const LONG_TRAIT = 'Extraordinarily Persistent Lantern Coast Cartographer’s Weather-Reading Sense';
const LONG_TITLE =
  'The Smuggler’s Bargain beneath the Hollow Lighthouse of the Lantern Coast Cartographers';
const LONG_BODY = Array.from(
  { length: 14 },
  (_, index) =>
    `Synthetic log paragraph ${index + 1}: the party crossed the tidal flats, argued about the map and kept writing long notes on a narrow phone.`,
).join('\n\n');

const mobile = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

async function post<T>(page: Page, path: string, body: object): Promise<T> {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post(`/api/v1${path}`, {
    data: body,
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return response.json() as Promise<T>;
}

/**
 * The focused field (or a rich editor's caret) sits inside the visible area,
 * below the app header and any pinned library toolbar, and every probed point
 * of it receives the pointer: no header, toolbar, dock or navigation button
 * paints over it.
 */
async function expectEditingPointClear(field: Locator) {
  await expect
    .poll(() =>
      field.evaluate((element) => {
        const active = document.activeElement;
        if (!active || (active !== element && !element.contains(active))) return 'not focused';
        let rect = active.getBoundingClientRect();
        let caret = false;
        if ((active as HTMLElement).isContentEditable) {
          const selection = getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          const caretRect = range?.getBoundingClientRect();
          if (caretRect && caretRect.height > 0) {
            rect = caretRect;
            caret = true;
          }
        }
        const visual = window.visualViewport;
        const visualTop = visual?.offsetTop ?? 0;
        const visualBottom = visualTop + (visual?.height ?? innerHeight);
        let top = Math.max(
          visualTop,
          document.querySelector('.app-header')?.getBoundingClientRect().bottom ?? 0,
        );
        const toolbar = document.querySelector('.library-toolbar');
        if (toolbar && getComputedStyle(toolbar).position === 'sticky') {
          const bounds = toolbar.getBoundingClientRect();
          if (bounds.bottom > visualTop && bounds.top < visualBottom)
            top = Math.max(top, bounds.bottom);
        }
        const middle = rect.top + rect.height / 2;
        const xs = caret
          ? [rect.left + 1]
          : [rect.left + 3, rect.left + rect.width / 2, rect.right - 3];
        const blocked = xs
          .map((x) => document.elementFromPoint(x, middle))
          .filter((hit) => !hit || !(hit === active || active.contains(hit)))
          .map((hit) => hit?.tagName ?? 'none');
        const clear =
          rect.top >= top - 0.5 &&
          rect.bottom <= visualBottom + 0.5 &&
          rect.left >= (visual?.offsetLeft ?? 0) - 0.5 &&
          blocked.length === 0;
        return clear
          ? true
          : JSON.stringify({ rect: [rect.top, rect.bottom], top, visualBottom, blocked });
      }),
    )
    .toBe(true);
}

/** Let the focused-field handler's two-frame placement run. */
function settleFrames(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      ),
  );
}

async function putCaretAtEnd(editor: Locator) {
  await editor.evaluate((element) => {
    (element as HTMLElement).focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
}

test.describe('phone editing', () => {
  test.use({ viewport: { width: 390, height: 844 }, ...mobile });

  test('library editing gives the entry its own screen and keeps lines above the keyboard', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const campaign = await post<{ id: string }>(page, '/campaigns', {
      name: 'Mobile library editing QA',
    });
    await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
    const entry = await addEntry(page, 'trait');
    const name = nameField(entry);
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Categories' })).toBeHidden();
    await name.tap();
    await name.fill(LONG_TRAIT);
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeHidden();
    await expectEditingPointClear(name);

    // Portrait and landscape phones, each with and without the keyboard.
    for (const size of [
      { width: 390, height: 508 },
      { width: 375, height: 667 },
      { width: 375, height: 407 },
      { width: 320, height: 568 },
      { width: 320, height: 318 },
      { width: 568, height: 320 },
      { width: 568, height: 200 },
    ]) {
      await page.setViewportSize(size);
      await expect(name).toHaveValue(LONG_TRAIT);
      await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeHidden();
      await expectEditingPointClear(name);
      await attachReviewScreenshot(page, testInfo, `library-name-${size.width}x${size.height}`, {
        animations: 'disabled',
      });
    }

    // Moving between printed lines keeps the list out of the editing area.
    await page.setViewportSize({ width: 390, height: 508 });
    const type = line(entry, 'Type');
    await type.tap();
    await expect(type).toBeFocused();
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeHidden();
    await expectEditingPointClear(type);

    await page.setViewportSize({ width: 390, height: 844 });
    await saveEntry(entry, 'Add trait');
    await expect(page.getByRole('button', { name: LONG_TRAIT, exact: true })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeVisible();

    // Back keeps the unfinished entry; reopening after reload restores it.
    const editing = await editEntry(page, LONG_TRAIT);
    const editName = nameField(editing);
    await editName.tap();
    await editName.fill(`${LONG_TRAIT} revised`);
    await editing.getByRole('button', { name: 'Traits', exact: true }).tap();
    await expect(editing).toBeHidden();
    await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: `Resume draft: ${LONG_TRAIT}`, exact: true }).tap();
    await expect(editName).toHaveValue(`${LONG_TRAIT} revised`);
    await attachReviewScreenshot(page, testInfo, 'library-session-ended-portrait', {
      animations: 'disabled',
    });
  });

  test('adventure log title and body caret stay above the keyboard', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const campaign = await post<{ id: string }>(page, '/campaigns', {
      name: 'Mobile log editing QA',
    });
    await page.goto(`/campaigns/${campaign.id}/log`);
    const newEntry = page.getByRole('button', { name: '+ New entry', exact: true });
    await expect(newEntry).toBeEnabled({ timeout: 20_000 });
    await newEntry.tap();
    const form = page.getByRole('form', { name: 'new adventure log entry' });
    const title = form.getByRole('textbox', { name: 'Title' });
    await title.tap();
    await title.fill(LONG_TITLE);

    for (const size of [
      { width: 375, height: 407 },
      { width: 320, height: 318 },
      { width: 568, height: 200 },
    ]) {
      await page.setViewportSize(size);
      await expect(title).toHaveValue(LONG_TITLE);
      await expectEditingPointClear(title);
      await attachReviewScreenshot(page, testInfo, `log-title-${size.width}x${size.height}`, {
        animations: 'disabled',
      });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const body = form.locator('[contenteditable="true"]');
    await body.fill(LONG_BODY);
    await expect(body).toContainText('Synthetic log paragraph 14');
    await putCaretAtEnd(body);
    for (const size of [
      { width: 390, height: 508 },
      { width: 320, height: 318 },
      { width: 568, height: 200 },
    ]) {
      await page.setViewportSize(size);
      await expectEditingPointClear(body);
      const marker = `typed-at-${size.width}x${size.height}`;
      await page.keyboard.type(` ${marker}`);
      await expect(body).toContainText(marker);
      await expectEditingPointClear(body);
      await attachReviewScreenshot(page, testInfo, `log-caret-${size.width}x${size.height}`, {
        animations: 'disabled',
      });
    }

    // Browser toolbars sliding in or out never pull a reader back to the caret.
    await page.setViewportSize({ width: 390, height: 844 });
    await putCaretAtEnd(body);
    // Outlast the handler's resize settle period so 844 is the settled size.
    await page.waitForTimeout(500);
    await settleFrames(page);
    await page.evaluate(() => scrollTo(0, 0));
    await page.setViewportSize({ width: 390, height: 788 });
    await settleFrames(page);
    await expect(body).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(0);

    // A keyboard that animates open in small steps is still followed once the
    // steps add up to a keyboard's height.
    await page.setViewportSize({ width: 390, height: 844 });
    await settleFrames(page);
    const parkedCaret = await page.evaluate(() => {
      const rect = getSelection()?.getRangeAt(0).getBoundingClientRect();
      if (!rect || rect.height === 0) return 'no caret';
      const target = rect.bottom + scrollY - (innerHeight - 40);
      const maxScroll = document.documentElement.scrollHeight - innerHeight;
      if (target < 0 || target > maxScroll) return `caret cannot reach the bottom (${target})`;
      scrollTo(0, target);
      return true;
    });
    expect(parkedCaret).toBe(true);
    for (let height = 820; height >= 508; height -= 24)
      await page.setViewportSize({ width: 390, height });
    await page.setViewportSize({ width: 390, height: 508 });
    await expectEditingPointClear(body);
    await attachReviewScreenshot(page, testInfo, 'log-caret-animated-keyboard', {
      animations: 'disabled',
    });

    await page.setViewportSize({ width: 390, height: 844 });
    const save = form.getByRole('button', { name: 'Save entry', exact: true });
    await save.scrollIntoViewIfNeeded();
    await save.tap();
    await expect(form).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText(LONG_TITLE, { exact: true }).first()).toBeVisible();
  });

  test('a sheet field focused under the navigation button scrolls clear of it', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const character = await post<{ id: string }>(page, '/characters', {
      name: 'Seraphina Wolcott-Ashgrove of the Lantern Coast Cartographers Guild',
    });
    await page.goto(`/characters/${character.id}`);
    await selectCharacterSection(page, 'Overview');
    const toggle = page.getByRole('button', { name: 'Open character navigation', exact: true });
    await expect(toggle).toBeVisible();

    // Partly covered (its bottom edge under the button) and fully covered
    // (its whole height inside the button's), on a large and a small phone.
    for (const size of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      for (const align of ['bottom', 'center'] as const) {
        await page.setViewportSize(size);
        await expect(toggle).toBeVisible();
        await parkFieldUnderNavigation(page, align, testInfo, `${size.width}x${size.height}`);
      }
    }
  });
});

/**
 * Park a text field that scrolls with the page under the sheet's corner
 * navigation button, focus it without native scrolling, and expect the
 * focused-field handler to move it clear.
 */
async function parkFieldUnderNavigation(
  page: Page,
  align: 'bottom' | 'center',
  testInfo: TestInfo,
  label: string,
) {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    for (const element of document.querySelectorAll<HTMLElement>('[data-mobile-editing-target]'))
      delete element.dataset.mobileEditingTarget;
  });
  const parked = await page.evaluate((align) => {
    const fab = document.querySelector('.sheet-flower')?.getBoundingClientRect();
    if (!fab) return 'no navigation button';
    const pinned = (element: Element) => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        const position = getComputedStyle(node).position;
        if (position === 'fixed' || position === 'sticky') return true;
      }
      return false;
    };
    const maxScroll = document.documentElement.scrollHeight - innerHeight;
    for (const input of document.querySelectorAll<HTMLInputElement>(
      'main input[type="text"], main input[type="number"], main input:not([type]), main textarea',
    )) {
      const rect = input.getBoundingClientRect();
      if (rect.width === 0 || input.disabled || input.readOnly || pinned(input)) continue;
      if (rect.right <= fab.left + 4) continue;
      if (align === 'center' && rect.height > fab.height - 4) continue;
      const edge = align === 'bottom' ? rect.bottom : rect.top + rect.height / 2;
      const target = edge + scrollY - (fab.top + fab.height / 2);
      if (target < 0 || target > maxScroll) continue;
      window.scrollTo(0, target);
      input.dataset.mobileEditingTarget = 'true';
      return true;
    }
    return 'no text field can scroll under the navigation button';
  }, align);
  expect(parked, `${label} ${align}`).toBe(true);
  const field = page.locator('[data-mobile-editing-target="true"]');
  const before = await field.inputValue();
  await expect
    .poll(() =>
      field.evaluate((element, align) => {
        const hit = element.getBoundingClientRect();
        const fab = document.querySelector('.sheet-flower')?.getBoundingClientRect();
        const covering = document.elementFromPoint(hit.right - 3, hit.bottom - 3);
        const covered = !!covering?.closest('.sheet-flower');
        // Fully covered: the field's top and bottom both sit inside the button.
        if (align === 'center')
          return covered && !!fab && fab.top <= hit.top && hit.bottom <= fab.bottom;
        return covered;
      }, align),
    )
    .toBe(true);

  await field.evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
  await expectEditingPointClear(field);
  await expect(field).toHaveValue(before);
  await attachReviewScreenshot(
    page,
    testInfo,
    `sheet-field-clear-of-navigation-${label}-${align}`,
    {
      animations: 'disabled',
    },
  );
}

test.describe('fine pointer editing', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test('the list toolbar gives way to the entry header without interrupting typing', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const campaign = await post<{ id: string }>(page, '/campaigns', {
      name: 'Desktop library editing QA',
    });
    await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
    const addTrait = page.getByRole('button', { name: 'Add trait', exact: true });
    await expect(addTrait).toBeVisible({ timeout: 20_000 });
    await addTrait.click();
    const name = page.getByRole('textbox', { name: 'Name' });
    await name.click();
    await name.fill(LONG_TRAIT);

    for (const width of [1280, 1025, 1024, 1023, 390, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(name).toBeFocused();
      await expect(name).toHaveValue(LONG_TRAIT);
      const search = page.getByRole('searchbox', { name: 'Search library' });
      if (width >= 1024) {
        await expect(search).toBeVisible();
        await expect(page.locator('.library-controls')).toHaveCSS('position', 'sticky');
      } else {
        await expect(search).toBeHidden();
        await expect(page.locator('.library-entry-bar')).toHaveCSS('position', 'sticky');
      }
      await expectEditingPointClear(name);
      await attachReviewScreenshot(page, testInfo, `library-desktop-name-${width}`, {
        animations: 'disabled',
      });
    }
  });
});
