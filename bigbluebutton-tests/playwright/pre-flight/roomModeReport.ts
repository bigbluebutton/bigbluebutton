import { expect, Page as PlaywrightPage, test } from '@playwright/test';

import { field, queryDocument, runQuery } from '../core/apolloProbe';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getApiCallUrl } from '../core/helpers';
import { Page } from '../core/page';
import {
  canReadRecordedEvents,
  readArchivedEvents,
  readRecordedEvents,
  type RecordedEvent,
} from '../core/recordedEvents';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import {
  CLASS_CREATE_PARAMETER,
  CLASS_ROOM_AS_CREATED,
  ensureProbe,
  expectRoomMode,
  expectRoomModeRefusedWhenDisabled,
  openRoomModeTab,
  readRoomSettings,
  switchToMeeting,
} from './roomMode';
import { applyRoomMode, MEETING_APPLIED, MODE_IN_USE_NOTICE, MODE_SET_NOTICE } from './roomModeApply';
import { hasNoPanel, reloadsIntoRoom, startsRoom } from './roomModePanel';
import { expectRoomSettings, readLockSettings, RoomModeSwitch } from './roomModeSwitch';
import {
  NO_PRE_FLIGHT_INIT_OPTIONS,
  PRE_FLIGHT_DISABLED_CREATE_PARAMETER,
  ROOM_MODE_PANEL_INIT_OPTIONS,
  ROOM_MODES_DISABLED_CREATE_PARAMETER,
} from './util';

const ROOM_CONFIGURED_EVENT = 'RoomConfiguredEvent';

const IDS_QUERY = queryDocument([field('user_current', [field('userId'), field('meeting', [field('meetingId')])])]);

interface Ids {
  userId: string;
  meetingId: string;
}

// The internal ids the server records events under.
const readIds = async (page: Page): Promise<Ids> => {
  const data = await runQuery(page.page, IDS_QUERY);
  const rows = data.user_current as { userId: string; meeting: { meetingId: string } }[];
  if (!rows?.length) throw new Error('user_current returned no rows');
  return { userId: rows[0].userId, meetingId: rows[0].meeting.meetingId };
};

// The runtime switch the record carries, read the way the client reads it.
const ROOM_CONFIG_QUERY = queryDocument([field('meeting', [field('roomConfig')])]);

const readRoomConfig = async (page: Page) => {
  const data = await runQuery(page.page, ROOM_CONFIG_QUERY);
  const rows = data.meeting as { roomConfig: Record<string, boolean> }[];
  if (!rows?.length) throw new Error('meeting returned no rows');
  return rows[0].roomConfig;
};

// The settings a room mode controls, read the way the client reads them, in the shape
// the room keeps its creation values in (meeting.roomBaseSettings).
const readModeSettings = async (page: Page) => {
  // The probe's read carries Apollo's __typename, which is not a setting.
  const lockSettings = Object.fromEntries(
    Object.entries(await readLockSettings(page)).filter(([key]) => key !== '__typename'),
  );
  const room = await readRoomSettings(page);
  return {
    lockSettings,
    usersPolicies: {
      webcamsOnlyForModerator: room.webcamsOnlyForModerator,
      guestPolicy: room.guestPolicy,
      multiUserWhiteboardEnabled: room.multiUserWhiteboardEnabled,
    },
    voiceSettings: { muteOnStart: room.muteOnStart },
    roomConfig: await readRoomConfig(page),
  };
};

// The room keeps its events without being recorded: the path that api.md promises the
// event for besides record=true, which the class room is created with otherwise.
const KEEP_EVENTS_CREATE_PARAMETER = [
  ...CLASS_CREATE_PARAMETER.split('&').filter((parameter) => parameter !== 'record=true'),
  'meetingKeepEvents=true',
].join('&');

const READ_EVENTS_SKIP_REASON =
  "requires the server's Redis on the test host (redis-cli), as in CI: the meeting's recorded events are read from it";

const roomConfiguredEvents = (events: RecordedEvent[]) =>
  events.filter(({ eventName }) => eventName === ROOM_CONFIGURED_EVENT);

