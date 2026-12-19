import { expect } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getMeetingInfo } from '../core/endpoints';
import { graphql, readRows } from '../core/graphql';
import { Page } from '../core/page';
import { prepareForScreenshot } from '../core/screenshots';
import { getDefaultLocaleValue } from '../core/util';
import {
  getCurrentSlideSrc,
  hasCurrentPresentationToastElement,
  uploadSinglePresentation,
  waitForSlideChange,
  waitForSlideToSettle,
} from '../presentation/util';
import { waitForPublishedRecording } from '../recording/recordedPlayback';
import * as utilScreenShare from '../screenshare/util';
import { getBlockNoteEditorLocator } from '../sharednotes/blocknote/util';
import { isTalkingLocator, privateChatOptionOf, userListRowOf } from '../user/util';
import { Create } from './create';

// Long enough for a rejoin that restored the wrong mute state to show it
const AUDIO_REJOIN_SETTLE_TIME = 3000;
// The running rooms accept no less than one minute left; the server checks the time
// every few seconds after that.
const SHORTEST_BREAKOUT_END_TIME = 90000;
// Well above a one-line button's height, well below the 140px the room card's join
// button grew to when a flex basis meant for the bottom bar's rows applied to it
const ROOM_CARD_BUTTON_MAX_HEIGHT = 80;

// a public chat message sent the way the client sends it, and the public messages a participant reads
const SEND_CHAT_MESSAGE =
  'mutation SendChatMessage($chatId: String!, $message: String!) { chatSendMessage(chatId: $chatId, chatMessageInMarkdownFormat: $message) }';
const PUBLIC_CHAT_MESSAGES = 'subscription { chat_message_public { message } }';
const PUBLIC_CHAT_ID = 'MAIN-PUBLIC-GROUP-CHAT';

// the room's own meeting row: the choice it took from its parent and the feature that enforces it
const ROOM_PRIVATE_CHAT = 'subscription { meeting { disabledFeatures breakoutPolicies { privateChatEnabled } } }';
// the capture choice and file names the room was created with
const ROOM_CAPTURE_POLICIES =
  'subscription { meeting { breakoutPolicies { captureSlides captureNotes captureSlidesFilename captureNotesFilename } } }';
interface RoomCapturePolicies {
  breakoutPolicies: {
    captureSlides: boolean;
    captureNotes: boolean;
    captureSlidesFilename: string;
    captureNotesFilename: string;
  };
}
const PRESENTATION_NAMES = 'subscription { pres_presentation { name uploadCompleted } }';
interface PresentationName {
  name: string;
  uploadCompleted: boolean;
}
// Converting the captured whiteboard and notes back in the parent meeting takes a while
const CAPTURED_FILES_WAIT_TIME = 90000;
// A short countdown before an ended room's tab closes, and the settings that keep the OK button
// from relying on a logout URL: without the breakout fallback this tab would have no button at all
const SHORT_TAB_CLOSE_DELAY = 5000;
export const ENDED_ROOM_WITHOUT_LOGOUT_URL_OVERRIDE = {
  public: { app: { timeoutBeforeRedirectOnMeetingEnd: SHORT_TAB_CLOSE_DELAY, allowDefaultLogoutUrl: false } },
};
const CLOSE_TAB_COUNTDOWN_MESSAGE = /This tab will close in (one second|[1-9]\d* seconds)\./;

interface RoomPrivateChat {
  disabledFeatures: string[];
  breakoutPolicies: { privateChatEnabled: boolean };
}

// In a breakout, OK on the meeting-ended modal closes the tab. Firefox closes it
// before the click returns and rejects the click, so a closed page is not an error.
async function confirmRedirectClosesBreakout(breakoutUserPage: Page) {
  const pageClosed = breakoutUserPage.page.waitForEvent('close');
  try {
    await breakoutUserPage.waitAndClick(e.redirectButton);
  } catch (error) {
    if (!breakoutUserPage.page.isClosed()) throw error;
  }
  await pageClosed;
}

export class Join extends Create {
  async joinRoom(shouldJoinAudio = false, shouldJoinVideo = false) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.userPage.page.bringToFront();
    if (shouldJoinAudio) {
      await this.userPage.waitAndClick(e.joinAudio);
      await this.userPage.joinMicrophone();
    }

    if (shouldJoinVideo) {
      await this.userPage.shareWebcam();
    }

    await this.userPage.waitAndClick(e.breakoutRoomSidebarButton);
    const joinButton = this.userPage.page.locator(e.joinFirstRoom);
    await expect
      .poll(async () => (await joinButton.boundingBox())?.height, {
        message: 'the join room button should keep a normal button height in its room card',
      })
      .toBeLessThan(ROOM_CARD_BUTTON_MAX_HEIGHT);
    await this.userPage.waitAndClick(e.joinFirstRoom);
    await this.userPage.hasElement(
      e.alreadyConnected,
      'should display the element alreadyConnected',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );

    const breakoutUserPage = await this.userPage.getLastTargetPage(this.context);
    await breakoutUserPage.page.bringToFront();

    if (shouldJoinAudio) {
      // Joining a breakout as a separate session makes the main-room session
      // leave audio (one active audio session per user). Verify the leave via the
      // Join Audio button reappearing and the talking indicator clearing —
      // reliable on both bridges. The "You have left the audio conference" toast
      // is not asserted: it's transient and, under LiveKit, the breakout-triggered
      // leave doesn't raise it (the leave itself still happens).
      await this.userPage.hasElement(
        e.joinAudio,
        'should display the join audio button after user joins breakout rooms.',
      );
      await this.userPage.wasRemoved(
        e.isTalking,
        'Talking indicator should be removed after user joins breakout rooms.',
      );
    } else {
      await breakoutUserPage.closeAudioModal();
    }

