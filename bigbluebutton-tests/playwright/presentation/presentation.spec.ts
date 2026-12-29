import { devices } from '@playwright/test';
import path from 'path';

import { linkIssue } from '../core/helpers';
import { chromiumBaseArgs } from '../core/setup/browsersConfig';
import { test } from '../core/setup/fixtures';
import { routeGraphqlSockets } from '../reconnection/util';
import { ExportedAnnotationsOverlap } from './exportedAnnotationsOverlap';
import { Presentation } from './presentation';
import { failSlidePreloads, holdUploadTokenRequest, MASK_SAMPLE_PDF_BYTES } from './util';

test.describe.parallel('Presentation', { tag: '@ci' }, () => {
  // https://docs.bigbluebutton.org/3.0/testing/release-testing/#navigation-automated
  test('Skip slide', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.skipSlide();
  });

  test('Navigate slides with arrow keys', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, { testInfo });
    await presentation.navigateSlidesWithKeys();
  });

  test('A slide that fails to preload does not reset the whiteboard', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    const preloads = await failSlidePreloads(page);
    await presentation.initModPage(page, { testInfo });
    await presentation.failedSlidePreloadKeepsTheWhiteboard(preloads);
  });

  test('Share Camera As Content', { tag: '@media' }, async ({ browser, browserName }, testInfo) => {
    test.skip(
      browserName === 'firefox',
      'Compares screenshots of a static frame fed by Chromium-only --use-file-for-fake-video-capture',
    );
    const staticVideoBrowser = await browser.browserType().launch({
      args: [
        ...chromiumBaseArgs,
        `--use-file-for-fake-video-capture=${path.join(__dirname, '../core/media/video-static.y4m')}`,
      ],
    });
    try {
      const staticContext = await staticVideoBrowser.newContext();
      const staticPage = await staticContext.newPage();
      const presentation = new Presentation(staticVideoBrowser, staticContext);
      await presentation.initModPage(staticPage, { testInfo });
      await presentation.initUserPage(staticContext, { testInfo });
      await presentation.shareCameraAsContent();
    } finally {
      await staticVideoBrowser.close();
    }
  });

  // https://docs.bigbluebutton.org/3.0/testing/release-testing/#minimizerestore-presentation-automated
  test('Hide/Restore presentation', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.hideAndRestorePresentation();
  });

  // The presentation should always be restored when a new one is shared. It follows the same behavior as
  // when the presentar starts sharing screen or sharing camera as content - the presentation area is always restored.
  test('Presentation is restored when a new one is shared', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.hideAndShareNewPresentation();
  });

  // The presentation should always be restored when a new one is shared. It follows the same behavior as
  // when the presentar starts sharing screen or sharing camera as content - the presentation area is always restored.
  test('Presentation is restored when deleted and a new one is shared', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.hidePresentation();
    await presentation.shareNewPresentationAfterDelete();
  });

  // https://docs.bigbluebutton.org/3.0/testing/release-testing/#fit-to-width-option
  test('Presentation fit to width', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, { testInfo });
    await presentation.initUserPage(context, { testInfo });
    await presentation.fitToWidthTest();
  });

  test('Presentation fullscreen', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.presentationFullscreen();
  });

  test('Presentation snapshot', async ({ browser, context, page, browserName }, testInfo) => {
    test.skip(browserName === 'firefox', 'Firefox does not support download.');
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.presentationSnapshot();
  });

  test('Hide Presentation Toolbar', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, { testInfo });
    await presentation.initUserPage(context, { testInfo });
    await presentation.hidePresentationToolbar();
  });

  test('Zoom In, Zoom Out, Reset Zoom', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.zoom();
  });

  test('Zoom with single taps from the compact options menu', async ({ browser }, testInfo) => {
    for (const deviceName of ['Pixel 7', 'Galaxy Tab S4']) {
      await test.step(deviceName, async () => {
        const context = await browser.newContext({ ...devices[deviceName] });
        try {
          const page = await context.newPage();
          const presentation = new Presentation(browser, context);
          await presentation.initModPage(page, { testInfo });
          await presentation.compactToolbarZoom();
        } finally {
          await context.close();
        }
      });
    }
  });

  // fails deterministically on 4.0: the slide-thumbnail canvas screenshot no longer
  // matches its baseline on any server - needs a baseline/approach refresh
  test('Select Slide', { tag: '@need-update' }, async ({ browser, context, page }, testInfo) => {
    linkIssue(24367);
    const presentation = new Presentation(browser, context);
    await presentation.initPages(page, testInfo);
    await presentation.selectSlide();
  });

  test.describe.parallel('External Video', () => {
    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#start-youtube-video-sharing
    test('Start external video', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
    });

    test('Attendee reaches the external video volume controls by keyboard', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26704);
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
      await presentation.externalVideoVolumeByKeyboard();
    });

    test(
      'External video loads correctly after new user joins the meeting',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const presentation = new Presentation(browser, context);
        await presentation.initPages(page, testInfo);
        await presentation.startExternalVideo();
        await presentation.initUserPage2(context, { testInfo });
        await presentation.checkVideoAfterUserJoins();
      },
    );

    test('Pause External video', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
      await presentation.pauseExternalVideo();
    });

    test('Change presenter while playing external video', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
      await presentation.changePresenterWhileVideoPlaying();
    });

    test('End External video', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
      await presentation.endExternalVideo();
    });

    // https://github.com/bigbluebutton/bigbluebutton/issues/25472
    // Regression: presenter scrubbing the external video while playing must broadcast the
    // new position. Adapters like YouTube do not emit a seek event, so before the fix the
    // viewer stayed stuck. Asserts the viewer's playhead follows the presenter's seek.
    test('Seek external video while playing', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
      linkIssue(25472);
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.startExternalVideo();
      await presentation.seekExternalVideoWhilePlaying();
    });
  });

  test.describe.parallel('Manage', () => {
    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#uploading-a-presentation-automated
    test('Upload single presentation', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.uploadSinglePresentationTest();
    });

    // maskTagThreshold is a SERVER-SIDE bbb-web setting with no client-settings hook, so nothing
    // applies it automatically: this test requires bbb-web to be restarted with `maskTagThreshold=1`
    // in /etc/bigbluebutton/bbb-web.properties (rasterize any slide whose generated SVG contains a
    // <mask> tag). The @setting-required tag keeps it out of the default CI gate.
    test(
      'Masked slide is rasterized when maskTagThreshold is set',
      { tag: '@setting-required:maskTagThreshold' },
      async ({ browser, context, page }, testInfo) => {
        const presentation = new Presentation(browser, context);
        await presentation.initModPage(page, { testInfo });
        await presentation.maskRasterizationFallbackTest();
      },
    );

    test('Upload Other Presentations Format', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.uploadOtherPresentationsFormat();
    });

    test('Upload PDF with embedded soft-masked image renders (not blank)', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(23953);
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.blurredImagePresentationRendersTest();
    });

    test('Upload PDF with an ordinary soft-masked image stays a vector slide', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(23953);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.softMaskedSlideStaysVectorTest();
    });

    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#uploading-multiple-presentations-automated
    test('Upload multiple presentations', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.uploadMultiplePresentationsTest();
    });

    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#enabling-and-disabling-presentation-download-automated
    test('Enable and disable original presentation download', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.enableAndDisablePresentationDownload();
    });

    test('Send presentation in the current state (with annotations) to chat for downloading', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.sendPresentationToDownload();
    });

    test(
      'Exported text annotations do not overlap',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        linkIssue(24566);
        const exportedAnnotations = new ExportedAnnotationsOverlap(browser, context);
        await exportedAnnotations.initModPage(page, { testInfo });
        await exportedAnnotations.textAnnotationsDoNotOverlapInExport(testInfo);
      },
    );

    test(
      'Exported text annotation keeps the client line breaks',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        linkIssue(24566);
        const exportedAnnotations = new ExportedAnnotationsOverlap(browser, context);
        await exportedAnnotations.initModPage(page, { testInfo });
        await exportedAnnotations.textAnnotationKeepsClientLineBreaks(testInfo);
      },
    );

    test('Remove all presentations', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.removeAllPresentation();
    });

    test('Presentation thumbnail loads', async ({ browser, context, page }, testInfo) => {
      linkIssue(25163);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.presentationThumbnailLoads();
    });

    test('Uploaded presentation keeps its source dimensions', async ({ browser, context, page }, testInfo) => {
      linkIssue(24110);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.uploadPresentationKeepsSourceDimensions();
    });

    test('Upload and remove all presentations', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initPages(page, testInfo);
      await presentation.uploadAndRemoveAllPresentations();
    });

    test('A truncated PDF is refused', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.truncatedPdfIsRefused();
    });

    test('A file whose content does not match its extension is refused', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.executableNamedPdfIsRefused();
    });

    test('A PDF with more pages than allowed is refused', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.tooManyPagesIsRefused();
    });

    test('Remove previous presentation from previous presenter', async ({ browser, context, page }, testInfo) => {
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initUserPage(context, { testInfo });
      await presentation.removePreviousPresentationFromPreviousPresenter();
    });
  });

  // An upload exists on the server from the moment its token is issued. Each of these ends one
  // without its file arriving, and none may leave it showing as uploading.
  test.describe.parallel('Upload that does not complete', () => {
    test('A refused upload is reported and can be sent again', async ({ browser, context, page }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.refusedUploadCanBeSentAgain();
    });

    test('An upload the server refuses is shown as failed', async ({ browser, context, page }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initModPage2(context, { testInfo });
      await presentation.uploadRefusedByServerIsShownAsFailed();
    });

    test('An upload is dropped when its uploader leaves', async ({ browser, context, page }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initModPage2(context, { testInfo });
      await presentation.uploadIsDroppedWhenItsUploaderLeaves();
    });

    test('An upload is dropped when its uploader is removed from the meeting', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initModPage2(context, { testInfo });
      await presentation.uploadIsDroppedWhenItsUploaderIsRemoved();
    });

    test('An upload is kept when the connection of its uploader drops', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26518);
      const uploaderSockets = await routeGraphqlSockets(page, []);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initModPage2(context, { testInfo });
      await presentation.uploadIsKeptWhenTheConnectionOfItsUploaderDrops(uploaderSockets);
    });

    test('An upload whose token arrives after the client gave up is removed', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26518);
      const tokenRequest = await holdUploadTokenRequest(page);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.initModPage2(context, { testInfo });
      await presentation.lateUploadTokenIsNotLeftUploading(tokenRequest);
    });

    test('An upload whose answer is lost is kept', async ({ browser, context, page }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.uploadWhoseAnswerIsLostIsKept('no answer');
    });

    test('An upload answered with a gateway timeout is kept', async ({ browser, context, page }, testInfo) => {
      linkIssue(26518);
      const presentation = new Presentation(browser, context);
      await presentation.initModPage(page, { testInfo });
      await presentation.uploadWhoseAnswerIsLostIsKept('gateway timeout');
    });
  });
});

