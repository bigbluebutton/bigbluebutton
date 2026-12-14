import { expect, Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { getDefaultLocaleValue } from '../core/util';
import { uploadOversizedPresentation, uploadSinglePresentation } from '../presentation/util';
import { MultiUsers } from '../user/multiusers';

export class Create extends MultiUsers {
  private static async closeAudioModalIfPresent(page: PlaywrightPage) {
    try {
      await page.locator(e.audioModal).waitFor({ state: 'visible', timeout: ELEMENT_WAIT_LONGER_TIME });
      await page.locator(e.closeModal).click();
      await page.locator(e.audioModal).waitFor({ state: 'detached', timeout: ELEMENT_WAIT_LONGER_TIME });
    } catch {
      /* audio modal not present */
    }
  }

  protected static async setCheckboxChecked(page: PlaywrightPage, selector: string, checked: boolean) {
    const checkbox = page.locator(selector);
    await checkbox.waitFor({ state: 'attached', timeout: ELEMENT_WAIT_LONGER_TIME });
    // retry the toggle: under load a single click can land before the MUI switch is wired and not register
    await expect(async () => {
      if ((await checkbox.isChecked()) !== checked) await checkbox.click({ force: true });
      await expect(checkbox).toBeChecked({ checked, timeout: ELEMENT_WAIT_TIME });
    }).toPass({ timeout: ELEMENT_WAIT_EXTRA_LONG_TIME });
  }

  protected static async setPermissionAllowed(page: PlaywrightPage, selector: string, allowed: boolean) {
    await Create.setCheckboxChecked(page, selector, allowed);
  }

  private static async getLockViewersButton(page: PlaywrightPage) {
    const lockViewersButton = page.locator(e.lockViewersButton);
    const isLockViewersButtonVisible = await lockViewersButton
      .isVisible({ timeout: ELEMENT_WAIT_LONGER_TIME })
      .catch(() => false);

    if (!isLockViewersButtonVisible) {
      await page.locator(e.usersListSidebarButton).click({ timeout: ELEMENT_WAIT_LONGER_TIME });
    }

    await expect(lockViewersButton).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    return lockViewersButton;
  }

  protected static async openLockViewersPermissions(page: PlaywrightPage) {
    const lockViewersButton = await Create.getLockViewersButton(page);
    await lockViewersButton.click({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await page.locator(e.participantPermissionsTab).click({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  private async applyMainRoomDeniedPermissions(permissionSelectors: string[]) {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await Create.openLockViewersPermissions(this.modPage.page);
    for (const selector of permissionSelectors) {
      await Create.setPermissionAllowed(this.modPage.page, selector, false);
    }
    await this.modPage.waitAndClick(e.applyLockSettings);
  }

  private async createAssignedBreakout(inheritLockSettings = false) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitForSelector(e.attendeeNotAssigned, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);

    if (inheritLockSettings) {
      await this.modPage.waitAndClick(e.moreOptionsToggle);
      await Create.setCheckboxChecked(this.modPage.page, e.inheritLockSettingsCheckbox, true);
    }

    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitAndClick(e.modalDismissButton);
    await this.modPage.hasElement(e.roomOptions1, 'should display the first breakout room options button');
  }

  // Drags the user by name from the unassigned list into the first room
  protected async assignToFirstRoom(username: string) {
    if (!this?.modPage) throw new Error('modPage not initialized');

    // whole-name match: "Attendee" must not pick "Attendee2"
    const exactName = new RegExp(`^${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    await this.modPage.page
      .locator(e.unassignedUser, { hasText: exactName })
      .dragTo(this.modPage.page.locator(e.breakoutBox1), { timeout: ELEMENT_WAIT_TIME });
    await this.modPage.hasText(e.breakoutBox1, username, `should list ${username} in the first room`);
  }

  // Assigns the attendees to the first room and creates the rooms, leaving the attendees' invitations
  // open. `inheritLockSettings` sets the "Propagate the current lock settings" option; left out, the
  // panel keeps its default.
  protected async createRoomsWith(attendees: Page[], { inheritLockSettings }: { inheritLockSettings?: boolean } = {}) {
    if (!this?.modPage) throw new Error('modPage not initialized');

    // the panel needs a wide viewport to show the start button and the room cards side by side
    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitForSelector(e.attendeeNotAssigned, ELEMENT_WAIT_EXTRA_LONG_TIME);
    for (const attendee of attendees) {
      await this.assignToFirstRoom(attendee.username);
    }
    if (inheritLockSettings !== undefined) {
      await this.modPage.waitAndClick(e.moreOptionsToggle);
      await Create.setCheckboxChecked(this.modPage.page, e.inheritLockSettingsCheckbox, inheritLockSettings);
    }
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElement(e.roomOptions1, 'should display the first room in the breakout panel');
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
  }

  protected async joinFirstBreakoutRoomAsModerator() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    const isRoomOptionsVisible = await this.modPage.page
      .locator(e.roomOptions1)
      .isVisible({ timeout: ELEMENT_WAIT_LONGER_TIME })
      .catch(() => false);

    if (!isRoomOptionsVisible) await this.modPage.waitAndClick(e.breakoutRoomsItem);

    const newTabPromise = this.modPage.page.context().waitForEvent('page', {
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
    await this.modPage.waitAndClick(e.roomOptions1, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.askJoinRoom1, ELEMENT_WAIT_LONGER_TIME);

    const breakoutTab = await newTabPromise;
    await breakoutTab.waitForLoadState('domcontentloaded');
    // Wait for the breakout client to finish loading BEFORE dismissing the audio modal: under load the
    // modal can appear well after domcontentloaded, and a late overlay otherwise intercepts later clicks.
    await breakoutTab.locator(e.presentationTitle).waitFor({
      state: 'visible',
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
    await Create.closeAudioModalIfPresent(breakoutTab);

    return breakoutTab;
  }

  // Create BreakoutRooms
  async create(captureNotes = false, captureWhiteboard = false, record = false) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    // needed for better create breakout rooms button disposition
    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.hasElement(e.attendeeNotAssigned, 'should list the users not assigned to a room yet');
    await this.modPage.hasElement(e.breakoutBox1, 'should display the first room to assign users to');

    // assign user to first room
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    if (captureNotes) await this.modPage.page.check(e.captureBreakoutSharedNotes);
    if (captureWhiteboard) await this.modPage.page.check(e.captureBreakoutWhiteboard);
    if (record) await this.modPage.page.check(e.recordBreakoutRooms);
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(e.modalConfirmButton, 'should appear the modal confirm button to join breakout');
    await this.userPage.waitAndClick(e.modalDismissButton);
    await this.userPage.hasElement(
      e.breakoutRoomSidebarButton,
      'should display the breakout room sidebar button for the attendee after rooms are created',
    );
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
  }

  async createToAllowChooseOwnRoom() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await this.modPage.waitAndClick(e.allowChoiceRoom);
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(
      e.modalConfirmButton,
      'should display the modal confirm button to join breakout after creating rooms allowing to choose own room',
    );
  }

  async changeNumberOfRooms() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.randomlyAssign);
    // Increase rooms to have 7 in total (default is 2)
    for (let i = 0; i < 5; i += 1) {
      await this.modPage.waitAndClick(e.increaseRooms);
    }
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElementCount(e.breakoutRoomItemOnManage, 7, 'should have 7 breakout rooms created');
  }

  async changeDurationTime() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.randomlyAssign);

    const createButtonLocator = this.modPage.page.locator(e.createBreakoutRoomsButton);
    await expect(this.modPage.page.getByRole('spinbutton', { name: 'Hours' })).toHaveAttribute('aria-valuetext', '0');
    await expect(this.modPage.page.getByRole('spinbutton', { name: 'Minutes' })).toHaveAttribute(
      'aria-valuetext',
      '15',
    );
    await expect(this.modPage.page.getByRole('spinbutton', { name: 'Seconds' })).toHaveAttribute('aria-valuetext', '0');
    for (const name of [
      'Increase breakout time Hours',
      'Decrease breakout time Hours',
      'Increase breakout time Minutes',
      'Decrease breakout time Minutes',
      'Increase breakout time Seconds',
      'Decrease breakout time Seconds',
    ]) {
      await expect(this.modPage.page.getByRole('button', { name, exact: true })).toBeVisible();
    }

    // test minimum 5 minutes
    await this.modPage.page.locator(e.durationTime).press('Backspace');
    await this.modPage.page.locator(e.durationTime).press('Backspace');
    await this.modPage.type(e.durationTime, '5');
    await expect(this.modPage.page.locator(e.durationTime)).toHaveAttribute('aria-valuetext', '5');
    await expect(createButtonLocator, 'should have the create button for the breakout rooms enabled.').toBeEnabled();

    await this.modPage.page.fill(e.durationTime, '4');
    await expect(this.modPage.page.locator(e.durationTime)).toHaveAttribute('aria-valuetext', '4');
    await expect(createButtonLocator, 'should have the breakout room create button disabled.').toBeDisabled();
    await this.modPage.hasElement(
      e.minimumDurationWarnBreakout,
      'should have at least 5 minutes of breakout room duration time.',
    );

    // await this.modPage.page.locator(e.durationTime).press('Backspace');
    await this.modPage.page.fill(e.durationTime, '15');
    await expect(this.modPage.page.locator(e.durationTime)).toHaveAttribute('aria-valuetext', '15');
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);

    await this.modPage.hasValue(
      e.breakoutRoomTimerMinutesInput,
      '14',
      'should have the breakout room remaining time between 14:00 and 14:59 minutes',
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
  }

  async changeRoomsName() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.randomlyAssign);
    // Change room's name
    await this.modPage.waitAndClick(e.roomName1);
    await this.modPage.fill(e.roomNameInput1, 'TestRoom 1');
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasText(e.roomName1Test, /TestRoom 1/, 'should display the correct breakout room name');
  }

  async removeAndResetAssignments() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    // needed for better create breakout rooms button disposition
    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);

    // Remove specific assignment
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.waitAndClick(`${e.breakoutBox1} button`);
    await this.modPage.hasText(
      e.breakoutBox0,
      /Attendee/,
      'should display the attendee name on the first breakout room box',
    );
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
  }

  async inheritLockSettingsCheckboxIsVisible() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);

    await this.modPage.hasElement(
      e.inheritLockSettingsCheckbox,
      'should display the "Propagate the current lock settings" checkbox in the create breakout panel',
    );
    const checkbox = this.modPage.page.locator(e.inheritLockSettingsCheckbox);
    await expect(checkbox, 'checkbox should be unchecked by default').not.toBeChecked();
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
  }

  async inheritLockSettingsCheckboxIsChecked() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);

    await this.modPage.hasElement(
      e.inheritLockSettingsCheckbox,
      'should display the "Propagate the current lock settings" checkbox in the create breakout panel',
    );
    const checkbox = this.modPage.page.locator(e.inheritLockSettingsCheckbox);
    await expect(checkbox, 'checkbox should be checked when inheritance is enabled by default').toBeChecked();
    await checkbox.uncheck();
    await expect(checkbox, 'moderator should be able to clear the checkbox').not.toBeChecked();
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
  }

  // For suites outside breakout/ that only need a moderator inside a room.
  async joinAssignedBreakoutAsModerator() {
    await this.createAssignedBreakout();
    return this.joinFirstBreakoutRoomAsModerator();
  }

  async inheritLockSettingsCheckboxIsNotOffered() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);

    await this.modPage.hasElement(e.allowChoiceRoom, 'should display the options of the create breakout panel');
    await this.modPage.wasRemoved(
      e.inheritLockSettingsCheckbox,
      'should not offer the "Propagate the current lock settings" checkbox in a meeting without lock settings',
    );
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
  }

  async collapsedMoreOptionsAreHiddenFromKeyboard() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    const { page } = this.modPage;
    const moreOptionsSwitches = [
      e.allowChoiceRoom,
      e.captureBreakoutWhiteboard,
      e.captureBreakoutSharedNotes,
      e.sendInvitationToModeratorsCheckbox,
      e.inheritLockSettingsCheckbox,
    ];
    const gotItButton = page.getByRole('button', {
      name: getDefaultLocaleValue('app.createBreakoutRoom.infoBannerGotIt'),
      exact: true,
    });

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    const moreOptionsToggle = page.locator(e.moreOptionsToggle);
    await expect(moreOptionsToggle, 'more options should start collapsed').toHaveAttribute('aria-expanded', 'false');
    for (const selector of moreOptionsSwitches) {
      await expect(page.locator(selector), `${selector} should be hidden while more options is collapsed`).toBeHidden();
    }

    // keyboard: the collapsed options are skipped, and the tip's close button has its own name
    await moreOptionsToggle.focus();
    await page.keyboard.press('Tab');
    await expect(gotItButton, 'Tab from the collapsed more options should reach the tip').toBeFocused();
    await page.keyboard.press('Tab');
    const closeTipButton = page.getByRole('button', {
      name: getDefaultLocaleValue('app.createBreakoutRoom.infoBannerClose'),
      exact: true,
    });
    await expect(closeTipButton, 'the tip close button should be named after the tip').toBeFocused();

    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await expect(moreOptionsToggle, 'more options should expand').toHaveAttribute('aria-expanded', 'true');
    for (const selector of moreOptionsSwitches) {
      await expect(page.locator(selector), `${selector} should be visible once more options is expanded`).toBeVisible();
    }
    await moreOptionsToggle.focus();
    await page.keyboard.press('Tab');
    await expect(
      page.locator(e.allowChoiceRoom),
      'Tab from the expanded more options should reach the first option',
    ).toBeFocused();

    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await expect(page.locator(e.allowChoiceRoom), 'options should hide again once collapsed').toBeHidden();
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
  }

  async lockViewersVisibleInBreakoutGearMenu() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.createAssignedBreakout();
    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.getLockViewersButton(breakoutTab);
    await expect(
      breakoutTab.locator(e.lockViewersButton),
      'should display the Lock Viewers option in the participants panel inside a breakout room',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async modCanDisableInheritedLockInBreakout() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockShareWebcam]);
    await this.createAssignedBreakout(true);

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);
    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should be disabled in breakout room (inherited from main room)',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await Create.setPermissionAllowed(breakoutTab, e.lockShareWebcam, true);
    await Create.setPermissionAllowed(breakoutTab, e.lockSeeOtherViewersWebcam, false);

    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should be enabled after click',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockSeeOtherViewersWebcam),
      'see other participants webcam permission should be disabled after click',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.locator(e.applyLockSettings).click();

    await expect(
      breakoutTab.locator(e.presentationTitle),
      'moderator should still be in the breakout room (not ejected by the server after changing lock settings)',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async modCanApplyLockSettingsInBreakout() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.createAssignedBreakout();

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);
    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should be enabled by default (no inheritance)',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await Create.setPermissionAllowed(breakoutTab, e.lockShareWebcam, false);
    await Create.setPermissionAllowed(breakoutTab, e.lockSeeOtherViewersWebcam, false);

    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should be disabled after click',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockSeeOtherViewersWebcam),
      'see other participants webcam permission should be disabled after click',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.locator(e.applyLockSettings).click();

    await expect(
      breakoutTab.locator(e.presentationTitle),
      'moderator should still be in the breakout room after applying lock settings without inheritance',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async modCanApplyLockSettingsInBreakoutWithInheritance() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockShareMicrophone]);
    await this.createAssignedBreakout(true);

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);
    await expect(
      breakoutTab.locator(e.lockShareMicrophone),
      'microphone sharing permission should be disabled in breakout room (inherited from main room)',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await Create.setPermissionAllowed(breakoutTab, e.lockShareMicrophone, true);
    await Create.setPermissionAllowed(breakoutTab, e.lockSeeOtherViewersWebcam, false);

    await expect(
      breakoutTab.locator(e.lockShareMicrophone),
      'microphone sharing permission should be enabled after click',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockSeeOtherViewersWebcam),
      'see other participants webcam permission should be disabled after click',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.locator(e.applyLockSettings).click();

    await expect(
      breakoutTab.locator(e.presentationTitle),
      'moderator should still be in the breakout room after changing inherited lock settings',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async lockSettingsNotPropagatedByDefault() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockPrivateChat]);
    await this.createAssignedBreakout();

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);

    await expect(
      breakoutTab.locator(e.lockPrivateChat),
      'private chat permission should remain enabled in breakout when propagation is off',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should remain enabled in breakout when propagation is off',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockShareMicrophone),
      'microphone sharing permission should remain enabled in breakout when propagation is off',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async lockSettingsPropagatedWhenChecked() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockPrivateChat, e.lockShareWebcam]);
    await this.createAssignedBreakout(true);

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);

    await expect(
      breakoutTab.locator(e.lockPrivateChat),
      'private chat permission should be disabled in breakout when propagation is on',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      breakoutTab.locator(e.lockShareWebcam),
      'webcam sharing permission should be disabled in breakout when propagation is on',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async webcamsOnlyForModeratorPropagatedWhenChecked() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockSeeOtherViewersWebcam]);
    await this.createAssignedBreakout(true);

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);

    await expect(
      breakoutTab.locator(e.lockSeeOtherViewersWebcam),
      'see other participants webcam permission should be disabled in breakout when propagation is on',
    ).not.toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async webcamsOnlyForModeratorNotPropagatedByDefault() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.applyMainRoomDeniedPermissions([e.lockSeeOtherViewersWebcam]);
    await this.createAssignedBreakout();

    const breakoutTab = await this.joinFirstBreakoutRoomAsModerator();
    await Create.openLockViewersPermissions(breakoutTab);

    await expect(
      breakoutTab.locator(e.lockSeeOtherViewersWebcam),
      'see other participants webcam permission should remain enabled in breakout when propagation is off',
    ).toBeChecked({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await breakoutTab.close();
    await this.modPage.setHeightWidthViewPortSize();
  }

  async dragDropUserInRoom() {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    // needed for better create breakout rooms button disposition
    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    // testing no user assigned
    const createButtonLocator = this.modPage.page.locator(e.createBreakoutRoomsButton);
    await expect(
      createButtonLocator,
      'should designate a user to a specific a breakout room, before creating it',
    ).toBeDisabled();

    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.hasText(e.breakoutBox1, /Attendee/, 'should have the attendee on the second breakout room');
    await expect(createButtonLocator).toBeEnabled();
    await this.modPage.wasRemoved(
      e.warningNoUserAssigned,
      'should designate a user to a specific a breakout room, before creating it',
    );
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitAndClick(e.modalConfirmButton);

    await this.modPage.hasText(
      e.userNameBreakoutRoom,
      /Attendee/,
      'should have the attendee name on the first breakout room',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
  }

  async rejectedPresentationDoesNotEnableSlideSelection() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.closeAllToastNotifications();
    await uploadOversizedPresentation(this.modPage, e.rejectedPresentationFileName);

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.hasElement(
      e.createBreakoutRoomsButton,
      'should display the breakout room creation panel',
      ELEMENT_WAIT_LONGER_TIME,
    );
    // default.pdf is the only accepted presentation, so there is nothing to choose from
    await this.modPage.wasRemoved(
      e.changeSlideBreakoutRoom1,
      'should not display the slide selection when the only other presentation was rejected on upload',
    );
  }

  // lockBreakoutRecordingSetting takes the recording decision away from the moderator: the record
  // option comes up on, whatever recordRoomByDefault says, and cannot be switched off.
  async lockedRecordingSettingForcesRecordOn() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    const recordSwitch = this.modPage.page.locator(e.recordBreakoutRooms);
    await expect(
      recordSwitch,
      'should offer the record option switched on although recordRoomByDefault is false',
    ).toBeChecked();
    await expect(recordSwitch, 'should not let the moderator switch the locked record option off').toBeDisabled();
    await recordSwitch.click({ force: true });
    await expect(recordSwitch, 'should keep the record option on after a click').toBeChecked();
  }

  async rejectedPresentationIsNotOfferedAsBreakoutSlide() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.closeAllToastNotifications();
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName);
    await this.modPage.closeAllToastNotifications();
    await uploadOversizedPresentation(this.modPage, e.rejectedPresentationFileName);

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.changeSlideBreakoutRoom1, ELEMENT_WAIT_LONGER_TIME);
    const listbox = this.modPage.page.locator('ul[role="listbox"]');
    await expect(
      listbox.locator('li[role="option"]'),
      'should display 3 available options on presentation selection (current slide, default and the accepted presentation)',
    ).toHaveCount(3);
    await expect(
      listbox.locator('li[role="option"]', { hasText: e.rejectedPresentationFileName }),
      'should not offer the rejected presentation as a breakout room slide',
    ).toHaveCount(0);
  }

  // breakoutRoomsCaptureSlides / breakoutRoomsCaptureNotes on the create call pre-tick the capture options
  async captureOptionsFollowCreateParameters() {
    if (!this?.modPage) throw new Error('modPage not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await expect(
      this.modPage.page.locator(e.captureBreakoutWhiteboard),
      'should pre-tick Save whiteboard when the meeting was created with breakoutRoomsCaptureSlides=true',
    ).toBeChecked();
    await expect(
      this.modPage.page.locator(e.captureBreakoutSharedNotes),
      'should pre-tick Save shared notes when the meeting was created with breakoutRoomsCaptureNotes=true',
    ).toBeChecked();
  }

  // Creates the rooms with the capture options set to the given state, whatever they came up as
  async createWithCaptureOptions(captureWhiteboard: boolean, captureNotes: boolean) {
    if (!this?.modPage) throw new Error('modPage not initialized');
    if (!this?.userPage) throw new Error('userPage not initialized');

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await Create.setCheckboxChecked(this.modPage.page, e.captureBreakoutWhiteboard, captureWhiteboard);
    await Create.setCheckboxChecked(this.modPage.page, e.captureBreakoutSharedNotes, captureNotes);
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(e.modalConfirmButton, 'should invite the attendee to join the breakout room');
    await this.userPage.waitAndClick(e.modalDismissButton);
    await this.modPage.setHeightWidthViewPortSize(); // reset to default size
  }
}
