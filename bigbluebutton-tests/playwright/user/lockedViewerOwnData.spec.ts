import { test } from '../core/setup/fixtures';
import { LockedViewerOwnData } from './lockedViewerOwnData';
import { emojiRainSettingsOverride } from './util';

test.describe('Lock viewers: own data of a locked viewer', { tag: '@ci' }, () => {
  test('Server sends a viewer only the rows the locks allow', async ({ browser, context, page }, testInfo) => {
    test.setTimeout(300_000);
    const lockedViewer = new LockedViewerOwnData(browser, context);
    await lockedViewer.initPages(page, testInfo);
    await lockedViewer.serverSendsOnlyTheRowsTheLocksAllow();
  });

  test('Own webcam stays', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const lockedViewer = new LockedViewerOwnData(browser, context);
    await lockedViewer.initPages(page, testInfo);
    await lockedViewer.ownWebcamStaysWhileOtherViewersAreHidden();
  });

  test('Own annotations stay', async ({ browser, context, page }, testInfo) => {
    const lockedViewer = new LockedViewerOwnData(browser, context);
    await lockedViewer.initPages(page, testInfo);
    await lockedViewer.ownAnnotationsStayWhileOtherViewersAreHidden();
  });

  test('Own reaction rains', async ({ browser, context, page }, testInfo) => {
    const lockedViewer = new LockedViewerOwnData(browser, context);
    const clientSettingsOverrides = emojiRainSettingsOverride(true);
    await lockedViewer.initModPage(page, { testInfo, clientSettingsOverrides });
    await lockedViewer.initUserPage(context, { testInfo, clientSettingsOverrides });
    await lockedViewer.initUserPage2(context, { testInfo, clientSettingsOverrides });
    await lockedViewer.ownReactionRainsWhileUserListIsHidden();
  });
});
