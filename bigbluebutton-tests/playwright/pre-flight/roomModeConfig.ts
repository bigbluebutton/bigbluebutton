import { expect, Page as PlaywrightPage, test } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME, VIDEO_LOADING_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { ClientSettingsOverrides, Page } from '../core/page';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import {
  CLASS_CREATE_PARAMETER,
  ensureProbe,
  expectRoomMode,
  openRoomModeTab,
  readRoomSettings,
  type RoomSettings,
} from './roomMode';
import { CLASS_APPLIED, expectOneRoomModeNotice, recordToasts } from './roomModeApply';
import { hasNoPanel, hasPanel, RoomModePanel, startsRoom, TABLET_VIEWPORT } from './roomModePanel';
import { readLockSettings } from './roomModeSwitch';
import { PHONE_VIEWPORT } from './util';

const preset = (
  editable: ClientSettingsOverrides,
  automatic: ClientSettingsOverrides = { webcamsOnlyForModerator: false, lockOnJoin: true },
): ClientSettingsOverrides => ({ editable, automatic });

// The modes the room is created with, through the create's clientSettingsOverride. Each
// broken entry is valid but for one rule, and the client leaves it out. An Object member name
// (constructor) is a plain name.
//
// The server stores the ids shorter first (jsonb): banca before class, webinar before
// aula-magna. The list must follow neither that order nor the ids alone.
const DECLARED_MODES: ClientSettingsOverrides = {
  meeting: { enabled: false },
  banca: {
    enabled: true,
    icon: 'gavel',
    name: 'Thesis defense',
    hint: 'A committee examines a thesis',
    // null on a known setting leaves it as the room has it, and keeps the mode.
    preset: preset({
      joinMuted: true,
      publicChat: true,
      presenterPolicy: 'requireApproval',
      whiteboard: false,
      guestPolicy: null,
    }),
  },
  constructor: {
    enabled: true,
    icon: 'groups',
    name: 'Builders',
    hint: 'A mode whose id is an Object member',
    preset: preset({ joinMuted: true }),
  },
  webinar: {
    enabled: true,
    icon: 'cast-for-education',
    name: 'Webinar',
    hint: 'Speakers present to an audience',
    preset: preset({ joinMuted: true }),
  },
  'aula-magna': {
    enabled: true,
    icon: 'co-present',
    // Quotes and braces are text: the name is not read as a message format.
    name: "Teacher's {main} hall",
    hint: 'One speaker, a large audience',
    // Takes the microphone and the webcam away from viewers.
    preset: preset(
      {
        joinMuted: true,
        publicChat: false,
        presenterPolicy: 'requireApproval',
        whiteboard: false,
        shareMicrophone: false,
        shareWebcam: false,
      },
      { webcamsOnlyForModerator: true, lockOnJoin: true },
    ),
  },
  bad_id: {
    enabled: true,
    icon: 'groups',
    name: 'Bad id',
    hint: 'An id outside the pattern',
    preset: preset({ joinMuted: true }),
  },
  'unknown-icon': {
    enabled: true,
    icon: 'rocket',
    name: 'Unknown icon',
    hint: 'An icon outside the registry',
    preset: preset({ joinMuted: true }),
  },
  'too-long-id-for-a-room-mode-entry': {
    enabled: true,
    icon: 'groups',
    name: 'Long id',
    hint: 'An id over 32 characters',
    preset: preset({ joinMuted: true }),
  },
  // Turns into the same data-test as webinar, and comes after it by id.
  'webinar-': {
    enabled: true,
    icon: 'groups',
    name: 'Webinar again',
    hint: 'A data-test another mode has',
    preset: preset({ joinMuted: true }),
  },
  'object-icon': {
    enabled: true,
    icon: 'constructor',
    name: 'Object icon',
    hint: 'An icon named after an Object member',
    preset: preset({ joinMuted: true }),
  },
  'no-icon': {
    enabled: true,
    name: 'No icon',
    hint: 'A mode without an icon',
    preset: preset({ joinMuted: true }),
  },
  'object-setting': {
    enabled: true,
    icon: 'groups',
    name: 'Object setting',
    hint: 'A preset key named after an Object member',
    preset: preset({ joinMuted: true, constructor: true }),
  },
  'number-icon': {
    enabled: true,
    icon: 7,
    name: 'Number icon',
    hint: 'An icon that is not text',
    preset: preset({ joinMuted: true }),
  },
  'no-preset': {
    enabled: true,
    icon: 'groups',
    name: 'No preset',
    hint: 'A mode without a preset',
  },
  'half-automatic': {
    enabled: true,
    icon: 'groups',
    name: 'Half automatic',
    hint: 'automatic without lockOnJoin',
    preset: { editable: { joinMuted: true }, automatic: { webcamsOnlyForModerator: false } },
  },
  'unknown-setting': {
    enabled: true,
    icon: 'groups',
    name: 'Unknown setting',
    hint: 'A preset key no mode knows',
    preset: preset({ joinMuted: true, notASetting: true }),
  },
  // A typo is invalid even with null: the key is checked before null is read.
  'null-typo': {
    enabled: true,
    icon: 'groups',
    name: 'Null typo',
    hint: 'An unknown setting set to null',
    preset: preset({ joinMute: null }),
  },
  'wrong-type': {
    enabled: true,
    icon: 'groups',
    name: 'Wrong type',
    hint: 'A preset value of the wrong type',
    preset: preset({ joinMuted: 'yes' }),
  },
  unnamed: {
    enabled: true,
    icon: 'groups',
    preset: preset({ joinMuted: true }),
  },
  'no-hint': {
    enabled: true,
    icon: 'groups',
    name: 'No hint',
    preset: preset({ joinMuted: true }),
  },
  'blank-name': {
    enabled: true,
    icon: 'groups',
    name: '  ',
    hint: 'A name with only spaces',
    preset: preset({ joinMuted: true }),
  },
  'number-name': {
    enabled: true,
    icon: 'groups',
    name: 42,
    hint: 'A name that is not text',
    preset: preset({ joinMuted: true }),
  },
  'mode-typo': {
    enabeld: true,
    icon: 'groups',
    name: 'Mode typo',
    hint: 'A mode key no mode knows',
    preset: preset({ joinMuted: true }),
  },
  'text-enabled': {
    enabled: 'yes',
    icon: 'groups',
    name: 'Text enabled',
    hint: 'enabled that is not a boolean',
    preset: preset({ joinMuted: true }),
  },
  // Not broken: turned off by its own setting.
  hidden: {
    enabled: false,
    icon: 'groups',
    name: 'Hidden',
    hint: 'Turned off by its own setting',
    preset: preset({ joinMuted: true }),
  },
};

