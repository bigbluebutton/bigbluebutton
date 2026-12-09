import { test } from '../core/setup/fixtures';
import { ExcalidrawCharacterization } from './characterization';

// Characterization of the Excalidraw whiteboard component before its refactor: the viewer's view and
// a slide that arrives late. Runs in the Chromium project.
test.describe.parallel('Excalidraw whiteboard view', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Viewer view snaps back to the presenter camera after a keyboard scroll', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initPages(page, testInfo);
    await whiteboard.viewerViewSnapsBackAfterKeyboardScroll();
  });

  test('A late slide is placed under the drawings', async ({ browser, context, page }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initModPage(page, { testInfo });
    await whiteboard.lateSlideIsPlacedUnderTheDrawings();
  });
});
