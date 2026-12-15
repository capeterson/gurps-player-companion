import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 1280, height: 800 },
];

async function openEntryEditor(page: Page) {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post('/api/v1/campaigns', {
    data: { name: `Link dialog QA ${Date.now()}` },
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const campaign = (await response.json()) as { id: string };
  await page.goto(`/campaigns/${campaign.id}/log`);
  await page.getByRole('button', { name: '+ New entry' }).click();
  return page.locator('.rich-text-surface');
}

async function expectInsideViewport(locator: Locator, page: Page) {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
}

const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? '');

test('link dialog adds, edits and removes links in the rich editor, preserving the selection', async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORTS[1]);
  await page.goto('/');
  const surface = await openEntryEditor(page);
  await surface.click();
  await page.keyboard.type('Visit the guild hall');
  await page.keyboard.press('Home');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+End');
  expect(await selectedText(page)).toBe('guild hall');

  // The focused editor shows a visible focus ring.
  const wrap = page.locator('.rich-text-surface-wrap');
  expect(await wrap.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');

  const link = page.getByRole('button', { name: 'Link', exact: true });
  await link.click();
  const dialog = page.getByRole('dialog', { name: 'Add link' });
  await expect(dialog).toBeVisible();
  const address = dialog.getByLabel('Link address');
  await expect(address).toBeFocused();
  await expect(dialog.getByLabel('Text to display')).toHaveValue('guild hall');
  await expect(dialog.getByRole('button', { name: 'Remove link' })).toHaveCount(0);

  // Cancel (Escape) returns to the editor with the selection intact.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(surface).toBeFocused();
  await expect.poll(() => selectedText(page)).toBe('guild hall');

  // Unsafe addresses are refused inline.
  await link.click();
  await address.fill('javascript:alert(1)');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(address).toHaveAttribute('aria-invalid', 'true');

  await address.fill('example.com');
  await address.press('Enter');
  await expect(dialog).toBeHidden();
  const anchor = surface.locator('a');
  await expect(anchor).toHaveAttribute('href', 'https://example.com');
  await expect(anchor).toHaveText('guild hall');
  await expect(surface).toBeFocused();
  // Enter in the dialog must not submit the surrounding entry form.
  await expect(page.getByRole('button', { name: 'Discard draft' })).toBeVisible();

  // Edit from inside the existing link, changing its text.
  await anchor.click();
  await link.click();
  const edit = page.getByRole('dialog', { name: 'Edit link' });
  await expect(edit.getByLabel('Link address')).toHaveValue('https://example.com');
  await expect(edit.getByLabel('Text to display')).toHaveValue('guild hall');
  await edit.getByLabel('Text to display').fill('the hall');
  await edit.getByRole('button', { name: 'Apply' }).click();
  await expect(surface.locator('a')).toHaveText('the hall');
  await expect(surface).toContainText('Visit the the hall');

  // Remove link keeps the text.
  await surface.locator('a').click();
  await link.click();
  await edit.getByRole('button', { name: 'Remove link' }).click();
  await expect(surface.locator('a')).toHaveCount(0);
  await expect(surface).toContainText('Visit the the hall');

  // A pointer selection survives the dialog the same way a keyboard one does.
  await surface.locator('p').dblclick({ position: { x: 3, y: 8 } });
  expect(await selectedText(page)).toBe('Visit');
  await link.click();
  await expect(
    page.getByRole('dialog', { name: 'Add link' }).getByLabel('Text to display'),
  ).toHaveValue('Visit');
  await page.keyboard.press('Escape');
  await expect(surface).toBeFocused();
  await expect.poll(() => selectedText(page)).toBe('Visit');
});

for (const viewport of VIEWPORTS) {
  test(`link dialog fits the ${viewport.width}px viewport in both editor modes`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const surface = await openEntryEditor(page);
    await surface.click();
    await page.keyboard.type('Plain words');
    await page.getByRole('button', { name: 'Edit raw markdown' }).click();

    const source = page.locator('.rich-text-source-input');
    await expect(source).toBeVisible();
    await source.focus();
    expect(
      await source.evaluate((el) => getComputedStyle(el.parentElement as Element).outlineStyle),
    ).not.toBe('none');
    await source.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 5));

    await page.getByRole('button', { name: 'Link', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add link' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Text to display')).toHaveValue('Plain');
    for (const name of ['Cancel', 'Apply']) {
      await expectInsideViewport(dialog.getByRole('button', { name }), page);
    }
    await expectInsideViewport(dialog.locator('.modal-box'), page);

    await dialog.getByLabel('Link address').fill('https://example.com/x');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(source).toHaveValue('[Plain](https://example.com/x) words');
    await expect(source).toBeFocused();
  });
}