// Keeps enableApolloDevTools on for the probe: this override replaces the default one.
const DECLARED_MODES_INIT_OPTIONS: InitExtraPageOptionsProps = {
  createParameter: CLASS_CREATE_PARAMETER,
  createClientSettingsOverride: {
    public: { app: { enableApolloDevTools: true, preFlight: { roomModes: { modes: DECLARED_MODES } } } },
  },
};

// Two modes on the media locks: lecture takes the microphone and the webcam away from
// viewers, debate leaves them as the room has them. Neither sets joinMuted: a viewer locked on
// join is muted by the microphone lock alone.
const MEDIA_LOCK_MODES: ClientSettingsOverrides = {
  lecture: {
    enabled: true,
    icon: 'co-present',
    name: 'Lecture',
    hint: 'Only moderators share audio and video',
    preset: preset({ joinMuted: false, shareMicrophone: false, shareWebcam: false }),
  },
  debate: {
    enabled: true,
    icon: 'groups',
    name: 'Debate',
    hint: 'Everyone takes part',
    preset: preset({ joinMuted: false }),
  },
};

const mediaLockInitOptions = (createParameter = CLASS_CREATE_PARAMETER): InitExtraPageOptionsProps => ({
  createParameter,
  createClientSettingsOverride: {
    public: { app: { enableApolloDevTools: true, preFlight: { roomModes: { modes: MEDIA_LOCK_MODES } } } },
  },
});

