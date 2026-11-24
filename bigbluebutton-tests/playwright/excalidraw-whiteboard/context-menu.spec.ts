import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// The right-click menu of the Excalidraw whiteboard keeps only what a BBB whiteboard uses (styles.ts):
// cut, copy, paste, duplicate, delete, group, ungroup, select all and the grid toggle, without
// separators. The other entries stay in the page, hidden, and their shortcuts are stopped before
// Excalidraw sees them (shortcut-guard.ts); the shortcuts of the allowed entries still work.

const menuItem = '.excalidraw ul.context-menu > li';
const separator = '.excalidraw ul.context-menu > hr';
const mirrorElement = '[data-test="wbElement"]';
const board = '[data-test="excalidrawWhiteboard"]';
const INFINITE_WHITEBOARD = { public: { whiteboard: { allowInfiniteWhiteboard: true } } };

async function menuEntries(page: PlaywrightPage) {
  await expect(page.locator(menuItem).first()).toBeAttached({ timeout: ELEMENT_WAIT_LONGER_TIME });
  return page.$$eval(menuItem, (items) =>
    items.map((item) => ({
      name: item.getAttribute('data-testid') || '',
      visible: getComputedStyle(item).display !== 'none',
    })),
  );
}

/** Right-clicks at a page point and checks the menu: exactly `visible` shown, `hidden` present but not shown. */
async function expectMenu(user: Page, x: number, y: number, visible: string[], hidden: string[]) {
  await user.page.keyboard.press('Escape');
  await user.page.mouse.click(x, y, { button: 'right' });
  const entries = await menuEntries(user.page);
  expect(
    entries
      .filter((item) => item.visible)
      .map((item) => item.name)
      .sort(),
  ).toEqual([...visible].sort());
  for (const name of hidden) {
    expect(
      entries.find((item) => item.name === name),
      `${name} is in the menu`,
    ).toBeDefined();
    expect(entries.find((item) => item.name === name)!.visible, `${name} is hidden`).toBe(false);
  }
  await expect(user.page.locator(separator).filter({ visible: true })).toHaveCount(0);
  await user.page.keyboard.press('Escape');
}

/** The zoom of the board's camera, through the test handle on #whiteboard-element. */
async function cameraZoom(page: PlaywrightPage): Promise<number> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor: { getCamera: () => { z: number } };
    };
    return whiteboard.bbbWhiteboardEditor.getCamera().z;
  });
}

async function dragOnBoard(user: Page, from: [number, number], to: [number, number]) {
  const box = (await user.getElementBoundingBox(e.whiteboard))!;
  await user.page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
  await user.page.mouse.down();
  await user.page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 10 });
  await user.page.mouse.up();
}

interface FreedrawElement {
  id: string;
  x: number;
  y: number;
  points: [number, number][];
  inProgress: boolean;
}

/** The finished freedraw strokes of the scene, through the test handle on #whiteboard-element. */
async function freedraws(page: PlaywrightPage): Promise<FreedrawElement[]> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor: { getFreedrawElements: () => FreedrawElement[] };
    };
    return whiteboard.bbbWhiteboardEditor.getFreedrawElements().filter((el) => !el.inProgress);
  });
}

async function waitForBoard(user: Page) {
  await user.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
  await expect(user.page.locator(board)).toHaveAttribute('data-sync-status', 'open', {
    timeout: ELEMENT_WAIT_LONGER_TIME,
  });
}

