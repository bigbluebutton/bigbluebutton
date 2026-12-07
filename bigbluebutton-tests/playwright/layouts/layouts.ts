import { expect } from '@playwright/test';

import {
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  UPLOAD_PDF_WAIT_TIME,
  VIDEO_LOADING_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { uploadSinglePresentation } from '../presentation/util';
import { startScreenshare } from '../screenshare/util';
import { MultiUsers } from '../user/multiusers';

// Comfortably away from the 600px mobile breakpoint on both sides: getDeviceType()
// reads documentElement.clientWidth, which differs from the viewport width by the
// scrollbar, so near-threshold values would make the legs ambiguous.
// Both legs run under Playwright's default desktop user-agent: the layout device
// type is derived from width alone, so resizing is enough to flip it, but the
// UA-based deviceInfo.isMobile stays false throughout. Running these specs under
// mobile device emulation (mobile UA) would exercise a different mount path.
export const DESKTOP_VIEWPORT = { width: 1366, height: 768 };
export const MOBILE_VIEWPORT = { width: 500, height: 768 };

// Width of the open sidebar content panel relative to the viewport: ~1 on the
// mobile layout (panel takes the whole width), a fraction on the desktop layout.
// NaN when the panel is absent: it fails both the mobile (> 0.95) and the desktop
// (< 0.6) bounds, so a panel that never renders cannot pass either leg vacuously.
async function getSidebarContentWidthRatio(page: Page): Promise<number> {
  const box = await page.page.locator(e.sidebarContentMain).boundingBox();
  const viewport = page.page.viewportSize();
  if (!box || !viewport) return NaN;
  return box.width / viewport.width;
}

async function assertMobileLayoutActive(page: Page) {
  await page.hasElement(
    e.toggleSidebarNavigation,
    'the sidebar navigation toggle should be rendered on the mobile layout',
  );
  // entering mobile must also collapse the navigation rail; when it stays
  // expanded it overlays the open panel header and the media area
  await assertNavigationRailExpanded(
    page,
    false,
    'the sidebar navigation rail should be collapsed on the mobile layout',
  );
  await expect
    .poll(() => getSidebarContentWidthRatio(page), {
      message: 'the open panel should take the full viewport width on the mobile layout',
      timeout: ELEMENT_WAIT_TIME,
    })
    .toBeGreaterThan(0.95);
}

async function assertNavigationRailExpanded(page: Page, expanded: boolean, message: string) {
  await expect(page.page.locator(e.toggleSidebarNavigation), message).toHaveAttribute(
    'aria-expanded',
    String(expanded),
    { timeout: ELEMENT_WAIT_TIME },
  );
}

async function assertDesktopLayoutActive(page: Page) {
  await page.wasRemoved(
    e.toggleSidebarNavigation,
    'the sidebar navigation toggle should not be rendered on the desktop layout',
  );
  await expect
    .poll(() => getSidebarContentWidthRatio(page), {
      message: 'the open panel should take a fraction of the viewport width on the desktop layout',
      timeout: ELEMENT_WAIT_TIME,
    })
    .toBeLessThan(0.6);
}

type LayoutMutation = {
  presentationIsOpen: boolean;
  cameraPosition: string;
  presentationVideoRate: number;
};

export class Layouts extends MultiUsers {
  private layoutMutationRates: unknown[] = [];

  private layoutMutationErrors: string[] = [];

  private layoutMutations: LayoutMutation[] = [];

  private injectedPresentationVideoRate = false;

  private receivedCameraDockAspectRatios: number[] = [];

  async configurePhoneLandscapeLayoutDelay() {
    await this.context.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        get: () => 'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
      });
    });
    await this.context.routeWebSocket('**/graphql**', (webSocket) => {
      const server = webSocket.connectToServer();
      webSocket.onMessage((message) => {
        const serializedMessage = message.toString();
        // SetLayoutProps is the GraphQL operation whose presentationVideoRate payload this regression protects.
        if (serializedMessage.includes('SetLayoutProps')) {
          const rateMatch = serializedMessage.match(/"presentationVideoRate":(null|-?\d+(?:\.\d+)?)/);
          if (!rateMatch) throw new Error('SetLayoutProps message is missing presentationVideoRate');
          this.layoutMutationRates.push(rateMatch[1] === 'null' ? null : Number(rateMatch[1]));
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const serializedMessage = message.toString();
        // This server validation message is the regression's observable symptom for a non-numeric rate.
        if (serializedMessage.includes("Parameter 'presentationVideoRate' should be of type number")) {
          this.layoutMutationErrors.push(serializedMessage);
        }
        // Delaying cameraDockAspectRatio reproduces the subscription race that previously produced NaN.
        const delay = serializedMessage.includes('cameraDockAspectRatio') ? 2500 : 0;
        setTimeout(() => webSocket.send(message), delay);
      });
    });
  }

  async configureLayoutMutationProbe() {
    await this.context.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        get: () => 'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36',
      });
    });
    await this.context.routeWebSocket('**/graphql**', (webSocket) => {
      const server = webSocket.connectToServer();
      webSocket.onMessage((message) => {
        const serializedMessage = message.toString();
        if (serializedMessage.includes('SetLayoutProps')) {
          const { variables } = JSON.parse(serializedMessage).payload;
          this.layoutMutations.push({
            presentationIsOpen: variables.presentationIsOpen,
            cameraPosition: variables.cameraPosition,
            presentationVideoRate: variables.presentationVideoRate,
          });
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const serializedMessage = message.toString();
        if (serializedMessage.includes('Rate limit exceeded')) {
          this.layoutMutationErrors.push(serializedMessage);
        }
        webSocket.send(message);
      });
    });
  }

  async phoneLandscapeKeepsTheMeetingCameraDock() {
    const PORTRAIT = { width: 412, height: 915 };
    const LANDSCAPE = { width: 915, height: 412 };
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.page.setViewportSize(PORTRAIT);
    await this.modPage.shareWebcam();
    await this.modPage.page.waitForTimeout(3000);

    // What the meeting holds before the phone ever rotates.
    const baseline = this.layoutMutations[this.layoutMutations.length - 1];
    expect(baseline, 'the presenter should publish its portrait layout').toBeDefined();
    expect(baseline!.presentationVideoRate, 'the portrait dock should publish a real rate').toBeGreaterThan(0);
    this.layoutMutations = [];

    const ROTATIONS = 6;
    for (let rotation = 0; rotation < ROTATIONS; rotation += 1) {
      await this.modPage.page.setViewportSize(rotation % 2 === 0 ? LANDSCAPE : PORTRAIT);
      await this.modPage.page.waitForTimeout(1500);
      if (rotation === 0) {
        // The arrangement held back from the meeting is really rendered here.
        const dock = await this.modPage.page.locator(e.cameraDock).boundingBox();
        expect(dock, 'the camera dock should render in landscape').not.toBeNull();
        expect(dock!.x, 'landscape should lay the cameras beside the presentation').toBeGreaterThan(
          LANDSCAPE.width / 2,
        );
      }
    }
    const rotationMutations = this.layoutMutations.length;

    // The presentation state still propagates while the dock geometry is held back.
    await this.modPage.page.setViewportSize(LANDSCAPE);
    await this.modPage.page.waitForTimeout(1500);
    await this.modPage.waitAndClick(e.minimizePresentation);
    await this.modPage.page.waitForTimeout(1500);

    console.log(
      `[layout-mutations] ${rotationMutations} mutations over ${ROTATIONS} rotations ` +
        `| baseline: ${JSON.stringify(baseline)} | mutations: ${JSON.stringify(this.layoutMutations)}`,
    );

    expect(
      rotationMutations,
      'every return to portrait should lift the suppression and push the real dock',
    ).toBeGreaterThanOrEqual(ROTATIONS / 2);
    expect(
      rotationMutations,
      'entering landscape should push nothing, and a push should never repeat per layout pass',
    ).toBeLessThanOrEqual(ROTATIONS);
    expect(
      this.layoutMutations.every(
        ({ cameraPosition, presentationVideoRate }) =>
          cameraPosition === baseline!.cameraPosition &&
          Math.abs(presentationVideoRate - baseline!.presentationVideoRate) <= 0.01,
      ),
      'the landscape arrangement should never reach the meeting: every push keeps the portrait dock',
    ).toBe(true);
    expect(
      this.layoutMutations[this.layoutMutations.length - 1]?.presentationIsOpen,
      'minimizing the presentation in landscape should still be propagated',
    ).toBe(false);
    expect(this.layoutMutationErrors, 'the presenter should never be rate limited for layout mutations').toHaveLength(
      0,
    );
  }

  async configurePresentationVideoRateClampProbe() {
    await this.context.routeWebSocket('**/graphql**', (webSocket) => {
      const server = webSocket.connectToServer();
      webSocket.onMessage((message) => {
        const serializedMessage = message.toString();
        if (serializedMessage.includes('SetLayoutProps')) {
          if (!this.injectedPresentationVideoRate) {
            const rewrittenMessage = serializedMessage.replace(
              /"presentationVideoRate":-?\d+(?:\.\d+)?/,
              '"presentationVideoRate":2',
            );
            if (rewrittenMessage === serializedMessage) {
              throw new Error('SetLayoutProps message is missing a numeric presentationVideoRate');
            }
            this.receivedCameraDockAspectRatios = [];
            this.injectedPresentationVideoRate = true;
            server.send(rewrittenMessage);
          }
          return;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const serializedMessage = message.toString();
        if (this.injectedPresentationVideoRate) {
          const ratioMatches = serializedMessage.matchAll(/"cameraDockAspectRatio":(-?\d+(?:\.\d+)?)/g);
          for (const match of ratioMatches) this.receivedCameraDockAspectRatios.push(Number(match[1]));
        }
        webSocket.send(message);
      });
    });
  }

  async serverClampsPresentationVideoRate() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.minimizePresentation);

    await expect
      .poll(() => this.injectedPresentationVideoRate, {
        message: 'the harness should inject an out-of-range presentation video rate',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBe(true);
    await expect
      .poll(() => this.receivedCameraDockAspectRatios.includes(1), {
        message: 'the server should broadcast the clamped camera dock aspect ratio',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBe(true);
    expect(
      this.receivedCameraDockAspectRatios,
      'the server should never broadcast the injected out-of-range rate',
    ).not.toContain(2);
  }

  async phoneLandscapePublishesFinitePresentationVideoRate() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.page.setViewportSize({ width: 915, height: 412 });
    await this.modPage.shareWebcam();
    // Five seconds covers the delayed update and leaves time for the resulting layout mutations to settle.
    // Any push in landscape sends back the meeting's rate, which the delay leaves undefined.
    await this.modPage.page.waitForTimeout(5000);
    // Portrait lifts the suppression: the rate is measured again, off a dock that has
    // just left the enforced arrangement.
    await this.modPage.page.setViewportSize({ width: 412, height: 915 });
    await this.modPage.page.waitForTimeout(3000);

    // Fewer than 20 mutations catches a feedback loop while allowing the expected responsive layout updates.
    expect(this.layoutMutationRates.length, 'layout mutation count should stay bounded').toBeLessThan(20);
    expect(this.layoutMutationRates.length, 'the presenter should publish its layout').toBeGreaterThan(0);
    expect(
      this.layoutMutationRates.every((rate) => typeof rate === 'number' && Number.isFinite(rate)),
      'every presentation video rate should be a finite number',
    ).toBe(true);
    expect(this.layoutMutationErrors, 'the server should accept every layout mutation').toHaveLength(0);
  }

  private async attachPageVideos() {
    const { testInfo } = this.modPage;
    if (!testInfo) return;

    // Register future video paths without closing anything — Playwright's fixture
    // teardown closes the context, which writes the .webm files, and the reporter
    // then finds them via these registered paths.
    const modVideoPath = await this.modPage.page.video()?.path();
    if (modVideoPath) {
      testInfo.attachments.push({ name: 'Moderator screen recording', contentType: 'video/webm', path: modVideoPath });
    }

    const userVideoPath = this.userPage ? await this.userPage.page.video()?.path() : undefined;
    if (userVideoPath) {
      testInfo.attachments.push({ name: 'Attendee screen recording', contentType: 'video/webm', path: userVideoPath });
    }

    const user2VideoPath = this.userPage2 ? await this.userPage2.page.video()?.path() : undefined;
    if (user2VideoPath) {
      testInfo.attachments.push({
        name: 'Attendee2 screen recording',
        contentType: 'video/webm',
        path: user2VideoPath,
      });
    }

    const mod2VideoPath = this.modPage2 ? await this.modPage2.page.video()?.path() : undefined;
    if (mod2VideoPath) {
      testInfo.attachments.push({
        name: 'Moderator2 screen recording',
        contentType: 'video/webm',
        path: mod2VideoPath,
      });
    }
  }

  async meetingLayoutAppliesDespiteClientLayoutDefaults() {
    // Both pages joined with public.app.defaultSettings.layout overridden to
    // presentationOnly / pushLayout true, in a meeting created with
    // meetingLayout=UNIFIED_LAYOUT: the meeting's layout is the one each client starts in.
    // A client that still read the key passed through the presentation-only layout until
    // the meeting layout arrived; that layout renders the client without the audio
    // container, and the audio prompt of the join was lost with it.
    for (const page of [this.modPage, this.userPage]) {
      await page.hasElement(
        e.audioModal,
        'the audio prompt should be offered on join: the presentation-only layout renders the client without it',
      );
      await page.closeAudioModal();
      await page.hasElement(e.whiteboard, 'the presentation should be open, as in the unified layout');
      await page.hasElement(e.joinVideo, 'the webcam button should be rendered: the presentation-only layout hides it');
      await page.hasElement(
        e.chatBox,
        'the public chat should be open on join, as it is when the unified layout is applied',
      );
    }
  }

  async unifiedLayoutMinimizeShowsTiles() {
    // Wait for the whiteboard canvas to confirm the presentation is fully loaded and
    // the minimize button is in an enabled/clickable state (isThereCurrentPresentation = true).
    await this.modPage.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.minimizePresentation);
    // Allow the server round-trip that triggers the race condition (layout push → GraphQL
    // subscription → hasMeetingLayout: false→true → first useEffect re-fires) to settle.
    await this.modPage.page.waitForTimeout(3000);

    // Regression: the race condition reset presentationIsOpen=true for the presenter,
    // hiding the camera dock. The moderator must see the camera dock after minimize.
    await this.modPage.wasRemoved(
      e.presentationContainer,
      'presentation should remain hidden for moderator after the layout push settles in unified layout',
    );
    await this.modPage.hasElement(
      e.restorePresentation,
      'restore presentation button should be visible for moderator in unified layout after minimize',
    );
    await this.modPage.hasElement(
      e.cameraDock,
      'camera dock with participant tiles should be visible for moderator after minimizing in unified layout',
    );

    await this.attachPageVideos();
  }

  async unifiedLayoutHidesTilesWhenPresentationVisible() {
    // Wait for the whiteboard so the presentation is fully loaded and the minimize
    // button is enabled.
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    // Nobody shares a webcam. Both users join audio and unmute so they become
    // talking, camera-less users (audio-only speakers with a voice floor).
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone({ shouldUnmute: true });
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone({ shouldUnmute: true });

    // Minimize the presentation: in the media-only state the audio-only tiles SHOULD
    // appear. This is the intended feature and must keep working after the fix.
    await this.modPage.waitAndClick(e.minimizePresentation);
    // Fixed wait (matches the sibling test's style): the layout passes through transient
    // states while the audio-only subscription settles, so we wait it out before asserting
    // the tiles are present - otherwise the check could read a transient mid-transition
    // frame instead of the settled state. A settled-attribute signal would be better but
    // is out of scope.
    await this.modPage.page.waitForTimeout(3000);
    await this.modPage.hasElement(
      e.cameraDock,
      'audio-only participant tiles should be shown when the presentation is minimized (media-only state)',
    );

    // Restore the presentation: with no webcams shared and the presentation visible,
    // the speaking-user avatar tiles must NOT be shown at the top (issue #25235). The
    // "who is talking" indicators remain visible in the navbar regardless, so the tiles
    // are redundant and must not steal space from the presentation.
    await this.modPage.waitAndClick(e.restorePresentation);
    await this.modPage.hasElement(e.presentationContainer, 'presentation should be visible again after restore');
    // Fixed wait is load-bearing here: on restore the camera dock re-appears in a transient
    // window before the layout settles, so wasRemoved() would false-pass instantly against
    // that window and miss the regression. We wait the transient out, then assert the dock
    // stays hidden. (A settled-attribute signal would be better but is out of scope; this
    // matches the sibling test's style.)
    await this.modPage.page.waitForTimeout(4000);
    await this.modPage.wasRemoved(
      e.cameraDock,
      'no webcam/avatar tiles should be shown at the top when no webcams are shared and the presentation is visible',
    );
    // The tiles are redundant precisely because the navbar "who is talking" indicator keeps
    // showing the speakers. Assert the indicator is still visible so the redundancy claim is
    // verified, not just asserted in a comment. (Use the single indicator wrapper rather than
    // the per-user isTalking buttons: with both users talking there are several of those, and
    // this matches the sibling breakout test's assertion.)
    await this.modPage.hasElement(
      e.talkingIndicator,
      'the navbar "who is talking" indicator must remain visible after restore, making the top tiles redundant',
    );

    await this.attachPageVideos();
  }

  async unifiedLayoutViewerMinimizeSticksOnCameraChanges() {
    // Wait for the whiteboard so the presentation is fully loaded and the minimize
    // button is enabled on every participant.
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage2.waitForSelector(e.whiteboard);

    // The viewer minimizes the presentation. This is a local action: it does not
    // propagate to the meeting layout record.
    await this.userPage.waitAndClick(e.minimizePresentation);
    await this.userPage.wasRemoved(e.presentationContainer, 'presentation should minimize for the viewer');
    await this.userPage.hasElement(e.restorePresentation, 'restore presentation button should appear for the viewer');

    // A third participant turns their webcam on. This updates the meeting layout
    // record (cameraDockAspectRatio + updatedAt) without changing the meeting's
    // presentation state, and must not clobber the viewer's local minimize.
    await this.userPage2.shareWebcam();
    // Fixed wait (matches the sibling tests' style): the wrongful reopen fires ~2s
    // after the layout record updates, so wait past that window before asserting.
    await this.userPage.page.waitForTimeout(4000);
    await this.userPage.wasRemoved(
      e.presentationContainer,
      'presentation should stay minimized for the viewer after a webcam turns on',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'restore presentation button should remain visible for the viewer after a webcam turns on',
    );

    // Same assertion for the symmetric trigger: the webcam turning off also
    // updates the meeting layout record.
    await this.userPage2.waitAndClick(e.leaveVideo);
    await this.userPage2.wasRemoved(
      e.webcamMirroredVideoContainer,
      'webcam should stop sharing for the third participant',
    );
    await this.userPage.page.waitForTimeout(4000);
    await this.userPage.wasRemoved(
      e.presentationContainer,
      'presentation should stay minimized for the viewer after a webcam turns off',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'restore presentation button should remain visible for the viewer after a webcam turns off',
    );

    // Control (issue's third control): the presenter minimizing is NOT affected by
    // camera changes - presenters never replicate the meeting layout onto themselves.
    await this.modPage.waitAndClick(e.minimizePresentation);
    await this.modPage.wasRemoved(e.presentationContainer, 'presentation should minimize for the presenter');
    // Non-regression: the presenter's minimize is a genuine value change in the
    // meeting layout record, so viewers must still follow it.
    await this.userPage2.wasRemoved(
      e.presentationContainer,
      'viewers should follow the presenter minimize (value-change replication)',
    );
    // Share the webcam without the shareWebcam() helper: with the presentation
    // minimized every participant renders as a tile, so the helper's strict-mode
    // check on the connecting placeholder resolves to more than one element.
    await this.userPage2.waitAndClick(e.joinVideo);
    await this.userPage2.hasElement(
      e.webcamMirroredVideoPreview,
      'should display the video preview when sharing webcam',
    );
    await this.userPage2.waitAndClick(e.startSharingWebcam);
    await this.userPage2.waitForSelector(e.leaveVideo, VIDEO_LOADING_WAIT_TIME);
    await this.modPage.page.waitForTimeout(4000);
    await this.modPage.wasRemoved(
      e.presentationContainer,
      'presentation should stay minimized for the presenter after a webcam turns on',
    );

    await this.attachPageVideos();
  }

  async unifiedLayoutNewPresenterPropagatesLocalPresentation() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    // The presenter minimizes: a genuine change in the meeting layout, so the viewer follows.
    await this.modPage.waitAndClick(e.minimizePresentation);
    await this.userPage.wasRemoved(e.presentationContainer, 'viewer should follow the presenter minimize');

    // The viewer restores locally. Followers never propagate, so the meeting stays minimized.
    await this.userPage.waitAndClick(e.restorePresentation);
    await this.userPage.hasElement(e.presentationContainer, 'presentation should be restored for the viewer');

    // Once presenter, what the viewer is showing becomes the meeting layout.
    await this.makePresenter();
    await this.modPage.hasElement(
      e.presentationContainer,
      'the former presenter should follow the presentation shown by the new presenter',
    );

    // Closing shared content restores the new presenter's presentation state, which
    // must be what it showed on becoming presenter, not a stale follower value.
    await startScreenshare(this.userPage);
    await this.userPage.waitAndClick(e.stopScreenSharing);
    await this.userPage.wasRemoved(e.screenShareVideo, 'screen share should stop for the new presenter');
    await this.userPage.hasElement(
      e.presentationContainer,
      'presentation should be restored for the new presenter after the screen share',
    );
    await this.modPage.hasElement(
      e.presentationContainer,
      'presentation should be restored for the former presenter after the screen share',
    );

    await this.attachPageVideos();
  }

  async unifiedLayoutAutoReopenedPresentationSurvivesScreenshare() {
    // Everyone joined with bbb_hide_presentation_on_join=true: the presentation starts minimized.
    await this.modPage.hasElement(e.restorePresentation, 'presentation should start minimized for the presenter');
    await this.userPage.hasElement(e.restorePresentation, 'presentation should start minimized for the viewer');

    // An upload reopens the presentation by itself, without Restore presentation.
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, UPLOAD_PDF_WAIT_TIME);
    await this.modPage.hasElement(
      e.presentationContainer,
      'the upload should reopen the presentation for the presenter',
    );
    await this.userPage.hasElement(e.presentationContainer, 'the upload should reopen the presentation for the viewer');

    // Closing shared content returns to the presentation being shown before it,
    // not to the minimized state of the join.
    await startScreenshare(this.modPage);
    await this.modPage.waitAndClick(e.stopScreenSharing);
    await this.modPage.wasRemoved(e.screenShareVideo, 'screen share should stop for the presenter');
    await this.modPage.hasElement(
      e.presentationContainer,
      'presentation should be shown again for the presenter after the screen share',
    );
    await this.userPage.hasElement(
      e.presentationContainer,
      'presentation should be shown again for the viewer after the screen share',
    );

    await this.attachPageVideos();
  }

  async unifiedLayoutViewerFocusFollowSticksOnCameraChanges() {
    // Wait for the whiteboard so the presentation is fully loaded on every participant.
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage2.waitForSelector(e.whiteboard);
    await this.modPage2.waitForSelector(e.whiteboard);

    // Three webcams: the focus action only exists with more than two streams, and
    // it must keep existing after the fourth participant toggles their webcam below.
    await this.modPage.shareWebcam();
    await this.userPage.shareWebcam();
    await this.userPage2.shareWebcam();

    // The presenter focuses the second attendee's camera. This is a genuine value
    // change of the meeting layout record (cameraWithFocus), so the viewer must
    // still follow it (value-change replication). The focused camera moves to the
    // first tile; without the focus the viewer's own webcam would be first, which
    // makes the assertion discriminating.
    await this.modPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.userPage2.username }).click();
    await this.modPage.getVisibleLocator(e.focusWebcamBtn).click();
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'viewer should follow the presenter focusing a camera (value-change replication)',
    );

    // A fourth participant turns their webcam on: webcam churn is the original
    // trigger of issue 25592 and must not disturb the viewer's followed focus.
    await this.modPage2.shareWebcam();
    // Fixed wait (matches the sibling tests' style): the wrongful re-assert fires
    // ~2s after the layout record updates, so wait past that window before asserting.
    await this.userPage.page.waitForTimeout(4000);
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'viewer should keep the followed camera focus after a webcam turns on',
    );

    // The viewer unfocuses locally. This is a local choice that diverges from the
    // meeting layout record, which stays focused on the second attendee. Probe the
    // local state through the tile dropdown - the focused camera's tile offers
    // "unfocus" while focused and "focus" once the local unfocus applied. (The
    // first-tile text is not a safe probe here: hasText matches by containment and
    // the viewer's own username is a prefix of the focused user's.)
    await this.userPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.userPage2.username }).click();
    await this.userPage.getVisibleLocator(e.unfocusWebcamBtn).click();
    await this.userPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.userPage2.username }).click();
    await expect(
      this.userPage.getVisibleLocator(e.focusWebcamBtn),
      'the focused camera tile should offer focus again after the viewer unfocuses locally',
    ).toBeVisible();
    await this.userPage.press('Escape');

    // The presenter minimizes and restores the presentation: two genuine meeting
    // layout record writes that do not touch the focused camera. Through the
    // updatedAt clause each write re-asserted the meeting's focused camera onto
    // the viewer, clobbering the local unfocus (issue 25592 mechanism). The viewer
    // is expected to follow the presentation state itself - only the focused
    // camera must keep the local choice.
    await this.modPage.waitAndClick(e.minimizePresentation);
    await this.userPage.wasRemoved(
      e.presentationContainer,
      'viewer should follow the presenter minimize (value-change replication)',
    );
    await this.modPage.waitAndClick(e.restorePresentation);
    await this.userPage.hasElement(
      e.presentationContainer,
      'viewer should follow the presenter restore (value-change replication)',
    );
    await this.userPage.page.waitForTimeout(4000);
    await this.userPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.userPage2.username }).click();
    await expect(
      this.userPage.getVisibleLocator(e.focusWebcamBtn),
      'viewer local unfocus should persist after unrelated meeting layout writes',
    ).toBeVisible();
    await this.userPage.press('Escape');

    // Control: the meeting layout record kept its focused camera - the presenter
    // still renders the focused camera on the first tile.
    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'presenter should still render the meeting focused camera first',
    );

    await this.attachPageVideos();
  }

  // Reads the effective desktop pagination config delivered to the client through
  // meetingClientSettings, so the spec can skip on servers that deviate from the
  // defaults the scenario encodes (same guard style as webcam/gridTileCount.ts).
  async getDesktopPaginationConfig() {
    return this.modPage.page.evaluate(() => {
      // @ts-ignore - injected on window by the client at runtime
      const publicSettings = window.meetingClientSettings?.public;
      const pageSizes = publicSettings?.kurento?.pagination?.desktopPageSizes;
      return {
        paginationEnabled: Boolean(publicSettings?.app?.defaultSettings?.application?.paginationEnabled),
        moderatorPageSize: Number(pageSizes?.moderator),
        viewerPageSize: Number(pageSizes?.viewer),
        thresholdsEnabled: Boolean(publicSettings?.kurento?.paginationThresholds?.enabled),
        // The scenario assumes the own camera stays on every page, which only holds
        // when privileged streams (pinned + local cameras) are partitioned out of
        // the pagination (video-provider/hooks/index.ts).
        partitionPrivilegedStreams: Boolean(publicSettings?.kurento?.cameraSortingModes?.partitionPrivilegedStreams),
      };
    });
  }

  // Port of the legacy 'Video Pagination' scenario onto the unified layout, at the
  // server-default desktop page sizes (moderator 0 = unlimited, viewer 5) with the
  // presentation open (camera dock as a strip). Page sizes count SUBSCRIBER streams
  // only - the own camera is a publisher and stays on every page - so with 7 webcams
  // a viewer holds 6 remote streams and gets 2 pages: 5 + own on the first,
  // 1 + own on the second, while the moderator never paginates.
  async viewerPaginationAtServerDefaults() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.modPage.shareWebcam();
    await this.userPage.shareWebcam();

    // Negative control: with a single remote stream (one page for everybody)
    // the pagination arrows must not render for either role.
    await this.modPage.wasRemoved(
      e.nextPageVideoPagination,
      'pagination arrows should not render for the moderator while the webcams fit one page',
    );
    await this.userPage.wasRemoved(
      e.nextPageVideoPagination,
      'pagination arrows should not render for the viewer while the webcams fit one page',
    );

    // 5 extra webcam viewers bring the total to 7 cameras: a viewer then holds
    // 6 remote streams, one more than its page size, which forces a second page.
    for (let i = 1; i <= 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const viewerPage = await this.context.newPage();
      const viewer = new Page(this.browser, viewerPage, this.modPage.testInfo);
      // eslint-disable-next-line no-await-in-loop
      await viewer.init(false, {
        fullName: `Attendee${i}`,
        meetingId: this.modPage.meetingId,
      });
      // eslint-disable-next-line no-await-in-loop
      await viewer.shareWebcam({ shouldConfirmSharing: true });
    }

    // Moderator page size 0 = unlimited: all 7 tiles on a single page, still no arrows.
    await expect(
      this.modPage.getVisibleLocator(e.webcamVideoItem),
      'the moderator (unlimited page size) should see all 7 webcam tiles',
    ).toHaveCount(7, { timeout: ELEMENT_WAIT_LONGER_TIME });
    await this.modPage.wasRemoved(
      e.nextPageVideoPagination,
      'the moderator (unlimited page size) should not get a next page arrow',
    );
    await this.modPage.wasRemoved(
      e.previousPageVideoPagination,
      'the moderator (unlimited page size) should not get a previous page arrow',
    );

    // The viewer exceeds its page size: both arrows render (pagination is circular)
    // and the first page holds 5 subscriber streams plus the own camera.
    await this.userPage.hasElement(
      e.nextPageVideoPagination,
      'the viewer should get a next page arrow once the remote streams exceed its page size',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(
      e.previousPageVideoPagination,
      'the viewer should get a previous page arrow once the remote streams exceed its page size',
    );
    await expect(
      this.userPage.getVisibleLocator(e.webcamVideoItem),
      'the first viewer page should hold 5 subscriber streams plus the own camera',
    ).toHaveCount(6, { timeout: ELEMENT_WAIT_LONGER_TIME });

    await this.userPage.waitAndClick(e.nextPageVideoPagination);
    // The page change is debounced (pageChangeDebounceTime, 1000ms per the shipped settings.yml), so poll
    // for the settled count instead of asserting instantly after the click.
    await expect
      .poll(() => this.userPage.getVisibleLocator(e.webcamVideoItem).count(), {
        message: 'the second viewer page should hold the remaining subscriber stream plus the own camera',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBe(2);

    await this.attachPageVideos();
  }

  async desktopLayoutRestoredAfterMobileBreakpointRoundTrip() {
    await this.modPage.waitForSelector(e.whiteboard);
    await assertDesktopLayoutActive(this.modPage);

    // crossing into the mobile breakpoint must switch to the mobile layout
    await this.modPage.setHeightWidthViewPortSize(MOBILE_VIEWPORT);
    await assertMobileLayoutActive(this.modPage);

    // crossing back must restore the desktop layout: with the regression the client
    // stayed stuck in the mobile layout until a page reload (issue 25590)
    await this.modPage.setHeightWidthViewPortSize(DESKTOP_VIEWPORT);
    await assertDesktopLayoutActive(this.modPage);

    await this.attachPageVideos();
  }

  async navigationRailToggleStillWorksAfterAutoCollapse() {
    await this.modPage.waitForSelector(e.whiteboard);
    await assertDesktopLayoutActive(this.modPage);

    // entering mobile auto-collapses the rail (asserted inside)
    await this.modPage.setHeightWidthViewPortSize(MOBILE_VIEWPORT);
    await assertMobileLayoutActive(this.modPage);

    // the auto-collapse must not swallow the user's toggle afterwards: the user
    // can still expand the rail and collapse it again
    await this.modPage.waitAndClick(e.toggleSidebarNavigation);
    await assertNavigationRailExpanded(
      this.modPage,
      true,
      'the user should be able to expand the rail after the automatic collapse',
    );
    await this.modPage.waitAndClick(e.toggleSidebarNavigation);
    await assertNavigationRailExpanded(
      this.modPage,
      false,
      'the user should be able to collapse the rail again with the toggle',
    );

    // a rail the user expanded is collapsed again on the next entry into mobile:
    // the collapse fires on every device type change, not only on the first one
    await this.modPage.waitAndClick(e.toggleSidebarNavigation);
    await assertNavigationRailExpanded(
      this.modPage,
      true,
      'the rail should be expanded by the user before the desktop round trip',
    );
    await this.modPage.setHeightWidthViewPortSize(DESKTOP_VIEWPORT);
    await assertDesktopLayoutActive(this.modPage);
    await this.modPage.setHeightWidthViewPortSize(MOBILE_VIEWPORT);
    await assertMobileLayoutActive(this.modPage);

    await this.attachPageVideos();
  }

  async mobileLayoutRestoredAfterDesktopBreakpointRoundTrip() {
    // the context was created with the mobile viewport, so the client mounted mobile
    await assertMobileLayoutActive(this.modPage);

    // widening past the breakpoint must switch to the desktop layout
    await this.modPage.setHeightWidthViewPortSize(DESKTOP_VIEWPORT);
    await assertDesktopLayoutActive(this.modPage);

    // narrowing again must restore the mobile layout: the regression followed the
    // mount-time device type, so mounted-narrow clients got stuck in the desktop
    // layout instead (mirror of issue 25590)
    await this.modPage.setHeightWidthViewPortSize(MOBILE_VIEWPORT);
    await assertMobileLayoutActive(this.modPage);

    await this.attachPageVideos();
  }

  async unifiedLayoutRestoreClearsGridAvatars() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitAndClick(e.joinVideo);
    await this.userPage.waitAndClick(e.startSharingWebcam);
    await this.userPage.waitForSelector(e.leaveVideo);
    const extraAttendees: Page[] = [];
    for (let i = 2; i <= 9; i += 1) {
      const attendeePage = await this.context.newPage();
      const attendee = new Page(this.browser, attendeePage, this.modPage.testInfo);
      // eslint-disable-next-line no-await-in-loop
      await attendee.init(false, {
        fullName: `Attendee${i}`,
        meetingId: this.modPage.meetingId,
      });
      extraAttendees.push(attendee);
    }

    await this.modPage.waitAndClick(e.minimizePresentation);
    await this.modPage.hasElementCount(
      e.webcamVideoItem,
      10,
      'the minimized presentation should show all ten participants in the grid',
    );

    await this.modPage.waitAndClick(e.restorePresentation);
    await this.modPage.page.waitForTimeout(3000);
    await this.modPage.hasElementCount(
      e.webcamVideoItem,
      1,
      'restoring the presentation should remove stale grid avatars and keep the shared webcam',
    );
    await this.modPage.wasRemoved(
      `${e.webcamVideoItem}[data-video-type="grid"]`,
      'restoring the presentation should remove every grid avatar',
    );

    const [departingAttendee] = extraAttendees;
    await departingAttendee.logoutFromMeeting();
    await this.modPage.hasElementCount(
      e.webcamVideoItem,
      1,
      'a participant leaving while the presentation is open should not restore stale grid avatars',
    );

    const latePage = await this.context.newPage();
    const lateAttendee = new Page(this.browser, latePage, this.modPage.testInfo);
    await lateAttendee.init(false, {
      fullName: 'LateAttendee',
      meetingId: this.modPage.meetingId,
    });
    await this.modPage.hasElementCount(
      e.webcamVideoItem,
      1,
      'a participant joining while the presentation is open should not restore stale grid avatars',
    );

    await this.modPage.waitAndClick(e.minimizePresentation);
    await expect
      .poll(() => this.modPage.getVisibleLocator(e.webcamVideoItem).count(), {
        message: 'minimizing again should restore the participant grid',
      })
      .toBeGreaterThanOrEqual(9);
    await this.modPage.waitAndClick(e.restorePresentation);
    await this.modPage.page.waitForTimeout(3000);
    await this.modPage.hasElementCount(e.webcamVideoItem, 1, 'restoring again should keep only the shared webcam');

    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone({ shouldUnmute: true });
    await this.modPage.hasElementCount(
      e.webcamVideoItem,
      2,
      'an audio-only speaking tile should remain next to the shared webcam over the open presentation',
    );

    await this.attachPageVideos();
  }
}
