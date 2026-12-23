import { type Page, expect, test } from '@playwright/test';
import { selectCharacterSection } from './character-navigation';

const LONG =
  'standing within one yard of an ally who carries the lantern and has not moved since the last turn';

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`situations-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Situations player');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/(\/|\/characters)$/, { timeout: 15000 });
  return page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
}

async function expectInside(page: Page, selector: string) {
  const boxes = await page
    .locator(selector)
    .filter({ visible: true })
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, right, top, bottom } = node.getBoundingClientRect();
        return { left, right, top, bottom };
      }),
    );
  expect(boxes.length).toBeGreaterThan(0);
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  for (const box of boxes) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(height);
  }
}

test('situations change the sheet and its rolls, on every width, offline', async ({
  page,
  context,
}) => {
  const token = await register(page);
  const send = async (method: 'post' | 'get', path: string, data?: object) => {
    const response = await page.request[method](`/api/v1${path}`, {
      ...(data ? { data } : {}),
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  // Timed effects stay off: situations need no campaign setting.
  const campaign = await send('post', '/campaigns', { name: 'Situations' });
  const trait = await send('post', `/campaigns/${campaign.id}/library/traits`, {
    name: 'Shield wall',
    kind: 'advantage',
    basePoints: 1,
    effects: [
      { target: 'dodge', value: 2, conditionGroup: 'wall', conditionLabel: LONG },
      { target: 'dodge', value: -1, conditionGroup: 'mounted', conditionLabel: 'mounted' },
    ],
  });
  const skill = await send('post', `/campaigns/${campaign.id}/library/skills`, {
    name: 'Lampwork',
    attribute: 'DX',
    difficulty: 'A',
    procedures: {
      modifiers: [
        {
          id: 'dark',
          label: 'in the dark',
          when: [
            {
              input: { domain: 'environment', key: 'dark', label: 'in the dark' },
              operator: 'equals',
              value: true,
            },
          ],
          value: { kind: 'fixed', value: -3 },
          appliesTo: 'task_roll',
        },
        {
          id: 'hands',
          label: 'swung two-handed',
          when: [
            {
              input: { domain: 'task', key: 'hands', label: 'swung two-handed' },
              operator: 'equals',
              value: true,
            },
          ],
          value: { kind: 'fixed', value: 2 },
          appliesTo: 'damage',
        },
      ],
      actions: [],
      benefits: [],
    },
  });
  const character = await send('post', '/characters', {
    name: 'Lantern bearer',
    campaignId: campaign.id,
  });
  await send('post', `/characters/${character.id}/traits`, {
    name: 'Shield wall',
    kind: 'advantage',
    points: 1,
    libraryTraitId: trait.id,
  });
  await send('post', `/characters/${character.id}/skills`, {
    name: 'Lampwork',
    attribute: 'DX',
    difficulty: 'A',
    points: 2,
    librarySkillId: skill.id,
  });
  await send('post', `/characters/${character.id}/inventory`, {
    name: 'Salvage Haft',
    worn: true,
    equipped: true,
    weaponData: { damage: 'sw+1 cut', reach: '1', parry: '0', skill: 'Lampwork' },
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  const sign = page.getByRole('button', { name: /^Situations for Dodge/ });
  await expect(sign).toBeVisible();

  for (const width of [320, 767, 1279, 1280, 1281]) {
    await page.setViewportSize({ width, height: 900 });
    await sign.click();
    await expect(page.getByRole('checkbox', { name: LONG })).toBeVisible();
    await expectInside(page, '.situation-popover');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('checkbox', { name: LONG })).toHaveCount(0);
  }

  await context.setOffline(true);
  await sign.click();
  await page.getByRole('checkbox', { name: 'mounted' }).click();
  await page.keyboard.press('Escape');
  await sign.click();
  await page.getByRole('checkbox', { name: LONG }).click();
  await page.keyboard.press('Escape');
  for (const width of [320, 1279, 1280, 1281]) {
    await page.setViewportSize({ width, height: 900 });
    for (const label of ['mounted', LONG])
      await expect(page.getByRole('button', { name: `End ${label}`, exact: true })).toHaveCount(1);
    await expectInside(page, 'header .situations-on .chip');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await context.setOffline(false);
  const saved = async () =>
    (await send('get', `/characters/${character.id}`)).derived.dodge as number;
  await expect.poll(saved, { timeout: 20_000 }).toBe(9);
  await page.getByRole('button', { name: 'End mounted', exact: true }).click();
  await expect.poll(saved, { timeout: 20_000 }).toBe(10);

  // A roll says its own situation and leaves the sheet as it was.
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await selectCharacterSection(page, 'Skills');
    await page.getByRole('button', { name: 'Roll Lampwork', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Roll vs 10' })).toBeVisible();
    const chip = page.getByRole('button', { name: 'in the dark −3', exact: true });
    await expectInside(page, '.situation-chip');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Roll vs 7' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Roll Lampwork', exact: true })).toHaveText('10');
  }

  // What is left on between an attack and its damage counts for the damage.
  await page.goto('/settings');
  await page.getByRole('checkbox', { name: 'Show status header' }).check();
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Combat');
  await page.getByRole('button', { name: 'Lampwork 10', exact: true }).click();
  await page.getByRole('button', { name: 'Roll vs 10' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Change conditions/ }).click();
  await page.getByRole('button', { name: 'swung two-handed', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: '1d+1 cut', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'swung two-handed +2', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Roll 1d+3' })).toBeVisible();
});
