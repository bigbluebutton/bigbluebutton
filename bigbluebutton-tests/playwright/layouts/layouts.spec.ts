import { elements as e } from '../core/elements';
import { initializePages, linkIssue } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { Layouts } from './layouts';

test.describe.parallel('Unified Layout - meeting create param', () => {
  test('First minimize of presentation shows participant tiles for moderator', async ({ browser, context }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutMinimizeShowsTiles();
  });

  test('Restoring presentation clears participant grid avatars', async ({ browser, context }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutRestoreClearsGridAvatars();
  });
});

test.describe.parallel('Unified Layout - meeting create param - with audio', () => {
  test('First minimize of presentation shows participant tiles for moderator', async ({ browser, context }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: false,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.modPage.waitAndClick(e.joinAudio);
    await layouts.modPage.joinMicrophone({ shouldUnmute: false });
    await layouts.initUserPage();
    await layouts.unifiedLayoutMinimizeShowsTiles();
  });
});

test.describe.parallel('Layout', { tag: '@ci' }, () => {
  let layouts: Layouts;

  test.beforeEach(async ({ browser, context }, testInfo) => {
    layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, { isMultiUser: true, testInfo });
    await layouts.modPage.shareWebcam();
    await layouts.userPage.shareWebcam();
  });

  test('Focus on presentation', async () => {
    await layouts.focusOnPresentation();
  });

  test('Grid Layout', async () => {
    await layouts.gridLayout();
  });

  test('Smart layout', async () => {
    await layouts.smartLayout();
  });

  test('Custom layout', async () => {
    await layouts.customLayout();
  });

  test("Update everyone's layout", async () => {
    await layouts.updateEveryone();
  });

  test('Video Pagination', async () => {
    await layouts.videoPagination();
  });
});

test.describe.parallel('Layout - new presenter propagation', { tag: '@ci' }, () => {
  test('A moderator that restored the presentation locally pushes it once made presenter', async ({
    browser,
    context,
  }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, { testInfo, recordVideo: true });
    await layouts.initModPage2();
    await layouts.newPresenterPropagatesLocalPresentation(layouts.modPage2);
  });

  test('A viewer that restored the presentation locally pushes it once made presenter', async ({
    browser,
    context,
  }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, { isMultiUser: true, testInfo, recordVideo: true });
    await layouts.newPresenterPropagatesLocalPresentation(layouts.userPage);
  });
});

test.describe.parallel('Layout - automatic reopen and shared content', { tag: '@ci' }, () => {
  test('A presentation reopened by an upload stays open after a screen share', async ({
    browser,
    context,
  }, testInfo) => {
    linkIssue(26514);
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      joinParameter: 'userdata-bbb_hide_presentation_on_join=true',
      testInfo,
      recordVideo: true,
    });
    await layouts.autoReopenedPresentationSurvivesScreenshare();
  });
});
