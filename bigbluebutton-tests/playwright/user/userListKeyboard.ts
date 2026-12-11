import { expect, Locator } from '@playwright/test';

import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { MultiUsers } from './multiusers';
import { raisedHandsTitle } from './util';

export const RTL_LOCALE_PARAMETER = 'userdata-bbb_override_default_locale=ar';
const MAX_STEPS = 10;
const SECOND_ATTENDEE_EXTERNAL_ID = 'same-name-2';

const pressUntilFocused = async (page: Page, key: string, target: Locator, description: string) => {
  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.page.keyboard.press(key);
  }
  await expect(target, description).toBeFocused();
};

export const SECOND_ATTENDEE_JOIN_PARAMETER = `userID=${SECOND_ATTENDEE_EXTERNAL_ID}`;

export class UserListKeyboard extends MultiUsers {
  private get row() {
    return this.modPage.page.locator(e.userListItem, { hasText: this.userPage.username });
  }

  private get raisedHandsList() {
    return this.modPage.page.getByRole('list', { name: /^Raised Hands \(\d+\)$/ });
  }

  private get raisedHandRow() {
    return this.modPage.page.locator(e.raisedHandsListItem, { hasText: this.userPage.username });
  }

  // Walks the list with the arrow keys, as a keyboard user would, until the row of the attendee is focused
  private async focusAttendeeRow() {
    const { page } = this.modPage;
    const participantList = page
      .locator(e.userListPanel)
      .getByRole('list', { name: '', exact: true })
      .filter({ has: this.row });
    // The list is inside the focusable container that handles the arrow keys.
    await participantList.locator('..').focus();
    for (let step = 0; step < MAX_STEPS; step += 1) {
      await page.keyboard.press('ArrowDown');
      if (await this.row.evaluate((row) => row === document.activeElement)) return;
    }
    await expect(this.row, 'should reach the attendee row with the arrow keys').toBeFocused();
  }

