import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import { ALL_ALLOWED, expectRoomConfig } from './roomConfig';
import { expectRecording } from './roomConfigRecording';
import { openRoomModeTab } from './roomMode';
import { hasPanel, startsRoom } from './roomModePanel';
import { RECORDING_ROOM_CREATE_PARAMETER } from './roomModeSummary';
import { RoomModeSwitch } from './roomModeSwitch';
import { NO_PRE_FLIGHT_INIT_OPTIONS, PRE_FLIGHT_CREATE_PARAMETER } from './util';

type PlaywrightPage = Parameters<RoomModeSwitch['initModPage']>[0];

// The room's features, one switch each, in the pre-flight's summary and in the tab's.
const FEATURES = ['VirtualBackgrounds', 'Reactions', 'RaiseHand', 'Polls', 'BreakoutRooms', 'Recording'] as const;
type Feature = (typeof FEATURES)[number];

const preFlightSwitch = (feature: Feature) => e[`preFlightRoomMode${feature}`];
const tabSwitch = (feature: Feature) => e[`settingsRoomMode${feature}`];

// Turned off at create: polls, virtual backgrounds and, with no record=true, recording.
// Quizzes stay on: with polls off the server refuses them too, so the Polls switch
// (polls and quizzes) is not offered for them alone.
const CREATE_DISABLED_PARAMETER = `${PRE_FLIGHT_CREATE_PARAMETER}&disabledFeatures=polls,virtualBackgrounds`;
const OFFERED: Feature[] = ['Reactions', 'RaiseHand', 'BreakoutRooms'];
const HIDDEN: Feature[] = ['Polls', 'VirtualBackgrounds', 'Recording'];
// Recording starts on its own: every feature but the recording switch.
const OFFERED_WITH_AUTO_START = FEATURES.filter((feature) => feature !== 'Recording');

export class RoomModeRoomConfig extends RoomModeSwitch {
  private async expectSwitches(
    selector: (feature: Feature) => string,
    where: string,
    { offered = OFFERED, hidden = HIDDEN }: { offered?: Feature[]; hidden?: Feature[] } = {},
  ) {
    // Each one is offered as a switch, before anything about the others is read.
    for (const feature of offered) {
      // eslint-disable-next-line no-await-in-loop
      await expect(this.modPage.page.locator(selector(feature)), `should offer ${feature} in ${where}`).toBeEnabled();
    }
    for (const feature of hidden) {
      // eslint-disable-next-line no-await-in-loop
      await expect(
        this.modPage.page.locator(selector(feature)),
        `should not offer ${feature}, as the create left it, in ${where}`,
      ).toHaveCount(0);
    }
  }

