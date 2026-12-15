import { expect, Page as PlaywrightPage, test } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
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
import { hasNoPanel, hasPanel, RoomModePanel, startsRoom } from './roomModePanel';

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
    preset: preset(
      { joinMuted: true, publicChat: false, presenterPolicy: 'requireApproval', whiteboard: false },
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
      await expectOneRoomModeNotice(
        this.userPage,
        "Teacher's {main} hall",
        'should name the declared mode in the notice',
      );
    });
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
}
