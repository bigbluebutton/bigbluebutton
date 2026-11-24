import { expect } from '@playwright/test';

import { Join } from '../breakout/join';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { openLockViewers } from '../user/util';
import { dragAcrossWhiteboard } from '../whiteboard/util';

// Phase 4 of docs/whiteboard-excalidraw/DESIGN.md: what the Excalidraw whiteboard must do outside
// drawing itself. Poll results are covered by the polling suite, which the same project runs.
test.describe.parallel('Excalidraw whiteboard parity', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  // Lock settings, "see other viewers' annotations" off: a locked viewer sees the presenter's
  // drawings and its own, never another viewer's; the server does not even send them.
  test('Hidden viewer annotations never reach a locked viewer', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initPages(page, testInfo);
    const { modPage, userPage } = users;
    await modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await userPage.hasElement(e.wbToolbar, 'should give the viewer write access');
    await modPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(modPage, 0.2, 0.3);
    await userPage.waitAndClick(e.wbPencilShape);
    await dragAcrossWhiteboard(userPage, 0.6, 0.7);
    await modPage.waitUntilHaveCountSelector(e.wbDraw, 1, ELEMENT_WAIT_LONGER_TIME);

    await openLockViewers(modPage);
    await modPage.waitAndClick(e.participantPermissionsTab);
    await modPage.waitAndClickElement(e.hideViewersAnnotation);
    await modPage.waitAndClick(e.applyLockSettings);

    await users.initUserPage2(modPage.context);
    const { userPage2 } = users;
    await userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await userPage2.hasElement(e.wbDrawnShape, "should show the presenter's rectangle to the viewer who joined");
    await userPage2.page.waitForTimeout(1000);
    await userPage2.wasRemoved(e.wbDraw, "should not show another viewer's drawing");
    // The viewer who drew still sees its own drawing; the moderator sees everything.
    await userPage.hasElement(e.wbDraw, 'should keep the own drawing of the viewer');
    await modPage.hasElement(e.wbDraw, 'should show every drawing to the moderator');
  });

  // Breakout rooms use the whiteboard of their parent meeting (DESIGN.md 10.1).
  test('Breakout rooms open the Excalidraw whiteboard', async ({ browser, context, page }, testInfo) => {
    const breakout = new Join(browser, context);
    await breakout.initPages(page, testInfo);
    await breakout.create();
    const breakoutUserPage = await breakout.joinRoom();
    await breakoutUserPage.hasElement(
      e.excalidrawWhiteboard,
      'should show the Excalidraw whiteboard in the breakout room',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await expect(breakoutUserPage.page.locator(e.excalidrawWhiteboard)).toHaveAttribute('data-sync-status', 'open', {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
  });

  // Plugin SDK: the CURRENT_PAGE_SNAPSHOT UI data is a PNG of the slide with the drawings.
  test('Plugin snapshot of the current page', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;
    await modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const before = await modPage.page.evaluate(snapshotSize);
    await modPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(modPage, 0.2, 0.6);
    await modPage.hasElement(e.wbDrawnShape, 'should draw the rectangle');
    const after = await modPage.page.evaluate(snapshotSize);
    expect(before.type, 'should send a PNG').toBe('image/png');
    expect(after.width, 'should be the size of the slide').toBeGreaterThan(100);
    expect(after.bytes, 'should include the drawing').not.toBe(before.bytes);
  });
});

// Runs in the browser: asks for the CURRENT_PAGE_SNAPSHOT UI data the way the plugin SDK does and
// returns what came back.
function snapshotSize() {
  return new Promise<{ type: string; width: number; bytes: number }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no snapshot')), 20000);
    window.addEventListener(
      'CURRENT_PAGE_SNAPSHOT',
      (event) => {
        clearTimeout(timer);
        const url = (event as CustomEvent<{ base64Png: string }>).detail.base64Png;
        const type = url.slice(5, url.indexOf(';'));
        const image = new Image();
        image.onload = () => resolve({ type, width: image.naturalWidth, bytes: url.length });
        image.onerror = () => reject(new Error('snapshot is not an image'));
        image.src = url;
      },
      { once: true },
    );
    window.dispatchEvent(new CustomEvent('UI_DATA_GETTER_SUBSCRIBED-CURRENT_PAGE_SNAPSHOT'));
  });
}