  async openUsersList() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await expect(this.modPage.page.locator(e.userListItem).first(), 'should display the users list').toBeVisible();
  }

  async actionsAreNamedButtons() {
    await this.openUsersList();
    const { username } = this.userPage;
    const { row } = this;
    await expect(
      row.getByRole('button', { name: `Start a private chat with ${username}` }),
      'should expose the private chat action as a button named after the user',
    ).toBeVisible();
    await expect(
      row.getByRole('button', { name: `Give whiteboard access to ${username}` }),
      'should expose the whiteboard action as a button named after the user',
    ).toBeVisible();
    const moreOptions = row.getByRole('button', { name: `More options for ${username}` });
    await expect(moreOptions, 'should expose more options as a button named after the user').toBeVisible();
    await expect(moreOptions, 'should announce that more options opens a menu').toHaveAttribute(
      'aria-haspopup',
      'menu',
    );
    await expect(moreOptions, 'should announce the menu as closed').toHaveAttribute('aria-expanded', 'false');
  }

  async privateChatByKeyboard() {
    await this.openUsersList();
    const { page } = this.modPage;
    await this.focusAttendeeRow();
    await page.keyboard.press('Enter');
    await expect(this.row, 'Enter on the row should not move the focus away').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(this.row.locator(e.startPrivateChat), 'should focus the first action').toBeFocused();
    await page.keyboard.press('Enter');
    await this.modPage.hasElement(e.hidePrivateChat, 'should open the private chat with Enter');
  }

  async moreOptionsByKeyboard() {
    await this.openUsersList();
    const { page } = this.modPage;
    const moreOptions = this.row.locator(e.moreOptionsUserItemButton);
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(this.modPage, 'ArrowRight', moreOptions, 'should reach more options');

    await page.keyboard.press('Enter');
    await expect(moreOptions, 'should announce the menu as open').toHaveAttribute('aria-expanded', 'true');
    await pressUntilFocused(
      this.modPage,
      'ArrowDown',
      page.locator(e.promoteToModerator),
      'should reach the promote item with the arrow keys',
    );
    await page.keyboard.press('Enter');
    await expect(moreOptions, 'should close the menu after activating an item').toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(moreOptions, 'should return the focus to more options').toBeFocused();

    await page.keyboard.press('Enter');
    await pressUntilFocused(
      this.modPage,
      'ArrowDown',
      page.locator(e.demoteToViewer),
      'should show the demote item for the promoted user and reach it with the arrow keys',
    );
    await page.keyboard.press('Space');
    await expect(moreOptions, 'should close the menu after activating an item with Space').toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(moreOptions, 'should return the focus to more options').toBeFocused();

    await page.keyboard.press('Enter');
    await expect(moreOptions, 'should announce the menu as open again').toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(moreOptions, 'should close the menu with Escape').toHaveAttribute('aria-expanded', 'false');
    await expect(moreOptions, 'should return the focus to more options after Escape').toBeFocused();
  }

  async muteMovesFocusBackToRow() {
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await this.openUsersList();
    const { page } = this.modPage;
    const { row } = this;
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(this.modPage, 'ArrowRight', row.locator(e.muteUser), 'should reach the mute action');

    await page.keyboard.press('Space');
    await expect(row.locator(e.audioStateMuted), 'should turn the action into a disabled state').toBeDisabled();
    await expect(row, 'should move the focus back to the row when the focused action gets disabled').toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(row.locator(e.startPrivateChat), 'should enter the actions on the first one').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(
      row.locator(e.changeWhiteboardAccess),
      'should skip the disabled microphone state when moving between actions',
    ).toBeFocused();
  }

  async raisedHandsByKeyboard() {
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.openUsersList();
    const { page } = this.modPage;
    const { raisedHandRow } = this;
    await expect(raisedHandRow, 'should list the raised hand').toBeVisible();

    await this.raisedHandsList.focus();
    await page.keyboard.press('ArrowDown');
    await expect(raisedHandRow, 'should focus the raised hand row with the arrow keys').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(raisedHandRow.locator(e.lowerHandUserItem), 'should focus the lower hand action').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(
      this.modPage,
      'ArrowRight',
      raisedHandRow.locator(e.moreOptionsUserItemButton),
      'should reach more options in the raised hands section',
    );
    await page.keyboard.press('Space');
    await expect(raisedHandRow.locator(e.moreOptionsUserItemButton), 'should open the menu with Space').toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(raisedHandRow.locator(e.moreOptionsUserItemButton)).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(raisedHandRow, 'should go back to the row with Escape').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await this.userPage.hasElement(e.raiseHandBtn, 'should lower the hand with Enter on the lower hand action');
    await expect(raisedHandRow, 'should remove the row of the lowered hand').toHaveCount(0);
    await expect(
      this.row,
      'should keep the focus in the user list, on the row of the user whose hand was lowered',
    ).toBeFocused();
  }

  async loweringAHandKeepsTheFocusOnTheNextRow() {
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage2.waitAndClick(e.raiseHandBtn);
    await this.openUsersList();
    const { page } = this.modPage;
    const rows = page.locator(e.raisedHandsListItem);
    await expect(rows, 'should list both raised hands').toHaveCount(2);
    const firstUserName = (await rows.first().getAttribute('aria-label')) as string;
    const secondRowName = (await rows.nth(1).getAttribute('aria-label')) as string;

    await this.raisedHandsList.focus();
    await page.keyboard.press('ArrowDown');
    await expect(rows.first(), 'should focus the first raised hand row').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(rows.first().locator(e.lowerHandUserItem), 'should focus the lower hand action').toBeFocused();
    await page.keyboard.press('Space');
    await expect(rows, 'should remove the row of the lowered hand').toHaveCount(1);
    await expect(rows.first(), 'should have the other user in the remaining row').toHaveAttribute(
      'aria-label',
      secondRowName,
    );
    expect(firstUserName).not.toBe(secondRowName);
    await expect(rows.first(), 'should move the focus to the row that took the place of the lowered one').toBeFocused();
  }

  async loweringAHandKeepsTheFocusAfterEarlierRowsGoAway() {
    await this.openUsersList();
    const { page } = this.modPage;
    const rows = page.locator(e.raisedHandsListItem);
    const rowOf = (user: Page) => rows.filter({ hasText: user.username });

    // The hands are ranked by the time they were raised: Attendee, Attendee2, Moderator
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await expect(rows, 'should list the first raised hand').toHaveCount(1);
    await this.userPage2.waitAndClick(e.raiseHandBtn);
    await expect(rows, 'should list the second raised hand').toHaveCount(2);
    await this.modPage.waitAndClick(e.raiseHandBtn);
    await expect(rows, 'should list the third raised hand').toHaveCount(3);

    await this.raisedHandsList.focus();
    await pressUntilFocused(this.modPage, 'ArrowDown', rowOf(this.userPage2), 'should reach the row of Attendee2');
    await page.keyboard.press('ArrowRight');
    const lowerHand = rowOf(this.userPage2).locator(e.lowerHandUserItem);
    await expect(lowerHand, 'should focus the lower hand action of Attendee2').toBeFocused();

    // Attendee lowers the hand and raises it again: it goes to the end of the ranking,
    // so the focused row moves up while the focused action stays the same
    await this.userPage.waitAndClick(e.lowerHandBtn);
    await expect(rows, 'should remove the lowered hand').toHaveCount(2);
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await expect(rows, 'should list the hand raised again').toHaveCount(3);
    await expect(rows.last(), 'should rank the hand raised again last').toContainText(this.userPage.username);
    await expect(lowerHand, 'should keep the focus on the action').toBeFocused();

    await page.keyboard.press('Space');
    await expect(rows, 'should remove the row of the lowered hand').toHaveCount(2);
    await expect(
      rowOf(this.modPage),
      'should move the focus to the row that took the place of the lowered one',
    ).toBeFocused();
  }

  async focusReturnsToTheRowWhenTheFocusedActionIsDisabledRemotely() {
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await this.openUsersList();
    const { page } = this.modPage;
    const { row } = this;
    const muteAction = row.locator(e.muteUser);
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(this.modPage, 'ArrowRight', muteAction, 'should reach the mute action');

    await this.userPage.waitAndClick(e.muteMicButton);
    await expect(row.locator(e.audioStateMuted), 'should turn the action into a disabled state').toBeDisabled();
    await expect(row, 'should move the focus back to the row, even though the action was not activated').toBeFocused();
  }

  async focusReturnsToTheRowWhenTheTabWasInTheBackground() {
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await this.openUsersList();
    const { page } = this.modPage;
    const { row } = this;
    const muteAction = row.locator(e.muteUser);
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(this.modPage, 'ArrowRight', muteAction, 'should reach the mute action');

    // The browser dispatches focusout on the focused element when the tab or window goes to the
    // background, while the element is still the active one
    await muteAction.evaluate((el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));

    await this.userPage.waitAndClick(e.muteMicButton);
    await expect(row.locator(e.audioStateMuted), 'should turn the action into a disabled state').toBeDisabled();
    await expect(row, 'should move the focus back to the row').toBeFocused();
  }

  async focusStaysOnAnotherActionWhenTheMuteActionIsDisabledRemotely() {
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await this.openUsersList();
    const { page } = this.modPage;
    const { row } = this;
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await pressUntilFocused(this.modPage, 'ArrowRight', row.locator(e.muteUser), 'should reach the mute action');
    await page.keyboard.press('ArrowRight');
    const whiteboardAction = row.locator(e.changeWhiteboardAccess);
    await expect(whiteboardAction, 'should focus the next action').toBeFocused();

    await this.userPage.waitAndClick(e.muteMicButton);
    await expect(row.locator(e.audioStateMuted), 'should disable the mute action').toBeDisabled();
    await expect(whiteboardAction, 'should not take the focus from the action that has it').toBeFocused();
  }

  async focusGoesToTheRightRowWhenUsersShareTheName() {
    await this.openUsersList();
    const { page } = this.modPage;
    const rows = page.locator(e.raisedHandsListItem);

    // Attendee2 joined with the name of the first attendee and an id that identifies its row
    await this.userPage2.waitAndClick(e.raiseHandBtn);
    await expect(rows, 'should list the raised hand').toHaveCount(1);
    await this.raisedHandsList.focus();
    await page.keyboard.press('ArrowDown');
    await expect(rows.first(), 'should focus the raised hand row').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(rows.first().locator(e.lowerHandUserItem), 'should focus the lower hand action').toBeFocused();
    await page.keyboard.press('Space');
    await expect(rows, 'should remove the row of the lowered hand').toHaveCount(0);
    await expect(
      page.locator(`${e.userListItem}[data-id="${SECOND_ATTENDEE_EXTERNAL_ID}"]`),
      'should focus the row of the user whose hand was lowered, not the one with the same name',
    ).toBeFocused();
  }

  async focusThatLeftTheRaisedHandsIsNotPulledBack() {
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage2.waitAndClick(e.raiseHandBtn);
    await this.openUsersList();
    const { page } = this.modPage;
    const rows = page.locator(e.raisedHandsListItem);
    await expect(rows, 'should list both raised hands').toHaveCount(2);
    await this.raisedHandsList.focus();
    const attendeeRow = rows.and(page.locator(`[aria-label="${this.userPage.username}"]`));
    await pressUntilFocused(this.modPage, 'ArrowDown', attendeeRow, 'should focus the raised hand row of Attendee');

    // A click on empty space leaves the list without any focus event on the way in
    await raisedHandsTitle(this.modPage).click();
    await expect(page.locator('body'), 'should leave the focus on the page').toBeFocused();
    await this.userPage.waitAndClick(e.lowerHandBtn);
    await expect(rows, 'should remove the lowered hand').toHaveCount(1);
    // the restoration, when there is one, runs right after the row goes away
    await page.waitForTimeout(500);
    await expect(page.locator('body'), 'should not pull the focus back into the list').toBeFocused();
  }

  async focusGoesToTheNextFilteredRowWhenLoweredBySomeoneElse() {
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage2.waitAndClick(e.raiseHandBtn);
    await this.modPage.waitAndClick(e.raiseHandBtn);
    await this.openUsersList();
    const { page } = this.modPage;
    const rows = page.locator(e.raisedHandsListItem);
    await expect(rows, 'should list the three raised hands').toHaveCount(3);

    await this.modPage.fill(e.userListSearch, 'attendee');
    await expect(rows, 'should list only the hands that match the search').toHaveCount(2);
    await this.raisedHandsList.focus();
    await page.keyboard.press('ArrowDown');
    await expect(rows.first(), 'should focus the first row of the filtered list').toBeFocused();

    await this.userPage.waitAndClick(e.lowerHandBtn);
    await expect(rows, 'should remove the lowered hand').toHaveCount(1);
    await expect(rows.first(), 'should have the next matching user in the remaining row').toHaveAttribute(
      'aria-label',
      this.userPage2.username,
    );
    await expect(rows.first(), 'should move the focus to the next row of the filtered list').toBeFocused();
  }

  async focusReturnsToTheParticipantListWhenTheLastRaisedHandLeaves() {
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.openUsersList();
    const { page } = this.modPage;
    const raisedHand = page.locator(e.raisedHandsListItem);
    const participantList = page.locator(e.userListPanel).getByRole('list', { name: '', exact: true }).locator('..');
    await expect(raisedHand, 'should show exactly one raised hand').toHaveCount(1);
    await this.raisedHandsList.focus();
    await page.keyboard.press('ArrowDown');
    await expect(raisedHand, 'should focus the raised hand row with the keyboard').toBeFocused();

    await this.userPage.logoutFromMeeting();
    await expect(this.row, 'should remove the attendee from the participant list').toHaveCount(0);
    await expect(raisedHand, 'should remove the last raised hand').toHaveCount(0);
    await expect(participantList, 'should restore focus to the participant list keyboard container').toBeFocused();
  }

  async arrowsFollowTheTextDirection() {
    await this.openUsersList();
    const { page } = this.modPage;
    const { row } = this;
    await expect(page.locator('html'), 'should render the client right to left').toHaveAttribute('dir', 'rtl');
    await this.focusAttendeeRow();
    await page.keyboard.press('ArrowRight');
    await expect(row, 'the right arrow should not enter the actions, they are on the left side').toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(row.locator(e.startPrivateChat), 'the left arrow should enter the actions').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(row, 'the right arrow should go back to the row').toBeFocused();
  }
}
