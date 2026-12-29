import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { getDefaultLocaleValue } from '../core/util';
import { LOGOUT_URL, REDIRECT_COUNTDOWN_MESSAGE } from '../meetingEnded/meetingEnded';
import { MultiUsers } from './multiusers';
import { openLockViewers, setGuestPolicyOption, withSeparateGuestQueues } from './util';

const GUEST_REDIRECT_DELAY = 15000;
const GUEST_REDIRECT_FIRST_MESSAGE = 'You will be taken to the home screen in 15 seconds.';
// a single jump of 13 s skips the 10 s reminder tick: the reminder must still be announced, with the real time
const GUEST_REDIRECT_REMINDER_MESSAGE = 'You will be taken to the home screen in 2 seconds.';
const GUEST_REDIRECT_LAST_MESSAGE = 'You will be taken to the home screen in one second.';

interface CountdownRecord {
  texts: string[];
  textAtFocus: string | null;
}

export class GuestPolicy extends MultiUsers {
  // These tests assume the separate queues unless a test's own clientSettingsOverrides say otherwise.
  async initModPage(...[page, options = {}]: Parameters<MultiUsers['initModPage']>) {
    await super.initModPage(page, {
      ...options,
      clientSettingsOverrides: withSeparateGuestQueues(options.clientSettingsOverrides),
    });
  }

  async initTwoWaitingQueues() {
    await this.initUserPage(this.context, {
      fullName: 'AuthenticatedViewer',
      shouldCloseAudioModal: false,
      shouldCheckAllInitialSteps: false,
    });
    await this.initUserPage2(this.context, {
      fullName: 'GuestViewer',
      joinParameter: 'guest=true',
      shouldCloseAudioModal: false,
      shouldCheckAllInitialSteps: false,
    });
    await this.userPage.hasText(
      e.guestMessage,
      /wait/,
      'should display the waiting message for the authenticated viewer',
    );
    await this.userPage2.hasText(e.guestMessage, /wait/, 'should display the waiting message for the guest viewer');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
  }

  async distinguishWaitingQueues() {
    await this.initTwoWaitingQueues();

    const authenticatedQueue = this.modPage.page.locator(e.authenticatedWaitingUsers);
    const guestQueue = this.modPage.page.locator(e.guestWaitingUsers);
    await expect(authenticatedQueue, 'should display the authenticated waiting users queue').toBeVisible();
    await expect(guestQueue, 'should display the guest waiting users queue').toBeVisible();
    // the notification dot is drawn with CSS and the participant count is a child of the
    // button, so both have to be in the button name (only the moderator has joined)
    await expect(
      this.modPage.page.locator(e.usersListSidebarButton),
      'should announce the participant count and the waiting users in the participants sidebar button name',
    ).toHaveAttribute(
      'aria-label',
      getDefaultLocaleValue('app.sidebarNavigation.button.ariaLabelWithCountAndState')
        .replace('{label}', getDefaultLocaleValue('app.userList.participantsTitle'))
        .replace('{count}', '1')
        .replace('{state}', getDefaultLocaleValue('app.sidebarNavigation.button.newNotifications')),
    );
    await authenticatedQueue.click();
    const allowAllAuthenticated = this.modPage.page.locator(e.allowAllAuthenticatedWaiting);
    const denyAllAuthenticated = this.modPage.page.locator(e.denyAllAuthenticatedWaiting);
    await expect(allowAllAuthenticated).toHaveText('Allow all authenticated (1)');
    await expect(denyAllAuthenticated).toHaveText('Deny all authenticated (1)');
    await expect(allowAllAuthenticated).toHaveCSS('color', 'rgb(0, 128, 129)');
    await expect(denyAllAuthenticated).toHaveCSS('color', 'rgb(223, 39, 33)');

    const actionButtonsBox = await allowAllAuthenticated.locator('..').boundingBox();
    const actionRowBox = await allowAllAuthenticated.locator('../..').boundingBox();
    expect(actionButtonsBox).not.toBeNull();
    expect(actionRowBox).not.toBeNull();
    const rightInset = actionRowBox!.x + actionRowBox!.width - actionButtonsBox!.x - actionButtonsBox!.width;
    expect(rightInset).toBeGreaterThanOrEqual(0);
    expect(rightInset).toBeLessThanOrEqual(8);
  }

