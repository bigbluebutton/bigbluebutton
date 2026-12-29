import { devices } from '@playwright/test';

import { linkIssue } from '../core/helpers';
import { exposeLiveKitRooms, isLegacy, isLiveKit } from '../core/livekit';
import { refuseMedia } from '../core/mediaPermissions';
import { trackPeerConnections } from '../core/rtcStatsProbe';
import { test } from '../core/setup/fixtures';
import { ScreenShare } from './screenshare';

const iPhone11 = devices['iPhone 11'];
const MOBILE_SCREENSHARE_SETTINGS = {
  public: { media: { screenshare: { enableOnMobile: true } } },
};

test.describe.parallel('Screenshare', { tag: ['@ci', '@media'] }, () => {
  // https://docs.bigbluebutton.org/3.0/testing/release-testing/#sharing-screen-in-full-screen-mode-automated
  test(
    'Start and Stop Share screen',
    { tag: '@cluster' },
    async ({ browser, context, browserName, page }, testInfo) => {
      test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
      const screenshare = new ScreenShare(browser, context);
      await screenshare.initModPage(page, { testInfo });
      await screenshare.startSharing();
      await screenshare.stopSharing();
    },
  );

  test(
    'A user who joins during a screenshare receives it',
    { tag: '@cluster' },
    async ({ browser, context, browserName, page }, testInfo) => {
      test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
      await trackPeerConnections(context);
      const screenshare = new ScreenShare(browser, context);
      await screenshare.initModPage(page, { testInfo });
      await screenshare.lateJoinerReceivesScreenshare();
    },
  );

  test('A refused screen capture leaves the start button usable', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    await refuseMedia(page, ['display']);
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.refusedScreenCapture();
  });

  test('Webcams fill the media area after screenshare ends when no presentation is loaded', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.webcamsFillAreaAfterSharingWithoutPresentation();
  });

  test('Non-LiveKit screenshare survives a LiveKit drop', async ({ browser, context, browserName, page }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    test.skip(!isLiveKit, 'a LiveKit participant close needs the LiveKit audio bridge');
    const screenshare = new ScreenShare(browser, context);
    await exposeLiveKitRooms(page);
    await screenshare.initModPage(page, {
      testInfo,
      createParameter: 'audioBridge=livekit&screenShareBridge=bbb-webrtc-sfu',
    });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.keepSharingAcrossLiveKitDrop();
  });

  for (const bridge of ['livekit', 'bbb-webrtc-sfu'] as const) {
    test(`Viewer volume survives icon mute and hiding the screen share (${bridge})`, async ({
      browser,
      context,
      browserName,
      page,
    }, testInfo) => {
      test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
      test.skip(isLegacy && bridge === 'livekit', 'the legacy run puts every media type on bbb-webrtc-sfu');
      const screenshare = new ScreenShare(browser, context);
      // The legacy run already creates the meeting with screenShareBridge=bbb-webrtc-sfu
      await screenshare.initModPage(page, {
        testInfo,
        createParameter: isLegacy ? undefined : `screenShareBridge=${bridge}`,
      });
      await screenshare.initUserPage(context, { testInfo, shouldCloseAudioModal: false });
      await screenshare.viewerVolumeSurvivesMuteAndHide(bridge);
    });
  }

  test('Screenshare stops when the presenter leaves', async ({ browser, context, browserName, page }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.presenterLeaveStopsSharing();
  });

  test('Screenshare stops when the presenter changes', async ({ browser, context, browserName, page }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.presenterChangeStopsSharing();
  });

  test('Hidden presentation stays hidden after screenshare ends when the slide has annotations', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.presentationStaysHiddenAfterSharingWithAnnotations();
  });

  test('Attendee reaches the screenshare volume controls by keyboard', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    linkIssue(26704);
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, { testInfo });
    await screenshare.attendeeVolumeByKeyboard();
    await screenshare.attendeeScreenshareHasNoExtraTabStop();
  });

  test('Attendee reaches the screenshare volume controls by keyboard without fullscreen', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    linkIssue(26704);
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(context, {
      testInfo,
      clientSettingsOverrides: { public: { app: { allowFullscreen: false } } },
    });
    await screenshare.attendeeVolumeByKeyboardWithoutFullscreen();
  });

  test('Attendee on iPhone reaches the screenshare volume controls by keyboard', async ({
    browser,
    context,
    browserName,
    page,
  }, testInfo) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
    linkIssue(26704);
    // The fullscreen button renders nothing on an iPhone, even with fullscreen allowed.
    const mobileContext = await browser.newContext({ ...iPhone11 });
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.initUserPage(mobileContext, { testInfo });
    await screenshare.attendeeVolumeByKeyboardWithoutFullscreen();
  });

  test('Start screenshare stops external video', async ({ browser, context, page }, testInfo) => {
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(page, { testInfo });
    await screenshare.screenshareStopsExternalVideo();
  });

  test('Mobile screen sharing stays hidden by default', async ({ browser, context }, testInfo) => {
    const mobileContext = await browser.newContext({ ...iPhone11 });
    const mobilePage = await mobileContext.newPage();
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(mobilePage, { testInfo });
    await screenshare.testMobileDevice();
  });

  test('Mobile presenter can share when enabled', async ({ browser, context }, testInfo) => {
    await trackPeerConnections(context);
    const mobileContext = await browser.newContext({ ...iPhone11 });
    const mobilePage = await mobileContext.newPage();
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(mobilePage, {
      testInfo,
      clientSettingsOverrides: MOBILE_SCREENSHARE_SETTINGS,
    });
    await screenshare.mobilePresenterSharesToDesktopViewer();
  });

  test('Mobile screen sharing stays hidden without browser support', async ({ browser, context }, testInfo) => {
    const mobileContext = await browser.newContext({ ...iPhone11 });
    await mobileContext.addInitScript(() => {
      Object.defineProperty(navigator, 'getDisplayMedia', { value: undefined });
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    const mobilePage = await mobileContext.newPage();
    const screenshare = new ScreenShare(browser, context);
    await screenshare.initModPage(mobilePage, {
      testInfo,
      clientSettingsOverrides: MOBILE_SCREENSHARE_SETTINGS,
    });
    await screenshare.testMobileDevice();
  });
});
