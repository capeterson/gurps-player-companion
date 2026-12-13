import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';

test('sync rejects anonymous upgrades and delivers committed changes to the signed-in sheet', async ({
  page,
}) => {
  const rejected = await page.evaluate(async () => {
    const url = new URL('/api/v1/sync/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return Promise.all(
      ['', '?token=invalid'].map(
        (query) =>
          new Promise<boolean>((resolve) => {
            const socket = new WebSocket(url.href + query);
            socket.onopen = () => {
              socket.close();
              resolve(false);
            };
            socket.onerror = () => resolve(true);
          }),
      ),
    );
  });
  expect(rejected).toEqual([true, true]);

  const messages: string[] = [];
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/api/v1/sync/ws') return;
    socket.on('framereceived', ({ payload }) => messages.push(JSON.parse(String(payload)).kind));
  });
  await page.goto('/characters');
  await expect.poll(() => messages).toContain('hello');
  await expect(
    page.getByRole('button', { name: 'All changes saved — live updates connected', exact: true }),
  ).toBeVisible();
  await page.getByLabel(/new character name/i).fill('Live updates');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/[a-f0-9-]+/);
  await expect.poll(() => messages).toContain('sync_invalidate');
});