const readRoomConfigured = (meetingId: string) => roomConfiguredEvents(readRecordedEvents(meetingId) ?? []);

const expectRoomConfiguredCount = async (meetingId: string, count: number, message: string) => {
  await expect(() => {
    expect(readRoomConfigured(meetingId), message).toHaveLength(count);
  }).toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
};

const ROOM_CONFIGURED_SAMPLE_INTERVAL = 250;

// A mode applied again lands within the applier's deadline, so the absence of a new
// record is checked by sampling across that window.
const expectRoomConfiguredCountStable = async (page: Page, meetingId: string, count: number, message: string) => {
  const start = Date.now();
  while (Date.now() - start < ELEMENT_WAIT_EXTRA_LONG_TIME) {
    expect(readRoomConfigured(meetingId), message).toHaveLength(count);
    // eslint-disable-next-line no-await-in-loop
    await page.page.waitForTimeout(ROOM_CONFIGURED_SAMPLE_INTERVAL);
  }
};

const expectRecordedAs = (event: RecordedEvent, expected: { roomMode: string; userId: string; meetingId: string }) => {
  expect(event.roomMode, 'should record the mode').toBe(expected.roomMode);
  expect(event.userId, 'should record who applied the mode').toBe(expected.userId);
  expect(event.meetingId, 'should record the meeting').toBe(expected.meetingId);
};

export class RoomModeReport extends RoomModeSwitch {
  // A room created with room modes or the pre-flight disabled refuses a mode set
  // straight through the API: it keeps no mode and records no apply.
  async refusesModeWhenCreateDisablesIt(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('Refused in a room created with room modes disabled', async () => {
      await this.initModPageWithPanel(page, {
        createParameter: `${ROOM_MODES_DISABLED_CREATE_PARAMETER}&meetingKeepEvents=true`,
        ...options,
      });
      await ensureProbe(this.modPage);
      await hasNoPanel(
        this.modPage,
        'should not display the room mode panel in a room created with room modes disabled',
      );
      await startsRoom(this.modPage);
      await this.refusesModeAndRecordsNone('room modes');
    });

    // The room modes need the pre-flight, so turning it off takes them away too.
    await test.step('Refused in a room created with the pre-flight disabled', async () => {
      await this.initModPage(await this.newPageForNextRoom(), {
        ...ROOM_MODE_PANEL_INIT_OPTIONS,
        createParameter: `${PRE_FLIGHT_DISABLED_CREATE_PARAMETER}&meetingKeepEvents=true`,
        ...options,
      });
      await this.modPage.hasElement(
        e.layoutContainer,
        'should join the meeting without the pre-flight',
        ELEMENT_WAIT_EXTRA_LONG_TIME,
      );
      await ensureProbe(this.modPage);
      await this.refusesModeAndRecordsNone('the pre-flight');
    });
  }

  private async refusesModeAndRecordsNone(disabled: string) {
    const { meetingId } = await readIds(this.modPage);
    const events = readRecordedEvents(meetingId);
    test.skip(!events, READ_EVENTS_SKIP_REASON);
    expect(
      events?.some(({ eventName }) => eventName === 'ParticipantJoinEvent'),
      "should record the meeting's events, the moderator's join among them",
    ).toBe(true);

    await expectRoomModeRefusedWhenDisabled(this.modPage, disabled);
    await expectRoomConfiguredCountStable(
      this.modPage,
      meetingId,
      0,
      `should record no room mode apply in a room created with ${disabled} disabled`,
    );
  }

  // Class started from the pre-flight, on a server whose recorded events the test can read.
  private async startsClassWithRecordedEvents(page: PlaywrightPage, options: InitExtraPageOptionsProps) {
    const startedAt = Date.now();
    await this.startsClass(page, { createParameter: KEEP_EVENTS_CREATE_PARAMETER, ...options });
    const ids = await readIds(this.modPage);
    // Skipped only without the server's Redis: a meeting missing from it is the
    // regression this spec is here to catch.
    test.skip(!canReadRecordedEvents(), READ_EVENTS_SKIP_REASON);
    const events = readRecordedEvents(ids.meetingId);
    expect(events, "should keep the meeting's events in the server's Redis").toBeDefined();
    expect(
      events?.some(({ eventName }) => eventName === 'ParticipantJoinEvent'),
      "should record the meeting's events, the moderator's join among them",
    ).toBe(true);
    return { ...ids, startedAt };
  }

