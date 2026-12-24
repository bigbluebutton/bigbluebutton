import { expect, test } from '@playwright/test';

import { breakoutRoomCreateVariables, sendBreakoutRoomCreate } from '../api/breakout';
import { Create } from '../breakout/create';
import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { graphql, readRows, sendMutation, waitForServerToCatchUp } from '../core/graphql';
import { getRandomInt } from '../core/helpers';
import { Page } from '../core/page';
import { readRecordedEvents } from '../core/recordedEvents';
import { InitExtraPageOptionsProps } from '../user/multiusers';
import { PreFlight } from './preFlight';
import {
  NO_PRE_FLIGHT_INIT_OPTIONS,
  PRE_FLIGHT_CREATE_PARAMETER,
  PRE_FLIGHT_DISABLED_CREATE_PARAMETER,
  ROOM_MODES_DISABLED_CREATE_PARAMETER,
} from './util';

type PlaywrightPage = Parameters<PreFlight['initModPage']>[0];

// The runtime switch's keys, the disabledFeatures values they mirror.
export const ROOM_CONFIG_KEYS = [
  'virtualBackgrounds',
  'userReactions',
  'reactions',
  'raiseHand',
  'polls',
  'quizzes',
  'breakoutRooms',
  // Not a disabledFeatures value: ANDed with the create's record and allowStartStopRecording.
  'allowStartStopRecording',
] as const;

type RoomConfigKey = (typeof ROOM_CONFIG_KEYS)[number];
export type RoomConfig = Record<RoomConfigKey, boolean>;

const roomConfigOf = (allowed: boolean): RoomConfig =>
  Object.fromEntries(ROOM_CONFIG_KEYS.map((key) => [key, allowed])) as RoomConfig;

export const ALL_ALLOWED = roomConfigOf(true);
const ALL_OFF = roomConfigOf(false);

// Values travel as variables, as in the client.
// The switch is a room mode apply that re-applies the room's mode with the features.
const APPLY_ROOM_MODE =
  'mutation ApplyRoomMode($roomMode: String!, $settings: json!) { meetingApplyRoomMode(roomMode: $roomMode, settings: $settings) }';
const ROOM_CONFIG = 'subscription { meeting { meetingId roomMode roomConfig disabledFeatures } }';
// The mode every switch here re-applies.
const TEST_ROOM_MODE = 'class';
const OWN_USER = 'subscription { user_current { userId raiseHand reactionEmoji } }';
const RAISE_HAND =
  'mutation RaiseHand($userId: String!, $raiseHand: Boolean!) { userSetRaiseHand(userId: $userId, raiseHand: $raiseHand) }';
const SET_REACTION =
  'mutation SetReaction($reactionEmoji: String!) { userSetReactionEmoji(reactionEmoji: $reactionEmoji) }';
const CREATE_POLL =
  'mutation CreatePoll($pollId: String!, $pollType: String!, $secretPoll: Boolean!, $question: String!, $multipleResponse: Boolean!, $quiz: Boolean!, $answers: [String]!, $correctAnswer: String) { pollCreate(pollId: $pollId, pollType: $pollType, secretPoll: $secretPoll, question: $question, multipleResponse: $multipleResponse, quiz: $quiz, answers: $answers, correctAnswer: $correctAnswer) }';
const POLLS = 'subscription { poll { questionText } }';
const POLL_KINDS = 'subscription { poll { questionText quiz } }';
const POLL_RESPONSES = 'subscription { poll_user { responded } }';
const CANCEL_POLL = 'mutation CancelPoll { pollCancel }';
const BREAKOUT_ROOMS = 'subscription { breakoutRoom { breakoutRoomMeetingId } }';

interface MeetingRow {
  meetingId: string;
  roomMode: string | null;
  roomConfig: RoomConfig | null;
  disabledFeatures: string[];
}

const readMeeting = async (page: Page): Promise<MeetingRow> => {
  const [meeting] = await readRows<MeetingRow>(page, ROOM_CONFIG, 'meeting');
  return meeting;
};

const readOwnUser = async (page: Page) =>
  (
    await readRows<{ userId: string; raiseHand: boolean; reactionEmoji: string | null }>(page, OWN_USER, 'user_current')
  )[0];

