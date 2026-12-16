import { expect, Page as PlaywrightPage, test, ViewportSize } from '@playwright/test';

import { breakoutRoomCreateVariables, sendBreakoutRoomCreate } from '../api/breakout';
import { Create } from '../breakout/create';
import {
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  VIDEO_LOADING_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { applyClientSettingsOverridesToContext, Page } from '../core/page';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import { USER_JOIN_OPERATION } from './preFlight';
import {
  ensureProbe,
  expectRoomMode,
  expectRoomModeOnCreate,
  expectRoomModeRefusedInBreakout,
  RoomMode,
} from './roomMode';
import {
  NO_LISTEN_ONLY_JOIN_PARAMETER,
  NO_ROOM_MODE_PANEL_INIT_OPTIONS,
  PHONE_VIEWPORT,
  PRE_FLIGHT_INIT_OPTIONS,
  PRE_FLIGHT_ONLY_SETTINGS_OVERRIDE,
  refuseDevices,
  ROOM_MODE_PANEL_INIT_OPTIONS,
  ROOM_MODE_PANEL_SETTINGS_OVERRIDE,
  ROOM_MODES_DISABLED_CREATE_PARAMETER,
  ROOM_MODES_ON_JOIN_PARAMETER,
} from './util';

type RoomModeCard = typeof e.preFlightRoomModeClass | typeof e.preFlightRoomModeMeeting;

const ROOM_MODE_CARDS: RoomModeCard[] = [e.preFlightRoomModeClass, e.preFlightRoomModeMeeting];

const readRoomModePanelSetting = (page: PlaywrightPage) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          meetingClientSettings?: { public?: { app?: { preFlight?: { roomModes?: { enabled?: boolean } } } } };
        }
      ).meetingClientSettings?.public?.app?.preFlight?.roomModes?.enabled,
  );

// The panel only comes up once the room mode has been read, so the wait covers
// that read.
export const hasPanel = async (page: Page) => {
  await page.hasElement(
    e.preFlightRoomModePanel,
    'should display the room mode panel to a moderator entering a room with no mode',
    ELEMENT_WAIT_LONGER_TIME,
  );
};

// Asserted over a settled positive signal: the join button only replaces the
// loading state once the room mode is known, so a panel still on its way would
// already be up.
export const hasNoPanel = async (page: Page, description: string) => {
  await page.hasElement(e.preFlightJoinButton, 'should display the join button', ELEMENT_WAIT_LONGER_TIME);
  expect(await page.checkElement(e.preFlightRoomModePanel), description).toBeFalsy();
};

export const expectSelected = async (page: Page, selected: RoomModeCard | null) => {
  for (const card of ROOM_MODE_CARDS) {
    await expect(
      page.page.locator(card),
      card === selected ? 'should mark the picked room mode as selected' : 'should leave the other modes unselected',
    ).toHaveAttribute('aria-checked', card === selected ? 'true' : 'false');
  }
};

// The case checks only the breakout room, so it creates the rooms with nobody
// assigned and without the create panel. The call answers true before akka reads
// the rooms, so they are awaited in the moderator's breakout panel.
const createBreakoutRooms = async (page: Page) => {
  await sendBreakoutRoomCreate(page, breakoutRoomCreateVariables(2));
  await page.waitAndClick(e.breakoutRoomSidebarButton);
  await page.hasElement(e.roomOptions1, 'should create the breakout rooms', ELEMENT_WAIT_LONGER_TIME);
};

// The page pins only the pre-flight, so no client-side value masks the one the room
// gets on create. This override replaces the APOLLO_CLIENT_SETTINGS_OVERRIDE that
// initModPage sends, so it carries enableApolloDevTools for the probe.
export const roomModesOnCreate = (enabled: boolean): InitExtraPageOptionsProps => ({
  ...PRE_FLIGHT_INIT_OPTIONS,
  clientSettingsOverrides: PRE_FLIGHT_ONLY_SETTINGS_OVERRIDE,
  createClientSettingsOverride: {
    public: { app: { enableApolloDevTools: true, preFlight: { roomModes: { enabled } } } },
  },
});

export const ROOM_MODES_OFF_JOIN_PARAMETER = 'userdata-bbb_pre_flight_room_modes=false';