// At the top level so the @ci 'Presentation' describe does not tag these: each waits for a server
// timeout, of five minutes for the first and of about a minute for the second
test.describe.parallel('Presentation upload timeouts', { tag: '@nightly' }, () => {
  test('An upload that never reaches the server is shown as failed', async ({ browser, context, page }, testInfo) => {
    test.setTimeout(480_000);
    linkIssue(26518);
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, { testInfo });
    await presentation.initModPage2(context, { testInfo });
    await presentation.uploadThatNeverArrivesIsShownAsFailed();
  });

  test('An upload that stalls is shown as failed and can be sent again', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    linkIssue(26518);
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, { testInfo });
    await presentation.stalledUploadIsShownAsFailed();
  });
});

// At the top level so the @ci 'Presentation' describe does not tag these
test.describe.parallel('Presentation upload limits', { tag: '@nightly' }, () => {
  test('A file over uploadSizeMax is refused without being sent, one at the limit uploads', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, {
      testInfo,
      clientSettingsOverrides: {
        public: { presentation: { mirroredFromBBBCore: { uploadSizeMax: MASK_SAMPLE_PDF_BYTES } } },
      },
    });
    await presentation.fileOverSizeLimitIsNotSent();
  });

  test('fileUploadConstraintsHint shows uploadSizeMax and uploadPagesMax', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, {
      testInfo,
      clientSettingsOverrides: {
        public: {
          presentation: {
            fileUploadConstraintsHint: true,
            mirroredFromBBBCore: { uploadSizeMax: 50000000, uploadPagesMax: 7 },
          },
        },
      },
    });
    await presentation.uploadConstraintsHintShowsLimits();
  });

  test('fileUploadConstraintsHint off shows no limits', async ({ browser, context, page }, testInfo) => {
    const presentation = new Presentation(browser, context);
    await presentation.initModPage(page, {
      testInfo,
      clientSettingsOverrides: { public: { presentation: { fileUploadConstraintsHint: false } } },
    });
    await presentation.uploadConstraintsHintIsHidden();
  });
});
