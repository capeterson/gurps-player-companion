import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import {
  addEntry,
  createCampaign,
  editEntry,
  expectNoSidewaysScroll,
  importLibrary,
  line,
  nameField,
  openLibrary,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

const viewports = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 568, height: 320 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

test('written technique rules stay usable through resizing and save their actual limit', async ({
  page,
}, testInfo) => {
  const campaign = await createCampaign(page, 'Technique Responsive QA');
  const skillName = 'A representative long default skill name retained at every viewport width';
  await importLibrary(page, campaign.id, {
    skills: [{ name: skillName, attribute: 'DX', difficulty: 'H' }],
  });
  await openLibrary(page, campaign.id, '?section=techniques');
  const entry = await addEntry(page, 'technique');
  const name = nameField(entry);
  const defaults = line(entry, 'Defaults');
  const techniqueName =
    'A long technique name entered to confirm the printed entry stays usable after resizing';
  await name.fill(techniqueName);
  await defaults.fill(`${skillName}−2`);
  await writeRule(entry, `Cannot exceed: ${skillName}+4`);
  // Dismiss suggestions before measuring the written fields themselves.
  await line(entry, 'Cannot exceed').press('Escape');
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await expect(name).toHaveValue(techniqueName);
    await expect(defaults).toHaveValue(`${skillName}−2`);
    for (const field of [name, defaults, line(entry, 'Cannot exceed')]) {
      await field.scrollIntoViewIfNeeded();
      const box = await field.boundingBox();
      if (!box) throw new Error('Technique line has no visible bounding box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.height).toBeGreaterThan(20);
    }
    await expectNoSidewaysScroll(page);
    if ([320, 568, 640].includes(viewport.width)) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`technique-lines-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }
  }
  await saveEntry(entry, 'Add technique');
  await expect
    .poll(() => storedEntry(page, campaign.id, 'techniques', techniqueName))
    .toMatchObject({ defaultSkillName: skillName, defaultModifier: -2, maxLevel: 6 });
  await page.reload();
  const reopened = await editEntry(page, techniqueName);
  await expect(line(reopened, 'Defaults')).toHaveValue(`${skillName}−2`);
  await expect(line(reopened, 'Cannot exceed')).toHaveValue(`${skillName}+4`);
});
