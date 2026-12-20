import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot } from './review-artifacts';

test.use({ serviceWorkers: 'block' });

// Phone, the 640px breakpoint boundaries, and desktop.
const VIEWPORTS = [
  { width: 375, height: 700 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 1280, height: 800 },
] as const;

const LONG_NAME = 'Archery from the north tower battlements during the long winter siege';

async function expectInsideViewport(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
}

/** Wait out the dropdown's fade-in so review screenshots show the final rendering. */
async function settled(locator: Locator) {
  await locator.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
}

async function api(page: Page) {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  return async (path: string, method: 'GET' | 'POST' | 'PATCH', data?: object) => {
    const response = await page.request.fetch(`/api/v1${path}`, {
      method,
      ...(data ? { data } : {}),
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
}

async function setup(page: Page) {
  const call = await api(page);
  const character = await call('/characters', 'POST', { name: 'Loadout tester' });
  const inventory = `/characters/${character.id}/inventory`;
  const add = async (data: object) => (await call(inventory, 'POST', data)).item as { id: string };
  const sword = await add({ name: 'Sword', equipped: true });
  const shield = await add({ name: 'Shield', equipped: true });
  const chest = await add({ name: 'Iron chest', worn: false, isContainer: true });
  const bow = await add({ name: 'Bow', parentId: chest.id });
  const loadouts = `/characters/${character.id}/loadouts`;
  await call(loadouts, 'POST', { name: 'Melee', itemIds: [sword.id, shield.id] });
  await call(loadouts, 'POST', { name: LONG_NAME, itemIds: [bow.id] });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Inventory');
  return { call, characterId: character.id, bow };
}

function menuButton(page: Page) {
  return page.getByRole('button', { name: /▾$/ }).filter({ hasText: /Loadouts|Melee|Archery/ });
}

function loadoutRow(page: Page, name: string) {
  return page
    .getByRole('menu', { name: 'Loadouts' })
    .getByRole('listitem')
    .filter({ hasText: name });
}

test('equips, explains and restores loadouts, with overlays inside the viewport', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { call, characterId, bow } = await setup(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await menuButton(page).click();
    const menu = page.getByRole('menu', { name: 'Loadouts' });
    await expect(menu).toBeVisible();
    await expect(loadoutRow(page, LONG_NAME)).toBeVisible();
    await expectInsideViewport(page, menu);
    await settled(menu);
    await attachReviewScreenshot(page, testInfo, `loadouts-menu-${viewport.width}`);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await menuButton(page).click();
  await loadoutRow(page, LONG_NAME).getByRole('menuitem', { name: 'Equip' }).click();
  await expect(page.getByText('1 equipped, 2 unequipped, 1 moved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Equipped: Bow', pressed: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Equipped: Sword', pressed: false })).toBeVisible();
  const active = menuButton(page).getByText(LONG_NAME);
  await expect(active).toHaveClass(/font-semibold/);

  // Another device unequips the bow; the cursor brings it here.
  await expect
    .poll(
      async () => (await call(`/characters/${characterId}/loadouts`, 'GET')).lastEquipmentSwitch,
    )
    .not.toBeNull();
  await call(`/characters/${characterId}/inventory/${bow.id}`, 'PATCH', { equipped: false });
  await page.reload();
  await selectCharacterSection(page, 'Inventory');
  await expect(menuButton(page).getByText(LONG_NAME)).toHaveClass(/italic/, { timeout: 15_000 });
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await menuButton(page).hover();
    const tooltip = page.getByRole('tooltip').filter({ hasText: 'Not equipped: Bow' });
    await expect(tooltip).toBeVisible();
    await expectInsideViewport(page, tooltip);
    await attachReviewScreenshot(page, testInfo, `loadouts-changed-${viewport.width}`);
    await page.mouse.move(0, 0);
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Restore Last Equipped' }).click();
  const restore = page.getByRole('dialog', { name: 'Restore Last Equipped?' });
  await expect(restore.getByText('Changed since the switch: Bow')).toBeVisible();
  await expect(restore.getByLabel('Keep my later changes')).toBeChecked();
  await expectInsideViewport(page, restore.locator('.modal-box'));
  await restore.getByLabel('Keep my later changes').uncheck();
  await restore.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText(/^Restored Last Equipped:/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Equipped: Sword', pressed: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Equipped: Shield', pressed: true })).toBeVisible();
  await expect(menuButton(page)).toHaveText('Loadouts ▾');
  await expect
    .poll(async () => {
      const detail = await call(`/characters/${characterId}`, 'GET');
      return detail.inventory.find((item: { id: string }) => item.id === bow.id)?.parentId;
    })
    .not.toBeNull();
});

test('creates, edits and reorders loadouts, and equips offline', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 375, height: 700 });
  const { call, characterId } = await setup(page);

  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'New loadout' }).click();
  const editor = page.getByRole('region', { name: /^Loadout / });
  await expect(editor).toHaveAccessibleName('Loadout New loadout');
  await expect(editor.getByLabel('Name', { exact: true })).toBeFocused();
  await expect(editor.getByLabel('Instruction for Sword')).toHaveValue('equip');
  await editor.getByLabel('Name', { exact: true }).fill('Travel');
  await editor.getByLabel('Name', { exact: true }).blur();
  await editor.getByLabel('Instruction for Bow').selectOption('equip');
  await editor.getByLabel('Instruction for Bow').scrollIntoViewIfNeeded();
  expect(
    await editor.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBeTruthy();
  await expectInsideViewport(page, editor.getByLabel('Instruction for Bow'));
  await attachReviewScreenshot(page, testInfo, 'loadout-editor-375');
  await editor.getByRole('button', { name: 'Done' }).click();

  await menuButton(page).click();
  const names = () =>
    page
      .getByRole('menu', { name: 'Loadouts' })
      .getByRole('button', { name: /^Reorder / })
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('aria-label')?.slice('Reorder '.length)),
      );
  await expect.poll(names).toEqual(['Melee', LONG_NAME, 'Travel']);
  await page.getByRole('button', { name: 'Reorder Travel' }).focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(names).toEqual(['Melee', 'Travel', LONG_NAME]);
  await expect(page.getByRole('button', { name: 'Reorder Travel' })).toBeFocused();
  await page.getByRole('button', { name: 'Reorder Melee' }).dragTo(loadoutRow(page, LONG_NAME));
  await expect.poll(names).toEqual(['Travel', LONG_NAME, 'Melee']);
  await page.keyboard.press('Escape');

  await context.setOffline(true);
  await menuButton(page).click();
  await loadoutRow(page, 'Travel').getByRole('menuitem', { name: 'Equip' }).click();
  await expect(page.getByText(/^Equipped Travel:/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Equipped: Bow', pressed: true })).toBeVisible();
  await context.setOffline(false);
  await expect
    .poll(
      async () =>
        (await call(`/characters/${characterId}/loadouts`, 'GET')).lastEquipmentSwitch
          ?.activeLoadoutName,
      { timeout: 30_000 },
    )
    .toBe('Travel');
  const server = await call(`/characters/${characterId}/loadouts`, 'GET');
  expect(server.loadouts.map((entry: { name: string }) => entry.name)).toEqual([
    'Travel',
    LONG_NAME,
    'Melee',
  ]);
});

