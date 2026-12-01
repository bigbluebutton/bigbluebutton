import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { getTldrawEditor } from '../whiteboard/util';

test.describe('Whiteboard toolbar reflow', { tag: '@ci' }, () => {
  test('keeps every tool reachable when a webcam reduces the presentation area', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await page.setViewportSize({ width: 683, height: 384 });
    const publicChat = page.locator(e.publicChatButton);
    if (await publicChat.isVisible()) await publicChat.click();
    await session.modPage.shareWebcam();
    await expect(page.locator(e.webcamVideoItem)).toBeVisible();
    await page.waitForTimeout(5000);
    const closeToastButtons = page.locator(`${e.closeToastBtn}:visible`);
    for (let index = 0; index < 5 && (await closeToastButtons.count()); index += 1) {
      await closeToastButtons.first().click({ force: true });
    }
    const toolbar = page.locator('.tlui-toolbar');
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toHaveCSS('overflow-y', 'auto');

    const tools = page.locator(`${e.wbToolbar} > button:not([disabled])`);
    const count = await tools.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const tool = tools.nth(index);
      await tool.focus();
      await expect(tool).toBeInViewport();
      await page.waitForTimeout(100);
    }
    const styles = page.locator(e.whiteboardStyles);
    await styles.focus();
    await expect(styles).toBeInViewport();
    await page.waitForTimeout(500);
    const options = page.locator(e.wbOptions);
    await options.focus();
    await expect(options).toBeInViewport();
    await page.waitForTimeout(500);

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.locator(e.wbPencilShape).click();
    const editor = await getTldrawEditor(page);
    const before = await editor.evaluate((value) => value.getCurrentPageShapes().length);
    const whiteboard = page.locator(e.whiteboard);
    const box = await whiteboard.boundingBox();
    if (!box) throw new Error('whiteboard has no bounding box');
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => editor.evaluate((value) => value.getCurrentPageShapes().length)).toBeGreaterThan(before);
  });
});