export const startsRoom = async (page: Page) => {
  await page.waitAndClick(e.preFlightJoinButton);
  await page.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
  await page.wasRemoved(e.preFlight, 'should remove the pre-flight screen after starting the room');
};

// After a reload the client skips the pre-flight only while user_current still has
// the user as joined. Once the server has seen the old tab leave, the moderator
// gets the pre-flight again, with no panel since the room has a mode.
export const reloadsIntoRoom = async (page: Page) => {
  await page.page.reload();
  const preFlight = page.page.locator(e.preFlight);
  await expect(
    page.page.locator(e.layoutContainer).or(preFlight).first(),
    'should land in the room or on the pre-flight after the reload',
  ).toBeVisible({ timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
  if (await preFlight.isVisible()) {
    await hasNoPanel(page, 'should not show the room mode panel again in a room that has a mode');
    await page.waitAndClick(e.preFlightJoinButton);
  }
  await page.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
};

// The way the moderator picks an option: open the select, then click the option.
export const pickOption = async (page: Page, selector: string, value: string) => {
  await page.waitAndClick(selector);
  await page.waitAndClick(`${e.selectMenuItem}[data-value="${value}"]`);
  await expect(page.page.locator(selector), `should pick ${value}`).toHaveAttribute('data-value', value);
};

// Whether the element itself is what a tap at its centre would hit: a notice
// drawn under a pinned bar is in the page, but nobody can see it.
const isUncovered = (page: Page, selector: string) =>
  page.page.locator(selector).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return !!hit && element.contains(hit);
  });

// A desktop width above the tablet breakpoint, wide enough for both panels.
const DESKTOP_VIEWPORT = { width: 1366, height: 900 };

// A tablet in portrait: above the phone breakpoint, but too narrow for the two
// panels side by side.
export const TABLET_VIEWPORT = { width: 768, height: 1024 };

declare global {
  interface Window {
    getUserMediaCalls: number;
    preFlightSeen: boolean;
  }
}

// Init script: flags the pre-flight if it is ever attached to the page, so its
// absence holds for the whole load and not only for the moment it is read.
const watchForPreFlight = () => {
  window.preFlightSeen = false;
  const selector = '[data-test="preFlight"]';
  // Reads the added nodes rather than the document, so a pre-flight attached
  // and dropped before the callback runs is still caught.
  new MutationObserver((mutations) => {
    const attached = mutations.some(({ addedNodes }) =>
      Array.from(addedNodes).some(
        (node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null),
      ),
    );
    if (attached) window.preFlightSeen = true;
  }).observe(document, { childList: true, subtree: true });
};

// Init script: counts the getUserMedia calls, the cost of a remounted setup
// panel (its camera preview and audio selectors ask again).
const countGetUserMedia = () => {
  window.getUserMediaCalls = 0;
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (constraints) => {
    window.getUserMediaCalls += 1;
    return original(constraints);
  };
};

// The subscription the room mode panel reads the room's guest policy with. The
// middleware forwards it before the join because it is on its allowlist.
export const GUEST_POLICY_OPERATION = 'getRoomModeGuestPolicy';

interface WatchedOperation {
  operationName: string;
  query: string;
  active: boolean;
}

interface GraphqlMessage {
  id?: string;
  type?: string;
  payload?: { operationName?: string; query?: string };
}

const parseGraphqlMessage = (payload: string | Buffer): GraphqlMessage | null => {
  if (typeof payload !== 'string') return null;
  try {
    return JSON.parse(payload) as GraphqlMessage;
  } catch {
    return null;
  }
};

// The subscriptions a page starts on its GraphQL sockets, each with its query and
// whether it is still running. A subscription stops when either side completes it
// or when its socket closes. The socket opens as the client loads, so the watch is
// attached before that.
export const watchSubscriptions = (page: PlaywrightPage) => {
  const subscriptions: WatchedOperation[] = [];
  page.on('websocket', (socket) => {
    if (!socket.url().includes('/graphql')) return;
    const byId = new Map<string, WatchedOperation>();
    const stop = (payload: string | Buffer) => {
      const message = parseGraphqlMessage(payload);
      if (message?.type !== 'complete' || !message.id) return;
      const subscription = byId.get(message.id);
      if (subscription) subscription.active = false;
    };
    socket.on('framesent', ({ payload }) => {
      const message = parseGraphqlMessage(payload);
      if (message?.type === 'subscribe' && message.id) {
        const subscription = {
          operationName: message.payload?.operationName ?? '',
          query: message.payload?.query ?? '',
          active: true,
        };
        byId.set(message.id, subscription);
        subscriptions.push(subscription);
        return;
      }
      stop(payload);
    });
    socket.on('framereceived', ({ payload }) => stop(payload));
    socket.on('close', () => {
      for (const subscription of byId.values()) subscription.active = false;
    });
  });
  return subscriptions;
};

