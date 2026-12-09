import { test } from '../core/setup/fixtures';
import { ExcalidrawCharacterization } from './characterization';

// Characterization of the Excalidraw whiteboard component before its refactor: what a hidden tab
// shows, and the scene coalescer counters. Runs in the Chromium project.
test.describe.parallel('Excalidraw whiteboard visibility', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Hidden tab drops previews and applies held changes on return', async ({ browser, context, page }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initPages(page, testInfo);
    await whiteboard.hiddenTabDropsPreviewsAndAppliesHeldChanges();
  });

  test('Scene coalescer counters advance while drawing', async ({ browser, context, page }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initPages(page, testInfo);
    await whiteboard.sceneCoalescerCountersAdvance();
  });
});
