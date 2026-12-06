import { devices, expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

test.describe('Actions bar accessibility at high zoom', { tag: '@ci' }, () => {
  test('keeps the visible actions bar exposed to assistive technology', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await page.setViewportSize({ width: 640, height: 360 });

    const actionsBar = page.locator(e.actionsBarBackground);
    await expect(actionsBar).toBeVisible();
    await expect(page.locator(e.usersListSidebarButton)).toBeVisible();
    await expect(page.locator(e.chatMessages)).toBeVisible();
    await expect(actionsBar).not.toHaveAttribute('aria-hidden', 'true');
  });

  // A phone in landscape is wider than the mobile layout breakpoint, so the sidebars sit beside
  // the media area and the actions bar stays fully visible.
  test('keeps the actions bar exposed on a phone in landscape with the chat open', async ({ browser }, testInfo) => {
    const context = await browser.newContext({ ...devices['Pixel 7 landscape'] });
    try {
      const page = await context.newPage();
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });

      const chatMessages = page.locator(e.chatMessages);
      if (!(await chatMessages.isVisible())) await page.locator(e.messagesSidebarButton).click();
      await expect(chatMessages).toBeVisible();
      const actionsBar = page.locator(e.actionsBarBackground);
      await expect(actionsBar).toBeVisible();
      await expect(actionsBar).not.toHaveAttribute('aria-hidden', 'true');
    } finally {
      await context.close();
    }
  });
});
