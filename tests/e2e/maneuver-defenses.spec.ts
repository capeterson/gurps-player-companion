import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot } from './review-artifacts';

test('incoming attack rolls confirmed Dodge and keeps the table facts reachable', async ({
  page,
}, testInfo) => {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const campaign = await page.request.post('/api/v1/campaigns', {
    headers,
    data: {
      name: 'Table defense practice',
      houseRules: {
        combatOptions: { restricted_firearm_dodge: 'revised', ma_move_attack: 'martial_arts' },
      },
    },
  });
  expect(campaign.status(), await campaign.text()).toBe(201);
  const { id: campaignId } = await campaign.json();
  const character = await page.request.post('/api/v1/characters', {
    headers,
    data: { name: 'Dodge practice', campaignId },
  });
  expect(character.status(), await character.text()).toBe(201);
  const { id: characterId } = await character.json();

  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/characters/${characterId}`);
  await selectCharacterSection(page, 'Combat');
  const incoming = page.getByRole('region', { name: 'Incoming attack', exact: true });
  const disclosure = incoming.getByText('Confirm defense facts', { exact: true });
  const firearm = incoming.getByRole('combobox', { name: 'Firearm attack?' });
  const declared = incoming.getByRole('combobox', {
    name: 'Firearm Dodge declared at the table?',
  });
  const dodge = incoming.getByRole('button', { name: /^Dodge \d+$/ });
  const roll = page.getByRole('dialog', { name: 'Roll Dodge', exact: true });

  await disclosure.click();
  await expect(firearm).toHaveValue('');
  await expect(dodge).toHaveCount(0);
  await firearm.selectOption('no');
  await expect(declared).toHaveCount(0);
  await expect(dodge).toBeVisible();

  await firearm.selectOption('yes');
  await expect(declared).toHaveValue('');
  await declared.selectOption('no');
  await expect(dodge).toHaveCount(0);
  await firearm.selectOption('');
  await disclosure.click();

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 568, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(dodge).toHaveCount(0);
    await disclosure.click();
    await expect(firearm).toHaveValue('');
    await firearm.selectOption('yes');
    await expect(declared).toHaveValue('');
    await expect(dodge).toHaveCount(0);
    await declared.selectOption('yes');

    await declared.scrollIntoViewIfNeeded();
    await expect(declared).toBeInViewport({ ratio: 0.99 });
    const [contextBox, firearmBox, declarationBox, dodgeBox] = await Promise.all([
      incoming.boundingBox(),
      firearm.boundingBox(),
      declared.boundingBox(),
      dodge.boundingBox(),
    ]);
    if (!contextBox || !firearmBox || !declarationBox || !dodgeBox) {
      throw new Error('Missing incoming attack controls');
    }
    for (const box of [firearmBox, declarationBox, dodgeBox]) {
      expect(box.x).toBeGreaterThanOrEqual(Math.max(0, contextBox.x) - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(
        Math.min(viewport.width, contextBox.x + contextBox.width) + 1,
      );
    }
    expect(firearmBox.y + firearmBox.height).toBeLessThanOrEqual(declarationBox.y);
    expect(declarationBox.y + declarationBox.height).toBeLessThanOrEqual(dodgeBox.y);
    await attachReviewScreenshot(page, testInfo, `defense-facts-${viewport.width}`);

    const target = await dodge.innerText();
    await dodge.click();
    const submit = roll.getByRole('button', { name: `Roll vs ${target}` });
    await expect(roll.locator('.card')).toBeInViewport({ ratio: 0.99 });
    await expect(submit).toBeInViewport({ ratio: 0.99 });
    // Fix only the next 3d6 roll at 6, below the fixture's ordinary Dodge.
    await page.evaluate(() => {
      const original = crypto.getRandomValues;
      crypto.getRandomValues = (bytes) => {
        if (bytes instanceof Uint8Array && bytes.length === 3) {
          crypto.getRandomValues = original;
          return bytes.fill(1);
        }
        return original.call(crypto, bytes) as typeof bytes;
      };
    });
    await submit.click();
    await expect(roll.getByText(`vs ${target}`, { exact: true })).toBeVisible();
    await expect(roll.getByText(/^Success · margin/)).toBeVisible();
    await expect(roll.getByRole('button', { name: /^Roll (vs|again)/ })).toHaveCount(0);
    const close = roll.getByText('Close', { exact: true });
    await expect(close).toBeInViewport({ ratio: 0.99 });
    await attachReviewScreenshot(page, testInfo, `defense-result-${viewport.width}`);
    await close.click();
    await expect(roll).toHaveCount(0);
    await expect(dodge).toHaveCount(0);
    await expect(incoming.getByText(/^Selected defense:/)).toHaveCount(0);
  }

  await disclosure.click();
  await expect(firearm).toHaveValue('');
  await firearm.selectOption('no');
  await expect(dodge).toBeVisible();
  await incoming.getByRole('button', { name: 'Rotate to left view' }).click();
  await expect(dodge).toHaveCount(0);
  await disclosure.click();
  await expect(firearm).toHaveValue('');

  const expanded = await page.request.patch(`/api/v1/characters/${characterId}/combat`, {
    headers,
    data: {
      maneuverSelection: {
        kind: 'catalog',
        key: 'move_and_attack',
        variant: 'expanded',
        assignment: 0,
        scope: { campaignId, source: 'martial_arts' },
        previousId: null,
        declarationId: randomUUID(),
      },
    },
  });
  expect(expanded.status(), await expanded.text()).toBe(200);
  await page.reload();
  await selectCharacterSection(page, 'Combat');
  await disclosure.click();
  await firearm.selectOption('no');
  const nonArm = incoming.getByRole('combobox', {
    name: 'Did you attack with a body part other than an arm?',
  });
  await expect(nonArm).toHaveValue('');
  await expect(dodge).toHaveCount(0);
  await nonArm.selectOption('yes');
  await expect(dodge).toHaveCount(0);
  await nonArm.selectOption('no');
  await expect(dodge).toBeVisible();
  await nonArm.scrollIntoViewIfNeeded();
  await attachReviewScreenshot(page, testInfo, 'expanded-move-and-attack-defense');
});
