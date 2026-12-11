import { expect } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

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
    await expect(modPage.page.locator(e.breakoutBox1)).toHaveAccessibleName('Room 1, Participants: 0');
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
    await expect(modPage.page.locator(e.smallToastMsg)).toHaveText(`${secondRowText} was invited to Blue`);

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
    await userPage.waitAndClick(e.modalConfirmButton);
    await expect(modPage.page.locator(e.breakoutBox2)).toContainText('Attendee', { timeout: 20000 });
    await expect(modPage.page.locator(e.breakoutBox2)).toBeFocused();
    await expect.poll(() => modPage.page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');

    const roomTwoRow = modPage.page.locator(`${e.breakoutBox2} [data-test="draggableUser"]`).first();
    await expect(roomTwoRow.locator(':scope > span')).toHaveText('Attendee');
    const roomTwoMoveButton = roomTwoRow.locator('[data-test="moveUserMenuButton"]');
    await expect(roomTwoMoveButton).toHaveAccessibleName('Move Attendee to…, Blue');
    await roomTwoMoveButton.focus();
    await modPage.page.keyboard.press('Enter');
    await modPage.page.locator(e.moveUserToMainRoom).press('Enter');
    await expect(modPage.page.locator(e.breakoutBox2)).not.toContainText('Attendee');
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