export const updateRoomConfig = (page: Page, roomConfig: unknown) =>
  graphql(page, APPLY_ROOM_MODE, { roomMode: TEST_ROOM_MODE, settings: { roomConfig } });

export const setRoomConfig = (page: Page, roomConfig: Partial<RoomConfig>) =>
  sendMutation(page, APPLY_ROOM_MODE, 'meetingApplyRoomMode', { roomMode: TEST_ROOM_MODE, settings: { roomConfig } });

// Gives the room the mode its switches re-apply, so the notice of a new mode comes now and
// not with the first switch. A room created without room modes refuses it.
export const applyTestRoomMode = async (page: Page) => {
  const { disabledFeatures } = await readMeeting(page);
  if (disabledFeatures.includes('roomModes') || disabledFeatures.includes('preFlight')) return;
  await sendMutation(page, APPLY_ROOM_MODE, 'meetingApplyRoomMode', { roomMode: TEST_ROOM_MODE, settings: {} });
  await expect
    .poll(async () => (await readMeeting(page)).roomMode, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
      message: 'should apply the room mode the switches re-apply',
    })
    .toBe(TEST_ROOM_MODE);
};

// The server writes every key, on create and on every switch.
export const expectRoomConfig = async (page: Page, expected: RoomConfig, message: string) => {
  await expect
    .poll(async () => (await readMeeting(page)).roomConfig, { timeout: ELEMENT_WAIT_LONGER_TIME, message })
    .toEqual(expected);
};

// Akka drops a command it refuses without answering (with ejectOnViolation off, as
// here; on, it ejects the sender), so its absence is checked by sampling.
const expectRoomConfigStable = async (page: Page, expected: RoomConfig, message: string) => {
  const start = Date.now();
  while (Date.now() - start < ELEMENT_WAIT_TIME) {
    // eslint-disable-next-line no-await-in-loop
    expect((await readMeeting(page)).roomConfig, message).toEqual(expected);
    // eslint-disable-next-line no-await-in-loop
    await page.page.waitForTimeout(250);
  }
};

// akka handles a meeting's messages in order: once the observer sees a later switch
// applied, every request sent before it was handled. Used where raise hand is turned
// off, since waitForServerToCatchUp works by toggling it.
const catchUpThroughRoomConfig = async (moderator: Page, observer: Page, current: RoomConfig) => {
  const flipped = { ...current, virtualBackgrounds: !current.virtualBackgrounds };
  await setRoomConfig(moderator, { virtualBackgrounds: flipped.virtualBackgrounds });
  await expectRoomConfig(observer, flipped, 'the server should apply the later switch');
  await setRoomConfig(moderator, { virtualBackgrounds: current.virtualBackgrounds });
  await expectRoomConfig(observer, current, 'the server should restore the switch');
};

const pollVariables = (question: string, quiz: boolean) => ({
  pollId: 'yes-no',
  pollType: 'YN',
  secretPoll: false,
  question,
  multipleResponse: false,
  quiz,
  answers: [],
  // A quiz without one is refused by graphql-actions before akka sees it.
  ...(quiz ? { correctAnswer: 'Yes' } : {}),
});

const startPoll = async (moderator: Page, quiz: boolean) => {
  const question = `room-config-${quiz ? 'quiz' : 'poll'}-${getRandomInt(1000000, 10000000)}`;
  await sendMutation(moderator, CREATE_POLL, 'pollCreate', pollVariables(question, quiz));
  return question;
};

const pollQuestions = async (page: Page) =>
  (await readRows<{ questionText: string }>(page, POLLS, 'poll')).map(({ questionText }) => questionText);

const raiseOwnHand = async (page: Page, raiseHand = true) => {
  const { userId } = await readOwnUser(page);
  await sendMutation(page, RAISE_HAND, 'userSetRaiseHand', { userId, raiseHand });
};

export class RoomConfigSwitch extends PreFlight {
  // Every switch re-applies the room's mode, so the room gets one as the moderator joins.
  async initModPage(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await super.initModPage(page, options);
    await applyTestRoomMode(this.modPage);
  }