test('a partial combat switch drops a packed bag, extracts the sword and restores the tree offline', async ({
  page,
  context,
}, testInfo) => {
  const call = await api(page);
  const character = await call('/characters', 'POST', { name: 'Pack carrier', st: 10 });
  const path = `/characters/${character.id}`;
  const add = async (data: object) => (await call(`${path}/inventory`, 'POST', data)).item;
  const pack = await add({ name: 'Trail pack', worn: true, isContainer: true, weightLbs: 4 });
  await add({ name: 'Supplies', parentId: pack.id, weightLbs: 20 });
  const blade = await add({ name: 'Blade', parentId: pack.id, weightLbs: 3 });
  await add({ name: 'Mail shirt', equipped: true, weightLbs: 28 });
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto(path);
  await selectCharacterSection(page, 'Inventory');
  await expect(page.getByText('55 lbs', { exact: true })).toBeVisible();
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'New partial loadout' }).click();
  const editor = page.getByRole('region', { name: /^Loadout / });
  await expect(editor.getByLabel('Loadout mode')).toHaveValue('partial');
  await editor.getByLabel('Name', { exact: true }).fill('Melee');
  await editor.getByLabel('Name', { exact: true }).blur();
  await editor.getByLabel('Instruction for Trail pack').selectOption('stash');
  const location = editor.getByLabel('Stash location for Trail pack');
  await location.fill('Roadside');
  await location.blur();
  await editor.getByLabel('Instruction for Blade').selectOption('equip');
  await expect(editor.getByText('55 lb → 31 lb', { exact: true })).toBeVisible();
  await editor.getByLabel('Configured only').check();
  await expect(editor.getByLabel('Instruction for Mail shirt')).toBeHidden();
  await expect(editor.getByLabel('Instruction for Blade')).toHaveValue('equip');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect
    .poll(async () => {
      const data = await call(`${path}/loadouts`, 'GET');
      return data.loadouts[0]?.itemIds;
    })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'stash', location: 'Roadside' }),
        expect.objectContaining({ action: 'equip', itemId: blade.id }),
      ]),
    );
  await selectCharacterSection(page, 'Combat');
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await menuButton(page).click();
    const menu = page.getByRole('menu', { name: 'Loadouts' });
    await expectInsideViewport(page, menu);
    // Topmost at its own center: not covered by the next combat card.
    expect(
      await menu.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return element.contains(hit);
      }),
    ).toBe(true);
    const row = loadoutRow(page, 'Melee');
    // BL 20: 31 lb is Light, so Move 5 → 4 and Dodge 8 → 7.
    for (const value of ['31 lb', 'Light', 'Move 4', 'Dodge 7'])
      await expect(row.getByText(value, { exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Edit Melee' })).toHaveCount(0);
    await settled(menu);
    await attachReviewScreenshot(page, testInfo, `combat-loadouts-${viewport.width}`);
    await page.keyboard.press('Escape');
  }
  await context.setOffline(true);
  await menuButton(page).click();
  await loadoutRow(page, 'Melee').getByRole('menuitem', { name: 'Equip' }).click();
  await expect(page.getByText(/^Equipped Melee:/)).toBeVisible();
  await selectCharacterSection(page, 'Inventory');
  await expect(page.getByText('31 lbs', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('table', { name: 'Stashed inventory' }).getByText('Trail pack', { exact: true }),
  ).toBeVisible();
  for (const name of ['Mail shirt', 'Blade'])
    await expect(
      page.getByRole('button', { name: `Equipped: ${name}`, pressed: true }),
    ).toBeVisible();
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Restore Last Equipped' }).click();
  await expect(page.getByText('55 lbs', { exact: true })).toBeVisible();
  await context.setOffline(false);
  await expect
    .poll(async () => (await call(`${path}/loadouts`, 'GET')).lastEquipmentSwitch?.kind, {
      timeout: 30000,
    })
    .toBe('restore');
  const detail = await call(path, 'GET');
  expect(detail.inventory.find((item: { id: string }) => item.id === blade.id)).toMatchObject({
    parentId: pack.id,
    equipped: false,
  });
});

test('reviews retrieval from a named stash before changing equipment', async ({
  page,
}, testInfo) => {
  const call = await api(page);
  const { id } = await call('/characters', 'POST', { name: 'Archer' });
  const path = `/characters/${id}`;
  const chest = (
    await call(`${path}/inventory`, 'POST', {
      name: 'Chest',
      isContainer: true,
      worn: false,
      externalLocation: 'North inn',
    })
  ).item;
  const bow = (await call(`${path}/inventory`, 'POST', { name: 'Longbow', parentId: chest.id }))
    .item;
  await call(`${path}/loadouts`, 'POST', { name: 'Archery', itemIds: [bow.id] });
  await page.goto(path);
  await selectCharacterSection(page, 'Inventory');
  await page.setViewportSize({ width: 375, height: 700 });
  for (const decision of ['Cancel', 'Equip']) {
    await menuButton(page).click();
    const row = loadoutRow(page, 'Archery');
    await expect(row.getByText('Retrieve Longbow from North inn')).toBeVisible();
    await row.getByRole('menuitem', { name: 'Equip' }).click();
    const review = page.getByRole('dialog', { name: 'Equip Archery?' });
    await expect(review.getByText('Retrieve Longbow from North inn')).toBeVisible();
    await expectInsideViewport(page, review.locator('.modal-box'));
    if (decision === 'Cancel')
      await attachReviewScreenshot(page, testInfo, 'external-stash-review');
    await review.getByRole('button', { name: decision, exact: true }).click();
    if (decision === 'Cancel')
      await expect(
        page.getByRole('button', { name: 'Equipped: Longbow', pressed: true }),
      ).toHaveCount(0);
  }
  await expect(
    page.getByRole('button', { name: 'Equipped: Longbow', pressed: true }),
  ).toBeVisible();
});

test('a complete loadout reuses a partial purse that carries 20 of 200 coins, offline', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(120_000);
  const call = await api(page);
  const { id } = await call('/characters', 'POST', { name: 'Coin counter' });
  const path = `/characters/${id}`;
  const add = async (data: object) => (await call(`${path}/inventory`, 'POST', data)).item;
  // New items default to Stashed; the purse is on the player.
  const coins = await add({ name: 'Silver coins', quantity: 200, weightLbs: 0.02, worn: true });
  const potion = await add({
    name: 'Healing potion',
    quantity: 5,
    worn: false,
    externalLocation: 'Inn',
  });
  const purse = await call(`${path}/loadouts`, 'POST', {
    name: 'Purse',
    mode: 'partial',
    itemIds: [
      { itemId: coins.id, action: 'carry', quantity: 20, location: 'Inn' },
      { itemId: potion.id, action: 'carry', quantity: 2 },
    ],
  });
  await call(`${path}/loadouts`, 'POST', {
    name: 'Town',
    mode: 'complete',
    itemIds: [],
    includedLoadoutIds: [purse.id],
  });
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto(path);
  await selectCharacterSection(page, 'Inventory');

  // The included purse sets the switch; the potion comes from the Inn stash.
  await context.setOffline(true);
  await menuButton(page).click();
  const town = loadoutRow(page, 'Town');
  await expect(town.getByText('Retrieve Healing potion from Inn')).toBeVisible();
  await town.getByRole('menuitem', { name: 'Equip' }).click();
  const review = page.getByRole('dialog', { name: 'Equip Town?' });
  await expect(review.getByText('Retrieve Healing potion from Inn')).toBeVisible();
  await expectInsideViewport(page, review.locator('.modal-box'));
  await review.getByRole('button', { name: 'Equip', exact: true }).click();
  await expect(page.getByText(/^Equipped Town:.*2 stacks split/)).toBeVisible();

  const carried = page.getByRole('table', { name: 'Carried inventory' });
  const stashed = page.getByRole('table', { name: 'Stashed inventory', exact: true });
  for (const [table, name, quantity] of [
    [carried, 'Silver coins', '20'],
    [carried, 'Healing potion', '2'],
  ] as const) {
    await expect(table.getByRole('row').filter({ hasText: name })).toContainText(quantity);
  }
  // The rest stays at the Inn: 180 coins and 3 potions as separate rows.
  await expect(stashed.getByRole('row').filter({ hasText: 'Silver coins' })).toContainText('180');
  await expect(stashed.getByRole('row').filter({ hasText: 'Healing potion' })).toContainText('3');
  await attachReviewScreenshot(page, testInfo, 'purse-split-375');

  await menuButton(page).click();
  await page.getByRole('menuitem', { name: 'Restore Last Equipped' }).click();
  await expect(page.getByText(/^Restored Last Equipped:.*combined/)).toBeVisible();
  await expect(stashed.getByRole('row').filter({ hasText: 'Silver coins' })).toHaveCount(0);
  await context.setOffline(false);

  // The server agrees, and no unit was created or lost.
  await expect
    .poll(async () => (await call(`${path}/loadouts`, 'GET')).lastEquipmentSwitch?.kind, {
      timeout: 30_000,
    })
    .toBe('restore');
  const inventory: { id: string; name: string; quantity: number; worn: boolean }[] = (
    await call(path, 'GET')
  ).inventory;
  expect(inventory.filter((item) => item.name === 'Silver coins')).toEqual([
    expect.objectContaining({ id: coins.id, quantity: 200, worn: true }),
  ]);
  expect(inventory.filter((item) => item.name === 'Healing potion')).toEqual([
    expect.objectContaining({ id: potion.id, quantity: 5, worn: false }),
  ]);
});
