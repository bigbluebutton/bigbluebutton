import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MULTI_FUNCTIONAL_MODE_SETTINGS } from '../multifunctional-mode/multifunctionalMode';
import { MultiUsers } from '../user/multiusers';

test.describe.parallel('Sidebar landmarks', { tag: '@ci' }, () => {
  test('names the sidebar navigation and open panel region', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await expect(modPage.page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
    if (!(await modPage.checkElement(e.hidePublicChat))) {
      await modPage.waitAndClick(e.messagesSidebarButton);
    }

    const messagesRegion = modPage.page.getByRole('region', { name: /messages/i });
    await expect(messagesRegion).toBeVisible();
    await expect(messagesRegion.getByRole('heading', { level: 2 })).toHaveCount(1);
  });

  test('keeps panel title ids unique across both sidebars', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, clientSettingsOverrides: MULTI_FUNCTIONAL_MODE_SETTINGS });
    await session.initUserPage(context, {
      fullName: 'Attendee',
      testInfo,
      clientSettingsOverrides: MULTI_FUNCTIONAL_MODE_SETTINGS,
    });
    const { modPage } = session;

    if (!(await modPage.checkElement(`${e.sidebarContentMain} ${e.hidePublicChat}`))) {
      await modPage.waitAndClick(e.messagesSidebarButton);
    }
    await modPage.waitAndClick(e.enableMultiFunctionalMode);
    await modPage.waitAndClick(e.usersListSidebarButton);
    await modPage.page.locator(e.userListItem, { hasText: 'Attendee' }).click();
    await modPage.page.locator(e.startPrivateChat).last().click();

    const mainTitle = modPage.page.locator('#bbb-panel-title-main-chat');
    const auxiliaryTitle = modPage.page.locator('#bbb-panel-title-aux-chat');
    await expect(mainTitle).toHaveCount(1);
    await expect(auxiliaryTitle).toHaveCount(1);

    const mainRegion = modPage.page.locator(`${e.sidebarContentMain} [role="region"]`);
    const auxiliaryRegion = modPage.page.locator(`${e.sidebarContentAuxiliary} [role="region"]`);
    await expect(mainRegion).toHaveAttribute('aria-labelledby', 'bbb-panel-title-main-chat');
    await expect(auxiliaryRegion).toHaveAttribute('aria-labelledby', 'bbb-panel-title-aux-chat');
    await expect(mainRegion).toHaveAccessibleName(/messages/i);
    await expect(auxiliaryRegion).toHaveAccessibleName(/messages/i);
  });

  test('keeps hidden and visible shared notes title ids unique', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, clientSettingsOverrides: MULTI_FUNCTIONAL_MODE_SETTINGS });
    const { modPage } = session;

    await modPage.waitAndClick(e.sharedNotesSidebarButton);
    await modPage.waitAndClick(e.messagesSidebarButton);
    await modPage.waitAndClick(e.enableMultiFunctionalMode);
    await modPage.waitAndClick(e.sharedNotesSidebarButton);

    await expect(modPage.page.locator('#bbb-panel-title-main-shared-notes')).toHaveCount(1);
    await expect(modPage.page.locator('#bbb-panel-title-aux-shared-notes')).toHaveCount(1);
    await expect(modPage.page.locator(`${e.sidebarContentMain} [role="region"]`)).toHaveAttribute(
      'aria-labelledby',
      'bbb-panel-title-main-chat',
    );
    await expect(modPage.page.locator(`${e.sidebarContentAuxiliary} [role="region"]`)).toHaveAttribute(
      'aria-labelledby',
      'bbb-panel-title-aux-shared-notes',
    );
  });
});
