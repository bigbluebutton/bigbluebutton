import { devices, expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { getTldrawEditor } from '../whiteboard/util';

test.use({ ...devices['Pixel 7'] });

test.describe('Touch drawing with browser zoom enabled', { tag: '@ci' }, () => {
  test('supports page pinch zoom and keeps whiteboard drawing functional', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });

    const cdp = await context.newCDPSession(page);
    const whiteboard = page.locator(e.whiteboard);
    const box = await whiteboard.boundingBox();
    if (!box) throw new Error('whiteboard has no bounding box');

    await page.locator(e.wbPencilShape).click();
    const editor = await getTldrawEditor(page);
    const before = await editor.evaluate((value) => value.getCurrentPageShapes().length);
    const start = { x: box.x + 0.3 * box.width, y: box.y + 0.7 * box.height };
    const end = { x: box.x + 0.6 * box.width, y: box.y + 0.8 * box.height };
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 0, ...start }],
    });
    for (let step = 1; step <= 10; step += 1) {
      await page.waitForTimeout(16);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            id: 0,
            x: start.x + ((end.x - start.x) * step) / 10,
            y: start.y + ((end.y - start.y) * step) / 10,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => editor.evaluate((value) => value.getCurrentPageShapes().length)).toBeGreaterThan(before);

    const offWhiteboard = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('button, input, header, nav'));
      const element = candidates.find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return !candidate.closest('#presentationInnerWrapper') && rect.width > 20 && rect.height > 20;
      });
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    });
    if (!offWhiteboard) throw new Error('no off-whiteboard target found');
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest('#presentationInnerWrapper') === null,
        offWhiteboard,
      ),
    ).toBe(true);
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
    await cdp.send('Input.synthesizePinchGesture', {
      ...offWhiteboard,
      scaleFactor: 2,
      relativeSpeed: 300,
    });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1)).toBeGreaterThanOrEqual(1.9);

    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
    await cdp.send('Input.synthesizePinchGesture', {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      scaleFactor: 2,
      relativeSpeed: 300,
    });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  });
});