test.describe.parallel('Excalidraw whiteboard context menu', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Element menus keep only the allowed entries', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initPages(page, testInfo);
    const { modPage, userPage } = users;
    await waitForBoard(modPage);
    await waitForBoard(userPage);

    await modPage.waitAndClick(e.wbRectangleShape);
    await dragOnBoard(modPage, [0.2, 0.2], [0.35, 0.4]);
    await modPage.waitAndClick(e.wbEllipseShape);
    await dragOnBoard(modPage, [0.5, 0.2], [0.65, 0.4]);
    await modPage.waitUntilHaveCountSelector(mirrorElement, 2, ELEMENT_WAIT_LONGER_TIME);

    // Both shapes selected (the locked slide is not), right-click on the rectangle's left edge.
    const box = (await modPage.getElementBoundingBox(e.whiteboard))!;
    const edge = { x: box.x + 0.2 * box.width, y: box.y + 0.3 * box.height };
    await modPage.page.locator('#whiteboard-element .excalidraw').focus();
    await modPage.page.keyboard.press('Control+A');
    await expectMenu(
      modPage,
      edge.x,
      edge.y,
      ['cut', 'copy', 'paste', 'group', 'duplicateSelection', 'deleteSelectedElements'],
      ['addToLibrary', 'sendBackward', 'flipHorizontal', 'copyAsPng', 'toggleElementLock', 'wrapSelectionInFrame'],
    );

    // The same two shapes grouped: ungroup is offered.
    await modPage.page.locator('#whiteboard-element .excalidraw').focus();
    await modPage.page.keyboard.press('Control+A');
    await modPage.page.keyboard.press('Control+G');
    await expectMenu(
      modPage,
      edge.x,
      edge.y,
      ['cut', 'copy', 'paste', 'ungroup', 'duplicateSelection', 'deleteSelectedElements'],
      ['addToLibrary', 'sendBackward', 'copyAsPng', 'toggleElementLock'],
    );

    // A viewer over the slide: copy only.
    const viewerBox = (await userPage.getElementBoundingBox(e.whiteboard))!;
    await expectMenu(
      userPage,
      viewerBox.x + 0.8 * viewerBox.width,
      viewerBox.y + 0.8 * viewerBox.height,
      ['copy'],
      ['copyAsPng', 'copyAsSvg'],
    );
  });

  // The board is sized to the slide: the empty canvas around it only shows on an infinite whiteboard
  // zoomed out.
  test('Empty canvas menus keep paste, select all and the grid toggle', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo, clientSettingsOverrides: INFINITE_WHITEBOARD });
    await users.initUserPage(context, { testInfo, clientSettingsOverrides: INFINITE_WHITEBOARD });
    const { modPage, userPage } = users;
    await waitForBoard(modPage);
    await waitForBoard(userPage);

    await modPage.waitAndClick(e.turnInfiniteWhiteboardOn);
    // On an infinite whiteboard the zoom goes down to 25%: zoom out until the button stops.
    const zoomOut = modPage.page.locator(e.zoomOutButton);
    await expect(zoomOut).toBeEnabled({ timeout: ELEMENT_WAIT_LONGER_TIME });
    for (let step = 0; step < 10 && (await zoomOut.isEnabled()); step += 1) {
      await zoomOut.click();
      await modPage.page.waitForTimeout(300);
    }
    await expect(zoomOut).toBeDisabled();

    // A point on the left of the board, outside the slide at 25% zoom.
    for (const [user, visible, hidden] of [
      [modPage, ['paste', 'selectAll', 'gridMode'], ['unlockAllElements', 'copyAsPng', 'objectsSnapMode', 'stats']],
      [userPage, ['gridMode'], ['copyAsPng', 'copyAsSvg', 'stats']],
    ] as const) {
      // The viewer follows the presenter's camera: wait until its board shows the slide at 25%.
      await expect.poll(() => cameraZoom(user.page), { timeout: ELEMENT_WAIT_LONGER_TIME }).toBeLessThan(0.3);
      const area = (await user.getElementBoundingBox(e.whiteboard))!;
      await expectMenu(user, area.x + 20, area.y + area.height / 2, [...visible], [...hidden]);
    }
  });
  test('Shortcuts of the hidden entries do nothing, the allowed ones still work', async ({
    browser,
    page,
  }, testInfo) => {
    const modPage = new Page(browser, page, testInfo);
    await modPage.init(true);
    await waitForBoard(modPage);

    // A diagonal stroke: a flip would mirror its points.
    await modPage.waitAndClick(e.wbPencilShape);
    await dragOnBoard(modPage, [0.2, 0.2], [0.4, 0.5]);
    // The stroke as the server holds it: the commit simplifies and rounds the points (sync/commit.ts
    // prepareChanges) and the ack puts that copy in the scene. Read before the ack, the stroke as drawn
    // would differ from any later read, flip or no flip.
    const committed = (points: [number, number][]) =>
      points.every(([x, y]) => x === Math.round(x * 100) / 100 && y === Math.round(y * 100) / 100);
    await expect
      .poll(
        async () => {
          const strokes = await freedraws(page);
          return strokes.length === 1 && committed(strokes[0].points);
        },
        { timeout: ELEMENT_WAIT_LONGER_TIME },
      )
      .toBe(true);
    const [stroke] = await freedraws(page);

    const canvas = page.locator('#whiteboard-element .excalidraw');
    await modPage.waitAndClick(e.wbSelectTool);
    await canvas.focus();
    await page.keyboard.press('Control+A');

    // Flips (Shift+H, Shift+V) and copy as PNG (Shift+Alt+C) leave the stroke as it is.
    await page.keyboard.press('Shift+KeyH');
    await page.keyboard.press('Shift+KeyV');
    await page.keyboard.press('Shift+Alt+KeyC');
    await page.waitForTimeout(500);
    const [afterFlips] = await freedraws(page);
    expect(afterFlips.points, 'Shift+H / Shift+V must not flip the stroke').toEqual(stroke.points);
    expect([afterFlips.x, afterFlips.y]).toEqual([stroke.x, stroke.y]);

    // Lock (Ctrl+Shift+L) would lock the stroke and clear the selection: it stays selected, so
    // duplicate (Ctrl+D) still copies it.
    await page.keyboard.press('Control+Shift+KeyL');
    await page.keyboard.press('Control+KeyD');
    await expect.poll(async () => (await freedraws(page)).length, { timeout: ELEMENT_WAIT_LONGER_TIME }).toBe(2);

    // Copy and paste (Ctrl+C, Ctrl+V) add one more. Excalidraw pastes at the pointer and ignores a
    // paste while the pointer is not over its canvas (pasteFromClipboard, elementFromPoint): the
    // pointer was last on the toolbar's Select button, so it goes back onto an empty part of the board.
    const area = (await modPage.getElementBoundingBox(e.whiteboard))!;
    await page.mouse.move(area.x + 0.7 * area.width, area.y + 0.3 * area.height);
    await canvas.focus();
    // Excalidraw writes the copy to the clipboard asynchronously (navigator.clipboard.writeText):
    // paste once the clipboard holds the selected duplicate, or Ctrl+V may read it before.
    const duplicate = (await freedraws(page)).find((el) => el.id !== stroke.id)!;
    await modPage.grantClipboardPermissions();
    await page.keyboard.press('Control+KeyC');
    await expect
      .poll(() => modPage.getCopiedText(), { timeout: ELEMENT_WAIT_LONGER_TIME })
      .toContain(`"id":"${duplicate.id}"`);
    await page.keyboard.press('Control+KeyV');
    await expect.poll(async () => (await freedraws(page)).length, { timeout: ELEMENT_WAIT_LONGER_TIME }).toBe(3);
  });
});
