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

test('writes spell class and resistance, snapshots them, and edits the owned copy independently', async ({
  page,
}, testInfo) => {
  const name = 'Signal Bloom';
  const resistance = 'Will or HT, whichever is higher';
  const qualified = 'Subject’s “Sun Ward” at dawn; otherwise: HT−2 (minimum 3).';
  const campaign = await createCampaign(page, 'Signal spells');
  const spell = await apiRequest<{ id: string }>(
    page,
    'POST',
    `/campaigns/${campaign.id}/library/spells`,
    {
      name,
      college: 'Light and Darkness',
      difficulty: 'H',
      baseEnergyCost: 2,
    },
  );
  await openLibrary(page, campaign.id, '?section=spells');
  const entry = await editEntry(page, name);
  await writeRule(entry, 'Class: information, Area');
  const classLine = line(entry, 'Class');
  await classLine.fill('Information, Unknown');
  await entry.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'to fix before saving' })).toBeVisible();
  await expect(classLine).toHaveValue('Information, Unknown');
  await classLine.fill('information, Area');
  await writeRule(entry, `Resisted by: ${resistance}`);
  const collegeBounds = await line(entry, 'College').boundingBox();
  const classBounds = await classLine.boundingBox();
  const resistanceBounds = await line(entry, 'Resisted by').boundingBox();
  const costBounds = await line(entry, 'Cost').boundingBox();
  if (!collegeBounds || !classBounds || !resistanceBounds || !costBounds) {
    throw new Error('Expected to see College, Class, Resisted by, and Cost.');
  }
  expect(collegeBounds.y).toBeLessThan(classBounds.y);
  expect(classBounds.y).toBeLessThan(resistanceBounds.y);
  expect(resistanceBounds.y).toBeLessThan(costBounds.y);
  await attachReviewScreenshot(entry, testInfo, 'library-spell-resistance');
  await saveEntry(entry);
  await expect
    .poll(() => storedEntry(page, campaign.id, 'spells', name))
    .toMatchObject({
      college: 'Light and Darkness',
      spellClasses: ['Information', 'Area'],
      resistedBy: resistance,
      baseEnergyCost: 2,
    });

  const character = await apiRequest<{ id: string }>(page, 'POST', '/characters', {
    name: 'Signal keeper',
    campaignId: campaign.id,
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Magic');
  await page.getByRole('button', { name: '+ Add spell' }).click();
  const picker = page.getByLabel(/^spell$/i);
  await picker.fill(name);
  await page.getByRole('option', { name: /Signal Bloom/ }).click();
  await picker
    .locator('xpath=ancestor::form')
    .getByRole('button', { name: 'Add', exact: true })
    .click();
  const row = page.getByRole('rowgroup', { name, exact: true });
  const read = row.getByRole('button', { name: `Read ${name}`, exact: true });
  await expect(read).toBeVisible();
  await expect(row.getByText('Information, Area')).toBeHidden();
  await expect(row.getByText(resistance)).toBeHidden();
  await read.click();
  const reference = page.getByRole('dialog', { name: `Spell reference: ${name}` });
  await expect(reference.getByText(/Information, Area/)).toBeVisible();
  const resistanceText = reference.getByText(`Resisted by: ${resistance}`, { exact: true });
  await expect(resistanceText).toBeVisible();
  await attachReviewScreenshot(page, testInfo, 'owned-spell-reference', { animations: 'disabled' });
  const desktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 720 });
  await expectInViewport(page, resistanceText);
  await attachReviewScreenshot(page, testInfo, 'owned-spell-reference-phone', {
    animations: 'disabled',
  });
  await reference.getByRole('button', { name: 'Close spell reference' }).click();
  if (desktopViewport) await page.setViewportSize(desktopViewport);

  await apiRequest(page, 'PATCH', `/campaigns/${campaign.id}/library/spells/${spell.id}`, {
    spellClasses: ['Special'],
    resistedBy: qualified,
  });
  await page.reload();
  await selectCharacterSection(page, 'Magic');
  await row.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  const manual = row.getByRole('textbox', { name: `${name} spell class` });
  const manualResistance = row.getByRole('textbox', { name: `${name} resisted by` });
  await expect(manual).toHaveValue('Information, Area');
  await expect(manualResistance).toHaveValue(resistance);
  await manual.fill('resisted, regular');
  await manual.press('Tab');
  const getOwned = async () => {
    const detail = await apiRequest<{ spells: Record<string, unknown>[] }>(
      page,
      'GET',
      `/characters/${character.id}`,
    );
    return detail.spells.find((item) => item.name === name);
  };
  await expect
    .poll(getOwned)
    .toMatchObject({ spellClasses: ['Resisted', 'Regular'], baseEnergyCost: 2 });
  await manualResistance.fill('HT or Will — subject’s choice.');
  await manualResistance.press('Tab');
  await expect.poll(getOwned).toMatchObject({
    resistedBy: 'HT or Will — subject’s choice.',
    spellClasses: ['Resisted', 'Regular'],
    baseEnergyCost: 2,
  });
  await manual.fill('');
  await manual.press('Tab');
  await manualResistance.fill('');
  await manualResistance.press('Tab');
  await expect.poll(getOwned).toMatchObject({ spellClasses: null, resistedBy: null });
  await expect
    .poll(() => storedEntry(page, campaign.id, 'spells', name))
    .toMatchObject({ spellClasses: ['Special'], resistedBy: qualified });
});
