import { expect } from '@playwright/test';

import { openPrivateChat } from '../chat/util';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

const MAX_TAB_PRESSES = 20;

test.describe.parallel('Keyboard activation of button-like controls', { tag: '@ci' }, () => {
  for (const key of ['Enter', 'Space']) {
    test(`Sidebar buttons toggle their panel with ${key}`, async ({ browser, context, page }, testInfo) => {
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });
      const { modPage } = session;

      for (const selector of [e.messagesSidebarButton, e.sharedNotesSidebarButton]) {
        const button = modPage.page.locator(selector);
        // plugins select these controls by tag, so they stay a div with the button role
        await expect(button, 'should expose the button role').toHaveAttribute('role', 'button');
        await expect(button, 'should keep the div tag the plugins select').toHaveJSProperty('tagName', 'DIV');
        // Tab reaches it from the first control of the sidebar
        await modPage.page.locator(e.profileSidebarButton).focus();
        for (let i = 0; i < MAX_TAB_PRESSES; i += 1) {
          if (await button.evaluate((el) => el === document.activeElement)) break;
          await modPage.page.keyboard.press('Tab');
        }
        await expect(button, 'should be reachable with Tab').toBeFocused();
        // the panel takes focus when it opens, so the button is focused again before each press
        const wasExpanded = await button.getAttribute('aria-expanded');
        await modPage.page.keyboard.press(key);
        await expect(
          button,
          `should toggle the panel when ${key} is pressed on the sidebar button (once, not twice)`,
        ).toHaveAttribute('aria-expanded', wasExpanded === 'true' ? 'false' : 'true');
        await button.focus();
        await modPage.page.keyboard.press(key);
        await expect(button, `should toggle the panel back when ${key} is pressed again`).toHaveAttribute(
          'aria-expanded',
          wasExpanded ?? 'false',
        );
      }
    });

    test(`Sidebar button acts once when ${key} is held`, async ({ browser, context, page }, testInfo) => {
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });
      const { modPage } = session;
      const button = modPage.page.locator(e.messagesSidebarButton);
      await button.focus();
      const wasExpanded = await button.getAttribute('aria-expanded');
      const flipped = wasExpanded === 'true' ? 'false' : 'true';
      await modPage.page.keyboard.down(key);
      await expect(button, `should toggle the panel on the first ${key} keydown`).toHaveAttribute(
        'aria-expanded',
        flipped,
      );
      // the opened panel may take focus, so the button is focused again before the repeats
      await button.focus();
      // down() again before up() sends keydown with repeat=true, which simulates the auto-repeat of a held key
      await modPage.page.keyboard.down(key);
      await modPage.page.keyboard.down(key);
      await modPage.page.keyboard.up(key);
      await expect(
        button,
        `should not toggle the panel again when ${key} is held on the sidebar button`,
      ).toHaveAttribute('aria-expanded', flipped);
    });

    test(`Private chat back button works with ${key}`, async ({ browser, context, page }, testInfo) => {
      const session = new MultiUsers(browser, context);
      await session.initPages(page, testInfo);
      const { modPage } = session;

      await openPrivateChat(modPage);
      const back = modPage.page.locator(e.privateChatBackButton);
      await expect(back, 'should display the back button').toBeVisible();
      await expect(back, 'should be a native button').toHaveJSProperty('tagName', 'BUTTON');
      await expect(back, 'should be named by its action').toHaveAccessibleName(/^Back to the chat list/);

      await modPage.page.locator(e.chatBox).focus();
      for (let i = 0; i < MAX_TAB_PRESSES; i += 1) {
        if (await back.evaluate((el) => el === document.activeElement)) break;
        await modPage.page.keyboard.press('Shift+Tab');
      }
      await expect(back, 'should be reachable with Shift+Tab from the chat box').toBeFocused();
      await modPage.page.keyboard.press(key);
      await modPage.wasRemoved(
        e.privateChatBackButton,
        `should return to the chat list when ${key} is pressed on the back button`,
      );
    });
  }
});
