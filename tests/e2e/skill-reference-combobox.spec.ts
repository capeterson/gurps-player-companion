import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import {
  addEntry,
  createCampaign,
  expectInViewport,
  importLibrary,
  line,
  openLibrary,
  writeRule,
} from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

const LONG = 'of the Far Lantern Coast and its Unbroken Horizon';
const NAMES = Array.from({ length: 6 }, (_, index) => `Saltcraft ${index + 1} ${LONG}`);

test('skill name suggestions in a written line stay inside the viewport at supported widths', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.goto('/characters');
  const campaign = await createCampaign(page, 'Suggestion geometry');
  await importLibrary(page, campaign.id, {
    skills: [...NAMES, 'Horizon Watch'].map((name) => ({
      name,
      attribute: 'IQ',
      difficulty: 'A',
    })),
  });
  await openLibrary(page, campaign.id, '?section=skills');
  const entry = await addEntry(page, 'skill');
  await writeRule(entry, 'Defaults: IQ−5');
  const input = line(entry, 'Defaults');

  // The last width narrows the screen; below the wide layout the same options sit
  // in a strip on the keyboard instead of a popup under the caret.
  for (const width of [1280, 1024, 1023, 768, 320]) {
    await page.setViewportSize({ width, height: width < 768 ? 760 : 900 });
    await input.fill('');
    await input.click();
    await input.pressSequentially('Saltcraft');
    const listbox = page.getByRole('listbox', { name: 'Defaults suggestions' });
    await expectInViewport(page, listbox);
    const options = listbox.getByRole('option');
    await expect(options).toHaveCount(NAMES.length);
    await expect(listbox.getByText('Horizon Watch')).toHaveCount(0);

    // Every highlighted option is brought into view without taking the caret.
    for (let step = 1; step < NAMES.length; step += 1) {
      await input.press('ArrowDown');
      const active = options.nth(step);
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(input).toBeFocused();
      await expect
        .poll(() =>
          active.evaluate((option) => {
            const o = option.getBoundingClientRect();
            const l = (option.parentElement as HTMLElement).getBoundingClientRect();
            const vertical = o.top >= l.top - 1 && o.bottom <= l.bottom + 1;
            // A chip wider than a phone's strip can only show its start.
            const horizontal =
              o.left >= l.left - 1 && (o.right <= l.right + 1 || o.width > l.width);
            return vertical && horizontal;
          }),
        )
        .toBe(true);
    }
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`skill-suggestions-${width}.png`),
    });
    await input.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Saltcraft');
  }

  await input.fill('');
  await input.pressSequentially('Saltcraft');
  await page.getByRole('option', { name: /Saltcraft 3 / }).click();
  await expect(input).toHaveValue(new RegExp(`Saltcraft 3 ${LONG}`));
  await expect(input).toBeFocused();
});
