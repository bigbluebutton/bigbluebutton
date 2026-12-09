import { devices, expect } from '@playwright/test';

import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

test.describe('Viewport meta on iPhone', { tag: '@ci' }, () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Mobile device emulation is Chromium-only');

  // Safari on iOS zooms the page on pinch unless the viewport forbids it, and a fixed
  // maximum-scale also stops the zoom on focused fields, so it must stay out of the viewport.
  test('does not limit the zoom and declares the charset before the viewport', async ({ browser }, testInfo) => {
    const context = await browser.newContext({ ...devices['iPhone 11'] });
    try {
      const page = await context.newPage();
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });

      const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
      expect(viewport).not.toContain('maximum-scale');
      expect(viewport).not.toContain('user-scalable');

      const metaNames = await page.evaluate(() =>
        Array.from(document.head.querySelectorAll('meta')).map((meta) => meta.getAttribute('name') ?? 'charset'),
      );
      expect(metaNames.indexOf('charset')).toBeGreaterThanOrEqual(0);
      expect(metaNames.indexOf('charset')).toBeLessThan(metaNames.indexOf('viewport'));
    } finally {
      await context.close();
    }
  });
});
