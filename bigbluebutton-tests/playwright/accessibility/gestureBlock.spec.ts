import { devices, expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// Safari on iOS zooms the page through gesture events. GestureEvent exists only in WebKit, so the
// test dispatches plain cancelable events with the same names: the listeners in main.html react to
// the name and to where the event starts, which is what is checked here.
test.describe('Gesture events on the whiteboard only', { tag: '@ci' }, () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Mobile device emulation is Chromium-only');

  test('blocks the page gesture inside the whiteboard and leaves it alone elsewhere', async ({ browser }, testInfo) => {
    const context = await browser.newContext({ ...devices['iPhone 11'] });
    try {
      const page = await context.newPage();
      const session = new MultiUsers(browser, context);
      await session.initModPage(page, { testInfo });
      await expect(page.locator(e.whiteboard)).toBeVisible();

      const prevented = await page.evaluate(
        ({ whiteboard }) => {
          const dispatch = (target: EventTarget, type: string) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            target.dispatchEvent(event);
            return event.defaultPrevented;
          };
          const canvas = document.querySelector(whiteboard);
          if (!canvas || !canvas.closest('#presentationInnerWrapper')) throw new Error('whiteboard not found');
          const text = document.body.appendChild(document.createTextNode('outside'));
          const insideText = canvas.appendChild(document.createTextNode('inside'));
          const result: Record<string, boolean> = {};
          for (const type of ['gesturestart', 'gesturechange']) {
            result[`${type} whiteboard`] = dispatch(canvas, type);
            result[`${type} body`] = dispatch(document.body, type);
            result[`${type} text node`] = dispatch(text, type);
            result[`${type} text node on the whiteboard`] = dispatch(insideText, type);
          }
          text.remove();
          insideText.remove();
          return result;
        },
        { whiteboard: e.whiteboard },
      );

      expect(prevented).toEqual({
        'gesturestart whiteboard': true,
        'gesturestart body': false,
        'gesturestart text node': false,
        'gesturestart text node on the whiteboard': true,
        'gesturechange whiteboard': true,
        'gesturechange body': false,
        'gesturechange text node': false,
        'gesturechange text node on the whiteboard': true,
      });
    } finally {
      await context.close();
    }
  });
});
