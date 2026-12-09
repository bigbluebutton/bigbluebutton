import { devices, expect } from '@playwright/test';

import { elements as e } from '../core/elements';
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

test.describe('Field font size on touch screens', { tag: '@ci' }, () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Mobile device emulation is Chromium-only');

  // Safari on iOS zooms in on a focused field whose text is under 16px. The chat field is raised to
  // 16px, and fields that are larger on purpose (the whiteboard text editor, the timer digits)
  // must not be shrunk by the same rule.
  test('raises the chat field to 16px and keeps larger fields as they are', async ({ browser }, testInfo) => {
    const context = await browser.newContext({ ...devices['iPhone 11'] });
    try {
      const page = await context.newPage();
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });

      // On a phone the side navigation starts collapsed and no panel opens by itself.
      if (!(await page.locator(e.chatMessages).isVisible())) {
        await page.locator(e.toggleSidebarNavigation).click();
        await page.locator(e.messagesSidebarButton).click();
      }
      await expect(page.locator(e.chatBox)).toBeVisible();
      const chatSize = await page.locator(e.chatBox).evaluate((field) => parseFloat(getComputedStyle(field).fontSize));
      expect(chatSize).toBeGreaterThanOrEqual(16);

      // Stand-ins with the markup that matters for the rule: a text editor textarea inside a 24px
      // wrapper (it inherits its size), a number input sized by a class like the timer digits
      // (2rem), a select and a textarea set to 12px (inline, so they do not inherit the wrapper
      // size), and a number input with no size of its own inside a 12px wrapper like the
      // transcription field. The rule must raise the last three to 16px. The chat field alone would
      // not prove the rule, because on a narrow phone the root size is already 16px.
      const sizes = await page.evaluate(() => {
        const wrapper = document.body.appendChild(document.createElement('div'));
        wrapper.style.fontSize = '24px';
        const textEditor = wrapper.appendChild(document.createElement('textarea'));
        textEditor.className = 'tl-text tl-text-input';
        textEditor.style.fontSize = 'inherit';
        const timerStyle = document.head.appendChild(document.createElement('style'));
        timerStyle.textContent = '.stand-in-timer-digits { font-size: 2rem; }';
        const digits = wrapper.appendChild(document.createElement('input'));
        digits.type = 'number';
        digits.className = 'stand-in-timer-digits';
        const select = wrapper.appendChild(document.createElement('select'));
        select.style.fontSize = '12px';
        const smallTextarea = wrapper.appendChild(document.createElement('textarea'));
        smallTextarea.style.fontSize = '12px';
        const smallWrapper = document.body.appendChild(document.createElement('div'));
        smallWrapper.style.fontSize = '12px';
        const bareNumber = smallWrapper.appendChild(document.createElement('input'));
        bareNumber.type = 'number';
        const result = {
          textEditor: parseFloat(getComputedStyle(textEditor).fontSize),
          digits: parseFloat(getComputedStyle(digits).fontSize),
          select: parseFloat(getComputedStyle(select).fontSize),
          smallTextarea: parseFloat(getComputedStyle(smallTextarea).fontSize),
          bareNumber: parseFloat(getComputedStyle(bareNumber).fontSize),
        };
        wrapper.remove();
        smallWrapper.remove();
        timerStyle.remove();
        return result;
      });
      expect(sizes).toEqual({ textEditor: 24, digits: 32, select: 16, smallTextarea: 16, bareNumber: 16 });
    } finally {
      await context.close();
    }
  });
});
