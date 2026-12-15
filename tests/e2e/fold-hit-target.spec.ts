import { expect, test } from '@playwright/test';
import { selectCharacterSection } from './character-navigation';

test('only the section title and arrow toggle the fold', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`fold-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Fold Test');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post('/api/v1/characters', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: 'Fold Test' },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const character = (await response.json()) as { id: string };
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Skills');

  const section = page.locator('.fold-section').filter({ hasText: 'No techniques yet.' });
  const title = section.getByRole('button', { name: 'Techniques', exact: true });
  const heading = section.getByRole('heading', { name: 'Techniques' });
  const bounds = await heading.boundingBox();
  const button = await title.boundingBox();
  if (!bounds || !button) throw new Error('Fold heading is not visible');
  expect(button.x + button.width).toBeLessThan(bounds.x + bounds.width - 20);
  await page.mouse.click(bounds.x + bounds.width - 10, bounds.y + bounds.height / 2);
  await expect(section.getByText('No techniques yet.')).toBeVisible();
  await section.getByText('No techniques yet.').click();
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  await title.click();
  await expect(section.getByText('No techniques yet.')).toBeHidden();
  await title.click();
  await expect(section.getByText('No techniques yet.')).toBeVisible();
});

test('fold content clears the heading band and shares one left edge', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`fold-gap-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Fold Gap');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post('/api/v1/characters', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: 'Fold Gap' },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const character = (await response.json()) as { id: string };
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Skills');

  const edges = [] as { name: string; gap: number; left: number }[];
  for (const [name, first] of [
    ['Skills', /\d+ skills?/],
    ['Techniques', /\d+ techniques?/],
    ['Languages', /\d+ languages?/],
  ] as const) {
    const section = page
      .locator('.fold-section')
      .filter({ has: page.getByRole('button', { name, exact: true }) });
    const band = await section.locator('.fold-band').boundingBox();
    const text = await section.getByText(first).first().boundingBox();
    if (!band || !text) throw new Error(`${name} content is not visible`);
    edges.push({ name, gap: text.y - (band.y + band.height), left: text.x - band.x });
  }
  for (const { name, gap, left } of edges) {
    expect(gap, `${name} content clears its heading band`).toBeGreaterThanOrEqual(12);
    expect(left, `${name} content shares the 16px gutter`).toBeCloseTo(edges[0]?.left ?? left, 0);
  }
});
