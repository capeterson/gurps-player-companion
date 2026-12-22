import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { openAddItem, selectCharacterSection } from './character-navigation';
import {
  addEntry,
  apiRequest,
  createCampaign,
  descriptionField,
  editEntry,
  editor,
  entryRow,
  importLibrary,
  line,
  listedEntry,
  nameField,
  openLibrary,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';

/** Moves focus with the Tab key alone, as someone without a mouse would. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('The Tab key never reached the control');
}

const MEDICINE = ['First Aid', 'Physician', 'Physiology', 'Traps'].map((name) => ({
  name,
  attribute: 'IQ',
  difficulty: 'A',
}));

test('writes a skill with the keyboard alone, taking a name from the suggestions', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Keyboard authoring');
  await importLibrary(page, campaign.id, { skills: MEDICINE });
  await openLibrary(page, campaign.id, '?section=skills');
  await expect(entryRow(page, 'First Aid')).toBeVisible();

  await tabTo(page, page.getByRole('button', { name: 'Add skill', exact: true }));
  await page.keyboard.press('Enter');
  const entry = editor(page, 'New skill');
  await expect(nameField(entry)).toBeFocused();
  await page.keyboard.type('Surgery');
  await tabTo(page, line(entry, 'Rating'));
  await page.keyboard.press('Control+A');
  await page.keyboard.type('IQ/Very Hard');

  // Enter ends a line and moves on to the next rule.
  await page.keyboard.press('Enter');
  await expect(line(entry, 'Write a rule')).toBeFocused();
  await page.keyboard.type('Defau');
  await expect(entry.getByRole('option', { name: /^Defaults/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Enter');
  const defaults = line(entry, 'Defaults');
  await expect(defaults).toBeFocused();
  await page.keyboard.type('First Aid-12, phys');
  const offered = page.getByRole('listbox', { name: 'Defaults suggestions' }).getByRole('option');
  await expect(offered).toHaveCount(2);
  await expect(offered.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(offered.filter({ hasText: 'Physiology' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(defaults).toHaveValue('First Aid-12, Physiology');
  await expect(offered).toHaveCount(0);
  await page.keyboard.type('-8');

  // A whole line may be typed at once, label included.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Prerequisites: First Aid or Physician');
  await page.keyboard.press('Enter');
  await expect(line(entry, 'Prerequisites')).toHaveValue('First Aid or Physician');

  await tabTo(page, entry.getByRole('button', { name: 'Add skill', exact: true }));
  await page.keyboard.press('Enter');
  await expect(entry).toBeHidden();
  await expect(entryRow(page, 'Surgery')).toBeFocused();
  await expect
    .poll(() => storedEntry(page, campaign.id, 'skills', 'Surgery'))
    .toMatchObject({
      attribute: 'IQ',
      difficulty: 'VH',
      defaults: [
        { kind: 'skill', name: 'First Aid', modifier: -12 },
        { kind: 'skill', name: 'Physiology', modifier: -8 },
      ],
    });
  await page.reload();
  const saved = await editEntry(page, 'Surgery');
  await expect(line(saved, 'Rating')).toHaveValue('IQ/Very Hard');
  await expect(line(saved, 'Defaults')).toHaveValue('First Aid−12 or Physiology−8');
  await expect(line(saved, 'Prerequisites')).toHaveValue('First Aid or Physician');
});

test('refuses a name the library does not have, and one click corrects it', async ({ page }) => {
  const campaign = await createCampaign(page, 'Unknown names');
  await importLibrary(page, campaign.id, { skills: MEDICINE });
  await openLibrary(page, campaign.id, '?section=skills');
  const entry = await addEntry(page, 'skill');
  await nameField(entry).fill('Surgery');
  await writeRule(entry, 'Defaults: First Aid-12, Phisician-5');
  await entry.getByRole('button', { name: 'Add skill', exact: true }).click();

  const problems = page.getByRole('alert').filter({ hasText: 'to fix before saving' });
  await expect(problems).toContainText('One thing to fix before saving');
  await expect(problems.getByRole('button', { name: /^Defaults: .*Phisician/ })).toBeVisible();
  // The words that need fixing are selected, ready to type over.
  const defaults = line(entry, 'Defaults');
  await expect(defaults).toBeFocused();
  expect(
    await defaults.evaluate((element) => {
      const field = element as HTMLTextAreaElement;
      return field.value.slice(field.selectionStart, field.selectionEnd);
    }),
  ).toBe('Phisician');
  await expect(entry).toBeVisible();
  expect(await storedEntry(page, campaign.id, 'skills', 'Surgery')).toBeUndefined();

  await entry.getByRole('button', { name: 'Use Physician', exact: true }).click();
  await expect(defaults).toHaveValue('First Aid-12, Physician-5');
  await expect(problems).toBeHidden();
  await saveEntry(entry, 'Add skill');
  await expect
    .poll(async () => (await storedEntry(page, campaign.id, 'skills', 'Surgery'))?.defaults)
    .toMatchObject([{ name: 'First Aid' }, { name: 'Physician', modifier: -5 }]);
  await page.reload();
  const saved = await editEntry(page, 'Surgery');
  await expect(line(saved, 'Defaults')).toHaveValue('First Aid−12 or Physician−5');
  await expect(saved.getByRole('alert')).toBeHidden();
});

test('an unfinished entry survives switching entries and a reload, and saves nothing', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Library drafts');
  await importLibrary(page, campaign.id, { skills: MEDICINE });
  await openLibrary(page, campaign.id, '?section=skills');
  const entry = await editEntry(page, 'Traps');
  await writeRule(entry, 'Defaults: First Aid-');
  await descriptionField(entry).fill('Half a thought');
  await expect(entry.getByText('Unsaved changes', { exact: true })).toBeVisible();
  // Another entry takes its place without a question, and the words stay behind.
  await editEntry(page, 'Physician');
  await expect(entry).toBeHidden();

  await page.goto(`/campaigns/${campaign.id}/library`);
  await expect(page.getByRole('button', { name: /^Skills.*unsaved draft/ })).toBeVisible();
  await page.getByRole('button', { name: /^Skills.*unsaved draft/ }).click();
  await page.reload();
  const resume = page.getByRole('button', { name: 'Resume draft: Traps', exact: true });
  await resume.click();
  await expect(line(entry, 'Defaults')).toHaveValue('First Aid-');
  await expect(descriptionField(entry)).toHaveText('Half a thought');
  expect(await storedEntry(page, campaign.id, 'skills', 'Traps')).toMatchObject({
    defaults: null,
    description: null,
  });

  // A new entry is kept the same way, and resumed from where it was begun.
  const added = await addEntry(page, 'skill');
  await nameField(added).fill('Half-made skill');
  // The category is marked once the draft is stored on this device.
  await expect(page.getByRole('button', { name: /^Skills.*unsaved draft/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume draft: new skill' })).toBeVisible();
  await page.reload();
  await expect(nameField(added)).toHaveValue('Half-made skill');
  expect(await storedEntry(page, campaign.id, 'skills', 'Half-made skill')).toBeUndefined();
});

test('a new Cost is what players pay, even where a stored calculation set the old one', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Edited prices');
  const output = (key: string, unit: string, max: number) => ({
    key,
    node: key,
    unit,
    min: 0,
    max,
    increment: 0.01,
    rounding: 'exact',
  });
  await apiRequest(page, 'POST', `/campaigns/${campaign.id}/library/items`, {
    name: 'Beacon rod',
    category: 'tools',
    cost: 32,
    weightLbs: 1.5,
    calculation: {
      version: 1,
      inputs: [],
      tables: [],
      nodes: [
        { id: 'cost', op: 'constant', value: 32 },
        { id: 'weightLbs', op: 'constant', value: 1.5 },
      ],
      outputs: [output('cost', 'currency', 100_000), output('weightLbs', 'pounds', 1000)],
    },
  });
  const character = await apiRequest<{ id: string }>(page, 'POST', '/characters', {
    name: 'Buyer',
    campaignId: campaign.id,
  });
  await openLibrary(page, campaign.id, '?section=items');
  const listed = listedEntry(page, 'Beacon rod');
  await expect(listed).toContainText('$32');
  const entry = await editEntry(page, 'Beacon rod');
  await expect(line(entry, 'Cost')).toHaveValue('$32');
  await line(entry, 'Cost').fill('$777');
  await saveEntry(entry);
  await expect(listed).toContainText('$777');
  await expect
    .poll(async () => (await storedEntry(page, campaign.id, 'items', 'Beacon rod'))?.cost)
    .toBe(777);
  await page.reload();
  const saved = await editEntry(page, 'Beacon rod');
  await expect(line(saved, 'Cost')).toHaveValue('$777');
  await expect(line(saved, 'Weight')).toHaveValue('1.5 lb');

  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Inventory');
  await openAddItem(page);
  await page.getByLabel('Item name').fill('Beacon rod');
  await page.getByRole('option', { name: /Beacon rod/ }).click();
  const price = page.getByRole('dialog', { name: 'Price for Beacon rod' });
  await expect(price.getByText('Cost: $777', { exact: true })).toBeVisible();
  await expect(price.getByText('Weight: 1.5 lb', { exact: true })).toBeVisible();
  await price.getByRole('button', { name: 'Use these values' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.inventory-item-row').filter({ hasText: 'Beacon rod' })).toContainText(
    '777',
  );
  await expect
    .poll(async () => {
      const { inventory } = await apiRequest<{ inventory: { name: string; cost: unknown }[] }>(
        page,
        'GET',
        `/characters/${character.id}`,
      );
      return Number(inventory.find(({ name }) => name === 'Beacon rod')?.cost);
    })
    .toBe(777);
});

test('the armor figure and the Covers line change each other', async ({ page }) => {
  const campaign = await createCampaign(page, 'Armor coverage');
  await openLibrary(page, campaign.id, '?section=items');
  const entry = await addEntry(page, 'item');
  await nameField(entry).fill('Scale coat');
  await writeRule(entry, 'DR: 4');
  await expect(entry.getByRole('group', { name: 'Armor coverage' })).toBeHidden();
  await writeRule(entry, 'Covers: torso');

  // The figure opens with the caret in the line.
  const covers = line(entry, 'Covers');
  const figure = entry.getByRole('group', { name: 'Armor coverage' });
  const part = (name: string) => figure.getByRole('button', { name, exact: true });
  await expect(part('Torso')).toHaveAttribute('aria-pressed', 'true');
  await expect(part('Right Arm')).toHaveAttribute('aria-pressed', 'false');

  // Figure to text.
  await part('Right Arm').click();
  await expect(covers).toHaveValue('torso and right arm');
  await entry.getByRole('radio', { name: 'Back only' }).check();
  await expect(covers).toHaveValue('torso and right arm, back only');

  // Text to figure.
  await covers.fill('torso, both arms and skull');
  await expect(part('Left Arm')).toHaveAttribute('aria-pressed', 'true');
  await expect(part('Skull')).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('radio', { name: 'Unrestricted' })).toBeChecked();
  // A half-typed word keeps the coverage last understood.
  await covers.fill('torso, both arms and sku');
  await expect(part('Left Arm')).toHaveAttribute('aria-pressed', 'true');
  await covers.fill('torso, both arms and skull');
  await part('Torso').click();
  await expect(part('Torso')).toHaveAttribute('aria-pressed', 'false');
  await expect(covers).not.toHaveValue(/torso/);

  await saveEntry(entry, 'Add item');
  await expect
    .poll(async () => {
      const armor = (await storedEntry(page, campaign.id, 'items', 'Scale coat'))?.armor as
        | { dr: number; locations: string[]; backOnly?: boolean }
        | undefined;
      return armor && { ...armor, locations: [...armor.locations].sort() };
    })
    .toMatchObject({ dr: 4, locations: ['arm_left', 'arm_right', 'skull'], backOnly: false });
  await page.reload();
  const saved = await editEntry(page, 'Scale coat');
  await line(saved, 'Covers').focus();
  await expect(
    saved
      .getByRole('group', { name: 'Armor coverage' })
      .getByRole('button', { name: 'Skull', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    saved
      .getByRole('group', { name: 'Armor coverage' })
      .getByRole('button', { name: 'Torso', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
});

test('a race variant is written as its differences and stored as a whole race', async ({
  page,
}) => {
  const campaign = await createCampaign(page, 'Race variants');
  await openLibrary(page, campaign.id, '?section=races');
  const entry = await addEntry(page, 'race');
  await nameField(entry).fill('Elf');
  await line(entry, 'Points').fill('24 points');
  await writeRule(entry, 'Attributes: DX +1');
  await writeRule(entry, 'Traits: Night Vision 3 [3], Bad Temper [-10]');
  await writeRule(entry, 'Variant: High Elf, 40 points');
  const variant = line(entry, 'Variant');
  await variant.fill('High Elf, 40 points\nAs Elf, without Bad Temper. Adds IQ +1, Magery 0 [5].');
  await saveEntry(entry, 'Add race');
  const highElf = async () =>
    ((await storedEntry(page, campaign.id, 'races', 'Elf'))?.variants as object[] | undefined)?.[0];
  await expect.poll(highElf).toMatchObject({
    name: 'High Elf',
    points: 40,
    attributeModifiers: { dx: 1, iq: 1 },
    traits: [{ name: 'Night Vision' }, { name: 'Magery', level: 0 }],
  });

  // Reopened, it still prints the differences, and a change to the race reaches it.
  const reopened = await editEntry(page, 'Elf');
  await expect(line(reopened, 'Variant')).toHaveValue(
    'High Elf, 40 points\nAs Elf, without Bad Temper. Adds IQ +1, Magery 0 [5].',
  );
  await line(reopened, 'Attributes').fill('DX +2');
  await saveEntry(reopened);
  await expect.poll(highElf).toMatchObject({ attributeModifiers: { dx: 2, iq: 1 } });
});