// The room is created without the media locks (CLASS_CREATE_PARAMETER sets neither).
const NO_MEDIA_LOCKS = { disableMic: false, disableCam: false };
const MEDIA_LOCKS = { disableMic: true, disableCam: true };

const MODE_TEST_IDS = ['Class', 'AulaMagna', 'Banca', 'Constructor', 'Webinar'];
const PRE_FLIGHT_CARDS = MODE_TEST_IDS.map((id) => `preFlightRoomMode${id}`);
const SETTINGS_CARDS = MODE_TEST_IDS.map((id) => `settingsRoomMode${id}`);

// The banca preset differs from Class in the whiteboard, from Meeting in the presenter
// policy, and from the room as created in the rest.
const BANCA_APPLIED: RoomSettings = {
  ...CLASS_APPLIED,
  roomMode: 'banca',
  multiUserWhiteboardEnabled: false,
};

const AULA_MAGNA_APPLIED: RoomSettings = {
  ...BANCA_APPLIED,
  roomMode: 'aula-magna',
  disablePublicChat: true,
  webcamsOnlyForModerator: true,
};

const expectCards = async (page: Page, selector: string, expected: string[], message: string) => {
  await expect(async () => {
    const cards = await page.page
      .locator(selector)
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-test')));
    expect(cards, message).toEqual(expected);
  }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
};

// Four modes: Class and Meeting, then the declared ones by id, so the last two cards sit
// low on a phone.
const FOUR_MODES: ClientSettingsOverrides = {
  webinar: {
    enabled: true,
    icon: 'cast-for-education',
    name: 'Webinar',
    hint: 'Speakers present to an audience that watches and asks questions',
    preset: preset({ joinMuted: true, presenterPolicy: 'moderatorOnly' }),
  },
  'thesis-defense': {
    enabled: true,
    icon: 'gavel',
    name: 'Thesis defense',
    hint: 'A committee examines a thesis, then deliberates in private',
    preset: preset({ joinMuted: true, whiteboard: false }),
  },
};

const FOUR_MODES_INIT_OPTIONS: InitExtraPageOptionsProps = {
  createParameter: CLASS_CREATE_PARAMETER,
  createClientSettingsOverride: {
    public: { app: { enableApolloDevTools: true, preFlight: { roomModes: { modes: FOUR_MODES } } } },
  },
};

// Inside the window, with the top and bottom edges not covered by another element, such
// as the pinned bar.
const isFullyShown = (page: Page, selector: string) =>
  page.page.locator(selector).evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) return false;
    const x = box.left + box.width / 2;
    return [box.top + 2, box.bottom - 2].every((y) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && element.contains(hit);
    });
  });

// The pre-flight scrolls as a whole in the phone layout.
const readScroll = (page: Page) => page.page.locator(e.preFlight).evaluate((element) => element.scrollTop);

