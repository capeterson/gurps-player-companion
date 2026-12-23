import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import {
  apiRequest,
  createCampaign,
  editEntry,
  expectInViewport,
  line,
  openLibrary,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';
import { attachReviewScreenshot } from './review-artifacts';

test('equipment ratings snapshot into inventory and LC follows the campaign rule without backfill', async ({
  page,
  browser,
}, testInfo) => {
  const campaign = await createCampaign(page, 'Rating trials');
  const rated = 'Saltglass lantern';
  const dormant = 'Saltglass mirror';
  await apiRequest(page, 'POST', `/campaigns/${campaign.id}/library/items`, {
    name: rated,
    cost: 10,
    weightLbs: 2,
  });
  await apiRequest(page, 'POST', `/campaigns/${campaign.id}/library/items`, {
    name: dormant,
    cost: 5,
    weightLbs: 1,
    legalityClass: 4,
  });
  await openLibrary(page, campaign.id, '?section=items');
  const editor = await editEntry(page, rated);
  await writeRule(editor, 'Tech level: 8–10');
  await writeRule(editor, 'Superscience: Yes');
  await writeRule(editor, 'Legality class: 0');
  await attachReviewScreenshot(editor, testInfo, 'rated-library-entry');
  await saveEntry(editor);
  await expect
    .poll(() => storedEntry(page, campaign.id, 'items', rated))
    .toMatchObject({
      techLevel: { min: 8, max: 10 },
      superscience: true,
      legalityClass: 0,
    });

  const character = await apiRequest<{ id: string }>(page, 'POST', '/characters', {
    name: 'Rating keeper',
    campaignId: campaign.id,
  });
  const detail = async () =>
    (
      await apiRequest<{ inventory: Record<string, unknown>[] }>(
        page,
        'GET',
        `/characters/${character.id}`,
      )
    ).inventory;
  const owned = async (name: string) => (await detail()).find((item) => item.name === name);
  const inventory = async () => {
    await page.goto(`/characters/${character.id}`);
    await selectCharacterSection(page, 'Inventory');
  };
  const acquire = async (name: string) => {
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add item', exact: true });
    await add.getByLabel('Item name').fill(name);
    await add.getByRole('option', { name: new RegExp(name) }).click();
    await page
      .getByRole('dialog', { name: `Price for ${name}` })
      .getByRole('button', { name: 'Use these values' })
      .click();
    await add.getByRole('button', { name: 'Add', exact: true }).click();
  };
  const settings = async (enabled: boolean) => {
    await page.getByRole('button', { name: 'Campaign settings', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Rules', exact: true }).click();
    const toggle = dialog.getByRole('checkbox', { name: 'Enforce Legality Class', exact: true });
    if (enabled) {
      await expect(toggle).not.toBeChecked();
      await toggle.check();
    } else {
      await expect(toggle).toBeChecked();
      await toggle.uncheck();
      await expectInViewport(page, toggle);
      await attachReviewScreenshot(dialog, testInfo, 'campaign-rules-lc-off', {
        animations: 'disabled',
      });
    }
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect
      .poll(() => apiRequest(page, 'GET', `/campaigns/${campaign.id}`))
      .toMatchObject({ enforceLegalityClass: enabled });
    if (await dialog.isVisible())
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  };
  const equipmentEditor = async () => {
    await page.getByRole('button', { name: `Edit ${rated}`, exact: true }).click();
    const basics = page.getByRole('region', { name: `${rated}: Item details` });
    await expect(basics.getByLabel(/tech level/i)).toBeHidden();
    await basics.getByRole('button', { name: 'More options', exact: true }).click();
    return basics;
  };
  await inventory();
  await acquire(rated);
  await expect
    .poll(() => owned(rated))
    .toMatchObject({ techLevel: { min: 8, max: 10 }, superscience: true, legalityClass: 0 });
  const basics = await equipmentEditor();
  const tech = basics.getByLabel(/tech level/i);
  await expect(tech).toHaveValue('8–10');
  await tech.fill('');
  await tech.press('Tab');
  await expect(basics.getByRole('checkbox', { name: /superscience/i })).toBeChecked();
  await expect
    .poll(() => owned(rated))
    .toMatchObject({ techLevel: null, superscience: true, legalityClass: 0 });
  await tech.fill('3');
  await tech.press('Tab');
  await expect
    .poll(() => owned(rated))
    .toMatchObject({ techLevel: { min: 3, max: 3 }, superscience: true, legalityClass: 0 });
  await attachReviewScreenshot(basics, testInfo, 'owned-equipment-ratings');
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 720 });
  await basics.getByRole('combobox', { name: /legality class/i }).scrollIntoViewIfNeeded();
  await expectInViewport(page, basics.getByRole('combobox', { name: /legality class/i }));
  await attachReviewScreenshot(basics, testInfo, 'owned-equipment-ratings-phone');
  if (desktop) await page.setViewportSize(desktop);

  const share = await apiRequest<{ id: string }>(
    page,
    'POST',
    `/characters/${character.id}/shares`,
  );
  const visitor = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 720 },
  });
  const publicPage = await visitor.newPage();
  const shareUrl = new URL(`/share/${share.id}?view=html`, page.url()).toString();
  const publicLc = (on: boolean) =>
    expect(publicPage.getByText('LC 0', { exact: false })).toHaveCount(on ? 1 : 0);
  const assertShare = async (on: boolean) => {
    await publicPage.goto(shareUrl);
    await expect(publicPage.getByText('Superscience', { exact: false })).toBeVisible();
    await publicLc(on);
  };
  try {
    await assertShare(true);
    await openLibrary(page, campaign.id, '?section=items');
    await settings(false);
    const whileOff = await editEntry(page, rated);
    await expect(line(whileOff, 'Legality class')).toBeHidden();
    await expect(line(whileOff, 'Tech level')).toHaveValue('8–10');
    await line(whileOff, 'Tech level').fill('12');
    await saveEntry(whileOff);
    await expect
      .poll(() => storedEntry(page, campaign.id, 'items', rated))
      .toMatchObject({ techLevel: { min: 12, max: 12 }, legalityClass: 0 });
    await inventory();
    await acquire(dormant);
    await expect.poll(() => owned(dormant)).toMatchObject({ legalityClass: null });
    const offBasics = await equipmentEditor();
    await expect(offBasics.getByLabel(/legality class/i)).toBeHidden();
    await expect(offBasics.getByLabel(/tech level/i)).toHaveValue('3');
    await assertShare(false);
    await openLibrary(page, campaign.id, '?section=items');
    await settings(true);
    await inventory();
    const onBasics = await equipmentEditor();
    const legality = onBasics.getByRole('combobox', { name: /legality class/i });
    await expect(legality).toHaveValue('0');
    await expect.poll(() => owned(dormant)).toMatchObject({ legalityClass: null });
    await assertShare(true);
    await legality.selectOption({ label: 'Not specified' });
    await expect.poll(() => owned(rated)).toMatchObject({ legalityClass: null });
  } finally {
    await visitor.close();
  }
});