  async denyEveryoneInWaitingQueues() {
    await this.initTwoWaitingQueues();
    await this.modPage.waitAndClick(e.denyEveryone);

    await this.userPage.hasText(
      e.guestMessage,
      /denied/,
      'should deny the authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(e.guestMessage, /denied/, 'should deny the guest viewer', ELEMENT_WAIT_LONGER_TIME);
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveCount(0);
  }

  async allowEveryoneInWaitingQueues() {
    await this.initTwoWaitingQueues();
    await this.modPage.waitAndClick(e.allowEveryone);

    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should allow the authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(e.guestMessage, /approved/, 'should allow the guest viewer', ELEMENT_WAIT_LONGER_TIME);
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveCount(0);
  }

  async keepQueuesVisibleWhileSearching() {
    await this.initTwoWaitingQueues();
    await this.modPage.waitAndClick(e.guestWaitingUsers);
    await expect(this.modPage.page.getByText('[1] GuestViewer', { exact: true })).toBeVisible();
    await this.modPage.fill(e.userListSearch, 'AuthenticatedViewer');

    await expect(this.modPage.page.getByText('[1] GuestViewer', { exact: true })).toHaveCount(0);
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await expect(this.modPage.page.getByText('[1] AuthenticatedViewer', { exact: true })).toBeVisible();
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toBeVisible();
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toBeVisible();
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveText(/Waiting Guests\s*1$/);
    await this.modPage.waitAndClick(e.denyEveryone);
    await this.userPage.hasText(
      e.guestMessage,
      /denied/,
      'should deny the authenticated viewer excluded by the search',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(
      e.guestMessage,
      /denied/,
      'should deny the guest viewer excluded by the search',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async messageToGuestLobby() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.guestPolicyTab);
    await expect(
      this.modPage.page.getByRole('combobox', { name: 'Guest Policy', exact: true }),
      'should name the guest policy select',
    ).toHaveAccessibleDescription('Configure how guests are handled when trying to join the meeting.');
    await this.modPage.page.getByRole('switch', { name: "Message to the guests' lobby", exact: true }).click();
    const guestMessage = this.userPage.page.locator(e.guestMessage);
    await expect(
      guestMessage,
      'should render the guest message live region before its content changes',
    ).toHaveAttribute('aria-live', 'polite');
    const initialGuestMessage = await guestMessage.elementHandle();
    const firstMessage = 'first lobby message';
    const secondMessage = 'second lobby message';
    const successStatus = this.modPage.page.getByRole('status');
    await expect(successStatus).toBeEmpty();
    const initialSuccessStatus = await successStatus.elementHandle();
    await this.modPage.fill(e.waitingUsersLobbyMessage, firstMessage);
    await this.modPage.waitAndClick(e.sendLobbyMessage);
    await expect(successStatus).toHaveAttribute('aria-atomic', 'true');
    const visibleSuccessLabel = successStatus.locator('[data-test="lobbyMessageSuccessLabel"]');
    await expect(visibleSuccessLabel).toHaveText('Message sent successfully!');
    await expect(visibleSuccessLabel).toBeVisible();
    await expect(visibleSuccessLabel).toHaveAttribute('aria-hidden', 'true');
    const screenReaderSuccess = visibleSuccessLabel.locator('xpath=following-sibling::span');
    await expect(screenReaderSuccess).toHaveText(`Message sent successfully!: ${firstMessage}`);
    expect(
      await successStatus.evaluate((node, initialNode) => node === initialNode, initialSuccessStatus),
      'should update the existing message confirmation status region',
    ).toBe(true);
    await this.userPage.hasText(
      e.guestMessage,
      new RegExp(firstMessage),
      `should the guest message contain the text "${firstMessage}"`,
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await guestMessage.evaluate((node, initialNode) => node === initialNode, initialGuestMessage),
      'should update the existing guest message live region',
    ).toBe(true);
    await this.modPage.fill(e.waitingUsersLobbyMessage, secondMessage);
    await this.modPage.waitAndClick(e.sendLobbyMessage);
    await expect(screenReaderSuccess).toHaveText(`Message sent successfully!: ${secondMessage}`);
  }

  async allowAllAuthenticated() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasText(
      e.guestMessage,
      /wait/,
      'should the guest message contain the text "wait" for the attendee',
    );
    await this.userPage.hasText(
      e.positionInWaitingQueue,
      /first/,
      'should the position in waiting queue contain the text "first" for the attendee',
    );
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.allowAllAuthenticatedWaiting);

    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should the guest message contain the text "approved" for the attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.hasElement(
      e.viewerAvatar,
      'should display the viewer avatar for the moderator',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasElement(
      e.audioModal,
      'should display the audio modal for the attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async denyAllAuthenticated() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.denyAllAuthenticatedWaiting);

    await this.userPage.hasText(
      e.guestMessage,
      /denied/,
      'should the guest message contain the text "denied" for the attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async rememberChoice() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);

    await this.modPage.waitAndClick(e.rememberChoice);
    await this.modPage.hasElementEnabled(e.rememberChoice, 'should display the remember checkbox as enabled');
    await this.modPage.waitAndClick(e.denyAllAuthenticatedWaiting);

    await this.initUserPage2(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage2.hasElement(e.deniedMessageElement, 'should display the denied message for the attendee');
  }

  async messageToSpecificUser() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    const guestMessage = this.userPage.page.locator(e.guestMessage);
    await expect(
      guestMessage,
      'should render the guest message live region before its content changes',
    ).toHaveAttribute('aria-live', 'polite');
    const initialGuestMessage = await guestMessage.elementHandle();
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);

    await this.modPage.waitAndClick(e.privateMessageGuest);
    const firstMessage = 'first private message';
    const secondMessage = 'second private message';
    const successStatus = this.modPage.page.getByRole('status');
    await expect(successStatus).toBeEmpty();
    const initialSuccessStatus = await successStatus.elementHandle();
    await this.modPage.fill(e.inputPrivateLobbyMessage, firstMessage);
    await this.modPage.waitAndClick(e.sendPrivateLobbyMessage);
    await expect(successStatus).toHaveAttribute('aria-atomic', 'true');
    const visibleSuccessLabel = successStatus.locator('[data-test="lobbyMessageSuccessLabel"]');
    await expect(visibleSuccessLabel).toHaveText('Message sent successfully!');
    await expect(visibleSuccessLabel).toBeVisible();
    await expect(visibleSuccessLabel).toHaveAttribute('aria-hidden', 'true');
    const screenReaderSuccess = visibleSuccessLabel.locator('xpath=following-sibling::span');
    await expect(screenReaderSuccess).toHaveText(`Message sent successfully!: ${firstMessage}`);
    expect(
      await successStatus.evaluate((node, initialNode) => node === initialNode, initialSuccessStatus),
      'should update the existing private message confirmation status region',
    ).toBe(true);
    await this.modPage.fill(e.inputPrivateLobbyMessage, secondMessage);
    await expect(this.modPage.page.locator(e.inputPrivateLobbyMessage)).toBeFocused();
    await this.userPage.hasText(
      e.guestMessage,
      new RegExp(firstMessage),
      `should the guest message contain the text "${firstMessage}" for the attendee`,
      ELEMENT_WAIT_LONGER_TIME,
    );
    expect(
      await guestMessage.evaluate((node, initialNode) => node === initialNode, initialGuestMessage),
      'should update the existing guest message live region',
    ).toBe(true);
    await expect(successStatus).toBeEmpty();
    await expect(this.modPage.page.locator(e.inputPrivateLobbyMessage)).toHaveValue(secondMessage);
    await expect(this.modPage.page.locator(e.inputPrivateLobbyMessage)).toBeFocused();
    await this.modPage.waitAndClick(e.sendPrivateLobbyMessage);
    await expect(screenReaderSuccess).toHaveText(`Message sent successfully!: ${secondMessage}`);
    await expect(successStatus).toHaveCount(0);
  }

  async acceptSpecificUser() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasText(
      e.guestMessage,
      /wait/,
      'should the guest message contain the text "wait" for the attendee',
    );
    await this.userPage.hasText(
      e.positionInWaitingQueue,
      /first/,
      'should the position in waiting queue contain the text "first"',
    );
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.acceptGuest);
    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should the guest message contain the text "approved" for the attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await this.modPage.waitForSelector(e.viewerAvatar, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(e.audioModal, 'should display the audio modal for the attendee');
  }

  async denySpecificUser() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);

