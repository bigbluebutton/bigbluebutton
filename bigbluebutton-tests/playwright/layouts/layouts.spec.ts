import { elements as e } from '../core/elements';
import { initializePages, linkIssue } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { Layouts, MOBILE_VIEWPORT } from './layouts';

test.describe.parallel('Unified Layout - meeting create param', { tag: ['@ci', '@cluster'] }, () => {
  test('First minimize of presentation shows participant tiles for moderator without audio', async ({
    browser,
    context,
  }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutMinimizeShowsTiles();
  });
});

test.describe.parallel('Unified Layout - restored presentation', { tag: '@nightly' }, () => {
  test(
    'Restoring presentation clears participant grid avatars',
    { tag: '@media' },
    async ({ browser, context }, testInfo) => {
      linkIssue(25482);
      const layouts = new Layouts(browser, context);
      await initializePages(layouts, browser, {
        isMultiUser: true,
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        testInfo,
        recordVideo: true,
      });
      test.setTimeout(10 * 25_000 + 60_000);
      await layouts.unifiedLayoutRestoreClearsGridAvatars();
    },
  );
});

test.describe.parallel('Unified Layout - meeting create param - with audio', { tag: ['@ci', '@cluster'] }, () => {
  test('First minimize of presentation shows participant tiles for moderator in audio', async ({
    browser,
    context,
  }, testInfo) => {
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

test.describe.parallel('Unified Layout - who-is-talking tiles (no webcams)', { tag: '@ci' }, () => {
  test('Speaking with no webcams keeps avatar tiles hidden while the presentation is visible', async ({
    browser,
    context,
  }, testInfo) => {
    linkIssue(25235);
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutHidesTilesWhenPresentationVisible();
  });
});

test.describe.parallel('Unified Layout - viewer minimize persistence', { tag: '@ci' }, () => {
  test(
    'Viewer keeps the presentation minimized while webcams come and go',
    { tag: '@media' },
    async ({ browser, context }, testInfo) => {
      linkIssue(25592);
      const layouts = new Layouts(browser, context);
      await initializePages(layouts, browser, {
        isMultiUser: true,
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        // Rules out the restoreOnUpdate family: the presentation must stay minimized
        // because nothing about it changed, not because of any userdata, and the bug
        // under test reopens it even with the restore feature explicitly disabled.
        joinParameter: 'userdata-bbb_force_restore_presentation_on_new_events=false',
        testInfo,
        recordVideo: true,
      });
      await layouts.initUserPage2();
      await layouts.unifiedLayoutViewerMinimizeSticksOnCameraChanges();
    },
  );
});

test.describe.parallel('Unified Layout - new presenter propagation', { tag: ['@ci', '@cluster'] }, () => {
  test('A viewer that restored the presentation locally pushes it once made presenter', async ({
    browser,
    context,
  }, testInfo) => {
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutNewPresenterPropagatesLocalPresentation();
  });
});

test.describe.parallel('Unified Layout - automatic reopen and shared content', { tag: ['@ci', '@cluster'] }, () => {
  test('A presentation reopened by an upload stays open after a screen share', async ({
    browser,
    context,
  }, testInfo) => {
    linkIssue(26514);
    const layouts = new Layouts(browser, context);
    await initializePages(layouts, browser, {
      isMultiUser: true,
      createParameter: 'meetingLayout=UNIFIED_LAYOUT',
      joinParameter: 'userdata-bbb_hide_presentation_on_join=true',
      testInfo,
      recordVideo: true,
    });
    await layouts.unifiedLayoutAutoReopenedPresentationSurvivesScreenshare();
  });
});

test.describe.parallel('Unified Layout - focused camera replication', { tag: '@nightly' }, () => {
  test(
    'Viewer follows a camera focus and keeps a local unfocus while webcams come and go',
    { tag: '@media' },
    async ({ browser, context }, testInfo) => {
      linkIssue(25592);
      const layouts = new Layouts(browser, context);
      await initializePages(layouts, browser, {
        isMultiUser: true,
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        testInfo,
        recordVideo: true,
      });
      await layouts.initUserPage2();
      await layouts.initModPage2();
      await layouts.unifiedLayoutViewerFocusFollowSticksOnCameraChanges();
    },
  );
});

test.describe.parallel('Device type breakpoint crossing', { tag: '@ci' }, () => {
  // the audio modal is irrelevant to these layout assertions, and closing it on a
  // mobile-sized viewport is not reliable (the audio controls sit behind the open panel)
  const audioModalOff = {
    joinParameter: 'userdata-bbb_auto_join_audio=false',
    shouldCloseAudioModal: false,
  };

  test('Desktop layout is restored after the viewport crosses the mobile breakpoint and back', async ({
    browser,
  }, testInfo) => {
    linkIssue(25590);
    const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
    const page = await context.newPage();
    const layouts = new Layouts(browser, context);
    await layouts.initModPage(page, { testInfo, ...audioModalOff });
    await layouts.desktopLayoutRestoredAfterMobileBreakpointRoundTrip();
  });

  test('Sidebar navigation toggle still works after the rail auto-collapses on mobile', async ({
    browser,
  }, testInfo) => {
    linkIssue(25590);
    const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
    const page = await context.newPage();
    const layouts = new Layouts(browser, context);
    await layouts.initModPage(page, { testInfo, ...audioModalOff });
    await layouts.navigationRailToggleStillWorksAfterAutoCollapse();
  });

  test('Mobile layout is restored after the viewport crosses the desktop breakpoint and back', async ({
    browser,
  }, testInfo) => {
    linkIssue(25590);
    // own context: this leg must MOUNT the client below the breakpoint, since the
    // regression followed the mount-time device type
    const mobileContext = await browser.newContext({
      viewport: MOBILE_VIEWPORT,
      recordVideo: { dir: 'test-results/' },
    });
    const page = await mobileContext.newPage();
    const layouts = new Layouts(browser, mobileContext);
    await layouts.initModPage(page, { testInfo, ...audioModalOff });
    await layouts.mobileLayoutRestoredAfterDesktopBreakpointRoundTrip();
  });
});

test.describe.parallel('Unified Layout - phone landscape propagation', { tag: '@ci' }, () => {
  test(
    'Presenter shares a webcam without publishing an invalid presentation video rate',
    { tag: '@media' },
    async ({ browser }, testInfo) => {
      linkIssue(25681);
      const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
      try {
        const layouts = new Layouts(browser, context);
        await layouts.configurePhoneLandscapeLayoutDelay();
        const page = await context.newPage();
        await layouts.initModPage(page, {
          createParameter: 'meetingLayout=UNIFIED_LAYOUT',
          joinParameter: 'userdata-bbb_auto_join_audio=false',
          shouldCloseAudioModal: false,
          testInfo,
        });
        await layouts.phoneLandscapePublishesFinitePresentationVideoRate();
      } finally {
        await context.close();
      }
    },
  );

  test(
    'Rotating a presenting phone keeps its landscape camera dock to itself',
    { tag: '@media' },
    async ({ browser }, testInfo) => {
      linkIssue(25681);
      const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
      try {
        const layouts = new Layouts(browser, context);
        await layouts.configureLayoutMutationProbe();
        const page = await context.newPage();
        await layouts.initModPage(page, {
          createParameter: 'meetingLayout=UNIFIED_LAYOUT',
          joinParameter: 'userdata-bbb_auto_join_audio=false',
          shouldCloseAudioModal: false,
          testInfo,
        });
        await layouts.phoneLandscapeKeepsTheMeetingCameraDock();
      } finally {
        await context.close();
      }
    },
  );
});

test.describe.parallel('Unified Layout - server layout rate validation', { tag: '@ci' }, () => {
  test('Server clamps an out-of-range presentation video rate', async ({ browser }, testInfo) => {
    linkIssue(25681);
    const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
    try {
      const layouts = new Layouts(browser, context);
      await layouts.configurePresentationVideoRateClampProbe();
      const page = await context.newPage();
      await layouts.initModPage(page, {
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        joinParameter: 'userdata-bbb_auto_join_audio=false',
        shouldCloseAudioModal: false,
        testInfo,
      });
      await layouts.initUserPage(context, {
        joinParameter: 'userdata-bbb_auto_join_audio=false',
        shouldCloseAudioModal: false,
      });
      await layouts.serverClampsPresentationVideoRate();
    } finally {
      await context.close();
    }
  });
});

test.describe.parallel('Unified Layout - viewer video pagination', { tag: '@nightly' }, () => {
  test(
    'Viewer pages through webcams at the default page size while the moderator sees them all',
    { tag: '@media' },
    async ({ browser, context }, testInfo) => {
      linkIssue(25730);
      const layouts = new Layouts(browser, context);
      await initializePages(layouts, browser, {
        isMultiUser: true,
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        testInfo,
        recordVideo: true,
      });

      // The scenario encodes the server-default desktop pagination config;
      // on servers configured differently the expected tile counts would not hold.
      const pagination = await layouts.getDesktopPaginationConfig();
      test.skip(
        !pagination.paginationEnabled ||
          pagination.moderatorPageSize !== 0 ||
          pagination.viewerPageSize !== 5 ||
          pagination.thresholdsEnabled ||
          !pagination.partitionPrivilegedStreams,
        'encodes the server-default pagination config (paginationEnabled, desktopPageSizes ' +
          'moderator 0 / viewer 5, paginationThresholds disabled, partitionPrivilegedStreams ' +
          `enabled) - got ${JSON.stringify(pagination)}`,
      );

      // 5 extra webcam viewers join sequentially on top of the two base users,
      // so the timeout has to scale with the number of webcams (same rationale
      // as webcam/gridTileCount.spec.ts).
      test.setTimeout(7 * 25_000 + 60_000);

      await layouts.viewerPaginationAtServerDefaults();
    },
  );
});

test.describe.parallel('Layout defaults come from the meeting', { tag: '@nightly' }, () => {
  test('An override of the removed defaultSettings.layout keys changes nothing', async ({ browser }, testInfo) => {
    // The values a client that still read the keys would start from: the presentation-only
    // layout renders the client without the audio prompt, the actions bar and the sidebars.
    // The audio modal is left open for the page object, which asserts it before closing it.
    const staleLayoutDefaults = {
      public: { app: { defaultSettings: { layout: { selectedLayout: 'presentationOnly', pushLayout: true } } } },
    };
    const context = await browser.newContext({ recordVideo: { dir: 'test-results/' } });
    try {
      const layouts = new Layouts(browser, context);
      const page = await context.newPage();
      await layouts.initModPage(page, {
        createParameter: 'meetingLayout=UNIFIED_LAYOUT',
        clientSettingsOverrides: staleLayoutDefaults,
        shouldCloseAudioModal: false,
        testInfo,
      });
      await layouts.initUserPage(context, {
        clientSettingsOverrides: staleLayoutDefaults,
        shouldCloseAudioModal: false,
      });
      await layouts.meetingLayoutAppliesDespiteClientLayoutDefaults();
    } finally {
      await context.close();
    }
  });
});
