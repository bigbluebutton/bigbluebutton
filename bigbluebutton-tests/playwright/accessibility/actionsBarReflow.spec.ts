import { expect, type Locator } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

async function expectFocusScrollsIntoView(container: Locator) {
  const controls = container.locator('button:not([disabled]), [tabindex="0"]');
  for (let index = 0; index < (await controls.count()); index += 1) {
    const control = controls.nth(index);
    await control.focus();
    const visible = await control.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const parent = node.closest('#ActionsBar')?.getBoundingClientRect();
      return !!parent && rect.left >= parent.left - 1 && rect.right <= parent.right + 1;
    });
    expect(visible).toBe(true);
  }
}

test.describe('Actions bar reflow at 200 percent zoom', { tag: '@ci' }, () => {
  test('keeps Media Area reachable by scrolling and focus', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await page.setViewportSize({ width: 640, height: 360 });
    const actionsBar = page.locator(e.actionsBarBackground);
    await expect(actionsBar).toHaveCSS('overflow-x', 'auto');
    expect(await actionsBar.evaluate((node) => node.scrollWidth)).toBeGreaterThan(
      await actionsBar.evaluate((node) => node.clientWidth),
    );
    await expectFocusScrollsIntoView(actionsBar);
    await page.locator(e.mediaAreaButton).focus();
    await expect(page.locator(e.mediaAreaButton)).toBeInViewport();
  });
});
