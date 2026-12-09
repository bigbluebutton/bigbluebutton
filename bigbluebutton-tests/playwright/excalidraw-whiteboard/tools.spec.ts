import { test } from '../core/setup/fixtures';
import { ExcalidrawCharacterization } from './characterization';

// Characterization of the Excalidraw whiteboard component before its refactor: tool selection,
// the highlighter style and the presenter's arrow keys. Runs in the Chromium project.
test.describe.parallel('Excalidraw whiteboard tools', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Highlighter restores the previous style when left', async ({ browser, context, page }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initModPage(page, { testInfo });
    await whiteboard.highlighterRestoresPreviousStyle();
  });

  test('Initial tool is selected on first write access', async ({ browser, context, page }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initPages(page, testInfo);
    await whiteboard.initialToolOnFirstWriteAccess();
  });

  test('Tool falls back when the presenter role is lost on the hand tool', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initPages(page, testInfo);
    await whiteboard.toolFallsBackWhenPresenterRoleIsLost();
  });

  test('Presenter arrow keys change slides only with nothing selected', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const whiteboard = new ExcalidrawCharacterization(browser, context);
    await whiteboard.initModPage(page, { testInfo });
    await whiteboard.presenterArrowKeysChangeSlidesOnlyWithNothingSelected();
  });
});