    await this.modPage.waitAndClick(e.denyGuest);
    await this.userPage.hasText(
      e.guestMessage,
      /denied/,
      'should the guest message contain the text "denied" for the attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  // the meeting is created with guestPolicy=ASK_MODERATOR and a logout URL the test answers;
  // the attendee's clock is faked and paused from the moment it waits, so the 15 s countdown only moves
  // when the test moves it, however long the setup takes
  async denyWaitingAttendeeOnFakeClock() {
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasText(e.guestMessage, /wait/, 'should keep the attendee waiting for a moderator');
    await this.userPage.page.clock.install();
    await this.userPage.page.clock.pauseAt(Date.now() + 1000);
    await this.recordGuestCountdown();
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.denyGuest);
    await this.userPage.hasText(e.guestMessage, /denied/, 'should deny the attendee', ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasText(
      e.guestDeniedCountdown,
      REDIRECT_COUNTDOWN_MESSAGE,
      'should show the denied attendee the countdown to the redirect',
    );
    // the countdown starts after the page is mounted: its first text, the one read with the focused
    // stay button, must already be the full delay
    const record = await this.readGuestCountdownRecord();
    expect(record.texts[0], 'should start the countdown at the full delay').toBe(GUEST_REDIRECT_FIRST_MESSAGE);
    expect(record.textAtFocus, 'should describe the focused stay button with the full delay').toBe(
      GUEST_REDIRECT_FIRST_MESSAGE,
    );
  }

  // records every text of the guest denied countdown, and its text when the stay button gets the focus
  async recordGuestCountdown() {
    await this.userPage.page.evaluate(
      ([countdownSelector, staySelector]) => {
        const record: CountdownRecord = { texts: [], textAtFocus: null };
        (window as unknown as { guestCountdownRecord: CountdownRecord }).guestCountdownRecord = record;
        const read = () => document.querySelector(countdownSelector)?.textContent ?? null;
        new MutationObserver(() => {
          const text = read();
          if (text !== null && text !== record.texts[record.texts.length - 1]) record.texts.push(text);
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
        document.addEventListener(
          'focusin',
          (event) => {
            if ((event.target as Element).matches(staySelector)) record.textAtFocus = read();
          },
          true,
        );
      },
      [e.guestDeniedCountdown, e.guestDeniedStay],
    );
  }

  async readGuestCountdownRecord(): Promise<CountdownRecord> {
    return this.userPage.page.evaluate(
      () => (window as unknown as { guestCountdownRecord: CountdownRecord }).guestCountdownRecord,
    );
  }

  async expectNoZeroSecondsCountdown() {
    const { texts } = await this.readGuestCountdownRecord();
    expect(
      texts.filter((text) => text.includes(' 0 seconds')),
      'should never show 0 seconds',
    ).toEqual([]);
  }

  async deniedGuestCanStay() {
    await this.denyWaitingAttendeeOnFakeClock();
    const { page } = this.userPage;
    const stayButton = page.locator(e.guestDeniedStay);
    await expect(stayButton, 'should move the focus to the stay button').toBeFocused();
    await expect(stayButton, 'should describe the stay button with the countdown').toHaveAccessibleDescription(
      REDIRECT_COUNTDOWN_MESSAGE,
    );

    await page.keyboard.press('Enter');
    await this.userPage.wasRemoved(e.guestDeniedCountdown, 'should remove the countdown once stopped');
    await this.userPage.wasRemoved(e.guestDeniedStay, 'should remove the stay button once stopped');
    await this.expectNoZeroSecondsCountdown();
    await expect(page.locator(e.guestDeniedLeave), 'should move the focus to the leave button').toBeFocused();
    await this.userPage.hasText(
      e.guestDeniedAnnouncement,
      e.countdownStoppedMessage,
      'should announce that the countdown stopped',
    );

    await page.clock.fastForward(GUEST_REDIRECT_DELAY + 5000);
    await this.userPage.hasText(e.guestMessage, /denied/, 'should keep the denied attendee on the page');

    await page.keyboard.press('Enter');
    await page.waitForURL(`${LOGOUT_URL}**`);
    expect(new URL(page.url()).searchParams.get('reasonCode'), 'should pass the code of the reason').toBe(
      'guest_deny_reason',
    );
  }

  async deniedGuestIsRedirectedAfterTheCountdown() {
    await this.denyWaitingAttendeeOnFakeClock();
    const { page } = this.userPage;
    await page.clock.fastForward(GUEST_REDIRECT_DELAY - 2000);
    await this.userPage.hasText(e.guestMessage, /denied/, 'should keep the denied attendee on the page meanwhile');
    await expect(
      page.locator(e.guestDeniedAnnouncement),
      'should announce the reminder once at or below 10 seconds, with the time actually left',
    ).toHaveText(GUEST_REDIRECT_REMINDER_MESSAGE);
    await page.clock.fastForward(1000);
    await expect(page.locator(e.guestDeniedCountdown), 'should keep counting down').toHaveText(
      GUEST_REDIRECT_LAST_MESSAGE,
    );
    await expect(page.locator(e.guestDeniedAnnouncement), 'should not announce the reminder again').toHaveText(
      GUEST_REDIRECT_REMINDER_MESSAGE,
    );
    await this.expectNoZeroSecondsCountdown();
    await page.clock.fastForward(2000);
    await page.waitForURL(`${LOGOUT_URL}**`);
    expect(new URL(page.url()).searchParams.get('reasonCode'), 'should pass the code of the reason').toBe(
      'guest_deny_reason',
    );
  }

  async keepsWaitingListOrderedByArrival() {
    const guestNames = ['LobbyAlpha', 'LobbyBravo', 'LobbyCharlie'];
    const arrivalOrder = guestNames.map((name, index) => `[${index + 1}] ${name}`);
    const positionInQueue = [/first/, /2/, /3/];

    await setGuestPolicyOption(this.modPage, e.askModerator);
    await this.modPage.page.waitForTimeout(500);

    // join one guest at a time, confirming each one's own queue position before the next joins, so
    // the arrival order is established independently of whatever the moderator's panel shows
    for (const [index, fullName] of guestNames.entries()) {
      const guestPage = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
      await guestPage.init(false, {
        fullName,
        meetingId: this.modPage.meetingId,
        shouldCloseAudioModal: false,
        shouldCheckAllInitialSteps: false,
      });
      await guestPage.hasText(
        e.positionInWaitingQueue,
        positionInQueue[index],
        `should report ${fullName} at position ${index + 1} of the waiting queue`,
      );
    }

    // guests joining without `guest=true` are authenticated, and that queue renders collapsed, so
    // the rows only enter the DOM once this toggle is clicked
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await expect(
      this.modPage.page.locator(e.waitingUserName),
      'should list the waiting users in order of arrival',
    ).toHaveText(arrivalOrder, { timeout: ELEMENT_WAIT_LONGER_TIME });

    // writing to a waiting user's row must not move them within the list
    await this.modPage.getLocatorByIndex(e.privateMessageGuest, 0).click();
    await this.modPage.getLocatorByIndex(e.inputPrivateLobbyMessage, 0).fill('orderprobe');
    await this.modPage.getLocatorByIndex(e.sendPrivateLobbyMessage, 0).click();

    // the echoed message and the row order arrive in the same subscription payload, so once the
    // moderator's own panel shows the message the post-update ordering is already rendered
    await expect(
      this.modPage.page.locator(e.privateLobbyMessageEcho, { hasText: 'orderprobe' }),
      "should echo the private lobby message back in the moderator's panel",
    ).toHaveCount(1, { timeout: ELEMENT_WAIT_LONGER_TIME });

    await expect(
      this.modPage.page.locator(e.waitingUserName),
      'should keep the waiting users in order of arrival after one of their rows is updated',
    ).toHaveText(arrivalOrder, { timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  async alwaysAccept() {
    await setGuestPolicyOption(this.modPage, e.askModerator);
    await setGuestPolicyOption(this.modPage, e.alwaysAccept);
    await this.modPage.page.waitForTimeout(500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasElement(e.audioModal, 'should display the audio modal for the attendee');
  }

  async alwaysDeny() {
    await setGuestPolicyOption(this.modPage, e.alwaysDeny);
    await this.modPage.page.waitForTimeout(1500);
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasElement(e.deniedMessageElement, 'should display the denied message for the attendee');
  }

  async alwaysAcceptAdmitsWaitingUsers(): Promise<void> {
    await this.initTwoWaitingQueues();
    await this.modPage.hasElement(e.lockViewersButton, 'should finish opening the users panel');
    await setGuestPolicyOption(this.modPage, e.alwaysAccept);
    await expect(
      this.modPage.page.getByText('The guest policy is now: Always accept'),
      'should confirm that the guest policy changed to Always accept',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should approve the authenticated viewer who was already waiting',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(
      e.guestMessage,
      /approved/,
      'should approve the guest viewer who was already waiting',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveCount(0);
    await this.userPage.hasElement(
      e.audioModal,
      'should display the audio modal for the authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasElement(
      e.audioModal,
      'should display the audio modal for the guest viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async rememberChoiceAcceptAdmitsTheRest(): Promise<void> {
    await this.initTwoWaitingQueues();
    await this.modPage.waitAndClick(e.rememberChoice);
    await expect(
      this.modPage.page.locator(`${e.rememberChoice} input`),
      'should keep Remember choice checked before accepting one user',
    ).toBeChecked();
    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.acceptGuest);
    await expect(
      this.modPage.page.getByText('The guest policy is now: Always accept'),
      'should confirm that Remember choice changed the policy to Always accept',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should approve the selected authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(
      e.guestMessage,
      /approved/,
      'should approve the other guest viewer after the policy change',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveCount(0);
    await this.userPage2.hasElement(
      e.audioModal,
      'should display the audio modal for the other guest viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  // Guard: Always deny applies only to later arrivals and leaves the existing queue actionable.
  async alwaysDenyKeepsWaitingUsers(): Promise<void> {
    await this.initTwoWaitingQueues();
    await this.modPage.hasElement(e.lockViewersButton, 'should finish opening the users panel');
    await setGuestPolicyOption(this.modPage, e.alwaysDeny);
    await expect(
      this.modPage.page.getByText('The guest policy is now: Always deny'),
      'should confirm that the guest policy changed to Always deny',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    const lateViewer = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
    await lateViewer.init(false, {
      fullName: 'LateViewer',
      meetingId: this.modPage.meetingId,
      shouldCloseAudioModal: false,
      shouldCheckAllInitialSteps: false,
    });
    await lateViewer.hasElement(
      e.deniedMessageElement,
      'should deny a viewer who arrives after the policy change',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.hasText(e.guestMessage, /wait/, 'should keep the authenticated viewer waiting');
    await this.userPage2.hasText(e.guestMessage, /wait/, 'should keep the guest viewer waiting');
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toBeVisible();
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toBeVisible();

    await this.modPage.waitAndClick(e.authenticatedWaitingUsers);
    await this.modPage.waitAndClick(e.acceptGuest);
    await this.userPage.hasText(
      e.guestMessage,
      /approved/,
      'should still allow the moderator to accept the authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toHaveCount(0);
    await this.modPage.waitAndClick(e.guestWaitingUsers);
    await this.modPage.waitAndClick(e.denyGuest);
    await this.userPage2.hasText(
      e.guestMessage,
      /denied/,
      'should still allow the moderator to deny the guest viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  // With combineGuestWaitingQueues, every waiting user is in one list, in order of arrival.
  async combinedWaitingList(): Promise<void> {
    // the guest first, so the order can only come from arrival, not from grouping by queue; one at a
    // time, each confirmed in the queue before the next joins
    await this.initUserPage(this.context, {
      fullName: 'GuestViewer',
      joinParameter: 'guest=true',
      shouldCloseAudioModal: false,
      shouldCheckAllInitialSteps: false,
    });
    await this.userPage.hasText(e.positionInWaitingQueue, /first/, 'should put the guest viewer first');
    await this.initUserPage2(this.context, {
      fullName: 'AuthenticatedViewer',
      shouldCloseAudioModal: false,
      shouldCheckAllInitialSteps: false,
    });
    await this.userPage2.hasText(e.positionInWaitingQueue, /2/, 'should put the authenticated viewer second');
    await this.modPage.waitAndClick(e.usersListSidebarButton);

    const waitingList = this.modPage.page.locator(e.waitingUsers);
    await expect(waitingList, 'should count every waiting user in one list').toHaveText(/Waiting Users\s*2$/);
    await expect(this.modPage.page.locator(e.authenticatedWaitingUsers)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.guestWaitingUsers)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.allowEveryone)).toHaveText('Allow everyone (2)');
    await waitingList.click();
    await expect(
      this.modPage.page.locator(e.waitingUserName),
      'should list the guest and the authenticated viewer in order of arrival',
    ).toHaveText(['[1] GuestViewer', '[2] AuthenticatedViewer']);
    await expect(this.modPage.page.locator(e.allowAllAuthenticatedWaiting)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.denyAllGuestWaiting)).toHaveCount(0);

    await this.modPage.fill(e.userListSearch, 'AuthenticatedViewer');
    await expect(
      this.modPage.page.locator(e.waitingUserName),
      'should keep the authenticated viewer at its place in the queue',
    ).toHaveText(['[2] AuthenticatedViewer']);
    await expect(waitingList, 'should keep counting the user the search leaves out').toHaveText(/Waiting Users\s*2$/);
    await this.modPage.waitAndClick(e.denyEveryone);
    await this.userPage.hasText(
      e.guestMessage,
      /denied/,
      'should deny the guest viewer the search leaves out',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.hasText(
      e.guestMessage,
      /denied/,
      'should deny the authenticated viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(waitingList).toHaveCount(0);
  }

  // Allow everyone shows for a single waiting user too, since the list has no allow all of its own.
  async combinedWaitingListAllowsOne(): Promise<void> {
    await this.initUserPage(this.context, { shouldCloseAudioModal: false, shouldCheckAllInitialSteps: false });
    await this.userPage.hasText(e.guestMessage, /wait/, 'should display the waiting message for the attendee');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.waitingUsers);
    await expect(this.modPage.page.locator(e.allowAllAuthenticatedWaiting)).toHaveCount(0);
    await expect(this.modPage.page.locator(e.allowEveryone)).toHaveText('Allow everyone (1)');
    await this.modPage.waitAndClick(e.allowEveryone);
    await this.userPage.hasText(e.guestMessage, /approved/, 'should approve the attendee', ELEMENT_WAIT_LONGER_TIME);
    await expect(this.modPage.page.locator(e.waitingUsers)).toHaveCount(0);
  }
}