  // Each apply is recorded once: from the pre-flight, a change in the Room modes tab, and
  // the same mode applied again there with an edit.
  async recordsEveryApply(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const { userId, meetingId, startedAt } = await this.startsClassWithRecordedEvents(page, options);
    let classSettings: Awaited<ReturnType<typeof readModeSettings>>;

    await test.step('applying a mode records it, with its settings', async () => {
      await expectRoomConfiguredCount(meetingId, 1, 'should record the applied mode');
      const [event] = readRoomConfigured(meetingId);
      expectRecordedAs(event, { roomMode: 'class', userId, meetingId });
      classSettings = await readModeSettings(this.modPage);
      expect(JSON.parse(event.settings), 'should record the settings the class mode applied').toEqual(classSettings);
      expect(Number(event.timestampUTC), 'should record when the mode was applied').toBeGreaterThanOrEqual(startedAt);
      expect(Number(event.timestampUTC), 'should record when the mode was applied').toBeLessThanOrEqual(Date.now());
    });

    await test.step('changing the mode records it again', async () => {
      await switchToMeeting(this.modPage);
      await expectRoomSettings(this.modPage, MEETING_APPLIED, 'should apply the meeting preset');
      await expectRoomConfiguredCount(meetingId, 2, 'should record the changed mode');
      const [first, second] = readRoomConfigured(meetingId);
      expect(JSON.parse(first.settings), 'should keep the class record as it was').toEqual(classSettings);
      expectRecordedAs(second, { roomMode: 'meeting', userId, meetingId });
      expect(JSON.parse(second.settings), 'should record the settings the meeting mode applied').toEqual(
        await readModeSettings(this.modPage),
      );
    });

    await test.step('applying the same mode with an edit records it again', async () => {
      await openRoomModeTab(this.modPage);
      await this.modPage.waitAndClick(e.settingsRoomModeMeeting);
      await this.modPage.waitAndClick(e.settingsRoomModeEditMeeting);
      await this.modPage.hasElement(e.settingsRoomModeSummary, "should open the meeting mode's summary");
      await this.modPage.page.locator(e.settingsRoomModeWhiteboard).check();
      await this.modPage.waitAndClick(e.settingsRoomModeApplyChangesButton);
      await this.modPage.wasRemoved(e.settingsRoomModeSummary, 'should go back to the modes once the edits are kept');
      await this.modPage.waitAndClick(e.settingsRoomModeChangeButton);
      await this.modPage.wasRemoved(e.settingsRoomModePanel, 'should close the settings once the mode is applied');
      await expectRoomSettings(
        this.modPage,
        { ...MEETING_APPLIED, multiUserWhiteboardEnabled: true },
        'should apply the meeting mode again with the whiteboard as edited',
      );
      await expectRoomConfiguredCount(meetingId, 3, 'should record the mode applied again');
      const [, , third] = readRoomConfigured(meetingId);
      expectRecordedAs(third, { roomMode: 'meeting', userId, meetingId });
      expect(JSON.parse(third.settings), 'should record the whiteboard as edited').toEqual(
        await readModeSettings(this.modPage),
      );
    });

    await expectRoomConfiguredCountStable(this.modPage, meetingId, 3, 'should record each apply once');
  }

