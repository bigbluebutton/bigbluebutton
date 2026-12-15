import { expect, type Page } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MULTI_FUNCTIONAL_MODE_SETTINGS } from '../multifunctional-mode/multifunctionalMode';
import { MultiUsers } from '../user/multiusers';

type ChatHeaderQueryState = 'loading' | 'error';

const blockPrivateChatCreation = async (page: Page) => {
  await page.routeWebSocket(/\/graphql$/, (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => {
      const parsed = JSON.parse(message.toString()) as { payload?: { operationName?: string } };
      if (parsed.payload?.operationName === 'ChatCreateWithUser') return;
      server.send(message);
    });
    server.onMessage((message) => webSocket.send(message));
  });
};

const mockChatHeaderQueryState = async (page: Page, state: ChatHeaderQueryState) => {
  await page.routeWebSocket(/\/graphql$/, (webSocket) => {
    const server = webSocket.connectToServer();
    webSocket.onMessage((message) => {
      const parsed = JSON.parse(message.toString()) as {
        id?: string;
        type?: string;
        payload?: { operationName?: string };
      };

      if (parsed.type === 'subscribe' && parsed.payload?.operationName === 'GetChatData') {
        if (state === 'error') {
          webSocket.send(
            JSON.stringify({
              id: parsed.id,
              type: 'error',
              payload: [{ message: 'Forced chat header query error' }],
            }),
          );
        }
        return;
      }

      server.send(message);
    });
    server.onMessage((message) => webSocket.send(message));
  });
};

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

  for (const state of ['loading', 'error'] as const) {
    test(`keeps the chat region named while header data is ${state}`, async ({ browser, context, page }, testInfo) => {
      await mockChatHeaderQueryState(page, state);
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });
      const { modPage } = session;

      const messagesRegion = modPage.page.locator(
        `${e.sidebarContentMain} [role="region"][aria-labelledby="bbb-panel-title-main-chat"]`,
      );
      if (!(await messagesRegion.isVisible())) {
        await modPage.waitAndClick(e.messagesSidebarButton);
      }
      await expect(messagesRegion).toHaveAttribute('aria-labelledby', 'bbb-panel-title-main-chat');
      await expect(messagesRegion).toHaveAccessibleName(/messages/i);
      await expect(messagesRegion.getByRole('heading', { level: 2 })).toHaveCount(1);
    });
  }

  test('keeps the chat region named while a private chat is still being opened', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await blockPrivateChatCreation(page);
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { fullName: 'Attendee', testInfo });
    const { modPage } = session;

    await modPage.waitAndClick(e.usersListSidebarButton);
    await modPage.page.locator(e.userListItem, { hasText: 'Attendee' }).click();
    await modPage.page.locator(e.startPrivateChat).last().click();

    const messagesRegion = modPage.page.locator(`${e.sidebarContentMain} [role="region"]`);
    await expect(messagesRegion).toHaveAttribute('aria-labelledby', 'bbb-panel-title-main-chat');
    await expect(messagesRegion).toHaveAccessibleName(/messages/i);
    await expect(messagesRegion.getByRole('heading', { level: 2 })).toHaveCount(1);
  });

  test('names the empty auxiliary panel from its visible heading', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, clientSettingsOverrides: MULTI_FUNCTIONAL_MODE_SETTINGS });
    const { modPage } = session;

    await modPage.waitAndClick(e.enableMultiFunctionalMode);

    const auxiliaryRegion = modPage.page.locator(`${e.sidebarContentAuxiliary} [role="region"]`);
    await expect(auxiliaryRegion).toHaveAttribute('aria-labelledby', 'bbb-panel-title-aux-none');
    await expect(auxiliaryRegion).toHaveAccessibleName('Multi-functional mode activated');
    await expect(auxiliaryRegion.getByRole('heading', { level: 2 })).toHaveCount(1);
    await expect(auxiliaryRegion.locator('#bbb-panel-title-aux-none')).toHaveText('Multi-functional mode activated');
  });
});