  // @ci: features turned off in the pre-flight's summary are applied once the room starts.
  async appliesFeaturesFromPreFlight(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, { createParameter: RECORDING_ROOM_CREATE_PARAMETER, ...options });
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightRoomModeClass);
    await this.modPage.hasElement(e.preFlightRoomModeSummary, 'should show the class summary');
    // Class sets none of them: each starts as the room has it, allowed.
    for (const feature of FEATURES) {
      // eslint-disable-next-line no-await-in-loop
      await expect(
        this.modPage.page.locator(preFlightSwitch(feature)),
        `should offer ${feature} on, as the room has it`,
      ).toBeChecked();
    }

    await this.modPage.page.locator(e.preFlightRoomModeReactions).uncheck();
    await this.modPage.page.locator(e.preFlightRoomModeRaiseHand).uncheck();
    await expect(
      this.modPage.page.locator(e.preFlightRoomModeReactions),
      'should turn reactions off',
    ).not.toBeChecked();
    await expect(
      this.modPage.page.locator(e.preFlightRoomModeRaiseHand),
      'should turn raise hand off',
    ).not.toBeChecked();
    await startsRoom(this.modPage);

    await expectRoomConfig(
      this.modPage,
      { ...ALL_ALLOWED, userReactions: false, reactions: false, raiseHand: false },
      'should apply the features turned off in the pre-flight',
    );
    await this.initUserPage(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    // The actions bar is there, so what it leaves out is gone, not still loading.
    await this.userPage.hasElement(e.joinVideo, 'should show the viewer the actions bar');
    await this.userPage.wasRemoved(e.raiseHandBtn, 'should not offer raise hand to the viewer');
    await this.userPage.wasRemoved(e.reactionsButton, 'should not offer reactions to the viewer');
  }

  // What the create turned off is not offered, in the pre-flight or in the tab. The tab
  // keeps only auto-start as fixed for the session.
  async hidesFeaturesOffAtCreate(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPageWithPanel(page, { createParameter: CREATE_DISABLED_PARAMETER, ...options });
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightRoomModeClass);
    await this.modPage.hasElement(e.preFlightRoomModeSummary, 'should show the class summary');
    await this.expectSwitches(preFlightSwitch, 'the pre-flight');
    await startsRoom(this.modPage);

    await openRoomModeTab(this.modPage);
    await this.modPage.waitAndClick(e.settingsRoomModeEditClass);
    await this.modPage.hasElement(e.settingsRoomModeSummary, "should open the class mode's summary");
    await this.expectSwitches(tabSwitch, 'the tab');
    await expect(
      this.modPage.page.locator(e.settingsRoomModeFixedAutoStartRecording),
      'should show auto-start as fixed for the session',
    ).toBeDisabled();
    await expect(
      this.modPage.page.locator(e.settingsRoomModeFixedSetting),
      'should list only auto-start as fixed for the session',
    ).toHaveCount(1);
  }

  // In a room that records on its own the recording switch is not offered, in the
  // pre-flight or in the tab, and a mode leaves the recording running.
  async hidesRecordingWithAutoStart(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const switches = { offered: OFFERED_WITH_AUTO_START, hidden: ['Recording'] as Feature[] };
    await this.initModPageWithPanel(page, {
      createParameter: `${RECORDING_ROOM_CREATE_PARAMETER}&autoStartRecording=true`,
      ...options,
    });
    await hasPanel(this.modPage);
    await this.modPage.waitAndClick(e.preFlightRoomModeClass);
    await this.modPage.hasElement(e.preFlightRoomModeSummary, 'should show the class summary');
    await this.expectSwitches(preFlightSwitch, 'the pre-flight', switches);
    await startsRoom(this.modPage);
    await expectRecording(this.modPage, true, 'should record on its own once the room starts');

    await openRoomModeTab(this.modPage);
    await this.modPage.waitAndClick(e.settingsRoomModeEditClass);
    await this.modPage.hasElement(e.settingsRoomModeSummary, "should open the class mode's summary");
    await this.expectSwitches(tabSwitch, 'the tab', switches);
    await expect(
      this.modPage.page.locator(e.settingsRoomModeFixedAutoStartRecording),
      'should show auto-start on, as fixed for the session',
    ).toBeChecked();

    await this.modPage.page.locator(e.settingsRoomModeRaiseHand).uncheck();
    await this.modPage.waitAndClick(e.settingsRoomModeApplyChangesButton);
    await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
    await this.modPage.wasRemoved(e.settingsRoomModePanel, 'should close the settings once the change is applied');
    await expectRoomConfig(
      this.modPage,
      { ...ALL_ALLOWED, raiseHand: false },
      'should change the feature and leave the recording key alone',
    );
    await expectRecording(this.modPage, true, 'should keep recording after the change');
  }

  // A feature turned off from the tab is applied with the mode change, and turned on again.
  async switchesFeatureFromTab(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.startsClass(page, options);
    await this.modPage.hasElement(e.breakoutRoomSidebarButton, 'should offer breakout rooms before the change');

    const applyFromTab = async (on: boolean) => {
      await openRoomModeTab(this.modPage);
      await this.modPage.waitAndClick(e.settingsRoomModeEditClass);
      const breakoutRooms = this.modPage.page.locator(e.settingsRoomModeBreakoutRooms);
      // The switch shows what the room has now.
      await expect(breakoutRooms, 'should show breakout rooms as the room has them').toBeChecked({ checked: !on });
      await breakoutRooms.setChecked(on);
      await this.modPage.waitAndClick(e.settingsRoomModeApplyChangesButton);
      await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
      await this.modPage.wasRemoved(e.settingsRoomModePanel, 'should close the settings once the change is applied');
      await expectRoomConfig(
        this.modPage,
        { ...ALL_ALLOWED, breakoutRooms: on },
        `should turn breakout rooms ${on ? 'on' : 'off'} from the tab`,
      );
    };

    await applyFromTab(false);
    await this.modPage.wasRemoved(
      e.breakoutRoomSidebarButton,
      'should not offer breakout rooms once turned off',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await applyFromTab(true);
    await this.modPage.hasElement(
      e.breakoutRoomSidebarButton,
      'should offer breakout rooms again once turned on',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }
}