  // Nothing is applied again on a reload or when a second moderator joins, and the record
  // stays with the meeting's events once it ends: in Redis until the recording is archived,
  // then in the archived events.xml.
  async keepsTheRecordAsItIs(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const { meetingId } = await this.startsClassWithRecordedEvents(page, options);
    await expectRoomConfiguredCount(meetingId, 1, 'should record the applied mode');

    await test.step('a reload or a second moderator records nothing', async () => {
      await reloadsIntoRoom(this.modPage);
      await ensureProbe(this.modPage);
      await expectRoomMode(this.modPage, 'class', 'should keep the class mode after a reload');
      // Through the pre-flight with the room mode panel on, the way a moderator arrives.
      await this.initModPage2(this.context, ROOM_MODE_PANEL_INIT_OPTIONS);
      await this.modPage2.hasElement(e.preFlight, 'should display the pre-flight', ELEMENT_WAIT_EXTRA_LONG_TIME);
      await hasNoPanel(this.modPage2, 'should not offer the room mode panel in a room that has a mode');
      await this.modPage2.waitAndClick(e.preFlightJoinButton);
      await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
      await expectRoomConfiguredCountStable(
        this.modPage,
        meetingId,
        1,
        'should record nothing more after a reload and a second moderator',
      );
    });

    await test.step("the record stays in the meeting's events after the end", async () => {
      const end = await this.modPage.page.request.get(getApiCallUrl('end', { meetingID: this.modPage.meetingId }));
      expect(end.ok(), 'should end the meeting').toBe(true);
      await this.modPage.hasElement(e.meetingEndedModal, 'should end the meeting', ELEMENT_WAIT_LONGER_TIME);
      await expect(() => {
        const events = readRecordedEvents(meetingId) ?? readArchivedEvents(meetingId);
        expect(
          events?.some(({ eventName }) => eventName === 'EndAndKickAllEvent'),
          "should read the meeting's events from after the end",
        ).toBe(true);
        expect(
          roomConfiguredEvents(events ?? []).map(({ roomMode }) => roomMode),
          "should keep the applied mode in the meeting's events",
        ).toEqual(['class']);
      }).toPass({ timeout: ELEMENT_WAIT_TIME });
    });
  }

  // Two moderators claim a room that has no mode. The first claim is applied and recorded; the
  // second changes nothing, records nothing, and its moderator is told. Sent one after the
  // other, the claims reach akka in that order.
  //
  // The second claim asks for another mode, or for the one the first claim set. For the
  // same one, the moderator is told the mode is in use.
  async recordsOnlyTheWinningClaim(
    page: PlaywrightPage,
    options: InitExtraPageOptionsProps = {},
    secondMode: 'meeting' | 'class' = 'meeting',
  ) {
    await this.initModPageWithPanel(page, { createParameter: KEEP_EVENTS_CREATE_PARAMETER, ...options });
    await startsRoom(this.modPage);
    await ensureProbe(this.modPage);
    await expectRoomMode(this.modPage, '', 'should start the room with no mode');
    const { userId, meetingId } = await readIds(this.modPage);
    test.skip(!readRecordedEvents(meetingId), READ_EVENTS_SKIP_REASON);
    await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
    await this.modPage2.waitForSelector(e.layoutContainer, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await ensureProbe(this.modPage2);

    const first = await applyRoomMode(this.modPage, 'class', { muteOnStart: true }, '');
    expect(first.errors, 'should take the first claim').toEqual([]);
    const second = await applyRoomMode(this.modPage2, secondMode, { multiUserWhiteboard: true }, '');
    expect(second.errors, 'should take the second claim, which only the server can refuse').toEqual([]);

    await expectRoomMode(this.modPage, 'class', 'should apply the first claim');
    const [notice, otherNotice] =
      secondMode === 'class' ? [MODE_IN_USE_NOTICE, MODE_SET_NOTICE] : [MODE_SET_NOTICE, MODE_IN_USE_NOTICE];
    await this.modPage2.hasText(
      e.toastContainer,
      notice,
      'should tell the moderator whose claim lost why',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(
      this.modPage2.page.locator(e.toastContainer, { hasText: otherNotice }),
      'should give only the notice for the mode that won',
    ).toHaveCount(0);
    await expectRoomConfiguredCountStable(this.modPage, meetingId, 1, 'should record only the claim that won');
    expectRecordedAs(readRoomConfigured(meetingId)[0], { roomMode: 'class', userId, meetingId });
    expect(
      await readRoomSettings(this.modPage),
      'should keep the settings of the first claim, none of the second',
    ).toEqual({ ...CLASS_ROOM_AS_CREATED, roomMode: 'class', muteOnStart: true });
  }
}
