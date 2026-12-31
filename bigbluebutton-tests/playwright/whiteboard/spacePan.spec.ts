import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { getTldrawEditor } from './util';

// Space gives the hand tool while it is held, and the tool from before once it is released.

async function currentTool(page: PlaywrightPage): Promise<string> {
  const editor = await getTldrawEditor(page);
  try {
    return await editor.evaluate((value) =>
      (value as unknown as { getCurrentToolId: () => string }).getCurrentToolId(),
    );
  } finally {
    await editor.dispose();
  }
}

test.describe.parallel('Panning with Space', { tag: '@ci' }, () => {
  let users: MultiUsers;
  let page: PlaywrightPage;

  test.beforeEach(async ({ browser, context, page: firstPage }, testInfo) => {
    users = new MultiUsers(browser, context);
    page = firstPage;
    await users.initModPage(page, { testInfo });
    await users.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.modPage.closeAllToastNotifications(); // they cover the tools
    await users.modPage.waitAndClick(e.wbPencilShape);
    // The keys go to the whiteboard once it was drawn on.
    await drawAndCount(1);
    await page.keyboard.down('Space');
    await expect.poll(() => currentTool(page)).toBe('hand');
  });

  async function drag(from: number, to: number) {
    const box = (await page.locator(e.whiteboard).boundingBox())!;
    await page.mouse.move(box.x + box.width * from, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * to, box.y + box.height * 0.4, { steps: 5 });
    await page.mouse.up();
  }

  async function drawAndCount(expected: number) {
    await drag(0.4, 0.6);
    await expect(page.locator(e.wbDraw), 'the pencil should draw').toHaveCount(expected);
  }

  test('The pencil draws again after Space is released', async () => {
    await drag(0.3, 0.5);
    await expect(page.locator(e.wbDraw), 'the hand should not draw').toHaveCount(1);
    await page.keyboard.up('Space');
    await expect.poll(() => currentTool(page)).toBe('draw');
    await drawAndCount(2);
  });

  test('The pencil draws again when Space is released outside the whiteboard', async () => {
    await users.modPage.waitAndClick(e.chatBox);
    await page.keyboard.up('Space');
    await expect.poll(() => currentTool(page)).toBe('draw');
    await drawAndCount(2);
  });

  test('A tool chosen while Space is held stays', async () => {
    await page.locator('[data-testid="tools.select"]').first().click();
    await page.keyboard.up('Space');
    await expect.poll(() => currentTool(page)).toBe('select');
  });

  test('The pencil draws when it is chosen while Space is held with the hand tool', async () => {
    await page.keyboard.up('Space');
    await page.locator('[data-testid="tools.hand"]').first().click();
    await drag(0.3, 0.5);
    await page.keyboard.down('Space');
    await users.modPage.waitAndClick(e.wbPencilShape);
    await page.keyboard.up('Space');
    await drawAndCount(2);
  });
});
