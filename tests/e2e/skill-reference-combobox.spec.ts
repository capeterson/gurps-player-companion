import { type Page, expect, test } from '@playwright/test';
import { captureReviewScreenshot } from './review-artifacts';

const PASSWORD = 'change-me-please-this-is-a-seed-account';

interface Geometry {
  optionTop: number;
  optionBottom: number;
  listTop: number;
  listBottom: number;
  popupTop: number;
  popupBottom: number;
  popupLeft: number;
  popupRight: number;
  scrollTop: number;
  vw: number;
  vh: number;
}

/** Geometry of the active option, its scrolling listbox and the popup, read without waiting. */
async function activeOptionGeometry(page: Page, optionId: string): Promise<Geometry | null> {
  return page.evaluate((id) => {
    const option = document.getElementById(id);
    const list = option?.closest('[role="listbox"]');
    const popup = list?.parentElement;
    if (!option || !list || !popup) return null;
    const o = option.getBoundingClientRect();
    const p = popup.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    return {
      optionTop: o.top,
      optionBottom: o.bottom,
      listTop: l.top,
      listBottom: l.bottom,
      popupTop: p.top,
      popupBottom: p.bottom,
      popupLeft: p.left,
      popupRight: p.right,
      scrollTop: list.scrollTop,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  }, optionId);
}

function expectOptionInsideList(geometry: Geometry) {
  expect(geometry.optionTop).toBeGreaterThanOrEqual(geometry.listTop - 1);
  expect(geometry.optionBottom).toBeLessThanOrEqual(geometry.listBottom + 1);
  expect(geometry.optionTop).toBeGreaterThanOrEqual(geometry.popupTop - 1);
  expect(geometry.optionBottom).toBeLessThanOrEqual(geometry.popupBottom + 1);
  expect(geometry.popupLeft).toBeGreaterThanOrEqual(0);
  expect(geometry.popupRight).toBeLessThanOrEqual(geometry.vw + 1);
  expect(geometry.popupTop).toBeGreaterThanOrEqual(0);
  expect(geometry.popupBottom).toBeLessThanOrEqual(geometry.vh + 1);
}

test('skill reference suggestions stay inside the viewport at supported widths', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByLabel(/email/i).fill('seed@example.invalid');
  await page.getByLabel(/^password\b/i).fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });

  await page.getByRole('link', { name: 'The Lantern Coast' }).first().click();
  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('button', { name: /^\+ Add trait$/ }).click();
  await page.locator('summary').filter({ hasText: 'Effects and capabilities' }).click();
  await page.getByRole('button', { name: '+ Add effect' }).click();
  await page.getByLabel('Effect 1 target').selectOption('skill');

  const input = page.getByRole('combobox', { name: 'Skill name' });
  await expect(input).toBeVisible();

  for (const width of [320, 767, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 768 ? 760 : 900 });
    await input.click();
    await input.fill('');
    await input.pressSequentially('s');
    await input.press('ArrowDown');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByText('Saltwound Care', { exact: true })).toBeVisible();
    await expect(listbox.getByText('Horizon Watch', { exact: true })).toHaveCount(0);
    const popup = listbox.locator('xpath=..');
    const box = await popup.boundingBox();
    expect(box).not.toBeNull();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    if (box && viewport) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(box.height).toBeLessThanOrEqual(321);
    }
    // The popup clips; the listbox inside it is the scroll container.
    const scroller = await listbox.evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(scroller.overflowY).toBe('auto');
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    await captureReviewScreenshot(page, {
      path: `test-results/skill-reference-${width}.png`,
      fullPage: false,
    });
    await page.keyboard.press('Escape');
  }

  // Keyboard navigation through a scrolling list at narrow and desktop sizes:
  // the highlighted option scrolls into view inside the popup, the popup stays
  // inside the viewport, Escape closes it and focus stays on the input. The
  // geometry is read as soon as the active descendant moves, with no settling
  // wait: the option must already be in view when it is announced.
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: width < 768 ? 760 : 900 });
    await input.click();
    await input.fill('');
    await input.pressSequentially('s');
    await input.press('ArrowDown');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByText('Saltwound Care', { exact: true })).toBeVisible();
    const options = listbox.getByRole('option');
    const presses = Math.min((await options.count()) - 1, 12);
    expect(presses).toBeGreaterThanOrEqual(6);
    for (let step = 0; step < presses; step += 1) await input.press('ArrowDown');
    const activeId = (await options.nth(presses).getAttribute('id')) ?? '';
    expect(activeId).not.toBe('');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-activedescendant', activeId);
    const geometry = await activeOptionGeometry(page, activeId);
    expect(geometry).not.toBeNull();
    if (geometry) {
      expectOptionInsideList(geometry);
      expect(geometry.scrollTop).toBeGreaterThan(0);
    }
    await captureReviewScreenshot(page, {
      path: `test-results/skill-reference-keyboard-down-${width}.png`,
      fullPage: false,
    });

    // Back up to the first option: the list scrolls back so it is visible.
    for (let step = 0; step < presses; step += 1) await input.press('ArrowUp');
    const firstId = (await options.first().getAttribute('id')) ?? '';
    expect(firstId).not.toBe('');
    await expect(input).toHaveAttribute('aria-activedescendant', firstId);
    const upward = await activeOptionGeometry(page, firstId);
    expect(upward).not.toBeNull();
    if (upward && geometry) {
      expectOptionInsideList(upward);
      expect(upward.scrollTop).toBeLessThan(geometry.scrollTop);
    }
    await captureReviewScreenshot(page, {
      path: `test-results/skill-reference-keyboard-up-${width}.png`,
      fullPage: false,
    });
    await page.keyboard.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('s');
  }

  await input.click();
  await input.fill('');
  await input.pressSequentially('s');
  await input.press('ArrowDown');
  const selected = page.getByRole('listbox').getByText('Saltwound Care', { exact: true }).first();
  await expect(selected).toBeVisible();
  const selectedLabel = await selected.textContent();
  await selected.click();
  await expect(input).toHaveValue(selectedLabel?.trim() ?? '');
});
