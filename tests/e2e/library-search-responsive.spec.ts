import { type Page, expect, test } from '@playwright/test';
import { entryRow, expectInViewport, listedEntry, storedEntry } from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

const suffix = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`library-search-responsive-${suffix()}@example.com`);
  await page.getByLabel(/display name/i).fill('Library Search Responsive QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
}

async function create<T>(page: Page, path: string, body: object): Promise<T> {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.fetch(`/api/v1${path}`, {
    method: 'POST',
    data: body,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return response.json() as Promise<T>;
}

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 568, height: 320 },
  { width: 667, height: 375 },
  { width: 844, height: 390 },
  { width: 455, height: 800 },
  { width: 456, height: 800 },
  { width: 457, height: 800 },
  { width: 458, height: 800 },
  { width: 459, height: 800 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 767, height: 900 },
  { width: 768, height: 1024 },
  { width: 769, height: 900 },
  { width: 1023, height: 768 },
  { width: 1024, height: 768 },
  { width: 1025, height: 768 },
  { width: 1279, height: 900 },
  { width: 1280, height: 800 },
];

test('category-first search, compact entry headers and menus stay usable across form factors', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await register(page);
  const campaign = await create<{ id: string }>(page, '/campaigns', {
    name: 'Responsive library search',
  });
  const sourcebook = await create<{ id: string }>(
    page,
    `/campaigns/${campaign.id}/library/sources`,
    {
      name: 'Synthetic responsive source',
      abbreviation: 'RS',
      edition: 'Synthetic edition',
      priority: 1,
    },
  );
  await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'NarrowSearchLayoutProbe',
    kind: 'advantage',
    basePoints: 1,
    sourceId: sourcebook.id,
  });
  await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'NoSourceFilterProbe',
    kind: 'advantage',
    basePoints: 1,
  });

  await create(page, `/campaigns/${campaign.id}/library/skills`, {
    name: 'NarrowSearchLayoutSkill',
    attribute: 'IQ',
    difficulty: 'A',
  });
  await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
  const row = page.getByRole('button', {
    name: 'NarrowSearchLayoutProbe',
    exact: true,
  });
  await expect(row).toBeVisible({ timeout: 20_000 });
  const unfilteredRow = page.getByRole('button', {
    name: 'NoSourceFilterProbe',
    exact: true,
  });
  await expect(unfilteredRow).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search library' });
  const sourceFilter = page.getByRole('combobox', { name: 'Source', exact: true });
  await expect(sourceFilter).toBeVisible();
  await expect(sourceFilter.locator(`option[value="${sourcebook.id}"]`)).toHaveCount(1);
  await sourceFilter.selectOption(sourcebook.id);
  await expect(row).toBeVisible();
  await expect(unfilteredRow).toBeHidden();
  await sourceFilter.selectOption('');
  await expect(unfilteredRow).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await test.step(`${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await search.fill('NarrowSearchLayout');
      await expect(search).toHaveValue('NarrowSearchLayout');
      await expect(sourceFilter).toBeVisible();
      const clear = page.getByRole('button', { name: 'Clear filters', exact: true });
      await expect(clear).toBeVisible();
      await expect(row).toBeVisible();
      await search.scrollIntoViewIfNeeded();

      for (const control of [search, sourceFilter, clear]) {
        await control.scrollIntoViewIfNeeded();
        await expectInViewport(page, control);
      }
      const otherSkills = page.getByRole('button', { name: 'Skills (1)', exact: true });
      const moreMatches = page
        .locator('summary')
        .filter({ hasText: /^Matches in 1 other category$/ });
      if (!(await otherSkills.isVisible())) await moreMatches.click();
      await expect(otherSkills).toBeVisible();
      await expect(entryRow(page, 'NarrowSearchLayoutSkill')).toHaveCount(0);
      await page.getByRole('button', { name: 'Skills (1)', exact: true }).click();
      await expect(entryRow(page, 'NarrowSearchLayoutSkill')).toBeVisible();
      await expect(entryRow(page, 'NarrowSearchLayoutProbe')).toHaveCount(0);
      await expect(search).toHaveValue('NarrowSearchLayout');
      const otherTraits = page.getByRole('button', { name: 'Traits (1)', exact: true });
      if (!(await otherTraits.isVisible())) await moreMatches.click();
      await otherTraits.click();
      await row.click();
      const entry = page.getByRole('article', { name: 'NarrowSearchLayoutProbe', exact: true });
      await expect(entry).toBeVisible();
      if (viewport.width < 1024) {
        await expect(search).toBeHidden();
        await expect(page.getByRole('navigation', { name: 'Categories' })).toBeHidden();
        await expectInViewport(page, entry.getByRole('button', { name: 'Traits', exact: true }));
      } else {
        await expect(search).toBeVisible();
        await expect(listedEntry(page, 'NarrowSearchLayoutProbe')).toBeVisible();
      }
      const menu = entry.locator('summary[aria-label="More for NarrowSearchLayoutProbe"]');
      await menu.scrollIntoViewIfNeeded();
      await menu.click();
      await expectInViewport(page, menu.locator('..').getByRole('list'));
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(viewport.width);

      if (
        [320, 375, 390, 455, 456, 457, 568, 639, 640, 641, 768, 1024, 1280].includes(viewport.width)
      ) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`library-search-${viewport.width}x${viewport.height}.png`),
          animations: 'disabled',
        });
      }

      await page.keyboard.press('Escape');
      if (viewport.width < 1024) {
        await entry.getByRole('button', { name: 'Traits', exact: true }).click();
      }
      await clear.click();
      await expect(search).toHaveValue('');
    });
  }
});

test('bulk player access reviews only the selected visible rows before applying', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  const campaign = await create<{ id: string }>(page, '/campaigns', { name: 'Reviewed access' });
  for (const name of ['Review visible trait', 'Keep other trait']) {
    await create(page, `/campaigns/${campaign.id}/library/traits`, {
      name,
      kind: 'advantage',
      basePoints: 1,
    });
  }
  await create(page, `/campaigns/${campaign.id}/library/skills`, {
    name: 'Review visible skill',
    attribute: 'IQ',
    difficulty: 'A',
  });
  await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
  const search = page.getByRole('searchbox', { name: 'Search library' });
  await expect(entryRow(page, 'Review visible trait')).toBeVisible();
  await search.fill('Review visible');
  await page.getByRole('button', { name: 'Select traits', exact: true }).click();
  await page.getByRole('button', { name: 'Select all shown', exact: true }).click();
  await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Player access', exact: true }).click();
  const review = page.getByRole('region', { name: 'Change player access to 1 trait' });
  await review.getByRole('radio', { name: 'Hide from players', exact: true }).check();
  await expect(review.getByRole('list', { name: 'Will change' })).toHaveText(
    /Review visible trait/,
  );
  await expect(review).not.toContainText('Keep other trait');
  await expect(review).not.toContainText('Review visible skill');
  await expect
    .poll(
      async () =>
        (await storedEntry(page, campaign.id, 'traits', 'Review visible trait'))?.restricted,
    )
    .toBe(false);
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Player access', exact: true }).click();
  await review.getByRole('radio', { name: 'Hide from players', exact: true }).check();
  for (const width of [390, 639, 640, 641, 1023, 1024, 1025]) {
    await page.setViewportSize({ width, height: 844 });
    const apply = review.getByRole('button', { name: 'Change 1 trait', exact: true });
    await apply.scrollIntoViewIfNeeded();
    await expectInViewport(page, apply);
  }
  await review.getByRole('button', { name: 'Change 1 trait', exact: true }).click();
  await expect(review).toBeHidden();
  await expect
    .poll(
      async () =>
        (await storedEntry(page, campaign.id, 'traits', 'Review visible trait'))?.restricted,
    )
    .toBe(true);
  await expect
    .poll(
      async () => (await storedEntry(page, campaign.id, 'traits', 'Keep other trait'))?.restricted,
    )
    .toBe(false);
  await expect
    .poll(
      async () =>
        (await storedEntry(page, campaign.id, 'skills', 'Review visible skill'))?.restricted,
    )
    .toBe(false);
});