const runningGuestPolicyReads = (subscriptions: WatchedOperation[]) =>
  subscriptions.filter(({ operationName, active }) => operationName === GUEST_POLICY_OPERATION && active).length;

// Every user polls user_current for the whole session, so the room's guest policy
// must not ride along with it. The patched variant carries a Patched_ prefix.
const expectUserCurrentWithoutGuestPolicy = (subscriptions: WatchedOperation[], user: string) => {
  const userCurrent = subscriptions.filter(({ operationName }) => operationName.endsWith('userCurrentSubscription'));
  expect(userCurrent.length, `should subscribe to user_current for the ${user}`).toBeGreaterThan(0);
  for (const { query } of userCurrent) {
    expect(query, `should not read the guest policy through user_current for the ${user}`).not.toContain('guestPolicy');
  }
};

export class RoomModePanel extends RoomMode {
  // Most cases only drive the panel, so they run on any server; the ones that
  // read or write the room mode require the probe themselves.
  async initModPage(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithProbeModule(page, options);
  }

  // The moderator under test creates the meeting through the pre-flight, so the
  // room starts with no mode.
  async initModPageWithPanel(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, { ...ROOM_MODE_PANEL_INIT_OPTIONS, ...options });
    await this.modPage.hasElement(
      e.preFlight,
      'should display the pre-flight screen before joining',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
  }

  // A later step of a test starts on a room of its own, from a new page.
  async newPageForNextRoom() {
    await this.modPage.page.close();
    return this.context.newPage();
  }