  // Both pages land in the room; the switch is changed from the moderator's.
  private async initRoom(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, options);
    await this.initUserPage(this.context, NO_PRE_FLIGHT_INIT_OPTIONS);
  }

  private async expectFeaturesShown(shown: boolean, message: string) {
    const check = async (page: Page, selector: string, what: string) =>
      shown ? page.hasElement(selector, `${message}: ${what}`) : page.wasRemoved(selector, `${message}: ${what}`);
    await check(this.userPage, e.raiseHandBtn, 'raise hand');
    await check(this.userPage, e.reactionsButton, 'reactions');
    await check(this.modPage, e.pollSidebarButton, 'polls');
    await check(this.modPage, e.breakoutRoomSidebarButton, 'breakout rooms');
    await this.modPage.waitAndClick(e.joinVideo);
    // The modal first: before it renders, the tab is missing either way.
    await this.modPage.hasElement(e.webcamSettingsTitle, 'should open the webcam settings');
    await check(this.modPage, e.backgroundSettingsTitle, 'virtual backgrounds');
    // Escape leaves the modal open when it has no backgrounds tab to take the focus.
    await this.modPage.waitAndClick(e.cancelSharingWebcam);
    await this.modPage.wasRemoved(e.webcamSettingsModal, 'should close the webcam settings');
  }

  // @ci: with every key off, their buttons leave the UI, and the server refuses raise hand,
  // user reactions, polls and breakout rooms. Turned back on, they work again.
  async turnsFeaturesOffAndOn(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);

    await test.step('Starts with every feature allowed (positive control)', async () => {
      await expectRoomConfig(this.userPage, ALL_ALLOWED, 'should start with every runtime feature allowed');
      await this.expectFeaturesShown(true, 'should offer the feature in a room created with it');
    });

    await test.step('Turned off, the features leave the UI', async () => {
      await setRoomConfig(this.modPage, ALL_OFF);
      await expectRoomConfig(this.userPage, ALL_OFF, 'should turn every runtime feature off for everyone');
      await this.expectFeaturesShown(false, 'should hide the feature once turned off');
    });

    await test.step('Turned off, the server refuses the direct requests', async () => {
      await raiseOwnHand(this.userPage);
      await sendMutation(this.userPage, SET_REACTION, 'userSetReactionEmoji', { reactionEmoji: '👍' });
      const poll = await startPoll(this.modPage, false);
      await sendBreakoutRoomCreate(this.modPage, breakoutRoomCreateVariables(2));
      await catchUpThroughRoomConfig(this.modPage, this.userPage, ALL_OFF);

      const user = await readOwnUser(this.userPage);
      expect(user.raiseHand, 'should not raise a hand with raise hand off').toBe(false);
      expect(user.reactionEmoji, 'should not set a reaction with user reactions off').not.toBe('👍');
      expect(await pollQuestions(this.userPage), 'should not start a poll with polls off').not.toContain(poll);
      expect(
        await readRows(this.modPage, BREAKOUT_ROOMS, 'breakoutRoom'),
        'should not create breakout rooms with them off',
      ).toEqual([]);
    });

    await test.step('Turned back on, the features return', async () => {
      await setRoomConfig(this.modPage, ALL_ALLOWED);
      await expectRoomConfig(this.userPage, ALL_ALLOWED, 'should turn every runtime feature back on');
      await this.expectFeaturesShown(true, 'should offer the feature again once turned back on');
      await raiseOwnHand(this.userPage);
      await expect
        .poll(async () => (await readOwnUser(this.userPage)).raiseHand, {
          timeout: ELEMENT_WAIT_LONGER_TIME,
          message: 'should raise a hand again once raise hand is back on',
        })
        .toBe(true);
      await sendMutation(this.userPage, SET_REACTION, 'userSetReactionEmoji', { reactionEmoji: '👍' });
      await expect
        .poll(async () => (await readOwnUser(this.userPage)).reactionEmoji, {
          timeout: ELEMENT_WAIT_LONGER_TIME,
          message: 'should set a reaction again once reactions are back on',
        })
        .toBe('👍');
      // Also the positive control for the poll the server refused above.
      const poll = await startPoll(this.modPage, false);
      await expect
        .poll(async () => pollQuestions(this.userPage), {
          timeout: ELEMENT_WAIT_LONGER_TIME,
          message: 'should start a poll again once polls are back on',
        })
        .toContain(poll);
    });
  }

  // @ci: the switch only restricts: sent on, a feature the create turned off stays off.
  async neverEnablesWhatCreateDisabled(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, {
      createParameter: `${PRE_FLIGHT_CREATE_PARAMETER}&disabledFeatures=raiseHand,polls`,
      ...options,
    });
    await this.userPage.wasRemoved(e.raiseHandBtn, 'should not offer raise hand in a room created without it');

    await setRoomConfig(this.modPage, { raiseHand: true, polls: true });
    const { roomConfig } = await readMeeting(this.modPage);
    await catchUpThroughRoomConfig(this.modPage, this.userPage, roomConfig ?? ALL_ALLOWED);

    await this.userPage.wasRemoved(e.raiseHandBtn, 'should keep raise hand off as the create left it');
    await this.modPage.wasRemoved(e.pollSidebarButton, 'should keep polls off as the create left it');
    await raiseOwnHand(this.userPage);
    const poll = await startPoll(this.modPage, false);
    await catchUpThroughRoomConfig(this.modPage, this.userPage, roomConfig ?? ALL_ALLOWED);
    expect((await readOwnUser(this.userPage)).raiseHand, 'should keep refusing a raised hand').toBe(false);
    expect(await pollQuestions(this.userPage), 'should keep refusing a poll').not.toContain(poll);
  }

  // @ci: refused by bbb-graphql-actions before anything reaches Redis, so the
  // state can be read right away.
  async refusesViewerAndInvalidInput(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);

    const expectRefused = async (from: Page, roomConfig: unknown, pattern: RegExp, why: string) => {
      const { data, errors } = await updateRoomConfig(from, roomConfig);
      expect(data?.meetingApplyRoomMode, `should not accept ${why}`).not.toBe(true);
      expect(JSON.stringify(errors), `should refuse ${why}`).toMatch(pattern);
    };
    await expectRefused(this.userPage, { polls: false }, /not moderator/i, 'a change from a viewer');
    await expectRefused(this.modPage, { chat: false }, /unknown feature/i, 'a key outside the allowlist');
    await expectRefused(this.modPage, { polls: 'no' }, /must be true or false/i, 'a value that is not a boolean');
    await expectRefused(this.modPage, ['polls'], /roomConfig must be an object/i, 'a list instead of an object');
    expect((await readMeeting(this.modPage)).roomConfig, 'should keep every feature allowed').toEqual(ALL_ALLOWED);
  }

  // @nightly: the one side effect akka owns.
  async lowersRaisedHands(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);
    await raiseOwnHand(this.modPage);
    await raiseOwnHand(this.userPage);
    await expect
      .poll(async () => [(await readOwnUser(this.modPage)).raiseHand, (await readOwnUser(this.userPage)).raiseHand], {
        timeout: ELEMENT_WAIT_LONGER_TIME,
        message: 'should raise both hands (positive control)',
      })
      .toEqual([true, true]);

    await setRoomConfig(this.modPage, { raiseHand: false });
    await expect
      .poll(async () => [(await readOwnUser(this.modPage)).raiseHand, (await readOwnUser(this.userPage)).raiseHand], {
        timeout: ELEMENT_WAIT_LONGER_TIME,
        message: 'should lower every raised hand once raise hand is turned off',
      })
      .toEqual([false, false]);
    await this.userPage.wasRemoved(e.raiseHandBtn, 'should hide raise hand once turned off');
  }

  // @nightly: a poll that runs when polls go off goes on until it ends: the presenter keeps
  // the panel to end it, and viewers can still vote.
  async keepsRunningPoll(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);
    await this.modPage.hasElement(e.pollSidebarButton, 'should offer polls to the presenter (positive control)');
    await this.modPage.wasRemoved(e.pollPaneTitle, 'should start with the poll panel closed');
    const poll = await startPoll(this.modPage, false);
    await expect.poll(async () => pollQuestions(this.modPage), { message: 'should start the poll' }).toContain(poll);
    await this.userPage.hasElement(e.pollingContainer, 'should show the poll to the viewer (positive control)');

    // Raise hand goes off in the same change: its button leaving shows the client applied it.
    await this.modPage.hasElement(e.raiseHandBtn, 'should offer raise hand (positive control)');
    await setRoomConfig(this.modPage, { polls: false, raiseHand: false });
    await this.modPage.wasRemoved(e.raiseHandBtn, 'should apply the change in the client');
    await this.userPage.wasRemoved(e.raiseHandBtn, 'should apply the change in the viewer client');
    const pollButton = this.modPage.page.locator(e.pollSidebarButton);
    const votingCard = this.userPage.page.locator(e.pollingContainer);
    const start = Date.now();
    while (Date.now() - start < ELEMENT_WAIT_TIME) {
      // eslint-disable-next-line no-await-in-loop
      expect(await pollButton.isVisible(), 'should keep offering the poll panel while the poll runs').toBe(true);
      expect(await votingCard.isVisible(), 'should keep the voting card while the poll runs').toBe(true);
      // eslint-disable-next-line no-await-in-loop
      await this.modPage.page.waitForTimeout(250);
    }

    await this.userPage.page.locator(e.pollAnswerOptionBtn).first().click();
    await expect
      .poll(async () => readRows<{ responded: boolean }>(this.modPage, POLL_RESPONSES, 'poll_user'), {
        timeout: ELEMENT_WAIT_LONGER_TIME,
        message: 'should take a vote with polls off while the poll runs',
      })
      .toContainEqual({ responded: true });

    await sendMutation(this.modPage, CANCEL_POLL, 'pollCancel', {});
    await this.modPage.wasRemoved(e.pollSidebarButton, 'should remove the poll panel once the poll ends');
  }

  // @nightly: with no poll running, polls going off close the creation form open at the time.
  async closesPollCreation(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, options);
    await this.modPage.waitAndClick(e.pollSidebarButton);
    await this.modPage.hasElement(e.startPoll, 'should open the creation form (positive control)');

    await setRoomConfig(this.modPage, { polls: false });
    await this.modPage.wasRemoved(e.startPoll, 'should close the creation form once polls are off');
    await this.modPage.wasRemoved(e.pollSidebarButton, 'should remove the polls app once polls are off');

    await setRoomConfig(this.modPage, { polls: true });
    await this.modPage.hasElement(e.pollSidebarButton, 'should offer polls again once back on');
    await this.modPage.wasRemoved(e.pollPaneTitle, 'should not reopen the panel on its own');
  }

  // @nightly: a quiz draft open when quizzes go off is started as a regular poll.
  async quizDraftBecomesPoll(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);
    await this.modPage.waitAndClick(e.pollSidebarButton);
    await this.modPage.waitAndClick(e.pollQuizTab);
    await this.modPage.page.locator(e.pollQuestionArea).fill('Quiz draft?');
    await this.modPage.waitAndClick(e.pollLetterAlternatives);
    await this.modPage.page.locator(e.quizCorrectAnswerCheckbox).first().click();
    await this.modPage.hasElement(e.correctAnswerLabel, 'should mark the correct answer (positive control)');

    await setRoomConfig(this.modPage, { quizzes: false });
    await this.modPage.wasRemoved(e.pollQuizTab, 'should take the quiz tab away');
    await this.modPage.wasRemoved(e.correctAnswerLabel, 'should drop the correct answer from the draft');
    await this.modPage.waitAndClick(e.startPoll);
    await this.userPage.hasElement(e.pollingContainer, 'should start the draft as a poll', ELEMENT_WAIT_LONGER_TIME);
    expect(
      await readRows<{ questionText: string; quiz: boolean }>(this.modPage, POLL_KINDS, 'poll'),
      'should not start the draft as a quiz',
    ).toEqual([expect.objectContaining({ questionText: 'Quiz draft?', quiz: false })]);
  }

  // @nightly: quizzes off leaves regular polls, as each key is one disabledFeatures value.
  async quizzesOffKeepsPolls(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);
    await setRoomConfig(this.modPage, { quizzes: false });
    await expectRoomConfig(this.userPage, { ...ALL_ALLOWED, quizzes: false }, 'should turn quizzes off');
    const quiz = await startPoll(this.modPage, true);
    await waitForServerToCatchUp(this.userPage);
    expect(await pollQuestions(this.userPage), 'should refuse a quiz with quizzes off').not.toContain(quiz);
    const poll = await startPoll(this.modPage, false);
    await expect
      .poll(() => pollQuestions(this.userPage), {
        timeout: ELEMENT_WAIT_LONGER_TIME,
        message: 'should still start a regular poll',
      })
      .toContain(poll);
  }

  // @nightly: rooms created afterwards get the parent's restriction and cannot change it.
  async breakoutRoomsInherit(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initRoom(page, options);
    await setRoomConfig(this.modPage, { polls: false });
    await expectRoomConfig(this.modPage, { ...ALL_ALLOWED, polls: false }, 'should turn polls off');

    await sendBreakoutRoomCreate(this.modPage, breakoutRoomCreateVariables(2));
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.hasElement(e.roomOptions1, 'should create the breakout rooms', ELEMENT_WAIT_LONGER_TIME);
    const breakout = new Create(this.browser, this.context);
    breakout.modPage = this.modPage;
    const breakoutPage = new Page(this.browser, await breakout.joinFirstBreakoutRoomAsModerator());

    expect(
      (await readMeeting(breakoutPage)).disabledFeatures,
      'should create the breakout room with the feature the parent turned off',
    ).toContain('polls');
    await breakoutPage.wasRemoved(e.pollSidebarButton, 'should not offer polls in the breakout room');

    const { data, errors } = await updateRoomConfig(breakoutPage, { polls: true });
    expect(data?.meetingApplyRoomMode, 'should not accept a change in a breakout room').not.toBe(true);
    expect(JSON.stringify(errors), 'should refuse a change in a breakout room').toMatch(/breakout room/i);
  }

  // @nightly: the active background stops and a later arrival is not offered one.
  async virtualBackgroundsOff(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, options);
    const storedBackgrounds = () =>
      this.modPage.page.evaluate(() =>
        Object.keys(sessionStorage).filter((key) => key.includes('VirtualBackgroundInfo_')),
      );

    await test.step('A background is active on the moderator camera (positive control)', async () => {
      await this.modPage.waitAndClick(e.joinVideo);
      await this.modPage.waitAndClick(e.backgroundSettingsTitle);
      await this.modPage.waitAndClick(`${e.selectDefaultBackground}[aria-label="Home"]`);
      await this.modPage.waitAndClick(e.startSharingWebcam);
      await this.modPage.waitForSelector(e.currentUserLocalStreamVideo);
      await expect
        .poll(storedBackgrounds, { message: 'should keep the active background for the session' })
        .not.toEqual([]);
      const localVideo = this.modPage.page.locator(e.currentUserLocalStreamVideo);
      await expect(localVideo, 'should tell the image background').toHaveAttribute('data-virtual-background', 'image');
      // Changing a running background keeps the stream, so the tile follows the change itself.
      await this.modPage.waitAndClick(e.videoDropdownMenu);
      await this.modPage.waitAndClick(e.advancedVideoSettingsBtn);
      await this.modPage.waitAndClick(e.backgroundSettingsTitle);
      await this.modPage.waitAndClick(e.selectBlurBackground);
      await expect(localVideo, 'should follow a change to blur').toHaveAttribute('data-virtual-background', 'blur', {
        timeout: ELEMENT_WAIT_LONGER_TIME,
      });
      await this.modPage.waitAndClick(e.cancelSharingWebcam);
      await this.modPage.wasRemoved(e.webcamSettingsModal, 'should close the webcam settings');
    });

    await test.step('A viewer on the pre-flight is offered backgrounds (positive control)', async () => {
      await this.initUserPageWithPreFlight();
      await this.userPage.waitAndClick(e.preFlightCameraToggle);
      await this.userPage.hasElement(e.virtualBackgroundToggle, 'should offer backgrounds on the pre-flight');
      await this.userPage.page.close();
    });

    await test.step('Turned off, the active background stops', async () => {
      await setRoomConfig(this.modPage, { virtualBackgrounds: false });
      await expectRoomConfig(this.modPage, { ...ALL_ALLOWED, virtualBackgrounds: false }, 'should turn them off');
      await expect
        .poll(storedBackgrounds, { message: 'should drop the active background', timeout: ELEMENT_WAIT_LONGER_TIME })
        .toEqual([]);
      await expect(
        this.modPage.page.locator(e.currentUserLocalStreamVideo),
        'should publish the camera without a background',
      ).toHaveAttribute('data-virtual-background', 'none', { timeout: ELEMENT_WAIT_LONGER_TIME });
    });

    await test.step('A viewer arriving later is not offered backgrounds', async () => {
      await this.initUserPageWithPreFlight();
      await this.userPage.waitAndClick(e.preFlightCameraToggle);
      await this.userPage.hasElement(e.preFlightCameraQuality, 'should show the camera setup');
      await this.userPage.wasRemoved(
        e.virtualBackgroundToggle,
        'should not offer backgrounds turned off by a moderator',
      );
    });
  }

  // @nightly: a background picked in the preview, not shared yet, goes away with its tab.
  async virtualBackgroundsOffInPreview(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, options);
    const cameraTab = this.modPage.page
      .getByRole('tab')
      .filter({ has: this.modPage.page.locator(e.webcamSettingsTitle) });
    await this.modPage.waitAndClick(e.joinVideo);
    await this.modPage.waitAndClick(e.backgroundSettingsTitle);
    await this.modPage.waitAndClick(e.selectBlurBackground);
    await expect(
      this.modPage.page.locator(e.selectBlurBackground),
      'should pick the blur in the preview (positive control)',
    ).toHaveAttribute('aria-pressed', 'true');
    await this.modPage.hasElementEnabled(e.startSharingWebcam, 'should finish loading the background');

    await setRoomConfig(this.modPage, { virtualBackgrounds: false });
    await this.modPage.wasRemoved(e.backgroundSettingsTitle, 'should take the backgrounds tab away');
    await expect(cameraTab, 'should go back to the camera tab').toHaveAttribute('aria-selected', 'true');

    await this.modPage.waitAndClick(e.startSharingWebcam);
    await expect(
      this.modPage.page.locator(e.currentUserLocalStreamVideo),
      'should share the camera without the background',
    ).toHaveAttribute('data-virtual-background', 'none', { timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  // @nightly: with room modes or the pre-flight turned off at create, the switch changes
  // nothing. The action cannot read disabledFeatures, so it answers true and akka refuses.
  async refusedWhenRoomModesDisabled(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await test.step('Refused in a room created with room modes disabled', async () => {
      await this.initRoom(page, { createParameter: ROOM_MODES_DISABLED_CREATE_PARAMETER, ...options });
      await this.keepsEveryFeature('room modes');
    });

    // The room modes need the pre-flight, so turning it off takes the switch away too.
    await test.step('Refused in a room created with the pre-flight disabled', async () => {
      await this.userPage.page.close();
      await this.modPage.page.close();
      await this.initRoom(await this.context.newPage(), {
        createParameter: PRE_FLIGHT_DISABLED_CREATE_PARAMETER,
        ...options,
      });
      await this.keepsEveryFeature('the pre-flight');
    });
  }

  private async keepsEveryFeature(disabled: string) {
    await setRoomConfig(this.modPage, { polls: false });
    await expectRoomConfigStable(this.modPage, ALL_ALLOWED, `should keep every feature with ${disabled} disabled`);
    await this.modPage.hasElement(e.pollSidebarButton, 'should keep offering polls');
  }

  // @nightly: a switch is recorded as it happens, with the room's settings, as any apply.
  async recordedWithRoomMode(page: PlaywrightPage, options: InitExtraPageOptionsProps = {}) {
    await this.initModPage(page, {
      createParameter: `${PRE_FLIGHT_CREATE_PARAMETER}&meetingKeepEvents=true`,
      ...options,
    });
    const { meetingId } = await readMeeting(this.modPage);
    test.skip(
      !readRecordedEvents(meetingId),
      "requires the server's Redis on the test host (redis-cli), as in CI: the meeting's recorded events are read from it",
    );

    await setRoomConfig(this.modPage, { breakoutRooms: false });
    await expectRoomConfig(this.modPage, { ...ALL_ALLOWED, breakoutRooms: false }, 'should turn breakout rooms off');

    // The first is the mode the room got as the moderator joined.
    await expect
      .poll(
        () =>
          (readRecordedEvents(meetingId) ?? [])
            .filter(({ eventName }) => eventName === 'RoomConfiguredEvent')
            .map(({ settings }) => JSON.parse(settings).roomConfig),
        { timeout: ELEMENT_WAIT_LONGER_TIME, message: 'should record the switch as it happens' },
      )
      .toEqual([ALL_ALLOWED, { ...ALL_ALLOWED, breakoutRooms: false }]);
  }
}
