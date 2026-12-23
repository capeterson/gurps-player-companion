import { expect } from '@playwright/test';
import { parse, stringify } from 'yaml';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import {
  apiRequest,
  chooseAction,
  createCampaign,
  editEntry,
  line,
  openLibrary,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';

test('attack identity survives a printed rename, repeated attacks, YAML reorder and reload', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Weapon identity campaign');
  await apiRequest(page, 'POST', `/campaigns/${campaign.id}/library/items`, {
    name: 'Identity sword',
    cost: 10,
    weightLbs: 2,
    weaponData: { modes: [{ key: 'linked-swing', name: 'Swing', damage: 'sw cut' }] },
  });
  await openLibrary(page, campaign.id, '?section=items');
  const entry = await editEntry(page, 'Identity sword');
  const original = line(entry, 'Attack').first();
  await expect(original).toHaveValue('Swing: sw cut');
  await original.fill('Cut: sw cut');
  await writeRule(entry, 'Attack: Cut copy: sw cut');
  await writeRule(entry, 'Attack: Cut copy: sw cut');
  await saveEntry(entry);
  const modes = async () =>
    (await storedEntry(page, campaign.id, 'items', 'Identity sword'))?.weaponData as
      | { modes: { key: string; name: string; damage: string }[] }
      | undefined;
  await expect.poll(modes).toMatchObject({
    modes: [
      { key: 'linked-swing', name: 'Cut' },
      { key: 'cut-copy', name: 'Cut copy' },
      { key: 'cut-copy-2', name: 'Cut copy' },
    ],
  });

  // Reordering belongs to the whole-entry YAML action, not the removed attack form.
  const reopened = await editEntry(page, 'Identity sword');
  await chooseAction(reopened, 'More for Identity sword', 'Edit as YAML');
  const yaml = reopened.getByRole('textbox', { name: 'Entry as YAML' });
  const body = parse(await yaml.inputValue());
  const [cut, firstCopy, secondCopy] = body.weaponData.modes;
  body.weaponData.modes = [secondCopy, cut, firstCopy];
  await yaml.fill(stringify(body));
  await reopened.getByRole('button', { name: 'Edit as lines', exact: true }).click();
  for (const [index, text] of ['Cut copy: sw cut', 'Cut: sw cut', 'Cut copy: sw cut'].entries()) {
    await expect(line(reopened, 'Attack').nth(index)).toHaveValue(text);
  }
  await saveEntry(reopened);
  await expect.poll(modes).toMatchObject({
    modes: [
      { key: 'cut-copy-2', name: 'Cut copy' },
      { key: 'linked-swing', name: 'Cut' },
      { key: 'cut-copy', name: 'Cut copy' },
    ],
  });
  await page.reload();
  const saved = await editEntry(page, 'Identity sword');
  for (const [index, text] of ['Cut copy: sw cut', 'Cut: sw cut', 'Cut copy: sw cut'].entries()) {
    await expect(line(saved, 'Attack').nth(index)).toHaveValue(text);
  }
});

test('writes and reads a mode-specific ammo weight without changing the item weight', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Signal gear campaign');
  await apiRequest(page, 'POST', `/campaigns/${campaign.id}/library/items`, {
    name: 'Signal projector',
    cost: 10,
    weightLbs: 3,
    weaponData: {
      modes: [
        { key: 'marker', name: 'Marker', damage: '1d cr', ranged: { acc: 1 } },
        { key: 'beacon', name: 'Beacon', damage: '1d cr', ranged: { acc: 1 } },
      ],
    },
  });
  await openLibrary(page, campaign.id, '?section=items');
  const entry = await editEntry(page, 'Signal projector');
  const attacks = line(entry, 'Attack');
  await attacks.first().fill('Marker: 1d cr, Acc 1, Ammo weight 0.4 lb per full reload');
  await saveEntry(entry);
  await expect
    .poll(() => storedEntry(page, campaign.id, 'items', 'Signal projector'))
    .toMatchObject({
      weightLbs: 3,
      weaponData: {
        modes: [
          { key: 'marker', ammoWeight: { weightLbs: 0.4, per: 'reload' } },
          { key: 'beacon' },
        ],
      },
    });
  await page.reload();
  const saved = await editEntry(page, 'Signal projector');
  await expect(line(saved, 'Attack').first()).toHaveValue(/Ammo weight 0.4 lb per full reload/);
  await expect(line(saved, 'Attack').last()).not.toHaveValue(/Ammo weight/);

  const character = await apiRequest<{ id: string }>(page, 'POST', '/characters', {
    name: 'Signal courier',
    campaignId: campaign.id,
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Inventory');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add item', exact: true });
  await add.getByLabel('Item name').fill('Signal projector');
  await add.getByRole('option', { name: /Signal projector/ }).click();
  await page
    .getByRole('dialog', { name: 'Price for Signal projector' })
    .getByRole('button', { name: 'Use these values' })
    .click();
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Signal projector' }).click();
  await page.getByRole('button', { name: 'Weapon settings for Signal projector' }).click();
  await page.getByRole('button', { name: 'More options', exact: true }).click();
  const weapon = page.getByRole('region', { name: 'Signal projector: Weapon' });
  const primary = weapon.getByRole('textbox', { name: 'Ammo weight (lb)' }).first();
  const basis = weapon.getByRole('combobox', { name: 'Per', exact: true }).first();
  await expect(primary).toHaveValue('0.4');
  await expect(basis).toHaveValue('reload');
  const alternate = weapon.getByRole('group', { name: 'Alternate attack 1' });
  await expect(alternate.getByRole('textbox', { name: 'Ammo weight (lb)' })).toHaveValue('');

  await primary.fill('0.6');
  await primary.press('Tab');
  await basis.press('Tab');
  await expect
    .poll(async () => {
      const detail = await apiRequest<{ inventory: Record<string, unknown>[] }>(
        page,
        'GET',
        `/characters/${character.id}`,
      );
      return detail.inventory.find((item) => item.name === 'Signal projector');
    })
    .toMatchObject({
      weightLbs: 3,
      weaponData: {
        modes: [
          { key: 'marker', ammoWeight: { weightLbs: 0.6, per: 'reload' } },
          { key: 'beacon' },
        ],
      },
    });
});
