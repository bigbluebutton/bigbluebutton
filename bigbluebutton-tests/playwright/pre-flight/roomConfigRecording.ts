import { expect, test } from '@playwright/test';

import { breakoutRoomCreateVariables, sendBreakoutRoomCreate } from '../api/breakout';
import { Create } from '../breakout/create';
import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { readRows, sendMutation, waitForServerToCatchUp } from '../core/graphql';
import { Page } from '../core/page';
import { getDefaultLocaleValue } from '../core/util';
import { hasHiddenRecordingControl, RECORDING_CONTROL } from '../parameters/recordingParameters';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import { PreFlight } from './preFlight';
import { ALL_ALLOWED, applyTestRoomMode, expectRoomConfig, setRoomConfig } from './roomConfig';
import { NO_PRE_FLIGHT_INIT_OPTIONS, PRE_FLIGHT_CREATE_PARAMETER } from './util';

type PlaywrightPage = Parameters<PreFlight['initModPage']>[0];

// A recorded room where moderators may start and stop the recording (the suite's default
// for allowStartStopRecording and autoStartRecording=false).
const RECORDED_CREATE_PARAMETER = `${PRE_FLIGHT_CREATE_PARAMETER}&record=true`;

const SET_RECORDING =
  'mutation SetRecording($recording: Boolean!) { meetingRecordingSetStatus(recording: $recording) }';
const RECORDING = 'subscription { meeting_recording { isRecording } }';
const RECORDING_POLICIES = 'subscription { meeting_recordingPolicies { record allowStartStopRecording } }';

const RECORDING_OFF = { ...ALL_ALLOWED, allowStartStopRecording: false };

// A room that never recorded has no meeting_recording row.
const isRecording = async (page: Page) =>
  (await readRows<{ isRecording: boolean }>(page, RECORDING, 'meeting_recording'))[0]?.isRecording ?? false;

const setRecording = (page: Page, recording: boolean) =>
  sendMutation(page, SET_RECORDING, 'meetingRecordingSetStatus', { recording });

const expectRecording = async (page: Page, recording: boolean, message: string) => {
  await expect.poll(() => isRecording(page), { timeout: ELEMENT_WAIT_LONGER_TIME, message }).toBe(recording);
};

// Akka drops a recording request it refuses without answering, so its absence is checked
// once a later request from the same meeting was handled.
const expectRefusedRecording = async (page: Page, message: string) => {
  await setRecording(page, true);
  await waitForServerToCatchUp(page);
  expect(await isRecording(page), message).toBe(false);
};

const expectRecordingStable = async (page: Page, recording: boolean, message: string) => {
  const start = Date.now();
  while (Date.now() - start < ELEMENT_WAIT_TIME) {
    // eslint-disable-next-line no-await-in-loop
    expect(await isRecording(page), message).toBe(recording);
    // eslint-disable-next-line no-await-in-loop
    await page.page.waitForTimeout(250);
  }
};

const expectStartControl = async (page: Page, message: string) => {
  await page.hasElementEnabled(RECORDING_CONTROL, message);
  await expect(page.page.locator(RECORDING_CONTROL), message).toHaveAttribute(
    'aria-label',
    getDefaultLocaleValue('app.recording.startTitle'),
  );
};

export class RoomConfigRecording extends PreFlight {
  // Every switch re-applies the room's mode, so the room gets one as the moderator joins.
  async initModPage(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await super.initModPage(page, options);
    await applyTestRoomMode(this.modPage);
  }

  // @ci: turned off, moderators lose the control and the server refuses to record. A
  // moderator arriving later reads the live value, not the snapshot taken at load.
  // Turned back on, recording works again.
  async turnsRecordingOffAndOn(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, { createParameter: RECORDED_CREATE_PARAMETER, ...options });

    await test.step('Starts with recording available (positive control)', async () => {
      await expectRoomConfig(this.modPage, ALL_ALLOWED, 'should start with recording available');
      await expectStartControl(this.modPage, 'should offer the moderator to start recording');
    });

    await test.step('Turned off, the control leaves and the server refuses to record', async () => {
      await setRoomConfig(this.modPage, { allowStartStopRecording: false });
      await expectRoomConfig(this.modPage, RECORDING_OFF, 'should turn recording availability off');
      await hasHiddenRecordingControl(this.modPage, 'should take the recording control from the moderator');
      await expectRefusedRecording(this.modPage, 'should not start a recording with recording turned off');
    });

