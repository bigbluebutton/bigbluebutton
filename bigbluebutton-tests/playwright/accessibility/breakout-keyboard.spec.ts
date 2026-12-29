import { expect } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { getLocaleValues } from '../options/util';
import { constants as joinParams } from '../parameters/constants';
import { MultiUsers } from '../user/multiusers';

const breakoutMessages = {
  room: 'app.createBreakoutRoom.room',
  roomCard: 'app.createBreakoutRoom.roomCardLabel',
  unassignedCard: 'app.createBreakoutRoom.unassignedUsersCardLabel',
  moved: 'app.createBreakoutRoom.movedAnnouncement',
  unassigned: 'app.createBreakoutRoom.movedToUnassignedAnnouncement',
  invited: 'app.createBreakoutRoom.inviteSentToast',
  transferred: 'app.createBreakoutRoom.removedAndInvitedToast',
};

function formatMessage(message: string, values: Record<string, string | number>) {
  return message.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
}

const politeAlert = '#aria-polite-alert';
const alertSlotTimeout = 20000;

const firstMoveItem = '[data-test^="moveUserTo"]';

test.describe('Breakout room keyboard accessibility', { tag: '@ci' }, () => {
  test('labels the room count and supports keyboard room renaming', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await modPage.waitAndClick(e.breakoutRoomSidebarButton);

    const roomCount = modPage.page.getByRole('group', { name: 'Number of rooms' });
    const countStatus = roomCount.getByRole('status');
    await expect(countStatus).toHaveText('02');
    await roomCount.locator(e.increaseRooms).press('Enter');
    await expect(countStatus).toHaveText('03');
    await roomCount.locator(e.decreaseRooms).press('Enter');
    await expect(countStatus).toHaveText('02');
    const messages = await getLocaleValues(breakoutMessages, 'en');
    const roomLabel = formatMessage(messages.roomCard, { roomName: 'Room 1', count: 0 });
    const roomCard = modPage.page.getByRole('group', { name: roomLabel });
    await expect(roomCard).toHaveAttribute('id', 'breakoutBox-1');
    await expect(roomCard.locator('span').filter({ hasText: /^00$/ })).toHaveAttribute('aria-hidden', 'true');
    const unassignedLabel = formatMessage(messages.unassignedCard, { count: 1 });
    const unassignedCard = modPage.page.getByRole('group', { name: unassignedLabel });
    await expect(unassignedCard.locator('span').filter({ hasText: /^01$/ })).toHaveAttribute('aria-hidden', 'true');
    const roomName = modPage.page.getByRole('button', { name: 'Rename Room 1' });
    await roomName.focus();
    await modPage.page.keyboard.press('Enter');
    const input = modPage.page.getByRole('textbox', { name: 'Room name' });
    await input.press('ControlOrMeta+A');
    await input.pressSequentially('Keyboard room');
    await input.press('Enter');

    await expect(modPage.page.getByRole('button', { name: 'Rename Keyboard room' })).toBeFocused();
  });

  test('keeps focus while assigning participants with arrows and the move menu', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initPages(page, testInfo);
    await session.initUserPage2(context);
    const { modPage } = session;

    await modPage.waitAndClick(e.breakoutRoomSidebarButton);
    const instructions = modPage.page.locator(e.breakoutKeyboardInstructions);
    await expect(instructions).toHaveText(
      'Use Up and Down arrows to choose a participant, Right and Left arrows to move them to another ' +
        'room, or Enter or Space to open the Move to menu.',
    );
    await expect(modPage.page.locator(e.breakoutBox0)).toHaveAttribute(
      'aria-describedby',
      'breakout-room-assignment-keyboard-instructions',
    );
    await expect(modPage.page.locator(e.breakoutBox1)).toHaveAttribute(
      'aria-describedby',
      'breakout-room-assignment-keyboard-instructions',
    );

    const attendee = modPage.page.getByLabel('Attendee, Unassigned Users');
    await attendee.hover();
    const attendeeMoveButton = attendee.locator('[data-test="moveUserMenuButton"]');
    await expect(attendeeMoveButton).toHaveCSS('opacity', '1');
    await expect(attendeeMoveButton).toHaveAccessibleName('Move Attendee to…, Unassigned Users');
    await expect(attendeeMoveButton).toHaveAttribute('aria-haspopup', 'menu');
    await attendeeMoveButton.click();
    await expect(modPage.page.locator(firstMoveItem).first()).toBeVisible();
    await modPage.page.keyboard.press('Escape');
    await attendeeMoveButton.focus();
    await modPage.page.keyboard.press('Enter');
    await expect(modPage.page.locator(firstMoveItem).first()).toBeFocused();
    await modPage.page.keyboard.press('Escape');
    await expect(attendeeMoveButton).toBeFocused();
    await modPage.page.keyboard.press('ArrowRight');
    const attendeeRoomOne = modPage.page.getByLabel('Attendee, Room 1').locator('[data-test="moveUserMenuButton"]');
    await expect(attendeeRoomOne).toBeFocused();
    await expect(attendeeRoomOne).toHaveAccessibleName('Move Attendee to…, Room 1');
    await expect(attendeeRoomOne).toHaveCSS('opacity', '1');
    await modPage.page.keyboard.press('ArrowRight');
    const attendeeRoomTwo = modPage.page.getByLabel('Attendee, Room 2').locator('[data-test="moveUserMenuButton"]');
    await expect(attendeeRoomTwo).toBeFocused();
    await modPage.page.keyboard.press('ArrowLeft');
    await expect(attendeeRoomOne).toBeFocused();

    const attendeeTwo = modPage.page
      .getByLabel('Attendee2, Unassigned Users')
      .locator('[data-test="moveUserMenuButton"]');
    await attendeeTwo.focus();
    await modPage.page.keyboard.press('Enter');
    await expect(modPage.page.locator(e.moveUserToRoom1)).toBeFocused();
    await modPage.page.keyboard.press('Enter');
    await expect(
      modPage.page.getByLabel('Attendee2, Room 1').locator('[data-test="moveUserMenuButton"]'),
    ).toBeFocused();

    await attendeeRoomOne.focus();
    await modPage.page.keyboard.press('Space');
    await expect(modPage.page.locator(e.moveUserToUnassigned)).toBeFocused();
    await modPage.page.keyboard.press('Enter');
    await expect(
      modPage.page
        .locator(e.breakoutBox0)
        .getByLabel('Attendee, Unassigned Users')
        .locator('[data-test="moveUserMenuButton"]'),
    ).toBeFocused();

    await attendeeMoveButton.press('ArrowRight');
    await modPage.page
      .getByLabel('Attendee, Room 1')
      .locator('[data-test="unassignUserFromBreakoutRoom"]')
      .press('Enter');
    await expect(attendeeMoveButton).toBeFocused();

    const roomOne = modPage.page.locator(e.breakoutBox1);
    await roomOne.focus();
    await modPage.page.keyboard.press('Enter');
    await expect(
      modPage.page.getByLabel('Attendee2, Room 1').locator('[data-test="moveUserMenuButton"]'),
    ).toBeFocused();
  });

  test('manages running breakout rooms with the keyboard', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initPages(page, testInfo);
    await session.initUserPage2(context);
    const { modPage, userPage } = session;

    await modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await modPage.waitAndClick(e.breakoutRoomSidebarButton);
    const roomCount = modPage.page.getByRole('group', { name: 'Number of rooms' });
    const countStatus = roomCount.getByRole('status');
    await expect(countStatus).toHaveText('02');
    await roomCount.locator(e.increaseRooms).press('Enter');
    await expect(countStatus).toHaveText('03');
    await roomCount.locator(e.decreaseRooms).press('Enter');
    await expect(countStatus).toHaveText('02');
    const createRoomName = modPage.page.getByRole('button', { name: 'Rename Room 1' });
    await createRoomName.focus();
    await modPage.page.keyboard.press('Enter');
    const createRoomInput = modPage.page.getByRole('textbox', { name: 'Room name' });
    await createRoomInput.press('ControlOrMeta+A');
    await createRoomInput.pressSequentially('Keyboard room', { delay: 80 });
    await createRoomInput.press('Enter');
    const renamedCreateRoom = modPage.page.getByRole('button', { name: 'Rename Keyboard room' });
    await expect(renamedCreateRoom).toBeFocused();
    await renamedCreateRoom.press('Enter');
    await createRoomInput.press('ControlOrMeta+A');
    await createRoomInput.pressSequentially('Room 1');
    await createRoomInput.press('Enter');
    await expect(createRoomName).toBeFocused();
    await modPage.page
      .locator(e.unassignedUser, { hasText: /^Attendee$/ })
      .dragTo(modPage.page.locator(e.breakoutBox1));
    await expect(modPage.page.locator(e.breakoutBox1)).toContainText('Attendee');
    await modPage.waitAndClick(e.createBreakoutRoomsButton);
    await userPage.waitAndClick(e.modalDismissButton);

    const runningRoomOneCard = modPage.page.locator(e.breakoutBox1);
    const runningRoomOneName = modPage.page.getByRole('button', { name: 'Rename Room 1' });
    await expect(runningRoomOneCard).toHaveAccessibleName('Room 1, Participants: 0');
    await expect(runningRoomOneCard).toHaveAccessibleDescription(
      'Press Enter to focus the rename button, or use the Down arrow to choose a participant.',
    );
    await runningRoomOneCard.focus();
    await modPage.page.keyboard.press('Enter');
    await expect(runningRoomOneName).toBeFocused();

    const runningRoomName = modPage.page.getByRole('button', { name: 'Rename Room 2' });
    await runningRoomName.focus();
    await modPage.page.keyboard.press('Enter');
    const runningRoomInput = modPage.page.getByRole('textbox', { name: 'Room name' });
    await runningRoomInput.press('ControlOrMeta+A');
    await runningRoomInput.pressSequentially('Blue');
    await runningRoomInput.press('Enter');
    await expect(modPage.page.getByRole('button', { name: 'Rename Blue' })).toBeFocused();

    const unassignedCard = modPage.page.locator(e.breakoutBox0);
    await unassignedCard.focus();
    await modPage.page.keyboard.press('ArrowDown');
    await modPage.page.keyboard.press('ArrowDown');
    const secondRow = modPage.page.locator(`${e.breakoutBox0} [data-test="draggableUser"]`).nth(1);
    const secondRowText = (await secondRow.locator(':scope > span').innerText()).trim();
    const secondMoveButton = secondRow.locator('[data-test="moveUserMenuButton"]');
    await expect(secondMoveButton).toBeFocused();
    await expect(secondMoveButton).toHaveAccessibleName(`Move ${secondRowText} to…, Unassigned Users`);
    await expect(secondMoveButton).toHaveAttribute('aria-haspopup', 'menu');

    await secondMoveButton.click();
    await expect(modPage.page.locator(firstMoveItem).first()).toBeVisible();
    await modPage.page.keyboard.press('Escape');
    await expect(secondMoveButton).toBeFocused();
    await secondMoveButton.press('Enter');
    await expect(modPage.page.locator(firstMoveItem).first()).toBeFocused();
    await modPage.page.keyboard.press('Escape');
    await expect(secondMoveButton).toBeFocused();

    const firstRow = modPage.page.locator(`${e.breakoutBox0} [data-test="draggableUser"]`).first();
    const firstRowText = (await firstRow.locator(':scope > span').innerText()).trim();
    const firstMoveButton = firstRow.locator('[data-test="moveUserMenuButton"]');
    await firstMoveButton.focus();
    await modPage.page.keyboard.press('Space');
    await expect(modPage.page.locator(firstMoveItem).first()).toBeFocused();
    await expect(modPage.page.locator(e.smallToastMsg)).toHaveCount(0);
    await expect(modPage.page.locator(e.breakoutBox0)).toContainText(firstRowText);
    await modPage.page.keyboard.press('Escape');
    await expect(firstMoveButton).toBeFocused();

    await secondMoveButton.focus();
    await modPage.page.keyboard.press('Enter');
    await expect(modPage.page.locator(e.moveUserToRoom2)).toHaveText('Move to Blue');
    await modPage.page.locator(e.moveUserToRoom2).press('Enter');
    const messages = await getLocaleValues(breakoutMessages, 'en');
    const invite = formatMessage(messages.invited, { userName: secondRowText, roomName: 'Blue' });
    const toast = page.locator(e.smallToastMsg).filter({ hasText: invite });
    await expect(toast).toHaveCount(1);
    expect(await toast.evaluate((element) => Boolean(element.closest('[role="alert"]')))).toBe(true);
    await expect(page.locator(politeAlert)).not.toContainText(invite);

    await userPage.waitAndClick(e.breakoutRoomSidebarButton);
    await userPage.waitAndClick(e.joinFirstRoom);
    await expect(modPage.page.locator(`${e.breakoutBox1} [data-test="draggableUser"]`)).toBeVisible({
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });

    const roomOneCard = modPage.page.locator(e.breakoutBox1);
    await expect(roomOneCard).toHaveAccessibleName('Room 1, Participants: 1');
    await roomOneCard.focus();
    await modPage.page.keyboard.press('ArrowDown');
    const joinedRow = modPage.page.locator(`${e.breakoutBox1} [data-test="draggableUser"]`);
    const joinedMoveButton = joinedRow.locator('[data-test="moveUserMenuButton"]');
    await expect(joinedMoveButton).toBeFocused();
    await expect(joinedMoveButton).toHaveAccessibleName('Move Attendee to…, Room 1');
    await modPage.page.keyboard.press('Enter');
    await modPage.page.keyboard.press('Escape');
    await expect(joinedMoveButton).toBeFocused();
    await expect(joinedRow).toHaveAttribute('data-test', 'draggableUser');
    await expect(joinedRow.locator('[data-test="unassignUserFromBreakoutRoom"]')).not.toBeFocused();

    await modPage.page.keyboard.press('Enter');
    await modPage.page.locator(e.moveUserToRoom2).press('Enter');
    const transfer = formatMessage(messages.transferred, {
      userName: 'Attendee',
      fromRoomName: 'Room 1',
      toRoomName: 'Blue',
    });
    await expect(page.locator(e.smallToastMsg).filter({ hasText: transfer })).toBeVisible();
    await expect(page.locator(politeAlert)).not.toContainText(transfer);
    await expect(page.locator(politeAlert)).not.toContainText(
      formatMessage(messages.moved, { userName: 'Attendee', roomName: 'Blue', count: 1 }),
    );
    await userPage.waitAndClick(e.modalConfirmButton);
    await expect(modPage.page.locator(e.breakoutBox2)).toContainText('Attendee', { timeout: 20000 });
    await expect(modPage.page.locator(e.breakoutBox2)).toBeFocused();
    await expect.poll(() => modPage.page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');

    const otherMoveButton = unassignedCard.locator('[data-test="moveUserMenuButton"]').first();
    await otherMoveButton.press('Enter');
    await expect(modPage.page.locator(firstMoveItem).first()).toBeFocused();
    await modPage.page.keyboard.press('Escape');
    await modPage.page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        }),
    );
    await expect(otherMoveButton).toBeFocused();

    const roomTwoRow = modPage.page.locator(`${e.breakoutBox2} [data-test="draggableUser"]`).first();
    await expect(roomTwoRow.locator(':scope > span')).toHaveText('Attendee');
    const roomTwoMoveButton = roomTwoRow.locator('[data-test="moveUserMenuButton"]');
    await expect(roomTwoMoveButton).toHaveAccessibleName('Move Attendee to…, Blue');
    await roomTwoMoveButton.focus();
    await modPage.page.keyboard.press('Enter');
    await modPage.page.locator(e.moveUserToMainRoom).press('Enter');
    await expect(modPage.page.locator(e.breakoutBox2)).not.toContainText('Attendee');
    await expect(page.locator(politeAlert)).toHaveText(
      formatMessage(messages.unassigned, { userName: 'Attendee', count: 2 }),
      { timeout: alertSlotTimeout },
    );
    const unassignedLabel = formatMessage(messages.unassignedCard, { count: 2 });
    await expect(
      page.getByRole('group', { name: unassignedLabel }).locator('span').filter({ hasText: /^02$/ }),
    ).toHaveAttribute('aria-hidden', 'true');
    const roomLabel = formatMessage(messages.roomCard, { roomName: 'Blue', count: 0 });
    await expect(
      page.getByRole('group', { name: roomLabel }).locator('span').filter({ hasText: /^00$/ }),
    ).toHaveAttribute('aria-hidden', 'true');
  });

  test('announces only the final assignment in a burst of arrow moves', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initPages(page, testInfo);
    const { modPage } = session;
    const messages = await getLocaleValues(breakoutMessages, 'en');

    await modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await page.getByRole('button', { name: 'Rename Room 1' }).press('Enter');
    const roomInput = page.getByRole('textbox', { name: 'Room name' });
    await roomInput.fill('Blue');
    await roomInput.press('Enter');

    const unassignedMove = page.getByLabel('Attendee, Unassigned Users').locator(e.moveUserMenuButton);
    await unassignedMove.focus();
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) {
      await page.keyboard.press(key);
    }
    const alert = page.locator(politeAlert);
    await expect(alert).toHaveText(
      formatMessage(messages.moved, { userName: 'Attendee', roomName: 'Blue', count: 1 }),
      { timeout: alertSlotTimeout },
    );
    await expect(page.locator(e.smallToastMsg)).toHaveCount(0);
    await page.getByLabel('Attendee, Blue').locator(e.moveUserMenuButton).press('ArrowLeft');
    await expect(alert).toHaveText(formatMessage(messages.unassigned, { userName: 'Attendee', count: 2 }), {
      timeout: alertSlotTimeout,
    });
  });

  test('uses the localized default room name and translated invite in Brazilian Portuguese', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, joinParameter: joinParams.overrideDefaultLocale });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;
    const messages = await getLocaleValues(breakoutMessages, 'pt-BR');
    const roomName = formatMessage(messages.room, { roomNumber: 1 });
    await modPage.waitAndClick(e.breakoutRoomSidebarButton);

    const room = page.locator(e.breakoutBox1);
    await expect(room).toHaveAccessibleName(formatMessage(messages.roomCard, { roomName, count: 0 }));
    const move = page
      .locator(e.breakoutBox0)
      .getByText('Attendee', { exact: true })
      .locator('..')
      .locator(e.moveUserMenuButton);
    await move.press('ArrowRight');
    await expect(page.locator(politeAlert)).toHaveText(
      formatMessage(messages.moved, { userName: 'Attendee', roomName, count: 1 }),
      { timeout: alertSlotTimeout },
    );
    await modPage.waitAndClick(e.createBreakoutRoomsButton);
    await userPage.waitAndClick(e.modalDismissButton);
    await expect(room).toHaveAccessibleName(formatMessage(messages.roomCard, { roomName, count: 0 }));
    await page
      .locator(e.breakoutBox0)
      .getByText('Attendee', { exact: true })
      .locator('..')
      .locator(e.moveUserMenuButton)
      .press('Enter');
    await page.locator(e.moveUserToRoom1).press('Enter');
    await expect(page.locator(e.smallToastMsg)).toHaveText(
      formatMessage(messages.invited, { userName: 'Attendee', roomName }),
    );
  });

  test('reports zero seconds when the breakout countdown reaches zero', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await page.clock.install();
    await session.initPages(page, testInfo);
    await session.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await page.locator(e.unassignedUser, { hasText: session.userPage.username }).dragTo(page.locator(e.breakoutBox1));
    await session.modPage.waitAndClick(e.createBreakoutRoomsButton);
    const seconds = page.locator(e.breakoutRoomTimerSecondsInput);
    await expect(seconds).toBeVisible();
    await page.clock.fastForward(14 * 60 * 1000 + 5000);
    await expect(page.locator(e.breakoutRoomTimerMinutesInput)).toHaveAttribute('aria-valuetext', '0');
    await expect(seconds).not.toHaveAttribute('aria-valuetext', '0');
    await page.clock.fastForward(60000);
    await expect(page.locator(e.breakoutRoomTimerSecondsDisplay)).toHaveText('00');
    await expect(seconds).toHaveAttribute('aria-valuetext', '0');
  });

  for (const [title, moveFocus] of [
    ['focuses the breakout heading after the room subscription loads', false],
    ['keeps toolbar focus when the room subscription loads', true],
  ] as const) {
    test(title, async ({ browser, context, page }, testInfo) => {
      const session = new MultiUsers(browser, context);
      await session.initPages(page, testInfo);
      await session.modPage.waitAndClick(e.breakoutRoomSidebarButton);
      await page.locator(e.unassignedUser, { hasText: session.userPage.username }).dragTo(page.locator(e.breakoutBox1));
      await session.modPage.waitAndClick(e.createBreakoutRoomsButton);
      await expect(page.locator('[data-test="breakoutRoomManagerHeader"]')).toBeFocused();

      const delayedContext = await browser.newContext();
      let release: () => void = () => undefined;
      const loading = new Promise<void>((resolve) => {
        release = resolve;
      });
      let responseHeld = false;
      await delayedContext.routeWebSocket(/\/graphql$/, (socket) => {
        const server = socket.connectToServer();
        let subscriptionId: string | undefined;
        socket.onMessage((message) => {
          const parsed = JSON.parse(message.toString());
          if (parsed.payload?.operationName === 'Patched_getBreakoutData') subscriptionId = parsed.id;
          server.send(message);
        });
        server.onMessage(async (message) => {
          const parsed = JSON.parse(message.toString());
          if (subscriptionId && parsed.id === subscriptionId && parsed.type === 'next') {
            responseHeld = true;
            await loading;
          }
          socket.send(message);
        });
      });
      await session.initModPage2(delayedContext, { testInfo });
      await session.modPage2.waitAndClick(e.breakoutRoomSidebarButton);
      const heading = session.modPage2.page.locator('[data-test="breakoutRoomManagerHeader"]');
      const toolbarButton = session.modPage2.page.locator(e.optionsButton);
      try {
        await expect.poll(() => responseHeld).toBe(true);
        await expect(heading).toBeHidden();
        await session.modPage2.page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
        );
        if (moveFocus) {
          await toolbarButton.focus();
          await expect(toolbarButton).toBeFocused();
        }
      } finally {
        release();
      }
      await expect(heading).toBeVisible();
      await expect(moveFocus ? toolbarButton : heading).toBeFocused();
    });
  }

  test('does not announce a participant as unassigned while they remain in another room', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    type Participant = { userId: string; isAudioOnly: boolean; user: { name: string } };
    type Room = { participants: Participant[] };
    let attendee: Participant | undefined;
    await page.routeWebSocket(/\/graphql$/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.payload?.operationName === 'Patched_getBreakoutData') {
          parsed.payload.operationName = 'getBreakoutData';
          parsed.payload.query = parsed.payload.query.replace('Patched_getBreakoutData', 'getBreakoutData');
          server.send(JSON.stringify(parsed));
        } else {
          server.send(message);
        }
      });
      server.onMessage((message) => {
        const parsed = JSON.parse(message.toString()) as { payload?: { data?: { breakoutRoom?: Room[] } } };
        const rooms = parsed.payload?.data?.breakoutRoom;
        const [first, second] = rooms ?? [];
        attendee =
          first?.participants?.find((person) => !person.isAudioOnly && person.user.name === 'Attendee') ?? attendee;
        if (second && attendee && !second.participants.some(({ userId }) => attendee?.userId === userId)) {
          second.participants.push(attendee);
          socket.send(JSON.stringify(parsed));
        } else {
          socket.send(message);
        }
      });
    });

    const session = new MultiUsers(browser, context);
    await session.initPages(page, testInfo);
    await session.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await page.getByLabel('Attendee, Unassigned Users').locator(e.moveUserMenuButton).press('ArrowRight');
    await session.modPage.waitAndClick(e.createBreakoutRoomsButton);
    await session.userPage.waitAndClick(e.modalConfirmButton);
    await page.bringToFront();

    const removeAttendee = page.locator(e.unassignUserFromRoom1);
    await expect(removeAttendee).toBeVisible({ timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
    await expect(page.locator(e.breakoutBox2)).toContainText('Attendee');
    await expect(page.locator(politeAlert)).toBeEmpty({ timeout: 2 * alertSlotTimeout });
    await removeAttendee.press('Enter');
    await expect(removeAttendee).toHaveCount(0);
    await expect(page.locator(e.breakoutBox2)).toContainText('Attendee');

    const messages = await getLocaleValues(breakoutMessages, 'en');
    const announcement = formatMessage(messages.unassigned, { userName: 'Attendee', count: 0 });
    const appeared = await page
      .locator(politeAlert)
      .getByText(announcement, { exact: true })
      .waitFor({ state: 'visible', timeout: 1500 })
      .then(
        () => true,
        (error: Error) => {
          if (error.name !== 'TimeoutError') throw error;
          return false;
        },
      );
    expect(appeared, 'should not announce the attendee as unassigned').toBe(false);
  });

  test('keeps focus when a participant is unassigned from a running room', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initPages(page, testInfo);
    const { modPage, userPage } = session;

    await modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await page.getByLabel('Attendee, Unassigned Users').locator(e.moveUserMenuButton).press('ArrowRight');
    await modPage.waitAndClick(e.createBreakoutRoomsButton);
    await userPage.waitAndClick(e.modalConfirmButton);
    await page.bringToFront();

    const removeAttendee = page.locator(e.unassignUserFromRoom1);
    await expect(removeAttendee).toBeVisible({ timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
    await removeAttendee.press('Enter');
    await expect(removeAttendee).toHaveCount(0);
    await expect(
      page
        .locator(e.breakoutBox0)
        .locator(e.moveUserMenuButton)
        .and(page.getByRole('button', { name: 'Move Attendee to…, Unassigned Users', exact: true })),
    ).toBeFocused();
  });
});
