import { type Browser, type BrowserContextOptions, devices, expect, type TestInfo } from '@playwright/test';

import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// iPadOS Safari reports a desktop Mac user agent; only the touch points tell it apart.
const MAC_SAFARI_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

async function viewportContent(
  browser: Browser,
  testInfo: TestInfo,
  options: BrowserContextOptions,
  maxTouchPoints?: number,
): Promise<string | null> {
  const context = await browser.newContext(options);
  try {
    if (maxTouchPoints !== undefined) {
      await context.addInitScript((points) => {
        Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => points });
      }, maxTouchPoints);
    }
    const page = await context.newPage();
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    return await page.locator('meta[name="viewport"]').getAttribute('content');
  } finally {
    await context.close();
  }
}

test.describe('Viewport zoom limit on iPhone and iPad', { tag: '@ci' }, () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Mobile device emulation is Chromium-only');

  test('keeps maximum-scale=1 on an iPhone', async ({ browser }, testInfo) => {
    expect(await viewportContent(browser, testInfo, { ...devices['iPhone 11'] })).toContain('maximum-scale=1');
  });

  test('keeps maximum-scale=1 on an iPad that reports a Mac user agent', async ({ browser }, testInfo) => {
    const iPadAsMac = { userAgent: MAC_SAFARI_USER_AGENT, viewport: { width: 1024, height: 768 }, hasTouch: true };
    expect(await viewportContent(browser, testInfo, iPadAsMac, 5)).toContain('maximum-scale=1');
  });

  test('leaves the zoom unlimited on a Mac without touch', async ({ browser }, testInfo) => {
    const mac = { userAgent: MAC_SAFARI_USER_AGENT, viewport: { width: 1280, height: 800 } };
    expect(await viewportContent(browser, testInfo, mac, 0)).not.toContain('maximum-scale');
  });

  test('leaves the zoom unlimited on an Android phone', async ({ browser }, testInfo) => {
    expect(await viewportContent(browser, testInfo, { ...devices['Pixel 7'] })).not.toContain('maximum-scale');
  });
});