    await test.step('A moderator arriving later gets no control', async () => {
      await this.initModPage2(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
      await hasHiddenRecordingControl(this.modPage2, 'should not give the control to a later moderator');
    });

    await test.step('Turned back on, recording works again', async () => {
      await setRoomConfig(this.modPage, { allowStartStopRecording: true });
      await expectRoomConfig(this.modPage, ALL_ALLOWED, 'should turn recording availability back on');
      await expectStartControl(this.modPage2, 'should give the control back to the later moderator');
      await setRecording(this.modPage, true);
      await expectRecording(this.modPage, true, 'should start recording once it is back on');
      await setRecording(this.modPage, false);
      await expectRecording(this.modPage, false, 'should stop recording once it is back on');
    });
  }

  // @nightly: the switch only restricts: sent on, recording stays off in a room the create
  // did not let record.
  async neverEnablesRecording(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    const keepsRecordingOff = async (created: string) => {
      await setRoomConfig(this.modPage, { allowStartStopRecording: true });
      await expectRoomConfig(this.modPage, ALL_ALLOWED, `should accept the switch in a room created ${created}`);
      await expectRefusedRecording(this.modPage, `should not record in a room created ${created}`);
    };

    await test.step('Created with allowStartStopRecording=false', async () => {
      await this.initModPage(page, {
        createParameter: `${RECORDED_CREATE_PARAMETER}&allowStartStopRecording=false`,
        ...options,
      });
      await keepsRecordingOff('with allowStartStopRecording=false');
      await hasHiddenRecordingControl(this.modPage, 'should not offer recording without allowStartStopRecording');
    });

    await test.step('Created with record=false', async () => {
      await this.modPage.page.close();
      await this.initModPage(await this.context.newPage(), {
        createParameter: `${PRE_FLIGHT_CREATE_PARAMETER}&record=false`,
        ...options,
      });
      // A room that does not record renders no indicator at all, so only the server is checked.
      await keepsRecordingOff('with record=false');
    });
  }

  // @nightly: a recording running when it is turned off stops, and turning it back on
  // does not start it again.
  async stopsRunningRecording(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, { createParameter: RECORDED_CREATE_PARAMETER, ...options });
    await setRecording(this.modPage, true);
    await expectRecording(this.modPage, true, 'should start recording (positive control)');

    await setRoomConfig(this.modPage, { allowStartStopRecording: false });
    await expectRecording(this.modPage, false, 'should stop the recording once recording is turned off');

    await setRoomConfig(this.modPage, { allowStartStopRecording: true });
    await expectRoomConfig(this.modPage, ALL_ALLOWED, 'should turn recording availability back on');
    await expectRecordingStable(this.modPage, false, 'should not start recording again on its own');
  }

  // @nightly: the switch only restricts, so it does not stop a recording that the create
  // started on its own and did not let moderators stop.
  async keepsLockedAutoStartedRecording(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, {
      createParameter: `${RECORDED_CREATE_PARAMETER}&autoStartRecording=true&allowStartStopRecording=false`,
      ...options,
    });
    await expectRecording(this.modPage, true, 'should start recording on join (positive control)');

    await setRoomConfig(this.modPage, { allowStartStopRecording: false });
    await expectRoomConfig(this.modPage, RECORDING_OFF, 'should accept the switch');
    await expectRecordingStable(this.modPage, true, 'should keep the recording the create started and locked');
  }

  // @nightly: a breakout room created while it is off is recorded, but its moderators
  // cannot start or stop the recording.
  async breakoutRoomsInherit(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, {
      createParameter: `${RECORDED_CREATE_PARAMETER}&breakoutRoomsRecord=true`,
      ...options,
    });
    await setRoomConfig(this.modPage, { allowStartStopRecording: false });
    await expectRoomConfig(this.modPage, RECORDING_OFF, 'should turn recording availability off');

    await sendBreakoutRoomCreate(this.modPage, breakoutRoomCreateVariables(2, { record: true }));
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.hasElement(e.roomOptions1, 'should create the breakout rooms', ELEMENT_WAIT_LONGER_TIME);
    const breakout = new Create(this.browser, this.context);
    breakout.modPage = this.modPage;
    const breakoutPage = new Page(this.browser, await breakout.joinFirstBreakoutRoomAsModerator());

    const [policies] = await readRows<{ record: boolean; allowStartStopRecording: boolean }>(
      breakoutPage,
      RECORDING_POLICIES,
      'meeting_recordingPolicies',
    );
    expect(policies.record, 'should create a recorded breakout room (positive control)').toBe(true);
    expect(
      policies.allowStartStopRecording,
      'should create the breakout room without start and stop, as the parent had it',
    ).toBe(false);
    await hasHiddenRecordingControl(breakoutPage, 'should not offer recording in the breakout room');
  }
}
