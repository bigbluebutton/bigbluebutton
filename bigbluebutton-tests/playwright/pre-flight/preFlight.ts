import { expect, Page as PlaywrightPage, TestInfo, WebSocketRoute } from '@playwright/test';

import {
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  VIDEO_LOADING_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { createMeeting } from '../core/helpers';
import { withMediaBridgeCreateParam } from '../core/livekit';
import { InitOptionsProps, Page } from '../core/page';
import { getLocaleValues } from '../options/util';
import { InitExtraPageOptionsProps, MultiUsers } from '../user/multiusers';
import { openLockViewers } from '../user/util';
import {
  DeviceKind,
  NO_LISTEN_ONLY_JOIN_PARAMETER,
  NO_PRE_FLIGHT_INIT_OPTIONS,
  offerSecondCamera,
  PRE_FLIGHT_CREATE_PARAMETER,
  PRE_FLIGHT_INIT_OPTIONS,
  refuseDevices,
  saveCamera,
  SECOND_CAMERA_ID,
  SECOND_CAMERA_LABEL,
  UNPLUGGED_CAMERA_ID,
} from './util';

const GUEST_DENY_REDIRECT_TIMEOUT = 15000;

const GUEST_DENIED_LOGOUT_URL = /reasonCode=guest_deny_reason/;

// The client's own timings (connection-manager's retryWait, presenceManager's
// JOIN_RETRY_TIMEOUT), plus the usual budget for the screen to follow.
const GRAPHQL_RETRY_WAIT = 10000 + ELEMENT_WAIT_LONGER_TIME;
const JOIN_RETRY_TIMEOUT = 20000 + ELEMENT_WAIT_LONGER_TIME;

// The network test's own REACH_TIMEOUT, plus the usual budget.
const NETWORK_TEST_BLOCKED_TIMEOUT = 10000 + ELEMENT_WAIT_LONGER_TIME;

// Reserved for documentation (RFC 5737): nothing answers there.
const UNREACHABLE_TURN_URLS = ['turn:192.0.2.1:3478', 'turns:192.0.2.1:443?transport=tcp'];

export const USER_JOIN_OPERATION = '"operationName":"UserJoin"';

const KEEP_EMPTY_ROOM_CREATE_PARAMETER = 'meetingExpireWhenLastUserLeftInMinutes=10';

// 1012 (service restart): graphql-ws reconnects on it, where most 1xxx codes,
// 1011 included, are fatal to it and end the retries.
const DROPPED_SOCKET = { code: 1012, reason: 'Connection dropped by the test' };

// A phone, where Start room is pinned to the bottom of the screen.
const PHONE_VIEWPORT = { width: 390, height: 844 };

export class PreFlight extends MultiUsers {
  private graphqlSockets: { client: WebSocketRoute; server: WebSocketRoute }[] = [];

  private graphqlDown = false;

  private graphqlRefused = 0;

  private holdUserJoin = false;

  private heldUserJoins = 0;

  private apiMeeting?: { meetingId: string; testInfo: TestInfo | null };

  private get attendeeMeetingId(): string {
    return this.apiMeeting?.meetingId ?? this.modPage.meetingId;
  }

  private get attendeeTestInfo(): TestInfo | null {
    return this.apiMeeting ? this.apiMeeting.testInfo : this.modPage.testInfo;
  }

  // The attendee is the one held by the pre-flight; the moderator goes through
  // the regular flow and observes the server side of the join.
  async initModPage(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await super.initModPage(page, {
      createParameter: PRE_FLIGHT_CREATE_PARAMETER,
      ...NO_PRE_FLIGHT_INIT_OPTIONS,
      ...options,
    });
  }

  // For the cases that only watch the attendee: the meeting is created as Page.init
  // creates it, and no moderator joins. Without a moderator, the room empties when an
  // attendee leaves, and it ends a minute later. The longer expiry keeps it open for
  // the case's next attendee.
  async createMeetingWithoutModerator({
    testInfo = null,
    createParameter = PRE_FLIGHT_CREATE_PARAMETER,
  }: { testInfo?: TestInfo | null; createParameter?: string } = {}) {
    const meetingId = await createMeeting(
      withMediaBridgeCreateParam(`${createParameter}&${KEEP_EMPTY_ROOM_CREATE_PARAMETER}`),
    );
    this.apiMeeting = { meetingId, testInfo };
  }

  // prepare runs on the attendee's page before it loads, so a fault injected
  // there is in place for the first getUserMedia and the first socket.
  async initUserPageWithPreFlight(
    prepare?: (page: PlaywrightPage) => Promise<unknown>,
    options: InitOptionsProps = {},
  ) {
    const page = await this.context.newPage();
    if (prepare) await prepare(page);
    this.userPage = new Page(this.browser, page, this.attendeeTestInfo);
    await this.userPage.init(false, {
      fullName: 'Attendee',
      meetingId: this.attendeeMeetingId,
      ...PRE_FLIGHT_INIT_OPTIONS,
      ...options,
    });
    // Same first-paint budget as init()'s layout wait, which is skipped here.
    await this.userPage.hasElement(
      e.preFlight,
      'should display the pre-flight screen before joining',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
  }

  // Closes the attendee so the next one joins the same meeting with no routing left over.
  async closeAttendee() {
    await this.userPage.page.close();
    this.graphqlSockets = [];
    this.graphqlDown = false;
    this.graphqlRefused = 0;
    this.holdUserJoin = false;
    this.heldUserJoins = 0;
  }

  // The toggle starts in autoShareWebcam's state, off by default.
  async enableCamera() {
    await this.userPage.waitAndClick(e.preFlightCameraToggle);
    await this.userPage.hasElement(
      e.webcamMirroredVideoPreview,
      'should display the camera preview once the camera is toggled on',
      VIDEO_LOADING_WAIT_TIME,
    );
  }

  async confirmJoin() {
    await this.userPage.waitAndClick(e.preFlightJoinButton);
    await this.userPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.userPage.wasRemoved(e.preFlight, 'should remove the pre-flight screen after joining');
  }

  // Answers the STUN/TURN request with the given relays. The outcome then does not
  // depend on the server under test having one, nor on the network in between.
  private async initUserPageWithTurnServers(
    turnUrls: string[],
    // Returns what to wait for before the test is started.
    setup?: (page: PlaywrightPage) => Promise<() => Promise<void>>,
  ) {
    let ready = async () => {};
    await this.initUserPageWithPreFlight(async (page) => {
      if (setup) ready = await setup(page);
      await page.route('**/bigbluebutton/api/stuns?**', (route) =>
        route.fulfill({
          json: {
            stunServers: [],
            turnServers: turnUrls.map((url) => ({
              url,
              username: `${Math.floor(Date.now() / 1000) + 3600}:test`,
              password: 'test',
              ttl: 3600,
            })),
          },
        }),
      );
    });
    await ready();
    await this.userPage.waitAndClick(e.preFlightNetworkTestButton);
  }

  private async hasNetworkTestStatus(status: string, description: string) {
    await expect(this.userPage.page.locator(e.preFlightNetworkTest), description).toHaveAttribute(
      'data-status',
      status,
      { timeout: NETWORK_TEST_BLOCKED_TIMEOUT },
    );
  }

  private async hasNetworkTestChecks(connection: string, others: string, description: string) {
    const { page } = this.userPage;
    await expect(page.locator(e.preFlightNetworkTestConnection), description).toHaveAttribute('data-state', connection);
    await expect(page.locator(e.preFlightNetworkTestQuality), description).toHaveAttribute('data-state', others);
    await expect(page.locator(e.preFlightNetworkTestBandwidth), description).toHaveAttribute('data-state', others);
  }

  async tellsBlockedNetwork() {
    await this.initUserPageWithTurnServers(UNREACHABLE_TURN_URLS);
    await this.hasNetworkTestStatus('running', 'should test the network once asked to');
    await this.hasNetworkTestChecks('checking', 'waiting', 'should list every check as soon as the test starts');
    await this.userPage.hasElementDisabled(
      e.preFlightNetworkTestButton,
      'should not start a second test over a running one',
    );
    await this.hasNetworkTestStatus('done', 'should finish the test on a network that never answers');
    await this.hasNetworkTestChecks('bad', 'skipped', 'should report that audio and video are blocked');
    await this.confirmJoin();
  }

  // The noise suppression starts to download with the microphone, on its own.
  async waitsForDownloadsBeforeTestingNetwork() {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested = () => {};
    const request = new Promise<void>((resolve) => {
      requested = resolve;
    });
    await this.initUserPageWithTurnServers(UNREACHABLE_TURN_URLS, async (page) => {
      await page.route('**/BBBA*.wasm', async (route) => {
        requested();
        await released;
        await route.continue();
      });
      return () => request;
    });
    await this.hasNetworkTestStatus('running', 'should start the test once asked to');
    await this.hasNetworkTestChecks('waiting', 'waiting', 'should hold every check while the client still downloads');
    release();
    await this.hasNetworkTestChecks('checking', 'waiting', 'should start the checks once the download is over');
  }

  async tellsNetworkTestUnavailable() {
    await this.initUserPageWithTurnServers([]);
    await this.hasNetworkTestStatus('unavailable', 'should say the server has no relay to test against');
  }

  async joinsWhileTestingNetwork() {
    await this.initUserPageWithTurnServers(UNREACHABLE_TURN_URLS);
    await this.hasNetworkTestStatus('running', 'should be testing the network when the user joins');
    await this.confirmJoin();
  }

  // Moving through the setup with Tab must never leave the focused control
  // behind the pinned Start room bar.
  async keepsFocusClearOfPinnedBar() {
    await this.initUserPageWithPreFlight((page) => page.setViewportSize(PHONE_VIEWPORT));
    // With the camera on, the setup is taller than the screen.
    await this.enableCamera();

    let scrolled = false;
    for (let step = 0; step < 20; step += 1) {
      await this.userPage.page.keyboard.press('Tab');
      const { covered, offset } = await this.userPage.page.evaluate(() => {
        const focused = document.activeElement;
        // How far the focused control's scrolling ancestors, or the page, have moved.
        let offset = window.scrollY;
        for (let node = focused?.parentElement; node; node = node.parentElement) offset += node.scrollTop;
        // The pinned bar: the join button's fixed ancestor.
        let bar = document.querySelector<HTMLElement>('button[data-test="preFlightJoinButton"]');
        while (bar && getComputedStyle(bar).position !== 'fixed') bar = bar.parentElement;
        if (!(focused instanceof HTMLElement) || focused === document.body || !bar || bar.contains(focused)) {
          return { covered: null, offset };
        }
        const { left, top, width, height } = focused.getBoundingClientRect();
        const x = left + width / 2;
        const y = top + height / 2;
        // Below the screen, or under the bar: either way out of sight.
        const hit = y < window.innerHeight ? document.elementFromPoint(x, y) : bar;
        return { covered: hit && bar.contains(hit) ? focused.outerHTML.slice(0, 120) : null, offset };
      });
      expect(covered, 'should keep the focused control clear of the pinned join bar').toBeNull();
      scrolled ||= offset > 0;
    }
    // A setup that fits the screen would pass the walk without testing anything.
    expect(scrolled, 'should have scrolled the setup to reach a focused control').toBe(true);
  }

  async joinsOnlyAfterConfirmation() {
    await this.initUserPageWithPreFlight();

    // Both absences are read after settled positive signals (the pre-flight is
    // rendered, the moderator's own list item is up), so a join in flight would
    // already have landed.
    await this.userPage.hasElement(e.preFlightJoinButton, 'should display the join button in the pre-flight');
    // Opened so the attendee's absence is asserted over a rendered list.
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.hasElement(e.currentUser, "should display the moderator's own user list item");
    expect(
      await this.userPage.checkElement(e.layoutContainer),
      'should not render the meeting layout before the join is confirmed',
    ).toBeFalsy();
    expect(
      await this.modPage.checkElement(e.viewerAvatar),
      'should not display the attendee in the user list before the join is confirmed',
    ).toBeFalsy();

    await this.confirmJoin();
    await this.modPage.hasElement(
      e.viewerAvatar,
      'should display the attendee in the user list after the join is confirmed',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async joinsAudioWithoutModal() {
    await this.initUserPageWithPreFlight();
    if (this.attendeeTestInfo?.project.name === 'Chromium') {
      await this.userPage.hasElement(
        `${e.preFlightMuteToggle}[data-talking="true"]`,
        'should pulse the pre-flight microphone button on speech activity',
        ELEMENT_WAIT_TIME,
      );
    }
    await this.confirmJoin();

    await this.userPage.hasElement(
      e.muteMicButton,
      'should join the audio unmuted with the pre-flight microphone selection',
      ELEMENT_WAIT_LONGER_TIME,
    );
    // Only meaningful once the audio has settled: before that the modal simply
    // hasn't had the chance to open.
    expect(
      await this.userPage.checkElement(e.audioModal),
      'should not display the audio modal after the pre-flight',
    ).toBeFalsy();
  }

  async joinsMutedWhenMicToggledOff() {
    await this.initUserPageWithPreFlight();
    if (this.attendeeTestInfo?.project.name === 'Chromium') {
      await this.userPage.hasElement(
        `${e.preFlightMuteToggle}[data-talking="true"]`,
        'should pulse the pre-flight microphone button before muting',
        ELEMENT_WAIT_TIME,
      );
    }
    await this.userPage.waitAndClick(e.preFlightMuteToggle);
    await this.userPage.wasRemoved(
      `${e.preFlightMuteToggle}[data-talking="true"]`,
      'should clear the pre-flight microphone activity state when muted',
    );
    await this.confirmJoin();

    await this.userPage.hasElement(
      e.unmuteMicButton,
      'should join the audio muted when the microphone is toggled off in the pre-flight',
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await this.userPage.checkElement(e.audioModal),
      'should not display the audio modal after the pre-flight',
    ).toBeFalsy();
  }

  async sharesCameraWithoutPreviewModal() {
    await this.initUserPageWithPreFlight();
    await this.enableCamera();

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.leaveVideo,
      'should share the camera picked in the pre-flight right after joining',
      VIDEO_LOADING_WAIT_TIME,
    );
    expect(
      await this.userPage.checkElement(e.startSharingWebcam),
      'should not display the video preview modal after joining',
    ).toBeFalsy();
    await this.modPage.hasElement(
      e.webcamContainer,
      "should display the attendee's camera for the moderator",
      VIDEO_LOADING_WAIT_TIME,
    );
  }

  async keepsCameraOffWhenToggled() {
    await this.initUserPageWithPreFlight();
    await this.enableCamera();
    await this.userPage.waitAndClick(e.preFlightCameraToggle);
    await this.userPage.wasRemoved(
      e.webcamMirroredVideoPreview,
      'should stop the camera preview when the camera is toggled off',
    );

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.joinVideo,
      'should not share the camera when it is toggled off in the pre-flight',
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await this.userPage.checkElement(e.webcamMirroredVideoContainer),
      'should not display the own camera when it is toggled off in the pre-flight',
    ).toBeFalsy();
  }

  // The client keeps the camera pick in sessionStorage or localStorage,
  // following userSettingsStorage.
  async storedWebcamDeviceId() {
    return this.userPage.page.evaluate(
      () => sessionStorage.getItem('BBB_WebcamDeviceId') ?? localStorage.getItem('BBBWebcamDeviceId'),
    );
  }

  // A camera picked while the camera is off is saved with the rest of the setup on the
  // join, not as soon as it is picked: a pre-flight left without joining keeps the
  // camera the user had. Joining with the camera still off saves it, for when it is
  // shared later.
  async savesCameraPickedWhileOffOnJoin() {
    await this.initUserPageWithPreFlight((page) =>
      page.addInitScript(offerSecondCamera, { deviceId: SECOND_CAMERA_ID, label: SECOND_CAMERA_LABEL }),
    );
    await this.userPage.waitAndClick(e.preFlightCameraDevice);
    await this.userPage.page.locator(e.selectMenuItem, { hasText: SECOND_CAMERA_LABEL }).click();
    await this.userPage.wasRemoved(`${e.selectMenuItem} >> nth=0`, 'should close the camera dropdown');
    await expect(
      this.userPage.page.locator(e.preFlightCameraDevice),
      'should show the camera picked while the camera is off',
    ).toContainText(SECOND_CAMERA_LABEL);
    expect(
      await this.storedWebcamDeviceId(),
      'should not save a camera picked while the camera is off before the join',
    ).toBeNull();

    await this.confirmJoin();
    await this.userPage.hasElement(e.joinVideo, 'should join with the camera off', ELEMENT_WAIT_LONGER_TIME);
    expect(await this.storedWebcamDeviceId(), 'should save the camera picked while the camera is off on the join').toBe(
      SECOND_CAMERA_ID,
    );
  }

  // With the camera off and no pick, the panel falls back to the first camera listed.
  // That fallback is not a choice: the join keeps the saved camera, even one that is
  // not plugged in.
  async keepsSavedCameraWithoutPick() {
    await this.initUserPageWithPreFlight((page) => page.addInitScript(saveCamera, UNPLUGGED_CAMERA_ID));
    const cameraDevice = this.userPage.page.locator(e.preFlightCameraDevice);
    await expect(cameraDevice, 'should list the cameras').toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(cameraDevice, 'should finish listing the cameras').not.toContainText('Finding webcams', {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    await this.confirmJoin();
    await this.userPage.hasElement(e.joinVideo, 'should join with the camera off', ELEMENT_WAIT_LONGER_TIME);
    expect(
      await this.storedWebcamDeviceId(),
      'should keep the saved camera on a join with the camera off and no pick',
    ).toBe(UNPLUGGED_CAMERA_ID);
  }

  async picksDevicesInTheSetupPanel() {
    await this.initUserPageWithPreFlight();

    // The camera device selector is available even before the camera is turned on.
    await this.userPage.hasElementDisabled(
      e.preFlightCameraQuality,
      'should keep camera quality disabled while the camera is off',
    );
    await this.userPage.waitAndClick(e.preFlightCameraDevice);
    await this.userPage.hasElement(
      `${e.selectMenuItem} >> nth=0`,
      'should list camera devices while the camera is off',
    );
    await this.userPage.waitAndClick(`${e.selectMenuItem} >> nth=0`);
    await this.userPage.wasRemoved(`${e.selectMenuItem} >> nth=0`, 'should close the camera dropdown');

    await this.enableCamera();

    const selectors = [
      e.preFlightOutputDevice,
      e.preFlightInputDevice,
      e.preFlightCameraDevice,
      e.preFlightCameraQuality,
    ];

    for (const selector of selectors) {
      await this.userPage.waitAndClick(selector);
      // nth=0: an unscoped locator over a multi-entry list trips strict mode.
      await this.userPage.hasElement(`${e.selectMenuItem} >> nth=0`, `should list the devices of ${selector}`);
      await this.userPage.waitAndClick(`${e.selectMenuItem} >> nth=0`);
      await this.userPage.wasRemoved(`${e.selectMenuItem} >> nth=0`, `should close the dropdown of ${selector}`);
    }

    await this.userPage.waitAndClick(e.preFlightCameraToggle);
    await this.userPage.wasRemoved(
      e.webcamMirroredVideoPreview,
      'should stop the camera preview when the camera is toggled off',
    );
    await this.userPage.hasElementDisabled(
      e.preFlightCameraQuality,
      'should disable camera quality again when the camera is turned off',
    );
    await this.userPage.waitAndClick(e.preFlightCameraDevice);
    await this.userPage.hasElement(
      `${e.selectMenuItem} >> nth=0`,
      'should keep camera devices selectable after closing the camera',
    );
    await this.userPage.waitAndClick(`${e.selectMenuItem} >> nth=0`);
    await this.userPage.wasRemoved(
      `${e.selectMenuItem} >> nth=0`,
      'should close the camera dropdown after toggling off',
    );

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.muteMicButton,
      'should connect the audio with the device picked in the pre-flight',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async changesSettingsBeforeJoining() {
    const locale = 'pt-BR';
    const translated = await getLocaleValues(
      {
        [e.preFlightSettingsButton]: 'app.userList.settingsTitle',
        [e.chatTitle]: 'app.userList.messagesTitle',
      },
      locale,
    );
    const htmlFontSize = () => this.userPage.page.evaluate(() => document.documentElement.style.fontSize);
    const htmlTheme = () => this.userPage.page.evaluate(() => document.documentElement.getAttribute('data-theme'));

    await this.initUserPageWithPreFlight();
    const initialFontSize = await htmlFontSize();
    expect(initialFontSize, 'should size the document before the join').not.toBe('');

    await this.userPage.waitAndClick(e.preFlightSettingsButton);
    await this.userPage.waitForSelector(e.languageSelector, ELEMENT_WAIT_TIME);
    expect(
      await this.userPage.page.locator(e.languageSelectorInput).inputValue(),
      'should open the language dropdown on the language the pre-flight is in',
    ).toMatch(/^en/);
    await this.userPage.waitAndClick(e.languageSelector);
    await this.userPage.waitAndClick(`${e.languageSelectorOption}[data-value="${locale}"]`);
    await this.userPage.waitAndClick(e.increaseFontSize);
    await this.userPage.waitAndClick(e.darkModeToggleBtn);
    await this.userPage.waitAndClick(e.saveSettingsButton);
    await this.userPage.wasRemoved(e.saveSettingsButton, 'should close the settings modal on save');

    await this.userPage.hasText(
      e.preFlightSettingsButton,
      translated[e.preFlightSettingsButton],
      'should translate the pre-flight into the language picked in its settings',
    );
    const pickedFontSize = await htmlFontSize();
    expect(pickedFontSize, 'should apply the font size picked in the pre-flight').not.toBe(initialFontSize);
    expect(await htmlTheme(), 'should apply the dark theme picked in the pre-flight').toBe('dark');
    expect(
      await this.userPage.page.evaluate(() => document.documentElement.lang),
      'should set the document language to the one picked in the pre-flight',
    ).toBe(locale);

    await this.confirmJoin();
    await this.userPage.hasText(
      e.chatTitle,
      translated[e.chatTitle],
      'should keep the language picked in the pre-flight after joining',
    );
    expect(await htmlFontSize(), 'should keep the font size picked in the pre-flight after joining').toBe(
      pickedFontSize,
    );
    expect(await htmlTheme(), 'should keep the dark theme picked in the pre-flight after joining').toBe('dark');
  }

  // Expects a room created with GUEST_LOBBY_CREATE_PARAMETER. The modal is read once,
  // so a failure names the policy the room holds.
  async holdAttendeeInGuestLobby() {
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.guestPolicyTab);
    await expect(
      this.modPage.page.locator(e.guestPolicySelector).first(),
      'should have the ask-moderator guest policy applied before the guest joins',
    ).toHaveText(/Ask moderator/);
    await this.modPage.waitAndClick(e.closeModal);
    await this.initUserPageWithPreFlight();

    await this.userPage.hasText(
      e.guestMessage,
      /wait/,
      'should display the waiting message in the pre-flight guest lobby',
    );
  }

  async guestLobbyWithinPreFlight() {
    await this.holdAttendeeInGuestLobby();

    await this.userPage.hasText(
      e.positionInWaitingQueue,
      /first/,
      'should display the position in the waiting queue in the pre-flight guest lobby',
    );
    expect(
      await this.userPage.checkElement(e.preFlightJoinButton),
      'should not display the join button while the guest waits for approval',
    ).toBeFalsy();

    // The attendee joins without guest=true, so they queue as authenticated.
    // openLockViewers already left the user list open, and the queue's action
    // buttons only render once its section is expanded.
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.allowAllAuthenticatedWaiting);
    await this.userPage.hasElement(
      e.preFlightJoinButton,
      'should display the join button once the guest is approved',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await this.confirmJoin();
    await this.modPage.hasElement(
      e.viewerAvatar,
      'should display the approved guest in the user list after they join',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async guestDenialWithinPreFlight() {
    await this.holdAttendeeInGuestLobby();

    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.denyAllAuthenticatedWaiting);

    await this.userPage.hasElement(
      e.preFlightGuestDenied,
      'should display the denial screen once the guest is denied',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(
      e.preFlightSessionInfo,
      'should name the session the denial is about, which the heading no longer carries',
    );
    await this.userPage.hasText(
      e.preFlightSessionAge,
      /Session started/,
      'should say how long ago the session started',
    );
    await this.userPage.hasElement(e.preFlightLeaveButton, 'should offer the denied guest a way out of the session');
    await this.userPage.hasElement(
      e.preFlightCameraToggle,
      'should keep the setup panel the guest was already looking at',
    );
    expect(
      await this.userPage.checkElement(e.preFlightJoinButton),
      'should not display the join button to a denied guest',
    ).toBeFalsy();

    await this.userPage.hasElement(
      e.preFlightErrorNotice,
      'should say the screen is about to take the guest out, rather than doing it unannounced',
    );

    const secondsLeft = async () =>
      Number((await this.userPage.page.locator(e.preFlightErrorNotice).textContent())?.match(/\d+/)?.[0]);
    // A restarted countdown reads the full count again, so the reading taken
    // before the layout change has to be below it for the check to catch one.
    const fullCount = GUEST_DENY_REDIRECT_TIMEOUT / 1000;
    await expect.poll(secondsLeft, { timeout: ELEMENT_WAIT_TIME }).toBeLessThan(fullCount - 1);
    const before = await secondsLeft();
    const viewport = this.userPage.page.viewportSize();
    await this.userPage.page.setViewportSize({ width: 400, height: 800 });
    await this.userPage.hasElement(
      e.preFlightErrorDialog,
      'should open the denial as a dialog over the guest lobby on the phone layout',
    );
    await this.userPage.hasElement(e.guestMessage, 'should keep the guest lobby behind the dialog');
    await this.userPage.hasElement(e.preFlightErrorNotice, 'should keep the countdown on the phone layout');
    expect(await secondsLeft(), 'should not restart the countdown on a layout change').toBeLessThanOrEqual(before);
    if (viewport) await this.userPage.page.setViewportSize(viewport);

    await expect(this.userPage.page, 'should take the denied guest to the logout URL on its own').toHaveURL(
      GUEST_DENIED_LOGOUT_URL,
      { timeout: GUEST_DENY_REDIRECT_TIMEOUT + ELEMENT_WAIT_TIME },
    );
  }

  async guestDenialLeaveButton() {
    await this.holdAttendeeInGuestLobby();

    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.denyAllAuthenticatedWaiting);
    await this.userPage.hasElement(
      e.preFlightGuestDenied,
      'should display the denial screen once the guest is denied',
      ELEMENT_WAIT_LONGER_TIME,
    );

    // A tab that loads into the denial never had the setup panel, so it gets
    // none, and no device prompt with it.
    await this.userPage.page.reload();
    await this.userPage.hasElement(
      e.preFlightGuestDenied,
      'should display the denial screen again after a reload',
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await this.userPage.checkElement(e.preFlightCameraToggle),
      'should not display the setup panel to a guest who loads into the denial',
    ).toBeFalsy();

    await this.userPage.waitAndClick(e.preFlightLeaveButton);

    await expect(this.userPage.page, 'should take the denied guest to the logout URL when they ask').toHaveURL(
      GUEST_DENIED_LOGOUT_URL,
      { timeout: ELEMENT_WAIT_TIME },
    );
  }

  async initUserPageRefusing(refused: Record<DeviceKind, boolean>, options: InitOptionsProps = {}) {
    await this.initUserPageWithPreFlight((page) => page.addInitScript(refuseDevices, refused), options);
  }

  async refusals(kind: DeviceKind) {
    return this.userPage.page.evaluate((deviceKind) => window.preFlightPermissions.refusals[deviceKind], kind);
  }

  async grantDevice(kind: DeviceKind, { notify }: { notify: boolean }) {
    await this.userPage.page.evaluate(
      ([deviceKind, notifyChange]) => window.preFlightPermissions.grant(deviceKind, notifyChange),
      [kind, notify] as [DeviceKind, boolean],
    );
  }

  async hasDevicePermissionScreen(kind: DeviceKind) {
    expect(await this.refusals(kind), `should have refused the ${kind} device to the client`).toBeGreaterThan(0);
    await this.userPage.hasElement(
      e.preFlightDevicePermission,
      `should display the device permission screen while the ${kind} device is refused`,
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(
      kind === 'audio' ? e.preFlightInputDeviceError : e.preFlightCameraDeviceError,
      `should flag the refused ${kind} selector`,
    );
    expect(
      await this.userPage.checkElement(e.preFlightJoinButton),
      'should not offer the join while a device the user picked is refused',
    ).toBeFalsy();
  }

  async clearsDevicePermissionScreen(description: string) {
    await this.userPage.wasRemoved(e.preFlightDevicePermission, description, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(e.preFlightJoinButton, 'should bring back the join button');
  }

  // A camera toggled on that the browser refuses gets no preview, so
  // enableCamera's wait does not apply.
  async turnOnRefusedCamera() {
    await this.userPage.waitAndClick(e.preFlightCameraToggle);
    await this.hasDevicePermissionScreen('video');
  }

  async holdsJoinWhileMicrophoneDenied() {
    await this.initUserPageRefusing({ audio: true, video: false }, { joinParameter: NO_LISTEN_ONLY_JOIN_PARAMETER });
    await this.hasDevicePermissionScreen('audio');

    // Read over a rendered list, after the screen settled: a join dispatched
    // with the screen up would already have landed.
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.hasElement(e.currentUser, "should display the moderator's own user list item");
    expect(
      await this.modPage.checkElement(e.viewerAvatar),
      'should not join the attendee while the microphone is refused',
    ).toBeFalsy();

    await this.userPage.waitAndClick(e.preFlightWithoutMicrophoneButton);
    await this.clearsDevicePermissionScreen('should clear the screen once the user goes on without the microphone');
    await this.userPage.hasElement(e.preFlightJoiningWithoutAudio, 'should say the join carries no audio');
    await this.userPage.hasElementDisabled(
      e.preFlightMuteToggle,
      'should disable the microphone toggle when there is no microphone to join with',
    );

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.joinAudio,
      'should land without audio, free to join it from the session',
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await this.userPage.checkElement(e.audioModal),
      'should not display the audio modal after the pre-flight',
    ).toBeFalsy();
  }

  async clearsMicrophoneDenialOnGrant() {
    await this.initUserPageRefusing({ audio: true, video: false });
    await this.hasDevicePermissionScreen('audio');

    await this.grantDevice('audio', { notify: true });
    await this.clearsDevicePermissionScreen(
      'should clear the screen on a grant made in the site settings, without a retry',
    );
    await this.userPage.wasRemoved(e.preFlightInputDeviceError, 'should clear the microphone selector flag');

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.muteMicButton,
      'should join the audio with the microphone granted in the pre-flight',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async retriesDeniedCamera() {
    await this.initUserPageRefusing({ audio: false, video: true });
    await this.turnOnRefusedCamera();
    await this.userPage.hasElement(
      e.preFlightWithoutCameraButton,
      'should offer to go on without the camera when only the camera is refused',
    );

    // Still refused: the retry asks again, and the screen stays.
    const refusalsBefore = await this.refusals('video');
    await this.userPage.waitAndClick(e.preFlightRetryButton);
    await expect
      .poll(() => this.refusals('video'), { message: 'should ask the browser for the camera again on a retry' })
      .toBeGreaterThan(refusalsBefore);
    await this.userPage.hasElement(e.preFlightDevicePermission, 'should keep the screen while the camera is refused');

    await this.grantDevice('video', { notify: false });
    await this.userPage.waitAndClick(e.preFlightRetryButton);
    await this.clearsDevicePermissionScreen('should clear the screen once a retry gets the camera');
    await this.userPage.hasElement(
      e.webcamMirroredVideoPreview,
      'should display the camera preview once a retry gets the camera',
      VIDEO_LOADING_WAIT_TIME,
    );

    await this.confirmJoin();
    await this.userPage.hasElement(
      e.leaveVideo,
      'should share the camera a retry got in the pre-flight',
      VIDEO_LOADING_WAIT_TIME,
    );
  }

  async continuesWithoutDeniedCamera() {
    await this.initUserPageRefusing({ audio: false, video: true });
    await this.turnOnRefusedCamera();

    await this.userPage.waitAndClick(e.preFlightWithoutCameraButton);
    await this.clearsDevicePermissionScreen('should clear the screen once the user goes on without the camera');

    await this.confirmJoin();
    await this.userPage.hasElement(e.joinVideo, 'should not share the refused camera', ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(
      e.muteMicButton,
      'should still join the audio with the microphone',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async listenOnlyPastDeniedDevices() {
    await this.initUserPageRefusing({ audio: true, video: true });
    await this.hasDevicePermissionScreen('audio');
    await this.turnOnRefusedCamera();
    expect(
      await this.userPage.checkElement(e.preFlightWithoutCameraButton),
      'should offer the microphone way past, which drops the camera too, rather than one per device',
    ).toBeFalsy();

    await this.userPage.waitAndClick(e.preFlightListenOnlyButton);
    await this.clearsDevicePermissionScreen('should clear the screen for both devices with listen only');
    // Read off the panel rather than after the join: the legacy bridge's
    // listen only is not what this covers.
    await expect(
      this.userPage.page.locator(`${e.preFlightAudioMode} input`),
      'should switch the audio mode to listen only',
    ).toHaveValue('listenOnly');
    await this.userPage.hasElementDisabled(e.preFlightMuteToggle, 'should leave no microphone to toggle');
    await this.userPage.wasRemoved(e.preFlightCameraDeviceError, 'should turn the refused camera off as well');
  }

  // Every graphql socket of the attendee goes through here: forwarded as is
  // until the test drops the connection or holds the join.
  async routeGraphql(page: PlaywrightPage) {
    await page.routeWebSocket('**/graphql**', (client) => {
      if (this.graphqlDown) {
        this.graphqlRefused += 1;
        client.close(DROPPED_SOCKET);
        return;
      }
      const server = client.connectToServer();
      this.graphqlSockets.push({ client, server });
      client.onMessage((message) => {
        if (this.holdUserJoin && message.toString().includes(USER_JOIN_OPERATION)) {
          this.heldUserJoins += 1;
          return;
        }
        server.send(message);
      });
      server.onMessage((message) => client.send(message));
    });
  }

  async dropGraphql() {
    this.graphqlDown = true;
    const sockets = this.graphqlSockets.splice(0);
    expect(sockets.length, 'should have a graphql socket to drop').toBeGreaterThan(0);
    await Promise.all(
      sockets.map(async ({ client, server }) => {
        await server.close();
        await client.close(DROPPED_SOCKET);
      }),
    );
    await this.userPage.hasElement(
      e.preFlightConnectionLost,
      'should display the connection screen once the socket drops',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async recoversConnectionOnItsOwn() {
    await this.initUserPageWithPreFlight((page) => this.routeGraphql(page));
    await this.dropGraphql();
    await this.userPage.hasElement(e.preFlightCameraToggle, 'should keep the setup panel under the connection screen');
    expect(
      await this.userPage.checkElement(e.preFlightJoinButton),
      'should not offer the join while the connection is down',
    ).toBeFalsy();
    await expect
      .poll(() => this.graphqlRefused, {
        message: 'should have kept the reconnection down for a while',
        timeout: GRAPHQL_RETRY_WAIT,
      })
      .toBeGreaterThan(0);

    this.graphqlDown = false;
    await this.userPage.wasRemoved(
      e.preFlightConnectionLost,
      'should clear the connection screen on its own once the socket reconnects',
      GRAPHQL_RETRY_WAIT,
    );
    await this.confirmJoin();
  }

  async reloadsOnRetryWhileDisconnected() {
    await this.initUserPageWithPreFlight((page) => this.routeGraphql(page));
    await this.dropGraphql();

    const reloaded = this.userPage.page.waitForEvent('load');
    await this.userPage.waitAndClick(e.preFlightRetryButton);
    await reloaded;

    this.graphqlDown = false;
    await this.userPage.hasElement(
      e.preFlight,
      'should load the pre-flight again once the reloaded page connects',
      GRAPHQL_RETRY_WAIT + ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    expect(
      await this.userPage.checkElement(e.preFlightConnectionLost),
      'should not carry the connection screen over the reload',
    ).toBeFalsy();
  }

  async recommitsSetupOnStalledJoinRetry() {
    await this.initUserPageWithPreFlight((page) => this.routeGraphql(page));
    this.holdUserJoin = true;
    await this.userPage.waitAndClick(e.preFlightJoinButton);
    await this.userPage.hasElement(
      e.preFlightConnectionLost,
      'should display the connection screen once the join stalls',
      JOIN_RETRY_TIMEOUT,
    );
    expect(this.heldUserJoins, 'should have held the join request back').toBeGreaterThan(0);

    // Committed unmuted by the first click: only a recommit joins muted.
    await this.userPage.waitAndClick(e.preFlightMuteToggle);
    this.holdUserJoin = false;
    await this.userPage.waitAndClick(e.preFlightRetryButton);
    await this.userPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.userPage.hasElement(
      e.unmuteMicButton,
      'should join with the microphone setting changed under the connection screen',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  // With the setting off the client keeps the previous flow.
  async disabledByDefault() {
    this.userPage = new Page(this.browser, await this.context.newPage(), this.attendeeTestInfo);
    await this.userPage.init(false, {
      fullName: 'Attendee',
      meetingId: this.attendeeMeetingId,
      ...NO_PRE_FLIGHT_INIT_OPTIONS,
    });
    expect(
      await this.userPage.checkElement(e.preFlight),
      'should not display the pre-flight screen when the setting is off',
    ).toBeFalsy();
    await this.userPage.hasElement(e.layoutContainer, 'should join the meeting without any confirmation');
  }
}