  async usesPanelInUnconfiguredRoom() {
    await test.step('Moderator sees the panel in a room with no mode', async () => {
      await hasPanel(this.modPage);
      await this.modPage.hasElement(e.preFlightRoomModeClass, 'should offer the class mode');
      await this.modPage.hasElement(e.preFlightRoomModeMeeting, 'should offer the meeting mode');
      await this.modPage.hasElement(
        e.preFlightRoomModeEmptyState,
        'should show the empty state until a mode is picked',
      );
      await this.modPage.hasElement(e.preFlightRoomModeIllustration, 'should illustrate the empty state');
      await expectSelected(this.modPage, null);
      // Starting without a mode is allowed: the button never waits on a pick.
      await this.modPage.hasElementEnabled(e.preFlightJoinButton, 'should let the moderator start without a mode');
      expect(
        await this.modPage.checkElement(e.preFlightRoomModeCancelButton),
        'should not offer to cancel a selection before there is one',
      ).toBeFalsy();
    });

    await test.step('Picks a room mode and cancels it', async () => {
      await hasPanel(this.modPage);

      await this.modPage.waitAndClick(e.preFlightRoomModeClass);
      await expectSelected(this.modPage, e.preFlightRoomModeClass);
      await this.modPage.hasElement(e.preFlightRoomModeSelected, 'should show the picked mode beside the cards');
      await this.modPage.wasRemoved(
        e.preFlightRoomModeEmptyState,
        'should replace the empty state with the picked mode',
      );
      await this.modPage.wasRemoved(
        e.preFlightRoomModeIllustration,
        'should drop the illustration once a mode is picked',
      );

      await this.modPage.waitAndClick(e.preFlightRoomModeMeeting);
      await expectSelected(this.modPage, e.preFlightRoomModeMeeting);

      await this.modPage.waitAndClick(e.preFlightRoomModeCancelButton);
      await expectSelected(this.modPage, null);
      // Cancel goes away with the selection: focus lands on the cards' tab stop,
      // not on the page.
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeClass),
        'should move the focus to the first mode once the selection is cleared',
      ).toBeFocused();
      await this.modPage.hasElement(e.preFlightRoomModeEmptyState, 'should go back to the empty state on cancel');
      await this.modPage.wasRemoved(
        e.preFlightRoomModeCancelButton,
        'should drop the cancel button once nothing is selected',
      );
      await this.modPage.hasElement(
        e.preFlightRoomModePanel,
        'should keep the moderator on the panel after cancelling',
      );
    });

    // The cards are one radio group: the arrows move between the modes and wrap
    // around.
    await test.step('Moves between room modes with the arrow keys', async () => {
      await hasPanel(this.modPage);
      await this.modPage.page.locator(e.preFlightRoomModeClass).focus();

      await this.modPage.page.keyboard.press('ArrowDown');
      await expectSelected(this.modPage, e.preFlightRoomModeMeeting);
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeMeeting),
        'should move the focus with the selection',
      ).toBeFocused();

      await this.modPage.page.keyboard.press('ArrowDown');
      await expectSelected(this.modPage, e.preFlightRoomModeClass);
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeClass),
        'should wrap around to the first mode',
      ).toBeFocused();

      await this.modPage.page.keyboard.press('ArrowUp');
      await expectSelected(this.modPage, e.preFlightRoomModeMeeting);
    });
  }

  async hidesPanelFromViewerAndConfiguredRoom() {
    await test.step('Viewer never sees the panel', async () => {
      await this.initUserPage(this.context, ROOM_MODE_PANEL_INIT_OPTIONS);
      await this.userPage.hasElement(
        e.preFlight,
        'should display the pre-flight screen to the viewer',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      await hasNoPanel(this.userPage, 'should never display the room mode panel to a viewer');
    });

    await test.step('No panel in a room that already has a mode', async () => {
      await ensureProbe(this.modPage);
      await this.setByModerator('class');
      await expectRoomMode(this.modPage, 'class', 'should store the room mode set by the first moderator');

      await this.initModPage2(this.context, ROOM_MODE_PANEL_INIT_OPTIONS);
      await this.modPage2.hasElement(
        e.preFlight,
        'should display the pre-flight screen to the second moderator',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      expect(
        await readRoomModePanelSetting(this.modPage2.page),
        'should have the room mode panel turned on for the second moderator',
      ).toBe(true);
      await hasNoPanel(this.modPage2, 'should not display the room mode panel in a room that already has a mode');
    });
  }

  // Only the room mode panel reads the room's guest policy, through its own
  // subscription, and only until the room opens. Nobody reads it through
  // user_current anymore.
  async readsGuestPolicyOnlyWithPanel(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const moderatorSubscriptions = watchSubscriptions(page);
    await this.initModPageWithPanel(page, options);

    await test.step("A viewer's session never reads the guest policy", async () => {
      let viewerSubscriptions: WatchedOperation[] = [];
      // The viewer's page is opened by initUserPage, before it loads the client.
      this.context.once('page', (viewerPage) => {
        viewerSubscriptions = watchSubscriptions(viewerPage);
      });
      await this.initUserPage(this.context, ROOM_MODE_PANEL_INIT_OPTIONS);
      // The join button waits for user_current, so its subscription has been sent by then.
      await hasNoPanel(this.userPage, 'should never display the room mode panel to a viewer');
      expectUserCurrentWithoutGuestPolicy(viewerSubscriptions, 'viewer');
      expect(
        viewerSubscriptions.some(({ operationName }) => operationName === GUEST_POLICY_OPERATION),
        "should not subscribe to the room's guest policy for a viewer",
      ).toBe(false);
    });

    await test.step('The panel reads it until the room opens', async () => {
      await hasPanel(this.modPage);
      expectUserCurrentWithoutGuestPolicy(moderatorSubscriptions, 'moderator');
      await expect(async () => {
        expect(
          runningGuestPolicyReads(moderatorSubscriptions),
          "should read the room's guest policy while the room mode panel is shown",
        ).toBe(1);
      }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
      await startsRoom(this.modPage);
      await expect(async () => {
        expect(
          runningGuestPolicyReads(moderatorSubscriptions),
          "should stop reading the room's guest policy once the room opens",
        ).toBe(0);
      }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
    });
  }

  // On a tablet only the panel turns the screen into tabs: a viewer keeps the
  // setup beside the join, as on a desktop.
  async viewerKeepsDesktopLayoutOnTablet() {
    await this.initUserPage(this.context, ROOM_MODE_PANEL_INIT_OPTIONS);
    await this.userPage.page.setViewportSize(TABLET_VIEWPORT);
    await this.userPage.hasElement(
      e.preFlight,
      'should display the pre-flight screen to the viewer',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    // A viewer has a single panel, so no tabs either way: the layout itself is
    // what the tablet rule must leave alone.
    await expect(
      this.userPage.page.locator(e.preFlight),
      'should keep the desktop layout for a viewer on a tablet',
    ).not.toHaveAttribute('data-phone-layout');
    await expect(
      this.userPage.page.locator(e.preFlightCameraToggle),
      'should display the device setup beside the join',
    ).toBeVisible();
    await expect(
      this.userPage.page.locator(e.preFlightJoinButton),
      'should display the join button beside the device setup',
    ).toBeVisible();
  }

  async startsWithoutMode() {
    await ensureProbe(this.modPage);
    await hasPanel(this.modPage);
    await expectRoomModeOnCreate(this.modPage, '', 'should have no room mode from a create that gave none');
    await expectSelected(this.modPage, null);
    await startsRoom(this.modPage);
    // Without a pick no applier starts, and the room opens only after that check.
    await expectRoomMode(this.modPage, '', 'should leave the room unconfigured when started without a mode');
  }

  async panelsBecomeTabsOnPhoneAndTablet(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('Panels become tabs on a phone', async () => {
      await this.panelsBecomeTabs(page, PHONE_VIEWPORT, 'a phone', options);
    });

    // A tablet has no room for the panels side by side: with the panel up, the
    // pre-flight lays out as on a phone.
    await test.step('Turns the panels into tabs on a tablet', async () => {
      await this.panelsBecomeTabs(await this.newPageForNextRoom(), TABLET_VIEWPORT, 'a tablet', options);
    });
  }

  private async panelsBecomeTabs(
    page: PlaywrightPage,
    viewport: ViewportSize,
    device: 'a phone' | 'a tablet',
    options: InitExtraPageOptionsProps,
  ) {
    await page.setViewportSize(viewport);
    await this.initModPageWithPanel(page, options);

    await this.modPage.hasElement(e.preFlightDevicesTab, `should display the devices tab on ${device}`);
    await this.modPage.hasElement(e.preFlightRoomModeTab, `should display the room mode tab on ${device}`);

    await this.modPage.waitAndClick(e.preFlightRoomModeTab);
    await expect(
      this.modPage.page.locator(e.preFlightRoomModeClass),
      'should display the mode cards in the room mode tab',
    ).toBeVisible();
    await expect(
      this.modPage.page.locator(e.preFlightCameraToggle),
      'should hide the device setup while the room mode tab is open',
    ).toBeHidden();
    await expect(
      this.modPage.page.locator(e.preFlightJoinButton),
      'should keep the start button reachable from the room mode tab',
    ).toBeVisible();

    await this.modPage.waitAndClick(e.preFlightDevicesTab);
    await expect(
      this.modPage.page.locator(e.preFlightCameraToggle),
      'should display the device setup in the devices tab',
    ).toBeVisible();
    await expect(
      this.modPage.page.locator(e.preFlightRoomModeClass),
      'should hide the mode cards while the devices tab is open',
    ).toBeHidden();
    await expect(
      this.modPage.page.locator(e.preFlightJoinButton),
      'should keep the start button reachable from the devices tab',
    ).toBeVisible();
  }

  async noPanelWhenDisabled(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, { ...NO_ROOM_MODE_PANEL_INIT_OPTIONS, ...options });
    await hasNoPanel(this.modPage, 'should not display the room mode panel with its setting off');
  }

  // userdata-bbb_pre_flight_room_modes=false turns the panel off for the one moderator
  // who joins with it, in a room that has it on.
  async noPanelWhenJoinTurnsItOff(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('A moderator who joins without it gets the panel (positive control)', async () => {
      await this.initModPageWithPanel(page, { ...roomModesOnCreate(true), ...options });
      await hasPanel(this.modPage);
    });

    await test.step('A moderator who joins with it off does not', async () => {
      await this.initModPage2(this.context, {
        ...PRE_FLIGHT_INIT_OPTIONS,
        clientSettingsOverrides: PRE_FLIGHT_ONLY_SETTINGS_OVERRIDE,
        joinParameter: ROOM_MODES_OFF_JOIN_PARAMETER,
      });
      await this.modPage2.hasElement(
        e.preFlight,
        'should display the pre-flight screen to the moderator who turned the panel off',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      expect(
        await readRoomModePanelSetting(this.modPage2.page),
        'should leave the room mode panel setting on for the room',
      ).toBe(true);
      await hasNoPanel(this.modPage2, 'should not display the room mode panel to a moderator who joins with it off');
    });
  }

  // public.app.preFlight.roomModes.enabled=false in the create's clientSettingsOverride
  // keeps the panel out of the room. Off is also the stock default, so on a stock
  // server only the on step proves the create's value reaches the client.
  async noPanelWhenCreatedOff(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('A room created with it on shows the panel (positive control)', async () => {
      await this.initModPageWithPanel(page, { ...roomModesOnCreate(true), ...options });
      await hasPanel(this.modPage);
    });

    await test.step('A room created with it off does not', async () => {
      await this.initModPageWithPanel(await this.newPageForNextRoom(), { ...roomModesOnCreate(false), ...options });
      expect(
        await readRoomModePanelSetting(this.modPage.page),
        'should carry the room mode panel setting off from the create',
      ).toBe(false);
      await hasNoPanel(this.modPage, 'should not display the room mode panel in a room created with it off');
    });
  }

  // disabledFeatures=roomModes on the create keeps the panel and the room modes tab
  // away from every moderator, even one whose join turns both switches on.
  async noPanelNorTabWhenCreateDisablesIt(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('A room created without it shows the panel and the tab (positive control)', async () => {
      await this.initModPageWithPanel(page, { joinParameter: ROOM_MODES_ON_JOIN_PARAMETER, ...options });
      await hasPanel(this.modPage);
      await startsRoom(this.modPage);
      await this.modPage.waitAndClick(e.settingsSidebarButton);
      await this.modPage.hasElement(
        e.settingsRoomModeTab,
        'should offer the room modes tab in a room created without it disabled',
      );
    });

    await test.step('A room created with it disabled shows neither the panel nor the tab', async () => {
      await this.initModPageWithPanel(await this.newPageForNextRoom(), {
        createParameter: ROOM_MODES_DISABLED_CREATE_PARAMETER,
        joinParameter: ROOM_MODES_ON_JOIN_PARAMETER,
        ...options,
      });
      await hasNoPanel(
        this.modPage,
        'should not display the room mode panel in a room created with room modes disabled',
      );
      await startsRoom(this.modPage);
      await this.modPage.waitAndClick(e.settingsSidebarButton);
      await this.modPage.hasElement(e.notificationsTab, 'should open the settings');
      expect(
        await this.modPage.checkElement(e.settingsRoomModeTab),
        'should not offer the room modes tab in a room created with room modes disabled',
      ).toBeFalsy();
    });
  }

  // The pick lives in the pre-flight's state, so the permission screen taking the
  // panel's place does not lose it.
  async keepsModeUnderDevicePermissionScreen(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await page.addInitScript(refuseDevices, { audio: false, video: true });
    await this.initModPageWithPanel(page, options);
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightRoomModeClass);
    await expectSelected(this.modPage, e.preFlightRoomModeClass);

    await this.modPage.waitAndClick(e.preFlightCameraToggle);
    await this.modPage.hasElement(
      e.preFlightDevicePermission,
      'should display the device permission screen for the refused camera',
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await this.modPage.page.evaluate(() => window.preFlightPermissions.refusals.video),
      'should have refused the camera to the client',
    ).toBeGreaterThan(0);
    expect(
      await this.modPage.checkElement(e.preFlightRoomModePanel),
      'should let the device permission screen take the room mode panel place',
    ).toBeFalsy();

    await this.modPage.waitAndClick(e.preFlightWithoutCameraButton);
    await this.modPage.wasRemoved(
      e.preFlightDevicePermission,
      'should clear the screen once the moderator goes on without the camera',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await hasPanel(this.modPage);
    await expectSelected(this.modPage, e.preFlightRoomModeClass);
  }

  // Breakouts carry no pre-flight at all. The overrides go on the whole context,
  // the only way they reach the tab the client opens for the room.
  async noPanelNorModeInBreakout(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    let breakoutTab: PlaywrightPage | undefined;
    await test.step('No panel in a breakout room', async () => {
      await applyClientSettingsOverridesToContext(page.context(), ROOM_MODE_PANEL_SETTINGS_OVERRIDE);
      await page.context().addInitScript(watchForPreFlight);
      await this.initModPageWithPanel(page, { ...options, clientSettingsOverrides: undefined });
      await hasPanel(this.modPage);
      expect(
        await page.evaluate(() => window.preFlightSeen),
        'should flag the pre-flight where it does show (positive control)',
      ).toBe(true);
      await startsRoom(this.modPage);

      await createBreakoutRooms(this.modPage);
      const breakout = new Create(this.browser, this.context);
      breakout.modPage = this.modPage;
      breakoutTab = await breakout.joinFirstBreakoutRoomAsModerator();

      expect(
        await readRoomModePanelSetting(breakoutTab),
        'should carry the room mode panel setting into the breakout room tab',
      ).toBe(true);
      expect(
        await breakoutTab.evaluate(() => window.preFlightSeen),
        'should never display the pre-flight, nor its room mode panel, in a breakout room',
      ).toBe(false);
    });

    await test.step('Room mode cannot be set in a breakout room', async () => {
      if (!breakoutTab) throw new Error('the breakout room tab did not open');
      const breakoutPage = new Page(this.browser, breakoutTab);
      await ensureProbe(breakoutPage);
      await expectRoomModeRefusedInBreakout(breakoutPage);
    });
  }

  // Crossing the tabs' breakpoints, as a rotation can, only turns the tabs on or
  // off: the setup panel stays mounted, so its camera preview is the same
  // element and nothing asks for the devices again.
  async keepsSetupAcrossTabsBreakpoints(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await page.addInitScript(countGetUserMedia);
    await this.initModPageWithPanel(page, options);
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightCameraToggle);
    await this.modPage.hasElement(
      e.webcamMirroredVideoPreview,
      'should display the camera preview once the camera is toggled on',
      VIDEO_LOADING_WAIT_TIME,
    );
    const preview = this.modPage.page.locator(e.webcamMirroredVideoPreview);
    await preview.evaluate((element) => element.setAttribute('data-test-original', 'true'));
    // The audio selectors may still ask after the preview is up, so the count
    // is taken once the setup has settled.
    await page.waitForTimeout(ELEMENT_WAIT_TIME);
    const callsBefore = await page.evaluate(() => window.getUserMediaCalls);

    await page.setViewportSize(PHONE_VIEWPORT);
    await this.modPage.hasElement(e.preFlightRoomModeTab, 'should turn the panels into tabs on a phone');
    await page.setViewportSize(TABLET_VIEWPORT);
    await this.modPage.hasElement(e.preFlightRoomModeTab, 'should keep the tabs on a tablet');
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await this.modPage.wasRemoved(e.preFlightRoomModeTab, 'should drop the tabs above the tablet breakpoint');

    await expect(preview, 'should keep the same camera preview across the breakpoint').toHaveAttribute(
      'data-test-original',
      'true',
    );
    // Nothing is expected to happen, so the count is read after a quiet spell
    // long enough for a remounted preview to have asked again.
    await page.waitForTimeout(ELEMENT_WAIT_TIME);
    expect(
      await page.evaluate(() => window.getUserMediaCalls),
      'should not ask for the devices again after crossing the breakpoint',
    ).toBe(callsBefore);
  }

  // Once Start room is pressed the pick is final. The join is held back, so the
  // joining state lasts long enough to check.
  async locksCardsWhileJoining(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    let heldJoins = 0;
    await page.routeWebSocket('**/graphql**', (client) => {
      const server = client.connectToServer();
      client.onMessage((message) => {
        if (message.toString().includes(USER_JOIN_OPERATION)) {
          heldJoins += 1;
          return;
        }
        server.send(message);
      });
      server.onMessage((message) => client.send(message));
    });
    await this.initModPageWithPanel(page, options);
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightRoomModeClass);
    await this.modPage.waitAndClick(e.preFlightJoinButton);

    // The held join is never released: the page closes with the test.
    await expect
      .poll(() => heldJoins, {
        message: 'should have held the join back',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    for (const card of ROOM_MODE_CARDS) {
      await this.modPage.hasElementDisabled(card, 'should stop taking picks once the room is starting');
    }
    // The cards stay focusable, so the lock is the handlers': neither a click
    // (forced past the disabled state) nor the arrow keys change the pick.
    await this.modPage.page.locator(e.preFlightRoomModeMeeting).click({ force: true });
    await this.modPage.page.keyboard.press('ArrowDown');
    await expectSelected(this.modPage, e.preFlightRoomModeClass);

    // The summary of the pick follows the same lock: a forced click leaves the
    // switch as the class preset set it, and the select does not open.
    const joinMuted = this.modPage.page.locator(e.preFlightRoomModeJoinMuted);
    await expect(joinMuted, 'should lock the summary once the room is starting').toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await joinMuted.click({ force: true });
    await expect(joinMuted, 'should keep the summary as it was while the room is starting').toBeChecked();
    await this.modPage.page.locator(e.preFlightRoomModePresenterPolicy).click({ force: true });
    await expect(
      this.modPage.page.locator(e.selectMenuItem),
      'should not open a select once the room is starting',
    ).toHaveCount(0);
  }

  async showsJoinNoticesOnDesktopAndPhone(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    // On a desktop the panel takes the join step's place, so the join's notices
    // move to the panel's footer, beside the start button.
    await test.step('Shows the join notices in the panel footer', async () => {
      await page.setViewportSize(DESKTOP_VIEWPORT);
      await page.addInitScript(refuseDevices, { audio: true, video: false });
      await this.initModPageWithPanel(page, { joinParameter: NO_LISTEN_ONLY_JOIN_PARAMETER, ...options });

      await this.modPage.hasElement(
        e.preFlightDevicePermission,
        'should display the device permission screen for the refused microphone',
        ELEMENT_WAIT_LONGER_TIME,
      );
      await this.modPage.waitAndClick(e.preFlightWithoutMicrophoneButton);
      await hasPanel(this.modPage);
      await this.modPage.hasElement(e.preFlightJoiningWithoutAudio, 'should say the join carries no audio');
      expect(
        await isUncovered(this.modPage, e.preFlightJoiningWithoutAudio),
        'should show the notice where it can be seen',
      ).toBe(true);
      expect(await this.modPage.getSelectorCount(e.preFlightJoiningWithoutAudio), 'should show the notice once').toBe(
        1,
      );
    });

    // A phone pins the actions to the bottom of the screen, so the join's notices
    // belong to the header there.
    await test.step('Keeps the join notices visible on a phone', async () => {
      const phonePage = await this.newPageForNextRoom();
      await phonePage.setViewportSize(PHONE_VIEWPORT);
      await phonePage.addInitScript(refuseDevices, { audio: true, video: false });
      await this.initModPageWithPanel(phonePage, { joinParameter: NO_LISTEN_ONLY_JOIN_PARAMETER, ...options });

      await this.modPage.hasElement(
        e.preFlightDevicePermission,
        'should display the device permission screen for the refused microphone',
        ELEMENT_WAIT_LONGER_TIME,
      );
      await this.modPage.waitAndClick(e.preFlightWithoutMicrophoneButton);
      // The case only holds with the panel up: without it the notices are in the
      // header anyway.
      await this.modPage.hasElement(e.preFlightRoomModeTab, 'should display the room mode panel as a tab on a phone');
      await this.modPage.hasElement(e.preFlightJoiningWithoutAudio, 'should say the join carries no audio');
      await this.modPage.page.locator(e.preFlightJoiningWithoutAudio).scrollIntoViewIfNeeded();
      expect(
        await isUncovered(this.modPage, e.preFlightJoiningWithoutAudio),
        'should keep the notice clear of the pinned start button',
      ).toBe(true);
      expect(await this.modPage.getSelectorCount(e.preFlightJoiningWithoutAudio), 'should show the notice once').toBe(
        1,
      );
    });
  }

  // Bots never get the pre-flight, so they never get the panel either.
  async noPanelForBot(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await page.addInitScript(watchForPreFlight);
    await this.initModPage(page, { ...ROOM_MODE_PANEL_INIT_OPTIONS, joinParameter: 'bot=true', ...options });
    await this.modPage.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    expect(await readRoomModePanelSetting(page), 'should have the room mode panel turned on for the bot').toBe(true);
    expect(
      await page.evaluate(() => window.preFlightSeen),
      'should send a bot moderator straight into the meeting',
    ).toBe(false);
  }
}
