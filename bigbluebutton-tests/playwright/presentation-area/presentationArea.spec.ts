import type { APIRequestContext, Browser, BrowserContext, Page as PlaywrightPage, TestInfo } from '@playwright/test';

import { isLiveKit } from '../core/livekit';
import { trackPeerConnections } from '../core/rtcStatsProbe';
import { test } from '../core/setup/fixtures';
import { useScreenAudioTone } from '../screenshare/util';
import {
  CONTENT_LABELS,
  CORE_CONTENTS,
  MEDIA_AREA_CONTENTS,
  type MediaAreaContent,
  PresentationArea,
} from './presentationArea';

const needsPlugin = (...contents: MediaAreaContent[]) => contents.includes('pluginContent');

// With the LiveKit bridge, camera as content keeps running when an external video starts over it.
// Stopping the external video then stops the camera instead. This fails before #26150 too. With
// the bbb-webrtc-sfu bridge, it passes.
const KNOWN_ISSUES: [MediaAreaContent, MediaAreaContent][] = [['externalVideo', 'cameraAsContent']];
const isKnownIssue = (next: MediaAreaContent, previous: MediaAreaContent) =>
  KNOWN_ISSUES.some(([n, p]) => n === next && p === previous);

// Every kind of content that takes over the presentation area must behave the same way: the last
// one shared wins and stops the previous one, and stopping it brings the whiteboard back
test.describe.parallel('Presentation area content', { tag: ['@ci', '@media'] }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
  });

  type Fixtures = { browser: Browser; page: PlaywrightPage; context: BrowserContext; request: APIRequestContext };

  // Creates the meeting (with the stubbed plugin when the case needs one) and joins the presenter
  const init = async ({ browser, page, context, request }: Fixtures, testInfo: TestInfo, withPlugin: boolean) => {
    const presentationArea = new PresentationArea(browser, context);
    const createParameter = withPlugin ? await presentationArea.stubPlugin(context, request) : undefined;
    await presentationArea.initModPage(page, { testInfo, createParameter });
    return presentationArea;
  };

  test.describe('Sharing replaces the current content', () => {
    MEDIA_AREA_CONTENTS.forEach((next) => {
      CORE_CONTENTS.filter((previous) => previous !== next).forEach((previous) => {
        test(
          `Sharing the ${CONTENT_LABELS[next]} stops the ${CONTENT_LABELS[previous]}`,
          {
            tag: isKnownIssue(next, previous) ? '@known-issue' : [],
          },
          async ({ browser, page, context, request }, testInfo) => {
            const presentationArea = await init(
              {
                browser,
                page,
                context,
                request,
              },
              testInfo,
              needsPlugin(next),
            );
            await presentationArea.replaces(next, previous);
          },
        );
      });
    });
  });

  test.describe('Stopping the current content', () => {
    MEDIA_AREA_CONTENTS.forEach((content) => {
      test(`Stopping the ${CONTENT_LABELS[content]} brings the whiteboard back`, async ({
        browser,
        page,
        context,
        request,
      }, testInfo) => {
        const presentationArea = await init(
          {
            browser,
            page,
            context,
            request,
          },
          testInfo,
          needsPlugin(content),
        );
        await presentationArea.stopBringsWhiteboardBack(content);
      });
    });
  });

  test.describe('Core content over plugin content', () => {
    CORE_CONTENTS.forEach((core) => {
      test(`The plugin content comes back when the ${CONTENT_LABELS[core]} shown over it stops`, async ({
        browser,
        page,
        context,
        request,
      }, testInfo) => {
        const presentationArea = await init(
          {
            browser,
            page,
            context,
            request,
          },
          testInfo,
          true,
        );
        await presentationArea.coversPluginContent(core);
      });
    });

    test('Re-rendering the plugin content with a new id keeps the screenshare', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.pluginRerenderKeepsCoreContent('screenshare');
    });

    test('Re-rendering the plugin content with a new id keeps the pinned shared notes', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.pluginRerenderKeepsCoreContent('pinnedNotes');
    });

    test('The presenter reloading keeps the pinned shared notes over the plugin content', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.presenterReloadKeepsCoreContent('pinnedNotes');
    });

    test('The presenter reloading keeps the external video over the plugin content', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.presenterReloadKeepsCoreContent('externalVideo');
    });

    test('The presenter rejoining in a new tab keeps the pinned shared notes over the plugin content', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.presenterRejoinKeepsCoreContent('pinnedNotes');
    });

    test('After a rejoin with no plugin content restored, sharing it ejects the pinned shared notes', async ({
      browser,
      page,
      context,
      request,
    }, testInfo) => {
      const presentationArea = await init(
        {
          browser,
          page,
          context,
          request,
        },
        testInfo,
        true,
      );
      await presentationArea.rejoinWithoutRestoredContentSharesAgain('pinnedNotes');
    });

    (['pinnedNotes', 'externalVideo'] as const).forEach((core) => {
      test(`After a rejoin, sharing plugin content ejects the ${CONTENT_LABELS[core]} shared in the new tab`, async ({
        browser,
        page,
        context,
        request,
      }, testInfo) => {
        const presentationArea = await init(
          {
            browser,
            page,
            context,
            request,
          },
          testInfo,
          true,
        );
        await presentationArea.rejoinThenCoreShareMakesPluginShareNew(core);
      });
    });

    (['pinnedNotes', 'externalVideo'] as const).forEach((core) => {
      test(`A viewer joining later sees the ${CONTENT_LABELS[core]} over the plugin content`, async ({
        browser,
        page,
        context,
        request,
      }, testInfo) => {
        const presentationArea = await init(
          {
            browser,
            page,
            context,
            request,
          },
          testInfo,
          true,
        );
        await presentationArea.lateViewerSeesCoreContent(core);
      });
    });
  });

  test('Re-rendering the plugin content shown on top keeps it on screen', async ({
    browser,
    page,
    context,
    request,
  }, testInfo) => {
    const presentationArea = await init(
      {
        browser,
        page,
        context,
        request,
      },
      testInfo,
      true,
    );
    await presentationArea.pluginRerenderOnTopShowsNewContent();
  });

  // Opening the camera as content view must not stop the screenshare when the presenter backs
  // out without sharing
  test('Opening the camera as content view without sharing keeps the screenshare', async ({
    browser,
    page,
    context,
    request,
  }, testInfo) => {
    const presentationArea = await init(
      {
        browser,
        page,
        context,
        request,
      },
      testInfo,
      false,
    );
    await presentationArea.cameraPickerCancelKeepsScreenshare();
  });

  for (const audio of [true, false]) {
    test(`A viewer receives the screen and camera replacements ${audio ? 'with' : 'without'} screen audio`, async ({
      browser,
      page,
      context,
    }, testInfo) => {
      const area = new PresentationArea(browser, context);
      const viewerContext = await browser.newContext();
      await trackPeerConnections(viewerContext);
      if (audio) await useScreenAudioTone(page);
      const capture = { screenshare: { constraints: { audio } } };
      await area.initModPage(page, {
        testInfo,
        clientSettingsOverrides: { public: { media: { livekit: capture }, kurento: capture } },
      });
      // LiveKit uses the room's audio playback. The legacy player plays its own audio.
      const joinRoomAudio = audio && isLiveKit;
      await area.initUserPage(viewerContext, { testInfo, shouldCloseAudioModal: !joinRoomAudio });
      if (joinRoomAudio) await area.userPage.joinMicrophone({ shouldUnmute: false });
      await area.viewerFollowsCameraReplacement(audio);
    });
  }

  test('Viewers follow every replacement of the presentation area content', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const presentationArea = new PresentationArea(browser, context);
    await presentationArea.initModPage(page, { testInfo });
    await presentationArea.initUserPage(context, { testInfo });
    await presentationArea.viewerFollowsReplacements();
  });
});
