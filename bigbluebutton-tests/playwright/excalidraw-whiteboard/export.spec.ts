import { expect } from '@playwright/test';

import { Join } from '../breakout/join';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';

// Phase 5 of docs/whiteboard-excalidraw/DESIGN.md: the drawings of an Excalidraw board leave the
// meeting through bbb-export-annotations. The annotated PDF export is covered by the presentation
// suite (the export tests there run on the same project); these are the breakout captures.
test.describe.parallel('Excalidraw whiteboard export', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  // The flow of the breakout suite's "Export breakout room whiteboard annotations": a line drawn
  // in the room comes back to the parent as a slide of the "Whiteboard" presentation.
  test('Breakout room whiteboard is captured into the parent meeting', async ({ browser, context, page }, testInfo) => {
    const join = new Join(browser, context);
    await join.initPages(page, testInfo);
    await join.create(false, true);
    await join.exportBreakoutWhiteboard();
  });

  // Nothing drawn, nothing captured: the moderator is told the room had no changes.
  test('Empty breakout room whiteboard is not captured', async ({ browser, context, page }, testInfo) => {
    const join = new Join(browser, context);
    await join.initPages(page, testInfo);
    await join.create(false, true);
    const breakoutUserPage = await join.joinRoom();
    await breakoutUserPage.hasElement(
      e.excalidrawWhiteboard,
      'should show the Excalidraw whiteboard in the breakout room',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await join.modPage.waitAndClick(e.finishBreakoutButton);
    await join.modPage.hasText(
      e.toastContainer,
      /had no whiteboard\/shared notes updates/,
      'should tell the moderator that the room had nothing to capture',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await join.modPage.waitAndClick(e.mediaAreaButton);
    await join.modPage.waitAndClick(e.managePresentations);
    await expect(join.modPage.page.locator(e.presentationNames), 'should not add a presentation').toHaveCount(1);
  });
});
