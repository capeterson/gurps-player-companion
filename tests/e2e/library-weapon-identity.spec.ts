import { expect } from '@playwright/test';
import { parse, stringify } from 'yaml';
import { test } from './authenticated-fixture';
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