export class RoomModeConfig extends RoomModePanel {
  // One room with declared modes. The pre-flight and the tab list the same modes, and the
  // declared ones apply their presets. A switch to one names it in the notice.
  async usesDeclaredModes(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('The pre-flight lists the declared modes and drops the broken ones', async () => {
      await this.initModPageWithPanel(page, { ...DECLARED_MODES_INIT_OPTIONS, ...options });
      await hasPanel(this.modPage);
      await expectCards(
        this.modPage,
        e.preFlightRoomModeCard,
        PRE_FLIGHT_CARDS,
        'should list Class, then the valid declared modes by id, without Meeting nor the broken ones',
      );
      const banca = this.modPage.page.locator(e.preFlightRoomModeBanca);
      await expect(banca, 'should name a declared mode from its settings').toContainText('Thesis defense');
      await expect(banca, 'should show the hint of a declared mode').toContainText('A committee examines a thesis');
    });

    await test.step('The summary lists the media locks only for a mode that sets them', async () => {
      await this.modPage.waitAndClick(e.preFlightRoomModeAulaMagna);
      await this.modPage.hasElement(
        e.preFlightRoomModeShareMicrophone,
        'should list the microphone lock of a mode that sets it',
      );
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeShareMicrophone),
        'should list the microphone lock of a mode that sets it, as set',
      ).not.toBeChecked();
      await this.modPage.hasElement(
        e.preFlightRoomModeShareWebcam,
        'should list the webcam lock of a mode that sets it',
      );
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeShareWebcam),
        'should list the webcam lock of a mode that sets it, as set',
      ).not.toBeChecked();
      await this.modPage.waitAndClick(e.preFlightRoomModeBanca);
      await this.modPage.wasRemoved(
        e.preFlightRoomModeShareMicrophone,
        'should not list the microphone lock for a mode that does not set it',
      );
      await this.modPage.wasRemoved(
        e.preFlightRoomModeShareWebcam,
        'should not list the webcam lock for a mode that does not set it',
      );
    });

    await test.step('Start room applies the declared preset', async () => {
      await this.modPage.waitAndClick(e.preFlightRoomModeBanca);
      await startsRoom(this.modPage);
      await ensureProbe(this.modPage);
      // The room opens only after the mode is recorded, so the read below sees it.
      expect(await readRoomSettings(this.modPage), 'should apply the banca preset once the room starts').toEqual(
        BANCA_APPLIED,
      );
    });

    await test.step('The tab lists the same modes and switches to a declared one', async () => {
      await this.initJoinedViewer();
      await recordToasts(this.userPage);

      await openRoomModeTab(this.modPage);
      await expectCards(this.modPage, e.settingsRoomModeCard, SETTINGS_CARDS, 'should list the same modes in the tab');
      await expect(
        this.modPage.page.locator(e.settingsRoomModeBanca),
        'should mark the declared mode the room started with as the current one',
      ).toHaveAttribute('data-current', 'true');

      await this.modPage.waitAndClick(e.settingsRoomModeAulaMagna);
      await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
      await this.modPage.wasRemoved(e.settingsRoomModePanel, 'should close the settings once the mode is changed');
      await expectRoomMode(this.modPage, 'aula-magna', 'should record the declared mode picked in the tab');
      expect(await readRoomSettings(this.modPage), 'should apply the aula magna preset').toEqual(AULA_MAGNA_APPLIED);
      await expect
        .poll(() => readLockSettings(this.modPage), {
          message: 'should take the microphone and the webcam away from viewers',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toMatchObject({ disableMic: true, disableCam: true });
      await expectOneRoomModeNotice(
        this.userPage,
        "Teacher's {main} hall",
        'should name the declared mode in the notice',
      );
    });
  }

  // A viewer locked on join shares the microphone and the webcam in a debate. A change to
  // the lecture mutes them and stops the webcam, and a viewer joining then gets neither;
  // back to the debate, the room gets the locks it was created with.
  async locksViewersInTheRoom(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('A viewer joins a debate with the microphone and the webcam on', async () => {
      await this.initModPageWithPanel(page, { ...mediaLockInitOptions(), ...options });
      await this.modPage.waitAndClick(e.preFlightRoomModeDebate);
      await startsRoom(this.modPage);
      await ensureProbe(this.modPage);
      await expect
        .poll(() => readLockSettings(this.modPage), {
          message: 'should leave the media locks as the room was created, locking viewers on join',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toMatchObject({ ...NO_MEDIA_LOCKS, lockOnJoin: true });

      await this.initUserPageWithPreFlight();
      await this.enableCamera();
      await this.confirmJoin();
      await this.userPage.hasElement(e.muteMicButton, 'should join the audio unmuted', ELEMENT_WAIT_LONGER_TIME);
      await this.userPage.hasElement(
        e.leaveVideo,
        'should share the webcam picked in the pre-flight',
        VIDEO_LOADING_WAIT_TIME,
      );
    });

    await test.step('The lecture mutes the viewer and stops the webcam', async () => {
      await openRoomModeTab(this.modPage);
      await this.modPage.waitAndClick(e.settingsRoomModeLecture);
      await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
      await expectRoomMode(this.modPage, 'lecture', 'should record the lecture picked in the tab');
      await expect
        .poll(() => readLockSettings(this.modPage), {
          message: 'should take the microphone and the webcam away from viewers',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toMatchObject(MEDIA_LOCKS);
      await this.userPage.hasElement(e.unmuteMicButton, 'should mute the locked viewer', ELEMENT_WAIT_LONGER_TIME);
      await this.userPage.wasRemoved(
        e.leaveVideo,
        'should stop the webcam of the locked viewer',
        VIDEO_LOADING_WAIT_TIME,
      );
      await expect(
        this.userPage.page.locator(e.unmuteMicButton),
        'should not let the locked viewer unmute',
      ).toBeDisabled();
      await expect(
        this.userPage.page.locator(e.joinVideo),
        'should not let the locked viewer share the webcam',
      ).toBeDisabled();
    });

    await test.step('A viewer joining the lecture joins muted, with no webcam', async () => {
      await this.closeAttendee();
      await this.initUserPageWithPreFlight();
      await this.enableCamera();
      await this.confirmJoin();
      await this.userPage.hasElement(
        e.unmuteMicButton,
        'should join the locked viewer muted',
        ELEMENT_WAIT_LONGER_TIME,
      );
      await expect(
        this.userPage.page.locator(e.joinVideo),
        'should not share the webcam picked in the pre-flight of a locked viewer',
      ).toBeDisabled();
      await this.userPage.wasRemoved(e.leaveVideo, 'should not share the webcam of the locked viewer');
    });

    await test.step('Back to the debate, the room gets the locks it was created with', async () => {
      await openRoomModeTab(this.modPage);
      await this.modPage.waitAndClick(e.settingsRoomModeDebate);
      await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
      await expectRoomMode(this.modPage, 'debate', 'should record the debate picked in the tab');
      await expect
        .poll(() => readLockSettings(this.modPage), {
          message: 'should bring back the media locks the room was created with',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toMatchObject(NO_MEDIA_LOCKS);
      await this.userPage.waitAndClick(e.unmuteMicButton);
      await this.userPage.hasElement(e.muteMicButton, 'should let the viewer unmute again', ELEMENT_WAIT_LONGER_TIME);
      // Not Page.shareWebcam: the moderator's avatar tile in the grid carries its webcamConnecting id.
      await this.userPage.waitAndClick(e.joinVideo);
      await this.userPage.waitAndClick(e.startSharingWebcam, VIDEO_LOADING_WAIT_TIME);
      await this.userPage.hasElement(
        e.leaveVideo,
        'should let the viewer share the webcam again',
        VIDEO_LOADING_WAIT_TIME,
      );
    });
  }

  // A lock switch edited in the pre-flight wins over the preset.
  async appliesMediaLocksAsEdited(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, { ...mediaLockInitOptions(), ...options });
    await this.modPage.waitAndClick(e.preFlightRoomModeLecture);
    await this.modPage.page.locator(e.preFlightRoomModeShareWebcam).check();
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    await expect
      .poll(() => readLockSettings(this.modPage), {
        message: 'should lock the microphone as preset and leave the webcam as edited',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toMatchObject({ disableMic: true, disableCam: false });
  }

  // A room created with lock settings disabled lists no media lock and sends none.
  async leavesMediaLocksOutWhenDisabled(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, {
      ...mediaLockInitOptions(`${CLASS_CREATE_PARAMETER}&disabledFeatures=lockSettings`),
      ...options,
    });
    await this.modPage.waitAndClick(e.preFlightRoomModeLecture);
    await this.modPage.hasElement(e.preFlightRoomModeJoinMuted, 'should list the settings the lecture applies');
    await this.modPage.wasRemoved(e.preFlightRoomModeShareMicrophone, 'should leave the microphone lock out');
    await this.modPage.wasRemoved(e.preFlightRoomModeShareWebcam, 'should leave the webcam lock out');
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    await expect
      .poll(() => readLockSettings(this.modPage), {
        message: 'should not lock the media of a room with lock settings disabled',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toMatchObject(NO_MEDIA_LOCKS);
  }

  // Every mode turned off: the moderator gets neither the panel nor the tab, as with the
  // room modes setting off.
  async hidesPanelWithoutModes(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, {
      createParameter: CLASS_CREATE_PARAMETER,
      createClientSettingsOverride: {
        public: {
          app: {
            enableApolloDevTools: true,
            preFlight: { roomModes: { modes: { class: { enabled: false }, meeting: { enabled: false } } } },
          },
        },
      },
      ...options,
    });
    await hasNoPanel(this.modPage, 'should not display the room mode panel when every mode is turned off');
    await startsRoom(this.modPage);
    await this.modPage.waitAndClick(e.settingsSidebarButton);
    await this.modPage.hasElement(e.notificationsTab, 'should open the settings');
    expect(
      await this.modPage.checkElement(e.settingsRoomModeTab),
      'should not offer the room modes tab when every mode is turned off',
    ).toBeFalsy();
  }

  async showsSummaryOfPickWithFourModes(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('A tap on a low card on a phone brings its summary up above the pinned bar', async () => {
      await page.setViewportSize(PHONE_VIEWPORT);
      await this.initModPageWithPanel(page, { ...FOUR_MODES_INIT_OPTIONS, ...options });
      await this.modPage.waitAndClick(e.preFlightRoomModeTab);
      await expectCards(
        this.modPage,
        e.preFlightRoomModeCard,
        ['Class', 'Meeting', 'ThesisDefense', 'Webinar'].map((id) => `preFlightRoomMode${id}`),
        'should list Class, Meeting and the two declared modes by id',
      );
      await this.modPage.waitAndClick(e.preFlightRoomModeThesisDefense);
      await expect
        .poll(() => isFullyShown(this.modPage, e.preFlightRoomModeSelected), {
          message: 'should show the picked mode at the top of its summary, clear of the pinned bar',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBe(true);
    });

    await test.step('A pick with the arrow keys keeps the focused card in view', async () => {
      await this.modPage.page.locator(e.preFlightRoomModeThesisDefense).focus();
      await this.modPage.page.keyboard.press('ArrowUp');
      await this.modPage.page.keyboard.press('ArrowUp');
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeClass),
        'should move the pick with the arrow keys',
      ).toHaveAttribute('aria-checked', 'true');
      await expect(
        this.modPage.page.locator(e.preFlightRoomModeClass),
        'should move the focus with the pick',
      ).toBeFocused();
      await expect
        .poll(() => isFullyShown(this.modPage, e.preFlightRoomModeClass), {
          message: 'should keep the focused card on screen',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBe(true);
    });

    await test.step('A pick with Enter keeps the screen where it is', async () => {
      await this.modPage.page.locator(e.preFlight).evaluate((element) => element.scrollTo({ top: 0 }));
      const card = this.modPage.page.locator(e.preFlightRoomModeThesisDefense);
      await card.focus();
      const before = await readScroll(this.modPage);
      expect(
        await isFullyShown(this.modPage, e.preFlightRoomModeSelected),
        'should start with the summary under the pinned bar',
      ).toBe(false);
      await this.modPage.page.keyboard.press('Enter');
      await expect(card, 'should pick the focused card with Enter').toHaveAttribute('aria-checked', 'true');
      // Nothing is expected to move, so the scroll is read after a quiet spell long
      // enough for a smooth scroll to have started.
      await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
      expect(await readScroll(this.modPage), 'should not scroll to the summary on a pick with Enter').toBe(before);
    });

    await test.step('A tablet with the summary already in view does not scroll', async () => {
      const tablet = await this.newPageForNextRoom();
      await tablet.setViewportSize(TABLET_VIEWPORT);
      await this.initModPageWithPanel(tablet, { ...FOUR_MODES_INIT_OPTIONS, ...options });
      await this.modPage.waitAndClick(e.preFlightRoomModeTab);
      const before = await readScroll(this.modPage);
      await this.modPage.waitAndClick(e.preFlightRoomModeThesisDefense);
      await this.modPage.hasElement(e.preFlightRoomModeSelected, 'should show the summary of the picked mode');
      expect(
        await isFullyShown(this.modPage, e.preFlightRoomModeSelected),
        'should show the picked mode on the tablet without scrolling to it',
      ).toBe(true);
      // Read after a quiet spell, as in the Enter step. This guards the outcome only:
      // scrolling to an element already in view is a no-op, so no client change makes it fail.
      await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
      expect(await readScroll(this.modPage), 'should leave the tablet scrolled where it was').toBe(before);
    });
  }
}
