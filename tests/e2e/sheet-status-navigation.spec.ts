import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot } from './review-artifacts';

test('the sheet omits redundant return navigation and inactive Status modifiers', async ({
  page,
}, testInfo) => {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  async function create(path: string, data: object) {
    const response = await page.request.post(`/api/v1${path}`, {
      data,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }

  const campaign = await create('/campaigns', { name: 'Status modifiers' });
  const parryTrait = await create(`/campaigns/${campaign.id}/library/traits`, {
    name: 'Trained guard',
    kind: 'advantage',
    basePoints: 5,
    effects: [{ target: 'parry', value: 1, scaling: 'flat' }],
  });
  const character = await create('/characters', {
    name: 'Status hero',
    campaignId: campaign.id,
  });

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/characters/${character.id}`);
    await selectCharacterSection(page, 'Overview');
    await expect(page.getByRole('textbox', { name: 'character name' }).first()).toHaveValue(
      'Status hero',
    );
    await expect(page.getByRole('link', { name: /All characters/ })).toHaveCount(0);
    await expect(page.getByText('read-only', { exact: true })).toHaveCount(0);
    const status = page
      .getByRole('heading', { name: 'Status', exact: true })
      .locator('xpath=ancestor::section[1]');
    await expect(status.getByText('Dodge', { exact: true })).toBeVisible();
    await expect(status.getByText('Fright +', { exact: true })).toBeVisible();
    await expect(status.getByText('Parry +', { exact: true })).toHaveCount(0);
    await expect(status.getByText('Block +', { exact: true })).toHaveCount(0);
  }

  await create(`/characters/${character.id}/traits`, {
    name: 'Trained guard',
    kind: 'advantage',
    points: 5,
    libraryTraitId: parryTrait.id,
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  const status = page
    .getByRole('heading', { name: 'Status', exact: true })
    .locator('xpath=ancestor::section[1]');
  const parry = status.getByText('Parry +', { exact: true });
  await expect(parry).toBeVisible();
  // The Stat cell is the label's eyebrow plus its value.
  const parryCell = parry.locator('xpath=ancestor::span[contains(@class,"label-eyebrow")]/..');
  await expect(parryCell.locator('.num')).toHaveText('+1');
  await expect(status.getByText('Block +', { exact: true })).toHaveCount(0);
  await parry.hover();
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Shown only when nonzero' }),
  ).toBeVisible();
  await attachReviewScreenshot(page, testInfo, 'status-parry-modifier', { fullPage: true });
});
