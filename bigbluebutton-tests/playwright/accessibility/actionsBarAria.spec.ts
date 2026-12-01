import { expect } from '@playwright/test';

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
    await expect(page.locator('[data-test="chatMessages"]')).toBeVisible();
    await expect(actionsBar).not.toHaveAttribute('aria-hidden', 'true');
  });
});
