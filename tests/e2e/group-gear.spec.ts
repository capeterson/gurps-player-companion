import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { expectItemDraftActions, selectCharacterSection } from './character-navigation';
import { ensureThemeMode } from './header-theme';
import { attachReviewScreenshot } from './review-artifacts';

test.use({ serviceWorkers: 'block' });

async function inside(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error('Missing control or viewport');
  expect(box.x).toBeGreaterThanOrEqual(-0.5);
  expect(box.y).toBeGreaterThanOrEqual(-0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
  return box;
}

test('shares a bundle, redistributes loot offline and retains stock across disabling', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(150_000);
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { authorization: `Bearer ${token}` };
  async function post(path: string, data: object) {
    const response = await page.request.post(`/api/v1${path}`, { headers, data });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  }
  const campaign = await post('/campaigns', { name: 'The Amber Coast' });
  const sheet = await post('/characters', { name: 'Elara', campaignId: campaign.id });
  const inventory = `/characters/${sheet.id}/inventory`;
  const chest = 'Brass-bound expedition chest recovered from the lighthouse';
  const pack = (await post(inventory, { name: chest, isContainer: true, worn: true })).item;
  const pouch = (await post(inventory, { name: 'Pouch', isContainer: true, parentId: pack.id }))
    .item;
  await post(inventory, { name: 'Blue opal', cost: 80, parentId: pouch.id });
  const path = `/campaigns/${campaign.id}/group-gear`;
  const pool = async () => {
    const response = await page.request.get(`/api/v1${path}`, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()) as { name: string; quantity: number }[];
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const toggle = page.getByRole('checkbox', { name: /Enable group gear/ });
  const settings = async () => {
    await button('Settings').click();
    await button('Rules').click();
    await page
      .locator('summary')
      .filter({ hasText: /^General$/ })
      .click();
    return page.getByRole('combobox', { name: 'House rule set' });
  };
  const disabled = page.getByText('Group gear is turned off for this campaign.');
  await page.goto(path);
  await expect(disabled).toBeVisible();
  const rules = await settings();
  await expect(toggle).not.toBeChecked();
  await rules.selectOption('j_talisar');
  await expect(toggle).toBeChecked();
  await button('Save').click();
  await expect(page.getByText('No group gear yet.')).toBeVisible();

  await page.goto(`/characters/${sheet.id}`);
  await selectCharacterSection(page, 'Inventory');
  await page
    .getByRole('table', { name: 'Carried inventory', exact: true })
    .getByText(chest, { exact: true })
    .click();
  await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
  await button('Move to ▾').click();
  const give = page.getByRole('button', { name: /^Group gear…/ });
  await inside(page, page.locator('ul.dropdown-content').filter({ has: give }));
  await give.click();
  const dialog = page.getByRole('dialog', { name: 'Give to group gear' });
  await expect(dialog.getByText('Blue opal')).toBeVisible();
  await inside(page, dialog.locator('.modal-box'));
  await attachReviewScreenshot(page, testInfo, 'give', { animations: 'disabled' });
  await button('Give').click();
  await expect.poll(async () => (await pool()).map((item) => item.name)).toEqual([chest]);
  const link = page.getByRole('link', { name: 'Group gear', exact: true });
  await link.click();
  await expect(button(`Take ${chest}`)).toBeVisible();
  await page.goBack();
  await expect(link).toBeVisible();
  await link.click();
  const search = page.getByRole('searchbox', { name: 'Filter group gear' });
  await search.fill('opal');
  await expect(page.getByText('Blue opal', { exact: true })).toBeVisible();
  await search.clear();
  await button(`Expand contents of ${chest}`).click();
  for (const [width, height] of [
    [320, 640],
    [639, 800],
    [640, 800],
    [641, 800],
    [568, 320],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await ensureThemeMode(page, width % 2 ? 'Light' : 'Dark');
    const take = button(`Take ${chest}`);
    await take.scrollIntoViewIfNeeded();
    const takeBox = await inside(page, take);
    const editBox = await inside(page, button(`Edit ${chest}`));
    expect(takeBox.x + takeBox.width).toBeLessThanOrEqual(editBox.x + 0.5);
    const name = button(chest);
    const nameBox = await inside(page, name);
    const weight = name.locator('xpath=ancestor::tr').locator('td.inventory-weight');
    const weightBox = await inside(page, weight);
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(weightBox.x + 0.5);
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await attachReviewScreenshot(page, testInfo, `pool-${width}`, { animations: 'disabled' });
    await take.click();
    const taking = page.getByRole('dialog', { name: 'Take from group gear' });
    await expect(taking.getByRole('combobox', { name: 'Character' })).toHaveValue(sheet.id);
    await inside(page, taking.locator('.modal-box'));
    await inside(page, button('Take'));
    await attachReviewScreenshot(page, testInfo, `take-${width}`, { animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(taking).toBeHidden();
    await expect(take).toBeFocused();
  }

  await button('Add item').click();
  const add = page.getByRole('dialog', { name: 'Add item' });
  await add.getByLabel('Item name').fill('Lantern oil');
  await add.getByLabel('Quantity').fill('6');
  for (const width of [320, 639, 640, 641, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await inside(page, add.locator('.modal-box'));
    await expectItemDraftActions(add);
    if (width === 320) await attachReviewScreenshot(page, testInfo, 'group-gear-add-320');
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Resume .*draft/ }).click();
  await expect(add.getByLabel('Item name')).toHaveValue('Lantern oil');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  const stock = async () => (await pool()).find((item) => item.name === 'Lantern oil')?.quantity;
  await expect.poll(stock).toBe(6);
  await context.setOffline(true);
  await button('Take Lantern oil').click();
  const taking = page.getByRole('dialog', { name: 'Take from group gear' });
  await taking.getByLabel('Quantity').fill('2');
  await taking.getByRole('radio', { name: 'Stashed' }).check();
  await button('Take').click();
  await expect(page.getByText('Took 2 × Lantern oil for Elara.')).toBeVisible();
  await button('Edit Lantern oil').click();
  await expect(page.getByRole('textbox', { name: 'Quantity' })).toHaveValue('4');
  await context.setOffline(false);
  await expect.poll(stock, { timeout: 20_000 }).toBe(4);
  const detail = await page.request.get(`/api/v1/characters/${sheet.id}`, { headers });
  expect((await detail.json()).inventory).toMatchObject([
    { name: 'Lantern oil', quantity: 2, worn: false },
  ]);
  await button('Done').click();
  await (await settings()).selectOption('custom');
  await toggle.uncheck();
  await expect(page.getByText(/Existing group gear will be hidden/)).toBeVisible();
  await button('Save').click();
  await expect(disabled).toBeVisible();
  await settings();
  await toggle.check();
  await button('Save').click();
  await button('Edit Lantern oil').click();
  await button('Remove item').click();
  const removal = page.getByRole('dialog', { name: 'Remove Lantern oil from group gear?' });
  await inside(page, removal.locator('.modal-box'));
  await expect(removal.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await removal.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(async () => (await pool()).map((item) => item.name)).toEqual([chest]);
});