    if (shouldJoinVideo) {
      await this.userPage.hasElement(
        e.joinVideo,
        'should display the join video button after user joins breakout rooms.',
      );
      await this.userPage.wasRemoved(
        e.webcamMirroredVideoContainer,
        'Webcam video should be removed after user joins breakout rooms.',
      );
    }

    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title on the breakout room',
    );
    await breakoutUserPage.hasText(
      e.timeRemaining,
      /1[4-5]:[0-5][0-9]/,
      'should have the time remaining counting down on the breakout room',
    );

    return breakoutUserPage;
  }

  async joinAndShareAudio() {
    const breakoutUserPage = await this.joinRoom(false);

    await breakoutUserPage.waitAndClick(e.joinAudio);
    await breakoutUserPage.waitForSelector(e.audioModal);
    await breakoutUserPage.clickMicrophoneButton();
    await breakoutUserPage.waitForSelector(e.stopHearingButton);
    await breakoutUserPage.waitAndClick(e.joinEchoTestButton);
    // Don't wait for the transient "establishing audio" label to appear: under
    // LiveKit audio establishes fast enough that it can flash by before the poll
    // catches it. wasRemoved tolerates the label being already gone.
    await breakoutUserPage.wasRemoved(
      e.establishingAudioLabel,
      'should have audio established',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.joinAudioToast,
      `should appear the text "${e.joinAudioToast}" on the toast message after user joins audio in the breakout rooms.`,
    );
    await breakoutUserPage.hasElement(e.talkingIndicator, 'should display the talking indicator element');
    await breakoutUserPage.hasElement(e.isTalking, 'should have the element isTalking active');

    await breakoutUserPage.waitAndClick(e.leaveMeetingDropdown, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await breakoutUserPage.waitAndClick(e.returnToMainRoomButton);
    await confirmRedirectClosesBreakout(breakoutUserPage);

    await this.userPage.hasElement(
      e.joinAudio,
      'should display the join audio button after user leaves breakout rooms.',
    );
  }

  async joinAndShareWebcam() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutPage = await this.joinRoom();

    const { videoPreviewTimeout } = this.userPage.settings || {};
    await breakoutPage.shareWebcam({ videoPreviewTimeout });
  }

  async joinAndShareScreen() {
    const breakoutPage = await this.joinRoomWithModerator();

    await utilScreenShare.startScreenshare(breakoutPage);
  }

  async joinWithAudio() {
    const breakoutUserPage = await this.joinRoom(true);

    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.joinAudioToast,
      `should appear the text "${e.joinAudioToast}" on the toast message after user joins breakout rooms.`,
    );
    await breakoutUserPage.hasElement(e.talkingIndicator, 'should display the talking indicator element');
    await breakoutUserPage.hasElement(e.isTalking, 'should have the element isTalking active');

    await breakoutUserPage.waitAndClick(e.leaveMeetingDropdown, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await breakoutUserPage.waitAndClick(e.returnToMainRoomButton);
    await confirmRedirectClosesBreakout(breakoutUserPage);

    await this.userPage.hasElement(
      e.isTalking,
      'should display the talking indicator active after user leaves breakout rooms.',
    );
    await this.userPage.hasText(
      e.smallToastMsg,
      e.joinAudioToast,
      `should appear the text "${e.joinAudioToast}" on the toast message after user joins breakout rooms.`,
    );
  }

  async joinWithAudioAndVideo() {
    const breakoutUserPage = await this.joinRoom(true, true);

    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.joinAudioToast,
      `should appear the text "${e.joinAudioToast}" on the toast message after user joins breakout rooms.`,
    );
    await breakoutUserPage.hasElement(e.talkingIndicator, 'should display the talking indicator element');
    await breakoutUserPage.hasElement(e.isTalking, 'should have the element isTalking active');

    await breakoutUserPage.hasElement(
      e.joinVideo,
      'should display the join video button after user joins breakout rooms.',
    );
    await breakoutUserPage.wasRemoved(e.webcamContainer, 'should not display the video element');
  }

  async joinRoomWithModerator() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.page.bringToFront();

    await this.modPage.waitAndClick(e.roomOptions2);
    await this.modPage.waitAndClick(e.askJoinRoom2);
    await this.modPage.waitAndClick(e.roomOptions2);
    await this.modPage.waitForSelector(e.alreadyConnected, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElementDisabled(
      e.listenToBreakoutRoomButton2,
      'should disable listening to a breakout room the moderator is already joined in',
    );
    await this.modPage.press('Escape');
    await this.modPage.waitAndClick(e.roomOptions1);
    await this.modPage.hasElementEnabled(
      e.listenToBreakoutRoomButton1,
      'should keep listening enabled for a breakout room the moderator is not joined in',
    );
    await this.modPage.press('Escape');

    const breakoutModPage = await this.modPage.getLastTargetPage(this.context);
    await breakoutModPage.page.bringToFront();

    await breakoutModPage.closeAudioModal();

    await breakoutModPage.waitForSelector(e.presentationTitle);
    return breakoutModPage;
  }

  async messageToAllRooms() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should have the presentation title once the user is on the breakout room.',
    );

    await this.modPage.hasElement(e.breakoutRemainingTime, 'should display the breakout room remaining time element');
    await this.modPage.waitAndClick(e.breakoutMegaphoneButton);
    await this.modPage.fill(e.breakoutMessageInput, 'Test message to all breakout rooms');
    await this.modPage.waitAndClick(e.sendButton);
    await breakoutUserPage.hasElement(e.chatUserMessageText, 'should have a test message on the public chat.');

    await breakoutUserPage.hasElement(
      `${e.chatMessageItem}[data-message-type="breakoutRoomModeratorMsg"]`,
      'should display a message from the moderator, html element will have data-message-type="breakoutRoomModeratorMsg"',
    );

    await this.modPage.waitAndClick(e.breakoutMegaphoneButton);
    await this.modPage.fill(e.breakoutMessageInput, 'Second Test message to all breakout rooms');
    await this.modPage.waitAndClick(e.sendButton);

    await breakoutUserPage.hasNElements(
      `${e.chatMessageItem}[data-message-type="breakoutRoomModeratorMsg"]`,
      2,
      'should display 2 messages with data-message-type="breakoutRoomModeratorMsg"',
    );

    const firstModeratorMsg = breakoutUserPage.page
      .locator(`${e.chatMessageItem}[data-message-type="breakoutRoomModeratorMsg"]`)
      .first();
    const chatWrapper = firstModeratorMsg.locator('> div').first();
    await expect(
      chatWrapper,
      'should have a highlighted background color for breakout room moderator messages',
    ).toHaveCSS('background-color', 'rgb(254, 249, 241)');
    await expect(chatWrapper, 'should have a left border highlight for breakout room moderator messages').toHaveCSS(
      'border-left-color',
      'rgb(161, 98, 7)',
    );
  }

  async changeDurationTime() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title on the breakout room',
    );
    const runningTimeInputs = this.modPage.page.locator(`${e.breakoutRemainingTime} input[type="number"]`);
    for (let index = 0; index < (await runningTimeInputs.count()); index += 1) {
      const input = runningTimeInputs.nth(index);
      const { value, valueText } = await input.evaluate((element: HTMLInputElement) => ({
        value: Number(element.value),
        valueText: element.getAttribute('aria-valuetext'),
      }));
      expect(valueText).toBe(String(value));
    }
    const secondsInput = this.modPage.page.locator(e.breakoutRoomTimerSecondsInput);
    const secondsDisplay = this.modPage.page.locator(e.breakoutRoomTimerSecondsDisplay);
    await expect(secondsDisplay).toHaveText(/^(?:[1-4][0-9]|5[0-5])$/, { timeout: 15000 });
    const initialSeconds = await secondsDisplay.textContent();
    await expect(secondsDisplay).toHaveAttribute('aria-hidden', 'true');
    const unfocusedWrites = await secondsInput.evaluate(async (node: HTMLInputElement) => {
      const descriptor = Object.getOwnPropertyDescriptor(node, 'value');
      if (!descriptor?.set) throw new Error('Expected a tracked timer value');
      const writes: string[] = [];
      Object.defineProperty(node, 'value', {
        ...descriptor,
        set(value: string) {
          writes.push(value);
          descriptor.set?.call(this, value);
        },
      });
      try {
        await new Promise((resolve) => {
          setTimeout(resolve, 3300);
        });
        return writes;
      } finally {
        Object.defineProperty(node, 'value', descriptor);
      }
    });
    expect(unfocusedWrites).toEqual([]);
    await expect(secondsDisplay).not.toHaveText(initialSeconds ?? '');
    const minutesInput = this.modPage.page.locator(e.breakoutRoomTimerMinutesInput);
    const minutesDisplay = this.modPage.page.locator(e.breakoutRoomTimerMinutesDisplay);
    const initialMinutesDisplay = await minutesDisplay.textContent();
    await expect(minutesDisplay).not.toHaveText(initialMinutesDisplay ?? '', { timeout: 65000 });
    const currentMinutes = (await minutesDisplay.textContent())?.trim() ?? '';
    await expect(minutesInput).toHaveValue(currentMinutes);
    await expect(minutesInput).toHaveAttribute('aria-valuetext', String(Number(currentMinutes)));

    await secondsInput.focus();
    const focusedSeconds = await secondsInput.inputValue();
    const focusedValueText = await secondsInput.getAttribute('aria-valuetext');
    await this.modPage.page.waitForTimeout(1500);
    await expect(secondsInput).toHaveValue(focusedSeconds);
    await expect(secondsInput).toHaveAttribute('aria-valuetext', focusedValueText ?? '');
    await secondsInput.blur();
    await this.modPage.page.waitForTimeout(1100);
    await secondsInput.focus();
    await expect(secondsInput).not.toHaveValue(focusedSeconds);
    await secondsInput.blur();

    await minutesInput.focus();
    const initialMinutes = Number(await minutesInput.inputValue());
    const typedMinutes = Math.max(0, initialMinutes - 2);
    await minutesInput.fill(String(typedMinutes));
    await expect(minutesInput).toHaveValue(String(typedMinutes).padStart(2, '0'));
    await minutesInput.press('ArrowUp');
    await minutesInput.press('ArrowUp');
    await expect(minutesInput).toHaveValue(String(typedMinutes + 2).padStart(2, '0'));
    await minutesInput.blur();
    await this.modPage.page.waitForTimeout(2200);
    await minutesInput.focus();
    await expect(minutesInput).toHaveAttribute('aria-valuetext', String(Number(await minutesInput.inputValue())));
    await minutesInput.blur();

    // A native step must use the live countdown, not the stale value frozen on focus.
    await minutesInput.fill('14');
    await minutesInput.blur();
    await secondsInput.fill('02');
    await secondsInput.blur();
    await this.modPage.page.waitForTimeout(2200);
    await minutesInput.focus();
    await expect.poll(async () => Number(await secondsDisplay.textContent())).toBeGreaterThan(50);
    await minutesInput.press('ArrowUp');
    await minutesInput.press('ArrowUp');
    await expect(minutesInput).toHaveValue('15');
    await this.modPage.page.waitForTimeout(2200);
    await expect(minutesInput).toHaveValue('15');
    await expect(minutesInput).toHaveAttribute('aria-valuetext', '15');
    await minutesInput.blur();

    const hoursInput = this.modPage.page.locator(e.breakoutRoomTimerHoursInput);
    await hoursInput.focus();
    await hoursInput.press('ArrowDown');
    await this.modPage.page.waitForTimeout(2200);
    await expect(hoursInput).toHaveValue('00');
    await expect(hoursInput).toHaveAttribute('aria-valuetext', '0');
    await expect(minutesInput).toHaveValue('15');
    await hoursInput.blur();

    // Decrease from 15 to 5 minutes by clicking in the minus button 10 times
    for (let i = 0; i < 10; i += 1) {
      await this.modPage.waitAndClick(e.decreaseBreakoutTimeButton);
    }

    await this.modPage.hasValue(
      e.breakoutRoomTimerMinutesInput,
      '05',
      'should have the breakout room time remaining counting down on the main meeting',
    );
    await expect(this.modPage.page.locator(e.breakoutRoomTimerMinutesInput)).toHaveAttribute('aria-valuetext', '5');

    await breakoutUserPage.hasText(
      e.timeRemaining,
      /[5-6]:[0-5][0-9]/,
      'should have the time remaining counting down on the breakout room',
    );

    // Once the countdown is below one minute, an edit that would be shorter than
    // the one-minute minimum must keep exposing the clamped value after settling.
    await minutesInput.fill('0');
    await minutesInput.blur();
    await expect
      .poll(
        async () => {
          const [minutesValue, secondsValue] = await Promise.all([
            this.modPage.page.locator(e.breakoutRoomTimerMinutesDisplay).textContent(),
            secondsDisplay.textContent(),
          ]);
          return Number(minutesValue) * 60 + Number(secondsValue);
        },
        { timeout: 20000 },
      )
      .toBeLessThanOrEqual(45);
    await secondsInput.focus();
    await secondsInput.fill('20');
    await expect(secondsInput).toHaveValue('00');
    await expect(secondsInput).toHaveAttribute('aria-valuetext', '0');
    await this.modPage.page.waitForTimeout(2200);
    await expect(secondsInput).toHaveValue('00');
    await expect(secondsInput).toHaveAttribute('aria-valuetext', '0');
  }

  async inviteUserAfterCreatingRooms() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.hasText(
      e.smallToastMsg,
      e.inviteSentRoom1,
      `should appear the text "${e.inviteSentRoom1}" on the toast message after dropping the ` +
        `attendee into the breakout room.`,
    );

    await this.userPage.hasElement(
      e.modalConfirmButton,
      'should display the modal confirm button for the attendee to join the meeting',
    );
    await this.userPage.waitAndClick(e.modalDismissButton);
  }

  async usernameShowsBelowRoomsName() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.joinRoom();
    await this.modPage.hasElement(e.presentationTitle, 'should display the presentation title on the breakout room');
    await this.modPage.hasText(
      e.userNameBreakoutRoom,
      /Attendee/,
      'should have the attendee name on the breakout room below a room on the main breakout panel',
    );
  }

  async showBreakoutRoomTimeRemaining() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title on the breakout room',
    );

    // Decrease from 15 to 5 minutes by clicking in the minus button 10 times
    for (let i = 0; i < 10; i += 1) {
      await this.modPage.waitAndClick(e.decreaseBreakoutTimeButton);
    }

    await this.modPage.hasText(
      e.breakoutRoomTimerMinutesDisplay,
      '04',
      'should have the breakout room time remaining counting down on the main meeting',
    );

    await breakoutUserPage.hasText(
      e.timeRemaining,
      /[4-5]:[0-5][0-9]/,
      'should display the remaining time inside the breakout room',
    );
  }

  async endAllBreakoutRooms() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await this.endAllBreakoutRoomsCheck();
  }

  // The moderator is offered to create rooms again once none is running
  async endAllBreakoutRoomsCheck() {
    const createButton = this.modPage.page.locator(e.createBreakoutRoomsButton);
    await expect(async () => {
      if (!(await createButton.isVisible().catch(() => false))) {
        await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
      }
      await expect(createButton).toBeVisible({ timeout: ELEMENT_WAIT_TIME });
    }, 'should display create breakout rooms button after ending all breakout rooms').toPass({
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
  }

  // run with ENDED_ROOM_WITHOUT_LOGOUT_URL_OVERRIDE on the context
  async stayInEndedRoom() {
    const breakoutUserPage = await this.joinRoom();
    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedByModeratorLabel,
      'should tell the attendee that the moderator ended the breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await breakoutUserPage.hasText(
      e.meetingEndedCountdown,
      CLOSE_TAB_COUNTDOWN_MESSAGE,
      'should show the countdown to the tab closing',
    );

    await breakoutUserPage.waitAndClick(e.stayOnMeetingEndedPage);
    await breakoutUserPage.wasRemoved(e.meetingEndedCountdown, 'should remove the countdown once stopped');
    await expect(
      breakoutUserPage.page.locator(e.redirectButton),
      'should move the focus to the OK button, offered in a breakout even without a logout URL',
    ).toBeFocused();
    // longer than the countdown it stopped
    await breakoutUserPage.page.waitForTimeout(SHORT_TAB_CLOSE_DELAY + 2000);
    expect(breakoutUserPage.page.isClosed(), 'should keep the ended room tab open').toBe(false);
    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedByModeratorLabel,
      'should keep telling the attendee that the room ended',
    );
    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedCloseTabMessage,
      'should tell the attendee that the button closes the tab',
    );
    await expect(
      breakoutUserPage.page.locator(e.meetingEndedModal),
      'should not send the attendee of an ended room to a home screen',
    ).not.toContainText('continue to the home screen');
    await confirmRedirectClosesBreakout(breakoutUserPage);
  }

  async endingRoomsReturnsAudioToMain() {
    const breakoutUserPage = await this.joinRoom(true);
    await breakoutUserPage.hasElement(e.isTalking, 'the attendee should be talking in the breakout room');

    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedByModeratorLabel,
      'should tell the attendee that the moderator ended the breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(
      e.audioDropdownMenu,
      'should put the attendee back in the main room audio',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.userPage.hasElement(e.muteMicButton, 'should keep the attendee unmuted, as in the breakout room');
    await expect(
      isTalkingLocator(this.modPage, this.userPage.username),
      'the moderator should hear the attendee in the main room',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  async endingRoomsKeepsTheBreakoutMuteState() {
    const breakoutUserPage = await this.joinRoom(true);
    await breakoutUserPage.hasElement(e.isTalking, 'the attendee should be talking in the breakout room');
    await breakoutUserPage.waitAndClick(e.muteMicButton);
    await breakoutUserPage.hasElement(e.unmuteMicButton, 'should mute the attendee in the breakout room');

    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await this.userPage.hasElement(
      e.audioDropdownMenu,
      'should put the attendee back in the main room audio',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.userPage.page.waitForTimeout(AUDIO_REJOIN_SETTLE_TIME);
    await this.userPage.hasElement(e.unmuteMicButton, 'should keep the attendee muted, as in the breakout room');
    await expect(
      isTalkingLocator(this.modPage, this.userPage.username),
      'the moderator should not hear the attendee who muted in the breakout room',
    ).toBeHidden();
  }

  async roomsEndWhenTimeRunsOut() {
    const breakoutUserPage = await this.joinRoom();
    // Asking for no time at all leaves the shortest the timer accepts: one minute
    await this.modPage.fill(e.breakoutRoomTimerMinutesInput, '0');
    await breakoutUserPage.hasText(
      e.timeRemaining,
      /remaining: 0[01]:[0-5][0-9]/,
      'should cut the time left in the breakout room to one minute',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedAfterDurationLabel,
      'should end the breakout room when its time runs out',
      SHORTEST_BREAKOUT_END_TIME,
    );
    await this.endAllBreakoutRoomsCheck();
  }

  async moveUserToOtherRoom() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );

    await this.modPage.hasText(
      e.userNameBreakoutRoom,
      /Attendee/,
      'should display the user name below the first breakout room name',
    );

    await this.modPage.dragDropSelector(e.moveUser, e.breakoutBox2);
    const roomLabel = getDefaultLocaleValue('app.createBreakoutRoom.room');
    const transferToast = getDefaultLocaleValue('app.createBreakoutRoom.removedAndInvitedToast')
      .replace('{userName}', 'Attendee')
      .replace('{fromRoomName}', roomLabel.replace('{roomNumber}', '1'))
      .replace('{toRoomName}', roomLabel.replace('{roomNumber}', '2'));
    await this.modPage.hasText(e.smallToastMsg, transferToast, 'should report both rooms after moving the attendee');

    await this.userPage.hasElement(
      e.modalConfirmButton,
      'should display the modal confirm button for the user to join the breakout room',
    );

    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutUserMovedLabel,
      'should tell the attendee they were moved to another room in the meeting ended modal of the breakout page',
    );
    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutEndedCloseTabMessage,
      'should tell the attendee the button closes the breakout tab',
    );
    await breakoutUserPage.hasElement(
      e.redirectButton,
      'should display the redirect button in the meeting ended modal after being moved to another room',
    );

    await this.userPage.waitAndClick(e.modalConfirmButton);
    await this.modPage.hasText(
      e.userNameBreakoutRoom2,
      /Attendee/,
      'should display the user name below the second breakout room name',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async unassignUserFromRoom(action: 'removeButton' | 'dragToUnassigned') {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );

    await this.modPage.hasText(
      e.userNameBreakoutRoom,
      /Attendee/,
      'should display the user name below the first breakout room name',
    );

    if (action === 'removeButton') {
      await this.modPage.waitAndClick(e.unassignUserFromRoom1);
    } else {
      await this.modPage.dragDropSelector(e.moveUser, e.breakoutBox0);
    }

    await breakoutUserPage.hasText(
      e.meetingEndedModal,
      e.breakoutUserUnassignedLabel,
      'should tell the attendee they were removed from the breakout room in its meeting ended modal',
    );
    await this.modPage.wasRemoved(
      e.userNameBreakoutRoom,
      'should remove the user name from the first breakout room after unassigning the user',
    );
    await expect(
      this.modPage.page.locator(e.unassignedUser, { hasText: /^Attendee$/ }),
      'should list the attendee among the unassigned users after unassigning them',
    ).toBeVisible({ timeout: ELEMENT_WAIT_TIME });

    await this.userPage.page.bringToFront();
    await this.userPage.hasElement(
      e.breakoutNotAssigned,
      'should show the attendee as not assigned to any breakout room in the main room',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async exportBreakoutNotes() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');
    const { sharedNotesEnabled } = this.modPage.settings || {};

    if (!sharedNotesEnabled) {
      await this.modPage.hasElement(
        e.messagesSidebarButton,
        'should display the chat button to access the public chat',
      );
      await this.modPage.wasRemoved(
        e.sharedNotesSidebarButton,
        'should not display the shared notes when it is disabled',
      );
      return;
    }
    // join room and type on the shared notes
    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );
    await breakoutUserPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await breakoutUserPage.page.waitForTimeout(2000); // wait for the whiteboard to stabilize
    await breakoutUserPage.waitAndClick(e.sharedNotesSidebarButton);
    await breakoutUserPage.hasElement(
      e.hideNotesLabel,
      'should display the hide notes element when shared notes is opened',
    );
    const notesLocator = getBlockNoteEditorLocator(breakoutUserPage);
    await notesLocator.click(); // BlockNote needs focus before typing
    await notesLocator.pressSequentially(e.message);
    // making sure there's enough time for the typing to finish
    await breakoutUserPage.page.waitForTimeout(1000);
    // end breakout rooms
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.finishBreakoutButton);
    // check if the notes were exported
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should display the presentation upload progress toast',
    );
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    const shareNotesPDF = await this.modPage.getLocatorByIndex(e.presentationNames, 1);
    await expect(shareNotesPDF, 'should have the Notes name on the share notes pdf').toHaveText(/Notes/, {
      timeout: 30000,
    });
    await this.modPage.hasElementCount(e.presentationNames, 2, 'should display 2 items'); // This checks if no other content was exported.
    const shareNotesPDFThumbnail = await this.modPage.getLocatorByIndex(e.presentationThumbnails, 1);
    const slideBeforeSharing = await getCurrentSlideSrc(this.modPage);
    await shareNotesPDFThumbnail.click();
    await this.modPage.waitAndClick(e.sharePresentationButton);
    await hasCurrentPresentationToastElement(this.modPage, {
      description: 'should display the current presentation toast when changing to the whiteboard exported file',
    });
    await waitForSlideChange(this.modPage, slideBeforeSharing);
    await waitForSlideToSettle(this.modPage);

    // visual assertion
    const wbLocator = await this.modPage.page.locator(e.whiteboard);
    await expect(wbLocator).toHaveScreenshot('capture-breakout-notes.png', {
      maxDiffPixels: 1500,
    });
  }

  async exportBreakoutWhiteboard() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const { sharedNotesEnabled } = this.modPage.settings || {};
    if (!sharedNotesEnabled) {
      await this.modPage.hasElement(
        e.messagesSidebarButton,
        'should display the chat button to access the public chat',
      );
      await this.modPage.wasRemoved(e.sharedNotesSidebarButton, 'should have removed the shared notes');
      return;
    }
    // join room and draw a line
    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should have the presentation title displayed on the breakout room',
    );
    await breakoutUserPage.waitAndClick(e.sharedNotesSidebarButton);
    await breakoutUserPage.hasElement(
      e.hideNotesLabel,
      'should display the hide notes element when shared notes is opened',
    );
    await breakoutUserPage.hasElement(
      e.whiteboard,
      'should display the whiteboard on breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await breakoutUserPage.waitAndClick(e.wbShapesButton);
    await breakoutUserPage.waitAndClick(e.wbLineShape);
    const wbBreakout = await breakoutUserPage.page.$(e.whiteboard);
    if (!wbBreakout) throw Error('Failed to get whiteboard breakout element');
    const wbBoxBreakout = await wbBreakout.boundingBox();
    if (!wbBoxBreakout) throw Error('Failed to get the bounding box of whiteboard breakout element');

    await breakoutUserPage.page.mouse.move(
      wbBoxBreakout.x + 0.3 * wbBoxBreakout.width,
      wbBoxBreakout.y + 0.3 * wbBoxBreakout.height,
    );
    await breakoutUserPage.page.mouse.down();
    await breakoutUserPage.page.mouse.move(
      wbBoxBreakout.x + 0.7 * wbBoxBreakout.width,
      wbBoxBreakout.y + 0.7 * wbBoxBreakout.height,
    );
    await breakoutUserPage.page.mouse.up();
    // making sure there's enough time for the drawing to finish
    await breakoutUserPage.page.waitForTimeout(1000);
    // end breakout rooms
    await this.modPage.waitAndClick(e.finishBreakoutButton);

    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should display the presentation upload progress toast',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    const whiteboardPDF = await this.modPage.getLocatorByIndex(e.presentationNames, 1);
    await expect(whiteboardPDF).toHaveText(/Whiteboard/, { timeout: 30000 });
    await this.modPage.hasElementCount(e.presentationNames, 2, 'should display 2 items'); // This checks if no other content was exported.
    await this.modPage.press('Escape'); // close the media sharing menu
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should display the presentation upload progress toast with the exported whiteboard',
    );
    await this.modPage.page.locator(e.presentationUploadProgressToast).click({
      position: {
        x: 0.5,
        y: 1,
      },
      timeout: ELEMENT_WAIT_TIME,
    });
    await this.modPage.wasRemoved(
      e.presentationUploadProgressToast,
      'should have removed the presentation upload progress toast after clicking on it',
    );
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    const whiteboardPDFThumbnail = await this.modPage.getLocatorByIndex(e.presentationThumbnails, 1);
    const slideBeforeSharing = await getCurrentSlideSrc(this.modPage);
    await whiteboardPDFThumbnail.click();
    await this.modPage.waitAndClick(e.sharePresentationButton);
    await this.modPage.press('Escape'); // close the media sharing menu
    await hasCurrentPresentationToastElement(this.modPage, {
      description: 'should display the current presentation toast when changing to the whiteboard exported file',
    });
    await waitForSlideChange(this.modPage, slideBeforeSharing);
    await waitForSlideToSettle(this.modPage);
    // visual assertion
    const wbLocator = await this.modPage.page.locator(e.whiteboard);
    // the pointer and the focused Media Area button leave a tooltip over the capture
    const restoreFocus = await prepareForScreenshot(this.modPage);
    await expect(wbLocator).toHaveScreenshot('capture-breakout-whiteboard.png', {
      maxDiffPixels: 1500,
    });
    await restoreFocus();
  }

  async userCanChooseRoom() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.userPage.page.bringToFront();

    await this.userPage.hasElementEnabled(e.selectBreakoutRoomBtn, 'should display the select breakout room button');
    await this.userPage.hasElementEnabled(e.modalConfirmButton, 'should display the modal confirm button');

    await this.userPage.waitAndClick(e.selectBreakoutRoomBtn);
    await this.userPage.hasNElements(e.roomOption, 2, 'should display 2 room options');
    await this.userPage.page.locator(e.roomOption).nth(1).click();
    await this.userPage.waitAndClick(e.modalConfirmButton);

    const breakoutUserPage = await this.userPage.getLastTargetPage(this.context);
    await breakoutUserPage.page.bringToFront();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title on the breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async breakoutWithDifferentPresentations() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.closeAllToastNotifications();
    // upload presentations
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName);
    await this.modPage.closeAllToastNotifications();
    // create breakouts
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitForSelector(e.randomlyAssign);
    // needed for better create breakout rooms button disposition
    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
    // select different presentation for the first breakout room
    const changeSlideBreakoutLocator = await this.modPage.page.locator(e.changeSlideBreakoutRoom1);
    // open the Select dropdown
    await changeSlideBreakoutLocator.click();
    const listbox = this.modPage.page.locator('ul[role="listbox"]');
    await expect(
      listbox.locator('li[role="option"]'),
      'should display 3 available option on presentation selection (current slide, default and uploaded presentation)',
    ).toHaveCount(3);
    // change to default, other breakout will have the uploaded one as it's the current presentation
    await listbox.locator('li[role="option"]', { hasText: 'default.pdf' }).click();
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton);
    await this.userPage.waitAndClick(e.modalDismissButton);
    // join user to breakout room and check the presentation loaded
    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.modPage.waitForSelector(e.breakoutRoomSidebarButton);
    const breakoutModPage = await this.joinRoomWithModerator();
    await breakoutModPage.waitForSelector(e.presentationTitle);
    await breakoutModPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await breakoutModPage.closeAllToastNotifications();
    // Wait for presentations to fully load and stabilize
    await breakoutModPage.page.waitForTimeout(2000);
    // visual assertion on the presentations
    await expect(breakoutModPage.page).toHaveScreenshot('moderator-page-first-room.png');
    await expect(breakoutUserPage.page).toHaveScreenshot('attendee-page-second-room.png');
  }

  async callModerator() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );

    // open breakout sidebar in the breakout room and click call moderator
    await breakoutUserPage.waitAndClick(e.breakoutRoomSidebarButton);
    await breakoutUserPage.waitAndClick(e.callModeratorButton);

    // verify success notification on breakout user page
    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.callModeratorSentToast,
      'should display the "Moderators have been notified." toast notification',
    );

    // verify chat message on moderator page
    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.hasElement(
      `${e.chatMessageItem}[data-message-type="breakoutCallModeratorMsg"]`,
      'should display a chat message with data-message-type="breakoutCallModeratorMsg"',
    );
    await this.modPage.hasText(
      `${e.chatMessageItem}[data-message-type="breakoutCallModeratorMsg"] p`,
      e.requestingModeratorAssistance,
      'should display the call moderator message in the moderator public chat',
    );
  }

  async callModeratorCooldown() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );

    // open breakout sidebar and click call moderator
    await breakoutUserPage.waitAndClick(e.breakoutRoomSidebarButton);
    await breakoutUserPage.waitAndClick(e.callModeratorButton);
    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.callModeratorSentToast,
      'should display the "Moderators have been notified." toast notification',
    );

    // click again immediately to trigger cooldown
    await breakoutUserPage.waitAndClick(e.callModeratorButton);
    await breakoutUserPage.hasText(
      e.smallToastMsg,
      e.callModeratorCooldownToast,
      'should display the "Please wait before calling the moderators again." cooldown toast',
    );
  }

  async returnToMainSessionFromSidebar() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    const breakoutUserPage = await this.joinRoom();
    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );

    // click the return to main session button from the breakout sidebar
    await breakoutUserPage.waitAndClick(e.breakoutRoomSidebarButton);
    await breakoutUserPage.waitAndClick(e.returnToMainSessionButton);

    await breakoutUserPage.hasElement(
      e.meetingEndedModal,
      'should display the meeting ended modal after returning to main session',
    );
    await confirmRedirectClosesBreakout(breakoutUserPage);

    await this.userPage.hasElement(
      e.joinAudio,
      'should display the join audio button after returning to the main session',
    );
  }

  // Starts the recording as the moderator of the given meeting
  protected static async startRecording(moderatorPage: Page, description = 'the moderator should start the recording') {
    // Under LiveKit a page that closed the audio modal is joining audio muted, and the "You have joined the
    // audio conference" toast of that join lands over the recording indicator. Wait for the audio controls
    // to settle first: out of audio with the join button enabled, or in audio.
    const audioControls = moderatorPage.page.locator(
      `${e.joinAudio}:enabled, ${e.audioDropdownMenu}, ${e.muteMicButton}, ${e.unmuteMicButton}`,
    );
    await expect(audioControls.first(), 'the audio controls should settle before the recording starts').toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    // toasts of a freshly joined meeting cover the recording indicator
    await moderatorPage.closeAllToastNotifications();
    await moderatorPage.waitAndClick(e.recordingIndicator);
    await moderatorPage.waitAndClick(e.confirmRecordingButton);
    await expect(moderatorPage.page.locator(`${e.recordingIndicator} button`), description).toHaveAttribute(
      'aria-label',
      'Pause recording',
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );
  }

  // The rooms must have been created with the record option.
  async recordInBreakoutRoom() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    const { data } = await getMeetingInfo(this.modPage.meetingId);
    const parentMeetingId = data.response.internalMeetingID[0];
    const breakoutRoomIds = data.response.breakoutRooms?.[0]?.breakout ?? [];

    const breakoutModPage = new Page(this.browser, await this.joinFirstBreakoutRoomAsModerator());
    await Join.startRecording(breakoutModPage, 'the moderator should be able to record inside the breakout room');
    await breakoutModPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await this.endAllBreakoutRooms();

    const { recordId, recording } = await waitForPublishedRecording(this.modPage.page, breakoutRoomIds.join(','));
    expect(recording.isBreakout?.[0], `record ${recordId} should be marked as a breakout recording`).toBe('true');
    expect(recording.breakout?.[0]?.parentId?.[0], `record ${recordId} should name the parent meeting`).toBe(
      parentMeetingId,
    );
    expect(recording.breakout?.[0]?.sequence?.[0], `record ${recordId} should be of the first room`).toBe('1');
  }

  // Joins the room from the invitation the attendee got when the rooms were created
  protected async joinRoomFromInvitation(attendee: Page): Promise<Page> {
    if (!this?.modPage) throw new Error('modPage not initialized');

    const breakoutTab = await attendee.handleNewTab(e.modalConfirmButton, attendee.page.context());
    const breakoutPage = new Page(this.browser, breakoutTab, this.modPage.testInfo);
    await breakoutPage.hasElement(e.presentationTitle, 'should load the breakout room', ELEMENT_WAIT_EXTRA_LONG_TIME);
    await breakoutPage.closeAudioModal();
    return breakoutPage;
  }

  // The attendee is already in a room created without "inherit lock settings" when the moderator denies
  // public chat and webcams there: the locks have to bind the attendee, as they do in the main room
  async locksAppliedInRoomWithoutInheritanceBindAttendee() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitForSelector(e.attendeeNotAssigned, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.hasText(e.breakoutBox1, this.userPage.username, 'should assign the attendee to the first room');
    // unticked explicitly: public.app.breakouts.inheritLockSettingsByDefault sets the checkbox's initial state
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await Create.setCheckboxChecked(this.modPage.page, e.inheritLockSettingsCheckbox, false);
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size

    const roomUserPage = await this.joinRoomFromInvitation(this.userPage);
    await roomUserPage.hasElementEnabled(
      e.chatBox,
      'should let the attendee use the public chat of the room before any lock',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await roomUserPage.hasElementEnabled(e.joinVideo, 'should let the attendee share a webcam before any lock');

    const roomModTab = await this.joinFirstBreakoutRoomAsModerator();
    const roomModPage = new Page(this.browser, roomModTab, this.modPage.testInfo);
    await Create.openLockViewersPermissions(roomModTab);
    await Create.setPermissionAllowed(roomModTab, e.lockPublicChat, false);
    await Create.setPermissionAllowed(roomModTab, e.lockShareWebcam, false);
    await roomModPage.waitAndClick(e.applyLockSettings);
    await roomModPage.wasRemoved(e.applyLockSettings, 'should close the lock viewers modal once applied');

    await roomUserPage.hasElementDisabled(
      e.chatBox,
      'should disable the public chat input for the attendee once the moderator locks it in the room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await roomUserPage.hasElementDisabled(
      e.joinVideo,
      'should disable the webcam button for the attendee once the moderator locks webcams in the room',
    );

    // The server has to refuse the attendee's message too, not only the client. akka-apps handles a meeting's
    // messages in order, so once the moderator sees their own later message the attendee's has been handled.
    const attendeeMessage = `attendee message ${Date.now()}`;
    const moderatorMessage = `moderator message ${Date.now()}`;
    for (const [sender, message] of [
      [roomUserPage, attendeeMessage],
      [roomModPage, moderatorMessage],
    ] as const) {
      const { data, errors } = await graphql(sender, SEND_CHAT_MESSAGE, { chatId: PUBLIC_CHAT_ID, message });
      expect(errors, 'the GraphQL layer should pass the public chat message on').toBeUndefined();
      expect(data?.chatSendMessage, 'the GraphQL layer should accept the public chat message').toBe(true);
    }
    const readPublicMessages = async () =>
      (await readRows<{ message: string }>(roomModPage, PUBLIC_CHAT_MESSAGES, 'chat_message_public')).map(
        ({ message }) => message,
      );
    await expect
      .poll(readPublicMessages, {
        message: 'the moderator should receive their own message',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toContainEqual(expect.stringContaining(moderatorMessage));
    expect(
      (await readPublicMessages()).some((message) => message.includes(attendeeMessage)),
      'the server should not deliver a public message from the locked attendee',
    ).toBe(false);
  }

  // breakoutRoomsPrivateChatEnabled=false on the parent puts privateChat among the disabled features
  // of each room, so the attendees of a room get no private chat with each other while the parent
  // keeps it
  async privateChatDisabledInRooms() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');
    if (!this?.userPage2) throw new Error('userPage2 not initialized');

    const secondAttendeeRow = userListRowOf(this.userPage2.username);
    const privateChatWithSecondAttendee = privateChatOptionOf(this.userPage2.username);

    // control: the parent meeting offers the private chat between the attendees
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasElement(
      privateChatWithSecondAttendee,
      'should offer the attendee a private chat with the other attendee in the main room',
    );

    // both attendees go to the first room
    await this.createRoomsWith([this.userPage, this.userPage2]);

    const breakoutUserPage = await this.joinRoomFromInvitation(this.userPage);
    await this.joinRoomFromInvitation(this.userPage2);

    const [room] = await readRows<RoomPrivateChat>(breakoutUserPage, ROOM_PRIVATE_CHAT, 'meeting');
    expect(
      room?.breakoutPolicies?.privateChatEnabled,
      'the room should take breakoutRoomsPrivateChatEnabled=false from its parent',
    ).toBe(false);
    expect(room?.disabledFeatures, 'the room should count privateChat among its disabled features').toContain(
      'privateChat',
    );

    await breakoutUserPage.waitAndClick(e.usersListSidebarButton);
    await breakoutUserPage.hasElement(
      secondAttendeeRow,
      'should list the other attendee in the breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await breakoutUserPage.wasRemoved(
      privateChatWithSecondAttendee,
      'should not offer the attendee a private chat with the other attendee in the breakout room',
    );
  }

  // The rooms are created with the capture options the meeting asked for, without touching them,
  // and the captured files come back named after breakoutRoomsCapture*Filename.
  async capturedFilesFollowCreateParameters(slidesFilename: string, notesFilename: string) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.create();
    const breakoutUserPage = await this.joinRoom();
    const [room] = await readRows<RoomCapturePolicies>(breakoutUserPage, ROOM_CAPTURE_POLICIES, 'meeting');
    expect(room?.breakoutPolicies, 'the room should capture what the meeting asked for, with its file names').toEqual({
      captureSlides: true,
      captureNotes: true,
      captureSlidesFilename: slidesFilename,
      captureNotesFilename: notesFilename,
    });

    // there is only something to capture with an annotation and a notes revision
    await breakoutUserPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await breakoutUserPage.waitAndClick(e.wbShapesButton);
    await breakoutUserPage.waitAndClick(e.wbLineShape);
    const wbBreakout = await breakoutUserPage.page.$(e.whiteboard);
    const wbBox = await wbBreakout?.boundingBox();
    if (!wbBox) throw Error('Failed to get the bounding box of whiteboard breakout element');
    await breakoutUserPage.page.mouse.move(wbBox.x + 0.3 * wbBox.width, wbBox.y + 0.3 * wbBox.height);
    await breakoutUserPage.page.mouse.down();
    await breakoutUserPage.page.mouse.move(wbBox.x + 0.7 * wbBox.width, wbBox.y + 0.7 * wbBox.height);
    await breakoutUserPage.page.mouse.up();
    await breakoutUserPage.waitAndClick(e.sharedNotesSidebarButton);
    const notesLocator = getBlockNoteEditorLocator(breakoutUserPage);
    await notesLocator.click(); // BlockNote needs focus before typing
    await notesLocator.pressSequentially(e.message);
    // making sure there's enough time for the drawing and the typing to reach the server
    await breakoutUserPage.page.waitForTimeout(2000);

    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await expect
      .poll(
        async () =>
          (await readRows<PresentationName>(this.modPage, PRESENTATION_NAMES, 'pres_presentation'))
            .filter((presentation) => presentation.uploadCompleted)
            .map((presentation) => presentation.name)
            .sort(),
        {
          message: 'the captured files should be named after the create parameters',
          timeout: CAPTURED_FILES_WAIT_TIME,
        },
      )
      .toEqual(['default.pdf', `${notesFilename}.pdf`, `${slidesFilename}.pdf`].sort());
  }

  // The moderator can still switch a capture option off: the room records what the panel sent.
  async untickedCaptureOptionIsNotApplied() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.createWithCaptureOptions(false, true);
    const breakoutUserPage = await this.joinRoom();
    const [room] = await readRows<RoomCapturePolicies>(breakoutUserPage, ROOM_CAPTURE_POLICIES, 'meeting');
    expect(
      room?.breakoutPolicies?.captureSlides,
      'the room should not capture the whiteboard the moderator unticked',
    ).toBe(false);
    expect(room?.breakoutPolicies?.captureNotes, 'the room should capture the shared notes left ticked').toBe(true);
  }

  // Each room of the batch gets its own capture file names: the first keeps the create parameter,
  // the next ones are numbered, even when one parameter is a prefix of the other.
  async captureFilenamesAreNumberedPerRoom(notesFilename: string, slidesFilename: string) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');
    if (!this?.userPage2) throw new Error('userPage2 not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitForSelector(e.attendeeNotAssigned, ELEMENT_WAIT_EXTRA_LONG_TIME);
    // the unassigned users are listed by name, so both attendees come before the moderator
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.hasText(e.breakoutBox1, this.userPage.username, 'should assign the attendee to the first room');
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox2);
    await this.modPage.hasText(
      e.breakoutBox2,
      this.userPage2.username,
      'should assign the other attendee to the second room',
    );
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size

    const firstRoomPage = await this.joinRoomFromInvitation(this.userPage);
    const secondRoomPage = await this.joinRoomFromInvitation(this.userPage2);
    const [firstRoom] = await readRows<RoomCapturePolicies>(firstRoomPage, ROOM_CAPTURE_POLICIES, 'meeting');
    const [secondRoom] = await readRows<RoomCapturePolicies>(secondRoomPage, ROOM_CAPTURE_POLICIES, 'meeting');
    expect(firstRoom?.breakoutPolicies, 'the first room should keep the names of the create parameters').toMatchObject({
      captureNotesFilename: notesFilename,
      captureSlidesFilename: slidesFilename,
    });
    expect(secondRoom?.breakoutPolicies, 'the second room should get the next number of each name').toMatchObject({
      captureNotesFilename: `${notesFilename}(2)`,
      captureSlidesFilename: `${slidesFilename}(2)`,
    });
  }
}
