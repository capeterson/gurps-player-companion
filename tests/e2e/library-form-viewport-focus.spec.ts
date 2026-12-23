import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { addEntry, line, nameField, openLibrary } from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

test.use({
  viewport: { width: 320, height: 568 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});

async function create<T>(
  page: import('@playwright/test').Page,
  path: string,
  body: object,
): Promise<T> {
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

async function expectFocusedAndHittable(field: import('@playwright/test').Locator) {
  await expect
    .poll(() =>
      field.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        );
        const toolbar = document.querySelector('.library-entry-bar')?.getBoundingClientRect();
        const pageOffset = Number.parseFloat(
          getComputedStyle(
            element.closest('[style*="--editing-scroll-offset"]') ?? document.body,
          ).getPropertyValue('--editing-scroll-offset'),
        );
        const inside =
          document.activeElement === element &&
          hit !== null &&
          (hit === element || element.contains(hit)) &&
          bounds.top >=
            Math.max(toolbar?.bottom ?? 0, Number.isFinite(pageOffset) ? pageOffset : 0) &&
          bounds.bottom <= innerHeight;
        return inside
          ? true
          : JSON.stringify({
              width: innerWidth,
              bounds: { top: bounds.top, bottom: bounds.bottom },
              toolbarBottom: toolbar?.bottom,
              pageOffset,
              active: document.activeElement === element,
              hit: hit?.tagName,
            });
      }),
    )
    .toBe(true);
}

test('focused library fields remain reachable below the sticky toolbar after phone rotation and Tab', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const campaign = await create<{ id: string }>(page, '/campaigns', {
    name: 'Library focus viewport QA',
  });
  await openLibrary(page, campaign.id, '?section=traits');
  const entry = await addEntry(page, 'trait');
  const name = nameField(entry);
  await name.tap();
  await name.fill('A focused trait draft retained through rotation');
  await expectFocusedAndHittable(name);

  await page.setViewportSize({ width: 568, height: 320 });
  await expect(name).toHaveValue('A focused trait draft retained through rotation');
  await expectFocusedAndHittable(name);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('library-focused-name-after-phone-rotation.png'),
    animations: 'disabled',
  });

  const scrollBeforeSmallResize = await page.evaluate(() => window.scrollY);
  await page.setViewportSize({ width: 569, height: 320 });
  await expectFocusedAndHittable(name);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeSmallResize);

  await page.keyboard.press('Tab');
  const kind = line(page, 'Type');
  await expectFocusedAndHittable(kind);
  await expect(name).toHaveValue('A focused trait draft retained through rotation');

  await page.setViewportSize({ width: 390, height: 844 });
  await expectFocusedAndHittable(kind);
  await expect(name).toHaveValue('A focused trait draft retained through rotation');

  const add = page.getByRole('button', { name: 'Add trait', exact: true });
  await add.scrollIntoViewIfNeeded();
  await add.tap();
  const row = page.getByRole('button', {
    name: 'A focused trait draft retained through rotation',
    exact: true,
  });
  await expect(row).toBeVisible();
  await page
    .getByRole('button', {
      name: 'Edit A focused trait draft retained through rotation',
      exact: true,
    })
    .tap();

  const editEntry = page.getByRole('article', {
    name: 'Edit A focused trait draft retained through rotation',
    exact: true,
  });
  const editName = nameField(editEntry);
  await editName.tap();
  await editName.fill('An edited trait draft retained through rotation');
  await expectFocusedAndHittable(editName);
  const scrollBeforeVisibleResize = await page.evaluate(() => window.scrollY);
  await page.setViewportSize({ width: 391, height: 844 });
  await expectFocusedAndHittable(editName);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeVisibleResize);

  await page.setViewportSize({ width: 320, height: 568 });
  await expectFocusedAndHittable(editName);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(editName).toHaveValue('An edited trait draft retained through rotation');
  await expectFocusedAndHittable(editName);
  for (const width of [639, 640, 641]) {
    await page.setViewportSize({ width, height: 320 });
    await expectFocusedAndHittable(editName);
    await expect(editName).toHaveValue('An edited trait draft retained through rotation');
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeVisible();
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`library-focused-name-short-${width}.png`),
      animations: 'disabled',
    });
  }
  await page.keyboard.press('Tab');
  await expectFocusedAndHittable(line(page, 'Type'));
  await expect(editName).toHaveValue('An edited trait draft retained through rotation');

  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = page.getByRole('searchbox', { name: 'Search library' });
  // The entry's own header keeps Save reachable during a phone editing session.
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeVisible();
  await expectFocusedAndHittable(line(page, 'Type'));
  const save = page.getByRole('button', { name: 'Save changes', exact: true });
  await save.scrollIntoViewIfNeeded();
  await save.tap();
  await expect(
    page.getByRole('button', {
      name: 'An edited trait draft retained through rotation',
      exact: true,
    }),
  ).toBeVisible();
  // Closing the phone editor returns to the searchable library.
  await expect(toolbar).toBeVisible();
  await expect
    .poll(() =>
      toolbar.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      }),
    )
    .toBe(true);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('library-toolbar-sticky-restored-portrait.png'),
    animations: 'disabled',
  });
});
