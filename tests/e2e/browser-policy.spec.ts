import { expect, test } from '@playwright/test';

for (const path of ['/', '/admin/', '/oauth/consent', '/share/unavailable']) {
  test(`browser refuses to frame ${path}`, async ({ page, baseURL }) => {
    const url = new URL(path, baseURL).href;
    const blocked = page.waitForEvent('console', (message) =>
      message.text().includes("frame-ancestors 'none'"),
    );
    await page.setContent(`<iframe src="${url}"></iframe>`);
    await blocked;
  });
}
