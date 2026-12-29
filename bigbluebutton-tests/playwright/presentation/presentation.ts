import { expect } from '@playwright/test';

import {
  CI,
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  UPLOAD_PDF_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { prepareForScreenshot, screenshotMask } from '../core/screenshots';
import { checkNotificationText } from '../notifications/util';
import { type GraphqlSockets } from '../reconnection/util';
import { MultiUsers } from '../user/multiusers';
import {
  buildExecutableNamedPdf,
  buildPdfWithPages,
  buildTruncatedPdf,
  checkSvgIndex,
  expectExternalVideoPlaying,
  expectSlidesEqualBetweenPages,
  EXTERNAL_VIDEO_URL,
  fixtureFile,
  GeneratedFile,
  getCurrentPresentationHeight,
  getCurrentSlideAspectRatio,
  getCurrentSlideDarkPixelRatio,
  getCurrentSlideSvg,
  getExternalVideoTime,
  getSlideOuterHtml,
  HeldUploadTokenRequest,
  holdUploadRequests,
  isExternalVideoPaused,
  listPresentations,
  loseUploadAnswers,
  LostUploadAnswer,
  PEERTUBE_VIDEO_URL,
  refuseUploadRequests,
  routeExternalVideo,
  routePeerTube,
  sendStalledUpload,
  sendUploadWithoutItsMeeting,
  slideImageUrl,
  startUpload,
  stopInterceptingUploadRequests,
  uploadMultiplePresentations,
  uploadRefusedPresentation,
  uploadSinglePresentation,
  uploadToastOf,
} from './util';

const defaultZoomLevel = '100%';

// bbb-web gives a client presentationUploadStartTimeout (300 s by default) to start sending a
// file and looks for the uploads that did not every 15 s.
const UPLOAD_START_TIMEOUT = 360000;
// bbb-web stops waiting for the rest of a request body after about a minute.
const UPLOAD_STALL_TIMEOUT = 120000;
// bbb-apps-akka gives a user whose connection closed 10 s to come back, and every 10 s removes
// the users who did not.
const USER_RECONNECT_GRACE = 10000;
const USER_REMOVAL_TIME = 2 * USER_RECONNECT_GRACE + ELEMENT_WAIT_LONGER_TIME;

export class Presentation extends MultiUsers {
  async skipSlide() {
    await this.modPage.hasElement(
      e.whiteboard,
      'should display the whiteboard when the moderator joins the meeting',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await checkSvgIndex(this.modPage, '/svg/1');

    await this.modPage.waitAndClick(e.nextSlide);
    await this.modPage.hasElement(e.whiteboard, 'should display the next slide on the whiteboard');
    await expect
      .poll(() => getSlideOuterHtml(this.modPage), { message: 'should change to slide 2' })
      .toContain('/svg/2');

    await checkSvgIndex(this.modPage, '/svg/2');

    await this.modPage.waitAndClick(e.prevSlide);
    await this.modPage.hasElement(e.whiteboard, 'should display the previous slide on the whiteboard');
    await expect
      .poll(() => getSlideOuterHtml(this.modPage), { message: 'should change to slide 1' })
      .toContain('/svg/1');

    await checkSvgIndex(this.modPage, '/svg/1');
  }

  async navigateSlidesWithKeys() {
    await this.modPage.hasElement(
      e.whiteboard,
      'should display the whiteboard when the moderator joins the meeting',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await checkSvgIndex(this.modPage, '/svg/1');

    // Blur any focused element so keydown events target document.body
    const blurActive = () => this.modPage.page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

    await blurActive();
    await this.modPage.press('ArrowRight');
    await this.modPage.page.waitForFunction(
      ([whiteboardSelector, expectedSvg]) => {
        const whiteboard = document.querySelector(whiteboardSelector);
        return whiteboard?.innerHTML.includes(expectedSvg) ?? false;
      },
      [e.whiteboard, '/svg/2'],
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );

    await blurActive();
    await this.modPage.press('ArrowLeft');
    await this.modPage.page.waitForFunction(
      ([whiteboardSelector, expectedSvg]) => {
        const whiteboard = document.querySelector(whiteboardSelector);
        return whiteboard?.innerHTML.includes(expectedSvg) ?? false;
      },
      [e.whiteboard, '/svg/1'],
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );

    await blurActive();
    await this.modPage.press('PageDown');
    await this.modPage.page.waitForFunction(
      ([whiteboardSelector, expectedSvg]) => {
        const whiteboard = document.querySelector(whiteboardSelector);
        return whiteboard?.innerHTML.includes(expectedSvg) ?? false;
      },
      [e.whiteboard, '/svg/2'],
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );

    await blurActive();
    await this.modPage.press('PageUp');
    await this.modPage.page.waitForFunction(
      ([whiteboardSelector, expectedSvg]) => {
        const whiteboard = document.querySelector(whiteboardSelector);
        return whiteboard?.innerHTML.includes(expectedSvg) ?? false;
      },
      [e.whiteboard, '/svg/1'],
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );
  }

  async shareCameraAsContent() {
    await this.modPage.hasElement(
      e.whiteboard,
      'should display the whiteboard when the moderator joins the meeting',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.shareCameraAsContent);
    await this.modPage.hasElement(e.videoPreview, 'should display the camera preview when sharing camera as content');
    await this.modPage.waitAndClick(e.startCameraAsContent);
    await this.modPage.hasElement(e.screenShareVideo, 'should display the screen share video for the moderator');
    await this.modPage.waitAndClick(e.closeIcon);
    await this.modPage.closeAllToastNotifications();
    const modScreenShareVideo = this.modPage.page.locator(e.screenShareVideo);
    await expect(modScreenShareVideo, 'should display the same screenshot as taken before').toHaveScreenshot(
      'moderator-share-camera-as-content.png',
    );

    await this.userPage.wasRemoved(
      e.screenshareConnecting,
      'should stop displaying the connecting message for the viewer after sharing the camera as content',
    );
    await this.userPage.hasElement(e.screenShareVideo, 'should display the screen share video for the viewer');
    await this.modPage.closeAllToastNotifications();
    const viewerScreenShareVideo = this.userPage.page.locator(e.screenShareVideo);
    await expect(viewerScreenShareVideo).toHaveScreenshot('viewer-share-camera-as-content.png');
  }

  async hidePresentation() {
    const { presentationHidden } = this.modPage.settings || {};

    if (!presentationHidden) {
      await this.modPage.hasElement(
        e.whiteboard,
        'should display the whiteboard when the moderator joins the meeting',
        ELEMENT_WAIT_LONGER_TIME,
      );
      await this.modPage.waitAndClick(e.minimizePresentation);
    }
    await this.modPage.wasRemoved(
      e.presentationContainer,
      'should not display the presentation container since the presentation is minimized',
    );
  }

  async hideAndRestorePresentation() {
    await this.hidePresentation();

    await this.modPage.waitAndClick(e.restorePresentation);
    await this.modPage.hasElement(
      e.presentationContainer,
      'should display the presentation container since the presentation was restored',
    );
  }

  async hideAndShareNewPresentation() {
    await this.hidePresentation();

    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME);

    await this.modPage.hasElement(
      e.presentationContainer,
      'should display the presentation container after a new presentation is shared',
    );
  }

  async shareNewPresentationAfterDelete() {
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.waitAndClick(e.removePresentation);
    await this.modPage.wasRemoved(
      e.presentationContainer,
      'should not display the presentation container after the default presentation is removed',
    );
    await this.modPage.wasRemoved(e.presentationThumbnails, 'should not list the removed presentation');
    await this.modPage.press('Escape');
    await this.modPage.wasRemoved(e.restorePresentation, 'should not offer to restore the removed presentation');

    // because the previous presentation was removed, the one to be uploaded is expected to be the only one (index 0)
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME, 0);

    await this.modPage.hasElement(
      e.presentationContainer,
      'should display the presentation container for the moderator after the new presentation is shared',
    );
    await this.userPage.hasElement(
      e.presentationContainer,
      'should display the presentation container for the attendee after the new presentation is shared',
    );
  }

  // The share options and the Close button of the media sharing panel, which the moderator has just opened
  async expectMediaSharingOptionNames() {
    const optionButton = (option: string) => this.modPage.page.locator(`${option} .bbb-media-sharing__option-button`);
    await expect(
      optionButton(e.mediaAreaScreenShareOption),
      'should name the screen share option',
    ).toHaveAccessibleName('Screen share');
    await expect(optionButton(e.managePresentations), 'should name the slides option').toHaveAccessibleName('Slides');
    await expect(optionButton(e.shareExternalVideoBtn), 'should name the external video option').toHaveAccessibleName(
      'Play video from link',
    );
    await expect(optionButton(e.shareCameraAsContent), 'should name the camera as content option').toHaveAccessibleName(
      'Share camera as content',
    );
    await expect(
      this.modPage.page.locator(e.mediaAreaCloseButton),
      'should name the media sharing close button',
    ).toHaveAccessibleName('Close');
  }

  async startExternalVideo() {
    const { externalVideoPlayer } = this.modPage.settings || {};

    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard when the moderator joins the meeting');
    await this.modPage.waitAndClick(e.mediaAreaButton);
    if (!externalVideoPlayer) {
      await this.modPage.hasElement(
        e.managePresentations,
        'should display the manage presentation options on the actions button',
      );
      await this.modPage.wasRemoved(
        e.shareExternalVideoBtn,
        'should not display the option to share an external video, since is deactivated',
      );
      return;
    }
    await routeExternalVideo(this.context);
    await this.expectMediaSharingOptionNames();
    await this.modPage.waitAndClick(e.shareExternalVideoBtn);
    await this.modPage.hasElement(
      e.closeIcon,
      'should display the close modal button after the moderator opens the modal for sharing external video',
    );
    await expect(
      this.modPage.page.locator(e.mediaAreaBackButton),
      'should name the media sharing back button',
    ).toHaveAccessibleName('Back');
    await this.modPage.fill(e.videoModalInput, EXTERNAL_VIDEO_URL);
    await this.modPage.waitAndClick(e.startShareVideoBtn);
    await this.modPage.press('Escape'); // close the media sharing menu

    await this.modPage.hasElement(
      e.externalVideo,
      'should display the element frame for the video that is being shared for the moderator',
    );
    await this.userPage.hasElement(
      e.externalVideo,
      'should display the element frame for the video that is being shared for the attendee',
    );
    await expectExternalVideoPlaying(this.modPage, 'should play the shared video for the moderator');
    await expectExternalVideoPlaying(this.userPage, 'should play the shared video for the attendee');
  }

  // https://github.com/bigbluebutton/bigbluebutton/issues/26704
  // The attendee's external video toolbar used to appear only on mouse hover, so keyboard users
  // could not reach the volume controls. Drives it with the keyboard only (no pointer over the player).
  async externalVideoVolumeByKeyboard() {
    // startExternalVideo() already asserted the share button is absent when the feature is
    // disabled; there is no overlay to drive in that case.
    if (!this.modPage.settings?.externalVideoPlayer) return;
    const { userPage } = this;
    await userPage.hasElement(e.externalVideoOverlay, 'should display the external video overlay for the attendee');
    // Park the pointer outside the player: from here on only the keyboard may reveal the toolbar.
    await userPage.page.mouse.move(0, 0);
    await expect(
      userPage.page.locator(e.externalVideoVolumeSlider),
      'the volume slider should stay hidden while the player is neither hovered nor focused',
    ).toBeHidden({ timeout: ELEMENT_WAIT_LONGER_TIME });

    const overlay = userPage.page.locator(e.externalVideoOverlay);
    await expect(overlay, 'the focusable video overlay should be exposed as a group').toHaveRole('group');
    await expect(overlay, 'the focusable video overlay should have an accessible name').toHaveAccessibleName(
      'External video',
    );
    await expect(overlay, 'the video overlay should describe its keyboard shortcut').toHaveAccessibleDescription(
      'Use the Up and Down arrow keys to change the volume',
    );

    // Tab from the overlay walks the toolbar before leaving the player. The stub is a file
    // player, so its toolbar is mute, volume, reload and fullscreen (no subtitles button).
    const volumeSlider = userPage.page.locator(e.externalVideoVolumeSlider);
    const muteButton = userPage.page.locator(e.externalVideoMuteButton);
    await overlay.focus();
    await userPage.press('Tab');
    await expect(muteButton, 'Tab from the video overlay should focus the mute button').toBeFocused();
    await userPage.press('Tab');
    await expect(volumeSlider, 'Tab from the mute button should focus the volume slider').toBeFocused();
    await userPage.press('Tab');
    await userPage.press('Tab');
    await expect(
      userPage.page.locator(e.externalVideoFullscreenButton),
      'Tab from the reload button should focus the fullscreen button',
    ).toBeFocused();

    await overlay.focus();
    await userPage.press('ArrowDown');
    await expect(volumeSlider, 'ArrowDown on the player should move focus to the volume slider').toBeFocused();
    await expect(volumeSlider, 'the volume slider should be visible while it has focus').toBeVisible();

    await userPage.press('Shift+Tab');
    await expect(muteButton, 'Shift+Tab from the volume slider should focus the mute button').toBeFocused();
    await expect(muteButton, 'the mute button should be visible while it has focus').toBeVisible();
    await expect(muteButton, 'the mute button should have its own accessible name').toHaveAttribute(
      'aria-label',
      'Mute video',
    );

    await userPage.press('Enter');
    await expect(muteButton, 'Enter on the mute button should mute the video').toHaveAttribute(
      'aria-label',
      'Unmute video',
    );
  }

  async checkVideoAfterUserJoins() {
    await this.userPage2.hasElement(
      e.externalVideo,
      'should display the element frame for the video that is being shared for the attendee who joined later',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await expectExternalVideoPlaying(this.userPage2, 'should play the shared video for the attendee who joined later');
  }

  // The iframe of the PeerTube player is announced by the title it carries
  async checkPeerTubeTitle() {
    await routePeerTube(this.context);
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard when the moderator joins the meeting');
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.shareExternalVideoBtn);
    await this.modPage.fill(e.videoModalInput, PEERTUBE_VIDEO_URL);
    await this.modPage.waitAndClick(e.startShareVideoBtn);
    await this.modPage.press('Escape'); // close the media sharing menu

    await expect(
      this.userPage.page.locator(e.peerTubeIframe),
      'should title the PeerTube iframe for the attendee',
    ).toHaveAttribute('title', 'Video Player', { timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  async pauseExternalVideo() {
    await this.modPage.hasElement(e.externalVideo, 'should display the video element before pausing');
    expect(await isExternalVideoPaused(this.modPage), 'should be playing before the moderator pauses it').toBe(false);

    // what the player's native pause control does
    await this.modPage.page.locator(e.externalVideo).evaluate((video: HTMLVideoElement) => video.pause());

    await expect
      .poll(() => isExternalVideoPaused(this.modPage), { message: 'should pause the video for the moderator' })
      .toBe(true);
    await expect
      .poll(() => isExternalVideoPaused(this.userPage), {
        message: 'should pause the video for the attendee when the presenter pauses it',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBe(true);
  }

  async changePresenterWhileVideoPlaying() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.makePresenter);
    await this.userPage.closeAllToastNotifications();

    await this.userPage.hasElement(
      e.externalVideo,
      'should display the element frame for the video that is being shared',
    );
    await this.modPage.wasRemoved(
      e.stopExternalVideoBtn,
      'should remove the stop external video button from the moderator when presenter change',
    );

    await this.userPage.hasElement(
      e.stopExternalVideoBtn,
      'should display the stop external video button for the new presenter',
    );
  }

  async endExternalVideo() {
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.stopExternalVideoBtn);
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard after stopping the external video');
    await this.userPage.wasRemoved(e.externalVideo, 'should stop the external video for the attendee');
  }

  // Regression test for issue #25472: when the presenter scrubs the external video while
  // it is playing, the new position must be broadcast so viewers follow. react-player only
  // surfaces a native seek event for FilePlayer; every hosted provider (YouTube, Vimeo,
  // Twitch, etc.) does not, so the client detects the discontinuity in onProgress and
  // re-broadcasts it. The shared video here is a file, so the presenter's seeked event is
  // swallowed before react-player sees it, leaving the onProgress detection as the only path,
  // as with YouTube. We assert the behaviour users actually care about: the viewer's playhead
  // advances to the presenter's new position. That is stronger than counting outbound
  // mutations and immune to WebSocket timing. Assumes startExternalVideo() already shared the
  // video (chained in the spec).
  async seekExternalVideoWhilePlaying() {
    const { externalVideoPlayer } = this.modPage.settings || {};
    // startExternalVideo() already asserted the share button is absent when the feature is
    // disabled; nothing to seek in that case.
    if (!externalVideoPlayer) return;

    // Let the video play a few onProgress ticks so the presenter's baseline is seeded. Poll
    // for real advance (one tick is enough) instead of a fixed 15s wait, which cuts most of
    // that time off this @ci test.
    const playbackStart = await getExternalVideoTime(this.modPage);
    await expect
      .poll(() => getExternalVideoTime(this.modPage), {
        message: 'moderator video should be playing before the seek',
        timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
      })
      .toBeGreaterThan(playbackStart + 3);

    // Derive the seek target from the real duration instead of a hardcoded value: if the
    // fixture changes, a fixed target could exceed the video length, the player would clamp
    // to the end and fire onEnded, nulling the baseline (an opaque failure). The guard also
    // covers v.duration being NaN (metadata not loaded), which would otherwise yield
    // seekTarget = NaN, a no-op seek, and an opaque toBeGreaterThan(NaN) failure.
    const modVideo = this.modPage.page.locator(e.externalVideo);
    const duration = await modVideo.evaluate((video: HTMLVideoElement) => video.duration);
    expect(duration, 'fixture video must be long enough to seek within').toBeGreaterThan(120);
    const seekTarget = Math.floor(duration * 0.75);

    // Self-validate against a fixture swap: the seek target must be well ahead of where
    // natural playback has reached, or "the viewer followed the seek" would be satisfied by
    // ordinary playback and prove nothing.
    const beforeSeek = await getExternalVideoTime(this.userPage);
    expect(seekTarget - beforeSeek, 'seek target must be far ahead of natural playback').toBeGreaterThan(60);

    // Scrub the presenter's player forward while it is playing, without the seeked event
    // that would reach react-player's onSeek (the path #25472 is about).
    await this.modPage.page.evaluate(() => {
      window.addEventListener('seeked', (event) => event.stopImmediatePropagation(), { capture: true });
    });
    await modVideo.evaluate((video: HTMLVideoElement, target: number) => {
      // eslint-disable-next-line no-param-reassign
      video.currentTime = target;
    }, seekTarget);

    // Assert the PRESENTER actually seeked before checking the viewer, so a seek that did
    // not happen points at the test, not at a phantom "viewer did not follow" product bug.
    await expect
      .poll(() => getExternalVideoTime(this.modPage), {
        message: 'presenter should have seeked',
        timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
      })
      .toBeGreaterThan(seekTarget - 5);

    // The viewer buffers after the seek, so it may land a little short of the target and
    // then climb; allow this much slack below the target when confirming the follow.
    const VIEWER_FOLLOW_TOLERANCE_SECONDS = 15;
    await expect
      .poll(() => getExternalVideoTime(this.userPage), {
        message: 'viewer should follow the presenter mid-play external video seek',
        timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
      })
      .toBeGreaterThan(seekTarget - VIEWER_FOLLOW_TOLERANCE_SECONDS);

    // Upper-bound the viewer position so an overshoot to the end (which a one-sided lower
    // bound would let pass) fails the test instead of reading as a follow.
    const viewerAfter = await getExternalVideoTime(this.userPage);
    expect(viewerAfter, 'viewer should land near the seek target, not overshoot to the end').toBeLessThan(
      seekTarget + 30,
    );
  }

  async uploadSinglePresentationTest() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.wasRemoved(
      e.smallToastMsg,
      'should not display any toast message for the moderator after closing all',
    );

    const imageURLFirstPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME);

    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    // Skip check for screenshot on ci, due to the ci and the local machine generating two different image sizes
    // also because the slide location is different and inconsistent
    // (it initially shakes to stabilize and then set incorrect location)
    if (!CI) {
      const modWhiteboardLocator = this.modPage.page.locator(e.whiteboard);
      await expect(modWhiteboardLocator).toHaveScreenshot('moderator-new-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
    }
    const imageURLSecondPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await this.userPage.reloadPage();
    await this.userPage.closeAudioModal();
    await this.userPage.closeAllToastNotifications();
    const userWhiteboardLocator = this.userPage.page.locator(e.whiteboard);

    await expect(imageURLFirstPresentation).not.toBe(imageURLSecondPresentation);

    // Skip check for screenshot on ci, due to the ci and the local machine generating two different image sizes
    // also because the slide location is different and inconsistent
    // (it initially shakes to stabilize and then set incorrect location)
    if (!CI) {
      await this.modPage.page.waitForTimeout(1000);
      await expect(userWhiteboardLocator).toHaveScreenshot('viewer-new-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
    }
  }

  async maskRasterizationFallbackTest() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();

    await uploadSinglePresentation(this.modPage, e.maskSamplePdf, UPLOAD_PDF_WAIT_TIME);

    // secondary check: the uploaded slide is visibly present
    await this.modPage.hasElement(e.currentSlideImg, 'should display the uploaded slide as the current slide image');

    // 4.0 renders slides as tldraw image assets, so a visual snapshot cannot tell a rasterized
    // (embedded-PNG) slide apart from a vector slide of the same content. Inspect the served
    // slide SVG file instead, deriving its URL from the current tl-image asset.
    const slideSvgUrl = await slideImageUrl(this.modPage);
    // the asset URL carries pageToken/sessionToken query params, e.g. .../svg/1?pageToken=...
    expect(slideSvgUrl, 'should resolve the served slide SVG url from the current slide asset').toMatch(
      /\/svg\/\d+(\?|$)/,
    );

    const slideSvgResponse = await this.modPage.page.request.get(slideSvgUrl as string);
    expect(slideSvgResponse.ok(), 'should fetch the served slide SVG').toBeTruthy();
    const slideSvgContent = await slideSvgResponse.text();

    // A rasterized slide is the embedded-PNG SVG produced by SvgImageCreatorImp.createSvgWithEmbeddedPng():
    // a single <image href="data:image/png;base64,..."> and no vector elements. pdftocairo vector output
    // instead uses xlink:href for embedded bitmaps and contains <path> elements.
    expect(slideSvgContent, 'served slide SVG should be the rasterized embedded-PNG form').toMatch(
      /<image href="data:image\/png;base64,/,
    );
    expect(slideSvgContent, 'rasterized slide SVG should contain no vector <path> elements').not.toMatch(/<path[\s>]/);
  }

  async uploadOtherPresentationsFormat() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.wasRemoved(
      e.smallToastMsg,
      'should not display any toast message for the moderator after closing all',
    );

    const imageURLFirstPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME);
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    const modWhiteboardLocator = this.modPage.page.locator(e.whiteboard);
    const userWhiteboardLocator = this.userPage.page.locator(e.whiteboard);

    const imageURLSecondPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await expect(imageURLFirstPresentation).not.toBe(imageURLSecondPresentation);

    // Skip check for screenshot on ci, due to the ci and the local machine generating two different image sizes
    if (!CI) {
      await expect(modWhiteboardLocator).toHaveScreenshot('moderator-png-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
      await expect(userWhiteboardLocator).toHaveScreenshot('viewer-png-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
    }

    await uploadSinglePresentation(this.modPage, e.presentationPPTX, UPLOAD_PDF_WAIT_TIME);
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();
    const imageURLThirdPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await expect(imageURLSecondPresentation).not.toBe(imageURLThirdPresentation);

    // Skip check for screenshot on ci, due to the ci and the local machine generating two different image sizes
    if (!CI) {
      await expect(modWhiteboardLocator).toHaveScreenshot('moderator-pptx-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
      await expect(userWhiteboardLocator).toHaveScreenshot('viewer-pptx-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
    }

    await uploadSinglePresentation(this.modPage, e.presentationTXT, UPLOAD_PDF_WAIT_TIME);
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    const imageURLForthPresentation = await this.modPage.page.evaluate(() => {
      const element = document.querySelector('div[id="whiteboard-element"] div[class="tl-image"]');
      const style = element?.getAttribute('style');
      const urlMatch = style?.match(/background-image: url\("([^"]+)"\)/);
      return urlMatch ? urlMatch[1] : null;
    });

    await expect(imageURLThirdPresentation).not.toBe(imageURLForthPresentation);

    // Skip check for screenshot on ci, due to the ci and the local machine generating two different image sizes
    if (!CI) {
      await expect(modWhiteboardLocator).toHaveScreenshot('moderator-txt-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
      await expect(userWhiteboardLocator).toHaveScreenshot('viewer-txt-presentation-screenshot.png', {
        maxDiffPixels: 1000,
      });
    }
  }

  // Regression test for https://github.com/bigbluebutton/bigbluebutton/issues/23953
  // The PDF embeds a soft-masked (SMask) image inside a transparency group. poppler's
  // cairo backend (pdftocairo) fails to composite it and produces a fully blank slide,
  // while the client reports the conversion as successful. The slide must render its
  // content (a large black rectangle) instead of a blank page.
  async blurredImagePresentationRendersTest() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();

    // Snapshot the attendee's slide first: uploadSinglePresentation only waits on
    // the moderator page, so the attendee assertion below must wait for the new
    // slide to propagate before measuring it.
    const userSlideBeforeUpload = await getSlideOuterHtml(this.userPage);

    await uploadSinglePresentation(this.modPage, e.blurImagePresentationFileName, UPLOAD_PDF_WAIT_TIME);
    await this.modPage.closeAllToastNotifications();

    const modDarkRatio = await getCurrentSlideDarkPixelRatio(this.modPage);
    expect(
      modDarkRatio,
      'the uploaded PDF slide should render its embedded figure (a black rectangle), not a blank page (issue #23953)',
    ).toBeGreaterThan(0.02);

    // The attendee must receive the same non-blank slide.
    await this.userPage.closeAllToastNotifications();
    await expect
      .poll(() => getSlideOuterHtml(this.userPage), {
        message: 'the attendee should receive the uploaded presentation slide',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .not.toBe(userSlideBeforeUpload);
    const userDarkRatio = await getCurrentSlideDarkPixelRatio(this.userPage);
    expect(
      userDarkRatio,
      'the attendee should also see the embedded figure rendered on the slide (issue #23953)',
    ).toBeGreaterThan(0.02);
  }

  // Counterpart of the test above: an ordinary soft-masked image (e.g. a transparent PNG)
  // converts to a correct SVG, so the check that rasterizes the slides pdftocairo gets wrong
  // (issue #23953) must leave it as a vector slide. Assumes the default maskTagThreshold=0.
  async softMaskedSlideStaysVectorTest() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();

    await uploadSinglePresentation(this.modPage, e.maskSamplePdf, UPLOAD_PDF_WAIT_TIME);

    const slideSvgContent = await getCurrentSlideSvg(this.modPage);
    expect(slideSvgContent, 'slide SVG should keep its soft masks as vector <mask> elements').toMatch(/<mask[\s>]/);
    // A rasterized slide is a single <image href="data:image/png;base64,...">, while pdftocairo
    // vector output references its embedded bitmaps with xlink:href.
    expect(slideSvgContent, 'slide SVG should not be the rasterized embedded-PNG form').not.toMatch(
      /<image href="data:image\/png;base64,/,
    );
  }

  async uploadMultiplePresentationsTest() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.wasRemoved(
      e.smallToastMsg,
      'should not display any toast message for the moderator after closing all',
    );

    const modSlides0 = await getSlideOuterHtml(this.modPage);
    await expectSlidesEqualBetweenPages(
      this.modPage,
      this.userPage,
      'should the moderator slide and the attendee slide to be equal before upload',
    );

    await uploadMultiplePresentations(this.modPage, [e.questionSlideFileName, e.uploadPresentationFileName]);

    // The "current presentation" toast can appear before the slide image DOM swaps,
    // so poll the moderator until the slide actually changes before comparing across pages.
    await expect
      .poll(async () => getSlideOuterHtml(this.modPage), {
        message: 'moderator slide should change after uploading new presentations',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .not.toBe(modSlides0);

    await expectSlidesEqualBetweenPages(
      this.modPage,
      this.userPage,
      'moderator slide 1 should be equal to the user slide 1',
    );
  }

  async fitToWidthTest() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.hidePublicChat);
    const width1 = (await this.modPage.getElementBoundingBox(e.whiteboard))?.width;
    // check if its off
    const fitToWidthButtonLocator = this.modPage.page.locator(`${e.fitToWidthButton} > span>>nth=0`);
    const fitToWidthBorderColorOff = await fitToWidthButtonLocator.evaluate(
      (elem) => getComputedStyle(elem).borderColor,
    );
    await expect(fitToWidthBorderColorOff, 'should match the white color').toBe('rgba(0, 0, 0, 0)');

    await this.modPage.waitAndClick(e.fitToWidthButton);
    await expect(fitToWidthButtonLocator, 'should turn fit to width on').toHaveCSS('border-color', 'rgb(6, 23, 42)');
    await expect
      .poll(async () => (await this.modPage.getElementBoundingBox(e.whiteboard))?.width, {
        message: 'should widen the whiteboard',
      })
      .toBeGreaterThan(Number(width1));

    // check if its on
    const fitToWidthBorderColorOn = await fitToWidthButtonLocator.evaluate(
      (elem) => getComputedStyle(elem).borderColor,
    );
    await expect(fitToWidthBorderColorOn, 'should match the color dark blue').toBe('rgb(6, 23, 42)');

    const width2 = (await this.modPage.getElementBoundingBox(e.whiteboard))?.width;
    await expect(Number(width2), 'should the last width be greater than the first one').toBeGreaterThan(Number(width1));
  }

  async enableAndDisablePresentationDownload() {
    const { originalPresentationDownloadable } = this.modPage.settings || {};

    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    // enable original presentation download
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    if (!originalPresentationDownloadable) {
      await this.modPage.hasElement(
        e.presentationOptionsDownloadBtn,
        'should display the option download button for the presentation',
      );
      await this.modPage.wasRemoved(
        e.enableOriginalPresentationDownloadBtn,
        'should the original presentation download presentation be removed',
      );
      return;
    }
    await this.modPage.waitAndClick(e.presentationOptionsDownloadBtn);
    await this.modPage.waitAndClick(e.enableOriginalPresentationDownloadBtn);
    await this.userPage.waitForSelector(e.whiteboard);
    // check for the download buttons displayed
    await checkNotificationText(this.userPage, e.presentationDownloadEnabledLabel);
    await this.userPage.hasElement(
      e.presentationDownloadBtn,
      'should display the presentation download button for the attendee',
    );
    await this.modPage.hasElement(
      e.presentationDownloadBtn,
      'should display the presentation download button for the moderator',
    );
    /**
     * the following steps throwing "Error: ENOENT: no such file or directory" at the end of execution
     * due to somehow it's trying to take the screenshot of the tab that opened for the file download
     */
    //! await this.modPage.handleDownload(this.modPage.page.locator(e.presentationDownloadBtn), testInfo);
    //! await this.userPage.handleDownload(this.userPage.page.locator(e.presentationDownloadBtn), testInfo);
    // disable original presentation download

    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.waitAndClick(e.presentationOptionsDownloadBtn);
    await this.modPage.waitAndClick(e.disableOriginalPresentationDownloadBtn);
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard for the moderator');
    await this.modPage.wasRemoved(
      e.presentationDownloadBtn,
      'should not display the presentation download button for the moderator',
    );
    await this.userPage.wasRemoved(
      e.presentationDownloadBtn,
      'should not display the presentation download button for the attendee',
    );
  }

  async sendPresentationToDownload() {
    const { presentationWithAnnotationsDownloadable } = this.modPage.settings || {};

    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.waitAndClick(e.presentationOptionsDownloadBtn);
    if (!presentationWithAnnotationsDownloadable) {
      await this.modPage.hasElement(
        e.presentationOptionsDownloadBtn,
        'should display the option download button for the presentation',
      );
      await this.modPage.wasRemoved(
        e.sendPresentationInCurrentStateBtn,
        'should the send presentation in current state button be removed',
      );
      return;
    }
    await this.modPage.waitAndClick(e.sendPresentationInCurrentStateBtn);
    await this.modPage.hasElement(e.downloadPresentationToast, 'should display the download presentation toast');
    // annotating every slide of the current presentation into a downloadable PDF can take a while
    // (see the "Annotating slide X of N" toast), so allow the longer PDF-processing timeout here
    await this.userPage.hasElement(
      e.downloadPresentation,
      'should display the download presentation button for the attendee',
      UPLOAD_PDF_WAIT_TIME,
    );
    const downloadPresentationLocator = this.userPage.page.locator(e.downloadPresentation);
    await this.userPage.handleDownload(downloadPresentationLocator);
  }

  async removeAllPresentation() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.waitAndClick(e.removePresentation);
    await this.modPage.hasElementDisabled(
      e.sharePresentationButton,
      'should disable the share presentation button when there is no presentation',
    );

    await this.modPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the moderator');
    await this.modPage.wasRemoved(
      e.minimizePresentation,
      'should not display the minimize presentation button for the moderator',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
    await this.userPage.wasRemoved(
      e.minimizePresentation,
      'should not display the minimize presentation button for the attendee',
    );
  }

  async presentationThumbnailLoads() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.hasElement(
      e.presentationItem,
      'should display the presentation item in the manage presentations list',
    );

    const thumbnail = this.modPage.page.locator(e.presentationThumbnails).first().locator('img');

    // The thumbnail request is authorized only when the client appends the session
    // token to the URL (the server returns 401 otherwise). Without the token the
    // image fails to load and naturalWidth stays 0.
    await expect(thumbnail, 'should append the session token to the thumbnail URL').toHaveAttribute(
      'src',
      /sessionToken=/,
      { timeout: ELEMENT_WAIT_TIME },
    );

    await expect
      .poll(
        async () =>
          thumbnail.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0),
        {
          message: 'should load the presentation thumbnail image (no 401 Unauthorized)',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        },
      )
      .toBe(true);
  }

  async uploadPresentationKeepsSourceDimensions() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();

    await uploadSinglePresentation(this.modPage, e.nonDefaultRatioPresentationFileName);

    // sample.pdf pages are 595.27x841.89 pt (A4 portrait, ratio ~0.707). bbb-web derives the
    // slide dimensions from the SVG the converter emits, so the rendered slide must keep that
    // portrait ratio. No other presentation in the meeting shares it: if the dimensions ever
    // collapsed to the 1440x1080 (4:3 = 1.33) default, or if the upload silently reverted to
    // the 1920x1080 (16:9 = 1.78) default deck, the ratio would not match. Both are rejected.
    //
    // Coverage scope: this is a regression guard for the dimension pipeline (the width/height
    // probe that pdftocairo SVGs always satisfy). It does NOT exercise the viewBox fallback in
    // readSvgDims/parseViewBoxDims - that branch is only reached when width/height are absent
    // or unparseable, and pdftocairo always emits them. See the PR body for why the viewBox
    // path is defensive (defence in depth) rather than covered by a real upload.
    const sourceAspectRatio = 595.27 / 841.89;
    await expect
      .poll(async () => getCurrentSlideAspectRatio(this.modPage), {
        message: 'should render the slide with the source A4-portrait aspect ratio, not a default',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeCloseTo(sourceAspectRatio, 1);
  }

  async uploadAndRemoveAllPresentations() {
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName);
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);

    await expectSlidesEqualBetweenPages(
      this.modPage,
      this.userPage,
      'should the moderator slide and the attendee slide to be equal',
    );

    // Remove
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.hasElementCount(
      e.presentationItem,
      2,
      'should display both default and uploaded presentation on the manage presentations modal',
    );
    await this.modPage.waitAndClick(e.removePresentation); // remove first presentation
    await this.modPage.waitAndClick(e.removePresentation); // remove second presentation

    await this.modPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the moderator');
    await this.modPage.wasRemoved(
      e.minimizePresentation,
      'should not display the minimize presentation button for the moderator',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
    await this.userPage.wasRemoved(
      e.minimizePresentation,
      'should not display the minimize presentation button for the attendee',
    );

    // Check removed presentations inside the Manage Presentations
    await this.modPage.wasRemoved(e.presentationItem, 'should not display the presentation list for the moderator');
    await this.modPage.press('Escape'); // close the media sharing menu

    // Making viewer a presenter
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.makePresenter);

    await this.userPage.waitAndClick(e.mediaAreaButton);
    await this.userPage.waitAndClick(e.managePresentations);
    await this.userPage.wasRemoved(e.presentationsList, 'should not display the presentation list for the attendee');
  }

  async removePreviousPresentationFromPreviousPresenter() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName);

    await expectSlidesEqualBetweenPages(
      this.modPage,
      this.userPage,
      'should the moderator slide and the attendee slide to be equal',
    );

    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.makePresenter);

    await this.userPage.waitAndClick(e.mediaAreaButton);
    await this.userPage.waitAndClick(e.managePresentations);
    await this.userPage.waitAndClick(e.removePresentation);
    await this.userPage.waitAndClick(e.removePresentation);

    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
    await this.userPage.wasRemoved(e.presentationItem, 'should not display the presentation list for the attendee');
  }

  async presentationFullscreen() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const presentationLocator = this.modPage.page.locator(e.presentationContainer);
    const height = parseInt(await getCurrentPresentationHeight(presentationLocator), 10);

    await this.modPage.waitAndClick(e.whiteboardOptionsButton);
    await this.modPage.waitAndClick(e.presentationFullscreen);

    // Gets fullscreen mode height
    const heightFullscreen = parseInt(await getCurrentPresentationHeight(presentationLocator), 10);

    await expect(
      heightFullscreen,
      'should the height of the presentation fullscreen to be greater than the normal presentation height',
    ).toBeGreaterThan(height);
  }

  async presentationSnapshot() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.whiteboardOptionsButton);
    const presentationSnapshotLocator = this.modPage.page.locator(e.presentationSnapshot);
    await this.modPage.handleDownload(presentationSnapshotLocator);
  }

  async hidePresentationToolbar() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.wasRemoved(
      e.smallToastMsg,
      'should not display any toast message for the moderator after closing all',
    );
    // enabled multi-users whiteboard and hide toolbar
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.modPage.waitAndClick(e.whiteboardOptionsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.toolVisibility);
    await this.modPage.wasRemoved(e.wbToolbar, 'should not display the whiteboard toolbar for the moderator');
    if (!CI) {
      const restoreFocus = await prepareForScreenshot(this.modPage);
      await expect(this.modPage.page, 'should not display the presentation toolbar').toHaveScreenshot(
        'mod-hide-toolbars.png',
        { maxDiffPixels: 1000, mask: screenshotMask(this.modPage.page) },
      );
      await restoreFocus();
    }
    await this.userPage.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar for the viewer with whiteboard access',
    );
    if (!CI) {
      const restoreFocus = await prepareForScreenshot(this.userPage);
      await expect(this.userPage.page, 'should display the presentation toolbar').toHaveScreenshot(
        'user-toolbars.png',
        { maxDiffPixels: 1000, mask: screenshotMask(this.userPage.page) },
      );
      await restoreFocus();
    }
  }

  async zoom() {
    await this.modPage.waitForSelector(e.resetZoomButton, ELEMENT_WAIT_LONGER_TIME);

    const wbBox = this.modPage.page.locator(e.whiteboard);

    const zoomOutButtonLocator = this.modPage.page.locator(e.zoomOutButton);
    await expect(zoomOutButtonLocator, 'should hte zoom out button be disabled').toBeDisabled();
    const resetZoomButtonLocator = this.modPage.page.locator(e.resetZoomButton);
    await expect(resetZoomButtonLocator, 'should the reset zoom button contain the default value text').toContainText(
      defaultZoomLevel,
    );

    // Zoom In 150%
    await expect(wbBox).toHaveScreenshot('moderator1-no-zoom.png');
    await this.modPage.waitAndClick(e.zoomInButton);
    await expect(zoomOutButtonLocator, 'should the zoom out button to be enabled').toBeEnabled();
    await expect(resetZoomButtonLocator, 'should the reset zoom button to contain the text 125%').toContainText(/125%/);
    await this.modPage.waitAndClick(e.zoomInButton);
    await expect(resetZoomButtonLocator, 'should the reset zoom button to contain the text 150%').toContainText(/150%/);
    await expect(wbBox).not.toHaveScreenshot('moderator1-no-zoom.png');

    // Zoom out 125%
    await this.modPage.waitAndClick(e.zoomOutButton);
    await expect(resetZoomButtonLocator, 'should the reset zoom button to contain the text 125%').toContainText(/125%/);
    await expect(wbBox).toHaveScreenshot('moderator1-zoom125.png');

    // Reset Zoom 100%
    await this.modPage.waitAndClick(e.zoomInButton);
    await expect(resetZoomButtonLocator, 'should the reset zoom button to contain the text 150%').toContainText(/150%/);
    await this.modPage.waitAndClick(e.resetZoomButton);
    await expect(resetZoomButtonLocator, 'should the reset zoom button to contain the text 100%').toContainText(/100%/);
    await expect(zoomOutButtonLocator, 'should the zoom out button to be disabled').toBeDisabled();
    await expect(wbBox).toHaveScreenshot('moderator1-no-zoom.png');
  }

  async compactToolbarZoom() {
    const optionsButton = this.modPage.page.locator(e.whiteboardOptionsButton);
    const renderedSlideScale = () =>
      this.modPage.page.evaluate(() => {
        const wrapper = document.getElementById('presentationInnerWrapper');
        const slide = document.querySelector('#whiteboard-element .tl-image');
        return wrapper?.offsetWidth && slide ? slide.getBoundingClientRect().width / wrapper.offsetWidth : 0;
      });

    await expect(optionsButton).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(this.modPage.page.locator(e.zoomInButton)).toBeHidden();
    await this.modPage.page.locator('#whiteboard-element .tl-image').first().waitFor({
      state: 'visible',
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect
      .poll(renderedSlideScale, {
        message: 'should settle the camera on the fitted slide before zooming',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeCloseTo(1, 2);
    const initialScale = await renderedSlideScale();
    expect(initialScale).toBeGreaterThan(0);

    await optionsButton.tap();
    const zoomIn = this.modPage.page.locator(e.presentationZoomIn);
    const zoomOut = this.modPage.page.locator(e.presentationZoomOut);
    const resetZoom = this.modPage.page.locator(e.presentationZoomReset);
    await expect(zoomIn).toBeVisible();
    await expect(zoomOut).toBeDisabled();
    await expect(resetZoom).toBeDisabled();

    await zoomIn.tap();
    await expect
      .poll(renderedSlideScale, { message: 'should render the slide at 125% after zooming in' })
      .toBeCloseTo(initialScale * 1.25, 2);
    await optionsButton.tap();
    await expect(zoomOut).toBeEnabled();
    await expect(resetZoom).toBeEnabled();

    await zoomOut.tap();
    await expect
      .poll(renderedSlideScale, { message: 'should render the slide at 100% after zooming out' })
      .toBeCloseTo(initialScale, 2);
    await optionsButton.tap();
    await expect(zoomOut).toBeDisabled();
    await expect(resetZoom).toBeDisabled();

    await zoomIn.tap();
    await expect
      .poll(renderedSlideScale, { message: 'should render the slide at 125% before resetting' })
      .toBeCloseTo(initialScale * 1.25, 2);
    await optionsButton.tap();
    await resetZoom.tap();
    await expect
      .poll(renderedSlideScale, { message: 'should render the slide at 100% after resetting' })
      .toBeCloseTo(initialScale, 2);
    await optionsButton.tap();
    await expect(resetZoom).toBeDisabled();
  }

  async selectSlide() {
    await this.modPage.waitForSelector(e.skipSlide);

    const wbBox = this.modPage.page.locator(e.whiteboard);

    await this.modPage.selectSlide('Slide 10');
    await expect(wbBox).toHaveScreenshot('moderator1-select-slide10.png');

    await this.modPage.selectSlide('Slide 5');
    await expect(wbBox).toHaveScreenshot('moderator1-select-slide5.png');

    await this.modPage.selectSlide('Slide 13');
    await expect(wbBox).toHaveScreenshot('moderator1-select-slide13.png');
  }

  async truncatedPdfIsRefused() {
    await uploadRefusedPresentation(this.modPage, buildTruncatedPdf(), e.presentationPageCountFailedLabel);
  }

  async executableNamedPdfIsRefused() {
    await uploadRefusedPresentation(this.modPage, buildExecutableNamedPdf(), e.presentationInvalidMimeTypeLabel);
  }

  // One page over maxNumPages, assumed to be the default 200
  async tooManyPagesIsRefused() {
    await uploadRefusedPresentation(this.modPage, buildPdfWithPages(201), e.presentationPageCountExceededLabel);
  }

  // The file of an upload-failure test, under a name that tells its upload toast apart.
  private static fileToUpload(name: string): GeneratedFile {
    return { ...fixtureFile('sample.pdf'), name };
  }

  private async startHeldUpload(file: GeneratedFile): Promise<string> {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    const held = await holdUploadRequests(this.modPage);
    await startUpload(this.modPage, file);
    const uploadUrl = await held.url;
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should show the upload as in progress while its request is on the way',
    ).toBeVisible();
    return uploadUrl;
  }

  private async secondModeratorTakesPresenter() {
    await this.modPage2.waitAndClick(e.usersListSidebarButton);
    await this.modPage2.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage2.waitAndClick(e.takePresenter);
    await this.modPage2.hasElement(e.wbToolbar, 'should make the second moderator the presenter');
  }

  // An upload that is never finished nor failed is shown as uploading to every later presenter.
  private async nextPresenterIsNotShownTheUpload(fileName: string) {
    await this.secondModeratorTakesPresenter();
    // the list also proves that the presentations have reached this client
    expect(
      await listPresentations(this.modPage2),
      'should not list the failed upload for the next presenter',
    ).not.toContain(fileName);
    await expect(
      uploadToastOf(this.modPage2, fileName),
      'should not show the failed upload as uploading to the next presenter',
    ).toHaveCount(0);
  }

  private async fileIsListedOnce(fileName: string) {
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await expect(
      this.modPage.page.locator(e.presentationNames).filter({ hasText: fileName }),
      `should list ${fileName} once`,
    ).toHaveCount(1, { timeout: UPLOAD_PDF_WAIT_TIME });
    await this.modPage.press('Escape');
    // an upload of the file that was left waiting would keep the upload toast open
    await expect(
      uploadToastOf(this.modPage, fileName),
      `should leave no upload of ${fileName} in progress`,
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  // closeAllToastNotifications does not reach the upload toast
  private async closeUploadToastOf(fileName: string) {
    await uploadToastOf(this.modPage, fileName).click();
    await this.modPage.page.mouse.move(0, 0); // a pointer left on a toast keeps it open
    await expect(
      uploadToastOf(this.modPage, fileName),
      'should close the notice of the failed upload when it is clicked',
    ).toHaveCount(0);
  }

  async refusedUploadCanBeSentAgain() {
    const file = Presentation.fileToUpload('refused-upload.pdf');
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    await refuseUploadRequests(this.modPage);
    await startUpload(this.modPage, file);
    await checkNotificationText(this.modPage, `${file.name}: ${e.presentationUploadFailedLabel}`);
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should not keep showing the refused upload as uploading',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_LONGER_TIME });

    await stopInterceptingUploadRequests(this.modPage);
    await startUpload(this.modPage, file);
    await this.fileIsListedOnce(file.name);
  }

  // The client's own request is held, so only the server can end this upload.
  async uploadRefusedByServerIsShownAsFailed() {
    const file = Presentation.fileToUpload('refused-by-server.pdf');
    const uploadUrl = await this.startHeldUpload(file);
    await sendUploadWithoutItsMeeting(this.modPage, uploadUrl, file);
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should tell the uploader that the upload failed',
    ).toContainText(e.presentationUploadFailedLabel, { timeout: ELEMENT_WAIT_LONGER_TIME });

    // An upload left as uploading came back on every slide change after its notice was closed
    await this.closeUploadToastOf(file.name);
    await this.modPage.waitAndClick(e.nextSlide);
    await expect
      .poll(() => getSlideOuterHtml(this.modPage), { message: 'should change to slide 2' })
      .toContain('/svg/2');
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should not show the failed upload again once its notice was closed',
    ).toHaveCount(0);
    await this.nextPresenterIsNotShownTheUpload(file.name);
  }

  async uploadIsDroppedWhenItsUploaderLeaves() {
    const file = Presentation.fileToUpload('uploader-leaves.pdf');
    await this.startHeldUpload(file);
    await this.secondModeratorTakesPresenter();
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should show the upload as in progress to the next presenter while its uploader is there',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // Leaving the page, as closing its tab does. Closing it from here would send the held request.
    await this.modPage.page.goto('about:blank');
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should drop the upload once its uploader has left',
    ).toHaveCount(0, { timeout: USER_REMOVAL_TIME });
    expect(await listPresentations(this.modPage2), 'should not list the upload of the user who left').not.toContain(
      file.name,
    );
  }

  // A removed user is out of the meeting at once, without the wait a closed connection gets
  async uploadIsDroppedWhenItsUploaderIsRemoved() {
    const file = Presentation.fileToUpload('uploader-removed.pdf');
    await this.startHeldUpload(file);
    await this.secondModeratorTakesPresenter();
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should show the upload as in progress to the next presenter while its uploader is there',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    const uploaderRow = this.modPage2.page.locator(e.userListItem).filter({ hasText: this.modPage.username });
    await uploaderRow.locator(e.moreOptionsUserItemButton).click();
    // every row has its own copy of the menu, and the closed ones stay in the DOM
    await this.modPage2.page.locator(`${e.removeUser}:visible`).first().click();
    await this.modPage2.waitAndClick(e.removeUserConfirmationBtn);
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should drop the upload once its uploader has been removed',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_LONGER_TIME });
    expect(await listPresentations(this.modPage2), 'should not list the upload of the removed user').not.toContain(
      file.name,
    );
  }

  // The spec routes the uploader's graphql sockets with routeGraphqlSockets before it joins
  async uploadIsKeptWhenTheConnectionOfItsUploaderDrops(uploaderSockets: GraphqlSockets) {
    const file = Presentation.fileToUpload('uploader-reconnects.pdf');
    await this.startHeldUpload(file);
    await this.secondModeratorTakesPresenter();
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should show the upload as in progress to the next presenter while its uploader is there',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    expect(uploaderSockets.drop(), 'should drop the graphql connection of the uploader').toBeGreaterThan(0);
    // bbb-apps-akka learns of the closed connection at once, and the notice of an upload dropped
    // on that news closes about 3 s later. Most of the time the user is given to come back is
    // ample for that, and too short for the user to have been removed.
    await this.modPage2.page.waitForTimeout(0.8 * USER_RECONNECT_GRACE);
    await expect(
      uploadToastOf(this.modPage2, file.name),
      'should keep the upload of a user whose connection dropped: the page goes on sending the file',
    ).toBeVisible();
  }

  // The server has the file; only its answer did not reach the client
  async uploadWhoseAnswerIsLostIsKept(answer: LostUploadAnswer) {
    const file = Presentation.fileToUpload(answer === 'no answer' ? 'lost-answer.pdf' : 'answer-timed-out.pdf');
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    const lost = await loseUploadAnswers(this.modPage, file, answer);
    await startUpload(this.modPage, file);
    // Before this the client has not seen its request go wrong, and has had no reason to remove
    // the presentation: the checks below would pass without having tested anything.
    await lost.pageRequestEnded;
    await this.fileIsListedOnce(file.name);
  }

  // The spec holds the token request with holdUploadTokenRequest before the moderator joins
  async lateUploadTokenIsNotLeftUploading(tokenRequest: HeldUploadTokenRequest) {
    const file = Presentation.fileToUpload('late-token.pdf');
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    await startUpload(this.modPage, file);
    await this.modPage.hasText(
      e.smallToastMsg,
      e.presentationUploadCouldNotStartLabel,
      'should tell the presenter that the upload could not start once the token is overdue',
      ELEMENT_WAIT_LONGER_TIME,
    );

    // Only now does the request reach the server, which creates a presentation for it
    tokenRequest.release();
    await expect
      .poll(() => tokenRequest.removalRequested(), {
        message: 'should ask the server to remove the presentation of the token that came too late',
        timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
      })
      .toBe(true);
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should not leave the upload the client had given up on showing as uploading',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_LONGER_TIME });
    expect(
      await listPresentations(this.modPage),
      'should not list the upload the client had given up on',
    ).not.toContain(file.name);
    // The client asking is not the server removing: a presentation still there, waiting for its
    // file, is shown as uploading to the next presenter.
    await this.nextPresenterIsNotShownTheUpload(file.name);
  }

  async uploadThatNeverArrivesIsShownAsFailed() {
    const file = Presentation.fileToUpload('never-sent.pdf');
    await this.startHeldUpload(file);
    await expect(
      uploadToastOf(this.modPage, file.name),
      'should tell the uploader that the upload failed once the time to start it has passed',
    ).toContainText(e.presentationUploadFailedLabel, { timeout: UPLOAD_START_TIMEOUT });
    await this.nextPresenterIsNotShownTheUpload(file.name);
  }

  async stalledUploadIsShownAsFailed() {
    const file = Presentation.fileToUpload('stalled-upload.pdf');
    const uploadUrl = await this.startHeldUpload(file);
    const stalled = sendStalledUpload(uploadUrl, file);
    try {
      await expect(
        uploadToastOf(this.modPage, file.name),
        'should tell the uploader that the upload failed once the server stops waiting for the file',
      ).toContainText(e.presentationUploadFailedLabel, { timeout: UPLOAD_STALL_TIMEOUT });
      // otherwise something else ended the upload, such as the time it had to start
      await expect
        .poll(() => stalled.state(), {
          message: 'should have the server end the stalled request',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBe('closed by the server');
    } finally {
      stalled.close();
    }

    await this.closeUploadToastOf(file.name);
    await stopInterceptingUploadRequests(this.modPage);
    await startUpload(this.modPage, file);
    await this.fileIsListedOnce(file.name);
  }

  private async openPresentationManager() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    await this.modPage.hasElement(
      e.presentationFileUpload,
      'should display the presentation space for uploading a new file, when the manage presentations is opened',
    );
    await this.modPage.hasElement(
      e.presentationThumbnails,
      'should list the current presentation in the presentation manager',
    );
  }

  // The spec sets uploadSizeMax to the size of the mask sample PDF, so that file sits exactly on the limit
  async fileOverSizeLimitIsNotSent() {
    const atTheLimit = fixtureFile(e.maskSamplePdf);
    const limit = atTheLimit.buffer.length;
    const overTheLimit = {
      name: 'over-the-limit.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.alloc(limit + 1, 0x25),
    };
    let uploads = 0;
    this.modPage.page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/upload')) uploads += 1;
    });

    await this.openPresentationManager();
    const thumbnailsBefore = await this.modPage.getSelectorCount(e.presentationThumbnails);
    await this.modPage.page.setInputFiles(e.presentationFileUpload, [atTheLimit, overTheLimit]);

    await expect(
      this.modPage.page.locator(e.smallToastMsg).filter({ hasText: overTheLimit.name }),
      'should say why the file was refused',
    ).toContainText(`${e.presentationTooLargeLabel} ${(limit / 1000).toFixed(2)} kB`);
    // The uploads of a drop start together, so once the file at the limit is listed every POST of the drop is out
    await this.modPage.waitUntilHaveCountSelector(e.presentationThumbnails, thumbnailsBefore + 1, UPLOAD_PDF_WAIT_TIME);
    expect(uploads, 'should send only the file at the limit').toBe(1);
    await expect(
      this.modPage.page.locator(e.presentationNames).filter({ hasText: overTheLimit.name }),
      'should not add the refused file to the presentations',
    ).toHaveCount(0);
  }

  // The spec sets uploadSizeMax to 50 MB and uploadPagesMax to 7
  async uploadConstraintsHintShowsLimits() {
    await this.openPresentationManager();
    await this.modPage.hasText(
      e.uploadConstraintsHint,
      'each file may not exceed 50 MB and 7 pages',
      'should display both limits on the upload panel',
    );
  }

  async uploadConstraintsHintIsHidden() {
    await this.openPresentationManager();
    await this.modPage.wasRemoved(e.uploadConstraintsHint, 'should not display the limits when the hint is off');
  }
}
