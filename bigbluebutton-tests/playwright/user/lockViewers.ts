import { expect } from '@playwright/test';

import { hoverLastMessage } from '../chat/util';
import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME, USER_LEFT_NOTIFICATION_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getOwnUserId, readRows } from '../core/graphql';
import { linkIssue } from '../core/helpers';
import { ClientSettingsOverrides } from '../core/page';
import { enableUserJoinPopup, enableUserLeavePopup, saveSettings } from '../notifications/util';
import { openSettings } from '../options/util';
import { getBlockNoteEditorLocator, startSharedNotesBlockNote } from '../sharednotes/blocknote/util';
import { MultiUsers } from './multiusers';
import {
  applyUserListLock,
  drawArrow,
  hasNoRecordedToast,
  hasRecordedToast,
  hasUserListMicState,
  isTalkingLocator,
  openLockViewers,
  recordToasts,
  setPresentationPermission,
  talkingIndicatorLocator,
} from './util';

export class LockViewers extends MultiUsers {
  async lockShareWebcam() {
    await this.modPage.shareWebcam();
    await this.modPage.hasElement(e.webcamVideoItem, 'should display the webcam video item for the moderator');
    await this.userPage.hasElement(e.webcamVideoItem, 'should display the webcam video item for the attendee');
    await this.userPage.shareWebcam();

    await this.modPage.hasNElements(e.webcamVideoItem, 2, 'should display two webcam video item for the moderator');
    await this.userPage.hasNElements(e.webcamVideoItem, 2, 'should display two webcam video item for the attendee');
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockShareWebcam);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.modPage.closeAllToastNotifications();
    await this.userPage.hasElementCount(e.webcamContainer, 1, 'should display one webcam container for the attendee');

    await this.initUserPage2();
    await this.userPage2.hasElementDisabled(
      e.joinVideo,
      'should the join video button to be disabled for the second attendee',
    );
    await this.modPage.waitAndClick(`${e.moreOptionsUserItemButton}>>nth=1`);
    await this.modPage.waitAndClick(`${e.unlockUserButton}>>nth=1`);
    await this.userPage2.waitAndClick(e.joinVideo);
    await this.userPage2.waitAndClick(e.startSharingWebcam);
    await this.modPage.hasElementCount(e.webcamContainer, 1, 'should display 1 webcams container for the moderator');
    await this.userPage.hasElementDisabled(e.joinVideo, 'should the join video button to be disabled');
  }

  async lockSeeOtherViewersWebcams() {
    await this.modPage.shareWebcam();
    await this.userPage.shareWebcam();
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockSeeOtherViewersWebcam);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.modPage.page.waitForTimeout(500);
    const videoContainersCount = [
      await this.modPage.getSelectorCount(e.webcamVideoItem),
      await this.userPage.getSelectorCount(e.webcamVideoItem),
    ];
    expect(
      videoContainersCount,
      'should the video containers count be strictly equal to 2 for the moderator and the attendee',
    ).toStrictEqual([2, 2]);

    await this.initUserPage2();

    await this.userPage2.shareWebcam();

    await this.modPage.waitAndClick(`${e.moreOptionsUserItemButton}>>nth=1`);
    await this.modPage.waitAndClick(`${e.unlockUserButton}>>nth=1`);

    await this.modPage.hasElementCount(e.webcamContainer, 2, 'should display 2 webcams container for the moderator');
    await this.userPage.hasElementCount(
      e.webcamContainer,
      1,
      'should display 1 webcams container for the first attendee',
    );
    await this.userPage2.hasElementCount(
      e.webcamContainer,
      2,
      'should display 2 webcam container for the second attendee',
    );
  }

  async lockShareMicrophone() {
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockShareMicrophone);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.userPage.wasRemoved(e.isTalking, 'should not display the is talking element for the first attendee');
    await this.userPage.waitForSelector(e.unmuteMicButton);
    // join second user
    await this.initUserPage2(this.modPage.context, { shouldCloseAudioModal: false });
    await this.userPage2.hasElement(
      e.audioDropdownMenu,
      'should display the audio dropdown menu button for the second attendee when joined, indicating audio connected',
    );
    // check if second user is locked after joining
    const unmuteMicButtonUser2 = this.userPage2.page.locator(e.unmuteMicButton);
    await this.userPage2.hasElement(
      e.unmuteMicButton,
      'should display the unmute button for the second attendee when joined, indicating audio connected',
    );
    await expect(
      unmuteMicButtonUser2,
      'should display the unmute button disabled as the user is locked',
    ).toBeDisabled();
    // unlock second user
    await this.modPage.waitAndClick(`${e.moreOptionsUserItemButton}>>nth=1`);
    await this.modPage.waitAndClick(`${e.unlockUserButton}>>nth=1`);
    // Rejoining before the attendee sees the unlock auto-joins listen-only.
    await expect(
      unmuteMicButtonUser2,
      'should enable the unmute button once the unlock reaches the attendee',
    ).toBeEnabled();
    // check second user audio after unlocking
    await this.userPage2.waitAndClick(e.audioDropdownMenu);
    await this.userPage2.waitAndClick(e.leaveAudio);
    await this.userPage2.waitAndClick(e.joinAudio);
    await this.userPage2.joinMicrophone({ shouldUnmute: false });
    await expect(unmuteMicButtonUser2, 'should the unmute button be enabled as the user is unlocked').toBeEnabled();
    await this.userPage2.waitAndClick(e.unmuteMicButton);
    await this.userPage2.hasElement(
      e.stopHearingButton,
      'should display the stop hearing button of the echo test when clicking to unmute button',
    );
    // select the default microphone to enable voice activity detection - not listen only mode
    await this.userPage2.page.locator(e.selectMicrophoneButton).selectOption('default');
    await this.userPage2.waitAndClick(e.joinEchoTestButton);
    await this.userPage2.hasElement(e.muteMicButton, 'should connect with the mic unmuted');
    await this.userPage2.hasElement(e.isTalking, 'should display the is talking element for the second attendee');
  }

  async lockPublicChatForSpecificUser() {
    // no meeting-wide lock is active: the per-user action must be available anyway
    const attendeeRow = this.modPage.page.locator(e.userListItem).filter({ hasText: this.userPage.username });
    const isAttendeeRowVisible = await attendeeRow.isVisible({ timeout: ELEMENT_WAIT_TIME }).catch(() => false);
    if (!isAttendeeRowVisible) {
      await this.modPage.waitAndClick(e.usersListSidebarButton);
    }
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.page.locator(`${e.togglePublicChat}:visible`).first().click();
    await this.userPage.hasElementDisabled(e.chatBox, 'should have the public chat disabled for the locked attendee');
    await this.userPage.hasElementDisabled(
      e.sendButton,
      'should have the send button on the public chat disabled for the locked attendee',
    );
    await expect(attendeeRow, 'should display the locked label on the attendee row for the moderator').toContainText(
      /locked/i,
    );
    // unlock the same user
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.page.locator(`${e.togglePublicChat}:visible`).first().click();
    await this.userPage.hasElementEnabled(
      e.chatBox,
      'should have the public chat enabled again for the unlocked attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await expect(attendeeRow, 'should remove the locked label from the attendee row').not.toContainText(/locked/i);
  }

  async lockSendPublicChatMessages() {
    // mod send a message
    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(
      e.chatUserMessageText,
      'should display the chat message text on the public chat for the moderator',
    );
    await this.userPage.hasElement(
      e.chatUserMessageText,
      'should display the chat message text on the public chat for the attendee',
    );
    // lock the public chat
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockPublicChat);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.userPage.hasElementDisabled(e.chatBox, 'should have the public chat disabled for the first attendee');
    await this.userPage.hasElementDisabled(
      e.sendButton,
      'should have the send button on the public chat disabled for the first attendee',
    );
    await hoverLastMessage(this.userPage);
    await this.userPage.wasRemoved(
      e.messageToolbar,
      'should not display the chat message toolbar when locked viewer is hovering a message',
    );
    // join second user and send message
    await this.initUserPage2();
    await this.userPage2.hasElementDisabled(e.chatBox, 'should have the public chat disabled for the second attendee');
    await this.userPage2.hasElementDisabled(
      e.sendButton,
      'should have the send button on the public chat disabled for the second attendee',
    );
    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    // unlock user2
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(`${e.moreOptionsUserItemButton}>>nth=1`);
    await this.modPage.waitAndClick(`${e.unlockUserButton}>>nth=1`);
    // check enabled elements and send new message
    await this.userPage2.hasElementEnabled(
      e.chatBox,
      'should have the public chat enabled for the second attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.hasElement(e.typingIndicator, 'should display the typing indicator element for the moderator');
    await this.userPage2.waitAndClick(e.sendButton);
    await this.userPage2.hasElementCount(
      e.chatUserMessageText,
      3,
      'should display three chat messages on the public chat for the second attendee',
    );
    const lastMessageSentUser2Locator = this.userPage2.page.locator(e.chatMessageItem).last();
    await lastMessageSentUser2Locator.hover({ force: true });
    await expect(
      lastMessageSentUser2Locator.locator(e.messageToolbar),
      'should display the chat message toolbar when the unlocked viewer is hovering a message',
    ).toBeVisible();
    await this.userPage.hasElementCount(
      e.chatUserMessageText,
      3,
      'should display all messages on the public chat for the first attendee',
    );
  }

  async cancelLockViewersChanges() {
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockPublicChat);
    await this.modPage.hasElementNotChecked(e.lockPublicChat, 'should switch off the public chat permission');
    await this.modPage.waitAndClick(e.cancelLockSettings);
    await this.modPage.wasRemoved(e.applyLockSettings, 'should close the lock viewers dialog on cancel');
    await this.modPage.wasRemoved(e.unsavedChangesIgnore, 'should not warn about unsaved changes on cancel');

    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.hasElementChecked(e.lockPublicChat, 'should not have applied the cancelled public chat lock');
    await this.modPage.waitAndClickElement(e.lockPublicChat);
    await this.modPage.hasElementNotChecked(e.lockPublicChat, 'should switch off the public chat permission again');
    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.hasElement(
      e.unsavedChangesIgnore,
      'should warn about unsaved changes when closing the lock viewers dialog',
    );
    await this.modPage.waitAndClick(e.unsavedChangesIgnore);
    await this.modPage.wasRemoved(
      e.applyLockSettings,
      'should close the lock viewers dialog when ignoring the changes',
    );

    await this.userPage.hasElementEnabled(e.chatBox, 'should keep the public chat enabled for the attendee');
    await this.userPage.fill(e.chatBox, e.message);
    await this.userPage.waitAndClick(e.sendButton);
    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.hasText(
      e.chatUserMessageText,
      e.message,
      'should receive the public message of the attendee, who was never locked',
    );
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.hasElementChecked(e.lockPublicChat, 'should not have applied the ignored public chat lock');
  }

  async lockSendPrivateChatMessages() {
    // user start private chat with mod and send a message
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    const lastUserItemLocator = this.userPage.getLocatorByIndex(e.userListItem, -1);
    await lastUserItemLocator.click();
    const startPrivateChatButton = this.userPage.getLocatorByIndex(e.startPrivateChat, -1);
    await startPrivateChatButton.click();
    // mod lock the private chat
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockPrivateChat);
    await this.modPage.waitAndClick(e.applyLockSettings);
    // join second user
    await this.initUserPage2();
    const attendeeRow = await this.modPage.page.locator(e.userListItem).first();
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.waitAndClick(e.unlockUserButton);
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    const userStartPrivateChat = await this.userPage.page.locator(e.userListItem).last();
    await userStartPrivateChat.locator(e.startPrivateChat).click();
    await this.userPage.hasElementEnabled(e.chatBox, 'should have the private chat enabled for the first attendee');
    await this.userPage.hasElementEnabled(
      e.sendButton,
      'should have the send button on the private chat enabled for the first attendee',
    );
    await this.userPage.fill(e.chatBox, 'Test');
    await this.userPage.waitAndClick(e.sendButton);
    // check message sent and toolbar
    await this.userPage.hasElement(
      e.chatUserMessageText,
      'should display the chat message text on the private chat for the first attendee',
    );
    const privateChatMessaSentUser = this.userPage.page.locator(e.chatMessageItem).last();
    await privateChatMessaSentUser.locator(e.chatUserMessageText).hover({ force: true });
    await expect(
      privateChatMessaSentUser.locator(e.messageToolbar),
      'should display the chat message toolbar when hovering the message',
    ).toBeVisible();
    // check if the private chat is locked for the second attendee
    await this.userPage2.waitAndClick(e.privateChatButton);
    await this.userPage2.waitAndClick(e.privateChats);
    await this.userPage2.hasElementDisabled(e.chatBox, 'should have the private chat disabled for the second attendee');
    await this.userPage2.hasElementDisabled(
      e.sendButton,
      'should have the send button on the private chat disabled for the second attendee',
    );
    const privateChatMessaSentUser2 = this.userPage2.page.locator(e.chatMessageItem).last();
    await privateChatMessaSentUser2.locator(e.chatUserMessageText).hover({ force: true });
    await expect(
      privateChatMessaSentUser2.locator(e.messageToolbar),
      'should not display the chat message toolbar when locked user is hovering the message',
    ).not.toBeVisible();
  }

  async lockedViewerCanSendPrivateMessageToModerator() {
    linkIssue(25601);

    // Lock private chat before the attendee starts a chat with the moderator.
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockPrivateChat);
    await this.modPage.waitAndClick(e.applyLockSettings);

    await this.userPage.waitAndClick(e.usersListSidebarButton);
    const moderatorRow = this.userPage.page.locator(e.userListItem).filter({ hasText: this.modPage.username }).first();
    await expect(moderatorRow, 'should display the moderator for the locked attendee').toBeVisible();
    await moderatorRow.click();

    const startPrivateChatButton = moderatorRow.locator(e.startPrivateChat);
    await expect(
      startPrivateChatButton,
      'should allow the locked attendee to start a private chat with the moderator',
    ).toBeVisible();
    await startPrivateChatButton.click();

    await this.userPage.hasElementEnabled(
      e.chatBox,
      'should enable the private chat input for the locked attendee when chatting with the moderator',
    );
    await this.userPage.hasElementEnabled(
      e.sendButton,
      'should enable the private chat send button for the locked attendee when chatting with the moderator',
    );

    const message = 'Private message from a locked attendee';
    await this.userPage.fill(e.chatBox, message);
    await this.userPage.waitAndClick(e.sendButton);
    await expect(
      this.userPage.page.locator(e.chatUserMessageText).last(),
      'should display the private message for the locked attendee',
    ).toHaveText(message);

    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.waitAndClick(e.privateChatButton);
    await this.modPage.waitAndClick(e.privateChatItem);
    await expect(
      this.modPage.page.locator(e.chatUserMessageText).last(),
      'should deliver the private message from the locked attendee to the moderator',
    ).toHaveText(message);
  }

  async lockEditSharedNotes() {
    // shared notes are always BlockNote, so assert the lock via the BlockNote editor
    await startSharedNotesBlockNote(this.userPage);
    const sharedNotesLocator = getBlockNoteEditorLocator(this.userPage);
    await sharedNotesLocator.click();
    await sharedNotesLocator.pressSequentially(e.message, { timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      sharedNotesLocator,
      'should the shared notes contain the text "Hello World!" for the first attendee',
    ).toContainText(e.message, { timeout: ELEMENT_WAIT_TIME });

    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockEditSharedNotes);
    await this.modPage.waitAndClick(e.applyLockSettings);

    await this.initUserPage2();
    await this.userPage2.waitAndClick(e.sharedNotesSidebarButton);
    await this.userPage2.hasElement(
      e.blockNoteReadOnly,
      'should display the shared notes read-only for the second attendee',
    );

    await this.userPage.hasElement(
      e.blockNoteReadOnly,
      'should display the shared notes read-only for the first attendee',
    );

    // target the locked attendee's row by exact name - .first() can grab the
    // moderator's own row, and a bare hasText would also match "<name>2"
    const attendeeRow = await this.modPage.page
      .locator(e.userListItem)
      .filter({ has: this.modPage.page.getByText(this.userPage.username, { exact: true }) })
      .first();
    await attendeeRow.hover();
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    // :visible - previously-closed menus leave hidden duplicate menuitems in the DOM
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    await this.userPage.hasElement(
      e.blockNoteEditable,
      'should display the shared notes editable again for the unlocked first attendee',
    );
  }

  async lockSeeOtherViewersUserList() {
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockUserList);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.initUserPage2();
    await this.userPage2.waitAndClick(e.usersListSidebarButton);
    await this.userPage2.hasElementCount(
      e.userListItem,
      1,
      'should contain one user on the user list for the second attendee',
    );
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasElementCount(
      e.userListItem,
      1,
      'should contain one user on the user list for the first attendee',
    );

    // unlock the SECOND attendee specifically - .first() used to grab whichever
    // row sorted first and could unlock the wrong user, leaving this count at 1
    const attendeeRow = await this.modPage.page
      .locator(e.userListItem)
      .filter({ hasText: this.userPage2.username })
      .first();
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    // :visible - previously-closed menus leave hidden duplicate menuitems in the DOM
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    await this.userPage2.hasElementCount(
      e.userListItem,
      2,
      'should contain two users on the user list for the second attendee',
    );
  }

  async lockSeeOtherViewersAnnotations() {
    // wait for whiteboard to load and no notifications
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.modPage.waitForSelector(e.skipSlide);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.wasRemoved(
      e.smallToastMsg,
      'should not display any toast notification for the moderator after closing all',
    );
    // turn on multi users whiteboard
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    // timeout to ensure that the userPage presentation is zoomed in stabilized
    await this.modPage.page.waitForTimeout(1000);
    await drawArrow(this.userPage);
    // lock the viewers annotations
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.hideViewersAnnotation);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.modPage.page.waitForTimeout(1000); // timeout to ensure the lock settings are applied
    // check if previous annotations is displayed for the viewer joining after the lock
    await this.initUserPage2();
    // wait for whiteboard to load and no notifications
    await this.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage2.closeAllToastNotifications();
    await this.userPage2.wasRemoved(
      e.smallToastMsg,
      'should not display any toast notification for the second attendee after closing all',
    );
    await this.userPage2.hasElement(e.whiteboard, 'should display the whiteboard for the second attendee');
    await this.userPage2.hasElementCount(
      e.wbDrawnArrow,
      0,
      'should not display the other viewer annotation for the viewer who just joined',
    );
    // the first viewer draws a rectangle, then the moderator draws an arrow:
    // the moderator arrow reaching the second viewer proves its whiteboard is
    // receiving annotations, so the missing rectangle is the lock at work
    await this.userPage.waitAndClick(e.wbRectangleShape);
    await this.userPage.waitAndClick(e.whiteboard);
    await this.userPage.hasElementCount(e.wbDrawnShape, 1, 'should display the rectangle for the viewer who drew it');
    await drawArrow(this.modPage);
    await this.userPage2.hasElementCount(
      e.wbDrawnArrow,
      1,
      'should display only the moderator annotation for the locked viewer',
    );
    await this.userPage2.hasElementCount(
      e.wbDrawnShape,
      0,
      'should not display the new annotation for the other viewer',
    );
    // unlock user2
    const attendee2Row = await this.modPage.page.locator(e.userListItem).last();
    await attendee2Row.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    // check if previous annotations is displayed after unlocking user
    await this.userPage2.hasElementCount(
      e.wbDrawnArrow,
      2,
      'should display the arrows drawn by the moderator and by the other viewer before unlocking',
    );
    await this.userPage2.hasElementCount(e.wbDrawnShape, 1, 'should display the rectangle drawn before unlocking user');
    // check if new annotations is displayed after unlocking user
    await drawArrow(this.userPage);
    await this.userPage2.hasElementCount(e.wbDrawnArrow, 3, 'should display all arrows drawn for unlocked user');
  }

  async lockSeeOtherViewersCursor() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    // user draw an arrow
    await this.userPage.waitForSelector(e.whiteboard);
    await drawArrow(this.userPage);
    // lock the viewers cursor
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.hideViewersCursor);
    await this.modPage.waitAndClick(e.applyLockSettings);
    // check if the cursor is not displayed for the viewer
    await this.modPage.hasElementCount(
      e.whiteboardCursorIndicator,
      1,
      'should contain one whiteboard cursor indicator for the moderator',
    );
    // join the second user and check if joined locked
    await this.initUserPage2();
    await this.userPage2.hasElementCount(
      e.whiteboardCursorIndicator,
      0,
      'should contain no whiteboard cursor indicator for the second attendee when joining a meeting with the setting locked',
    );
    // Unlock user2
    const attendee2Row = await this.modPage.page.locator(e.userListItem).last();
    await attendee2Row.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    await this.modPage.page.waitForTimeout(1000); // ensure the unlock settings are applied
    // hover modPage cursor on the whiteboard to ensure a new location
    await this.modPage.page.locator(e.whiteboard).hover();
    // ensure modPage cursor WILL NOT be visible on the screenshot
    await this.modPage.page.locator(e.messagesSidebarButton).hover();
    await this.userPage.page.locator(e.whiteboard).hover(); // ensure userPage cursor WILL be visible on the screenshot
    await this.userPage.waitAndClick(e.whiteboard);
    await this.userPage2.hasElementCount(
      e.whiteboardCursorIndicator,
      1,
      'should be displayed the other viewer whiteboard cursor indicator when unlocking user is unlocked',
    );
  }

  async liftingLocksRestoresCapabilities() {
    await this.initUserPage2();
    await startSharedNotesBlockNote(this.userPage);
    await this.setParticipantLocks([e.lockPublicChat, e.lockEditSharedNotes, e.lockUserList], true);

    await this.userPage.hasElement(e.blockNoteReadOnly, 'should make the shared notes read-only for the attendee');
    await this.userPage2.hasElementDisabled(e.chatBox, 'should disable the public chat for the second attendee');
    await this.userPage2.waitAndClick(e.usersListSidebarButton);
    await this.userPage2.hasElementCount(
      e.userListItem,
      1,
      'should hide the other attendee from the second attendee, leaving only the moderator',
    );

    await this.setParticipantLocks([e.lockPublicChat, e.lockEditSharedNotes, e.lockUserList], false);

    // the same pages, not reloaded, get each capability back
    await this.userPage2.hasElementCount(
      e.userListItem,
      2,
      'should show the other attendee again once the user list lock is lifted',
    );
    await this.userPage.hasElement(
      e.blockNoteEditable,
      'should make the shared notes editable again once the notes lock is lifted',
    );
    await this.userPage2.waitAndClick(e.messagesSidebarButton);
    await this.userPage2.hasElementEnabled(
      e.chatBox,
      'should enable the public chat again once the chat lock is lifted',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage2.fill(e.chatBox, e.message);
    await this.userPage2.waitAndClick(e.sendButton);
    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await this.modPage.hasText(
      e.chatUserMessageText,
      e.message,
      'should deliver the message the second attendee sent after the chat lock was lifted',
    );
  }

  async unlockingOneUserOverridesTheGlobalLock() {
    await this.initUserPage2();
    await this.setParticipantLocks([e.lockPublicChat], true);
    await this.userPage.hasElementDisabled(e.chatBox, 'should disable the public chat for the first attendee');
    await this.userPage2.hasElementDisabled(e.chatBox, 'should disable the public chat for the second attendee');

    const attendeeRow = this.modPage.page.locator(`${e.userListItem}[aria-label="${this.userPage.username}"]`);
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    const lockToggle = this.modPage.page.locator(`${e.unlockUserButton}:visible`).first();
    await expect(lockToggle, 'should offer to unlock the first attendee').toHaveText(
      `Unlock ${this.userPage.username}`,
    );
    await lockToggle.click();

    await this.userPage.hasElementEnabled(
      e.chatBox,
      'should enable the public chat for the unlocked attendee',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.userPage.fill(e.chatBox, e.message);
    await this.userPage.waitAndClick(e.sendButton);
    await this.userPage2.hasText(
      e.chatUserMessageText,
      e.message,
      'should deliver the message of the unlocked attendee to the second attendee',
    );
    // the message arrived after the unlock was applied, so the other attendee is checked after it
    await this.userPage2.hasElementDisabled(
      e.chatBox,
      'should keep the public chat disabled for the attendee who was not unlocked',
    );

    // locking the attendee again puts the meeting-wide lock back on them
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    await expect(lockToggle, 'should offer to lock the unlocked attendee again').toHaveText(
      `Lock ${this.userPage.username}`,
    );
    await lockToggle.click();
    await this.userPage.hasElementDisabled(
      e.chatBox,
      'should disable the public chat again for the attendee locked again',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  // sets participant locks in the lock viewers modal and applies them; a checked
  // toggle there means the viewers are allowed, an unchecked one that they are locked
  async setParticipantLocks(locks: string[], locked: boolean) {
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    for (const lock of locks) {
      const lockToggle = this.modPage.page.locator(lock);
      if ((await lockToggle.isChecked()) === locked) await this.modPage.waitAndClickElement(lock);
      await expect(lockToggle, `should ${locked ? 'lock' : 'unlock'} ${lock}`).toBeChecked({ checked: !locked });
    }
    await this.modPage.waitAndClick(e.applyLockSettings);
    await this.modPage.wasRemoved(e.applyLockSettings, 'should close the lock viewers modal once applied');
  }

  async presenterPolicyModeratorOnly() {
    await openLockViewers(this.modPage);
    await this.modPage.waitAndClick(e.presentationPermissionsTab);
    await expect(
      this.modPage.page.getByRole('combobox', { name: 'Presentation Policy', exact: true }),
      'should name the presentation policy select',
    ).toHaveAccessibleDescription('Configure how presentation rights are managed in the session.');
    await this.modPage.waitAndClick(e.cancelLockSettings);
    await this.modPage.wasRemoved(e.cancelLockSettings, 'should close the lock viewers modal');
    await setPresentationPermission(this.modPage, e.presModeratorOnly);
    // Moderator should see a notification that presenter requests are disabled
    await this.modPage.hasText(
      e.smallToastMsg,
      'Presenter request is now disabled for viewers',
      'should display a notification that presenter requests are disabled for viewers',
    );
    // Locked viewer should see no action button in the media area to become presenter
    await this.userPage.waitAndClick(e.mediaAreaButton);
    await this.userPage.wasRemoved(
      e.takePresenterButton,
      'should not display a take presenter button for a locked viewer under moderatorOnly policy',
    );
    await this.userPage.wasRemoved(
      e.requestPresenterButton,
      'should not display a request presenter button for a locked viewer under moderatorOnly policy',
    );
  }

  async presenterPolicyRequireApproval() {
    // Start from moderatorOnly so that switching to requireApproval triggers the "enabled" notification
    await setPresentationPermission(this.modPage, e.presModeratorOnly);
    await setPresentationPermission(this.modPage, e.presRequireApproval);
    // Moderator should see a notification that presenter requests are enabled
    await this.modPage.hasText(
      e.smallToastMsg,
      'Presenter request is now enabled for viewers',
      'should display a notification that presenter requests are enabled for viewers',
    );
    // Viewer opens media area and sees the request presenter button
    await this.userPage.waitAndClick(e.mediaAreaButton);
    await this.userPage.hasElement(
      e.requestPresenterButton,
      'should display the request presenter button for the viewer under requireApproval policy',
    );
    // Viewer requests presenter role
    await this.userPage.waitAndClick(e.requestPresenterButton);
    await this.userPage.hasElement(
      e.waitingPresenterButton,
      'should display the waiting presenter button while the request is pending',
    );
    // Moderator approves the request
    await this.modPage.hasElement(
      e.approvePresenter,
      'should display the approve presenter button for the moderator',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.waitAndClick(e.approvePresenter);
    // Viewer becomes presenter
    await this.userPage.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar after viewer becomes presenter',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async presenterPolicyFreeForAll() {
    await setPresentationPermission(this.modPage, e.presFreeForAll);
    // Moderator should see a notification that free-for-all presenter is enabled
    await this.modPage.hasText(
      e.smallToastMsg,
      'Participants can now take presenter without moderator approval',
      'should display a notification that free-for-all presenter is enabled',
    );
    // Viewer opens media area and sees the take presenter button directly
    await this.userPage.waitAndClick(e.mediaAreaButton);
    await this.userPage.hasElement(
      e.takePresenterButton,
      'should display the take presenter button for the viewer under freeForAll policy',
    );
    // Viewer takes presenter without moderator approval
    await this.userPage.waitAndClick(e.takePresenterButton);
    await this.userPage.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar after viewer takes presenter under freeForAll policy',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  /**
   * Regression test for issue #24888:
   * When hideUserList (lockUserList) is active, a locked viewer must NOT receive
   * join notifications for other users — those names were leaking via the
   * notification stream even though the user list was hidden.
   *
   * Fix (issue #24888): when hideUserList=true the backend sends per-user
   * NotifyUserInMeetingEvtMsg only to moderators and unlocked viewers, instead of
   * broadcasting NotifyAllInMeetingEvtMsg to everyone.
   *
   * Flow that reproduces the original bug:
   *   1. Mod joins.
   *   2. Mod enables lockUserList (hideUserList=true, lockOnJoin=true).
   *   3. Viewer1 joins → automatically locked (lockOnJoin=true).
   *   4. Both mod and Viewer1 enable "user join" push alerts.
   *   5. Viewer2 joins.
   *   Expected: Viewer1 sees NO toast; Mod DOES see the toast.
   */
  async hideUserListSuppressesJoinNotification() {
    // Step 2: apply hideUserList lock BEFORE the viewer joins so that the
    // viewer gets locked=true via lockOnJoin.
    await applyUserListLock(this.modPage);

    // Step 3: Viewer1 joins after lock is active → locked=true.
    await this.initUserPage();

    // Step 4: both pages enable join push alerts.
    await openSettings(this.modPage);
    await enableUserJoinPopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserJoinPopup(this.userPage);
    await saveSettings(this.userPage);

    // Clear any notifications that appeared during setup.
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    // Record toasts before Viewer2 joins: the join toast can come and go before the join finishes.
    await recordToasts(this.modPage);
    await recordToasts(this.userPage);

    // Step 5: Viewer2 joins.
    await this.initUserPage2();

    // Wait until Viewer2 is confirmed as present in the mod's user list before
    // asserting the absence of a notification on Viewer1's page.
    await expect(
      this.modPage.page.locator(e.userListItem, { hasText: this.userPage2.username }),
      'Viewer2 should appear in the moderator user list after joining',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // Moderator MUST still receive the join notification (per-user route after fix).
    // Assert positive first to confirm the notification was actually emitted before
    // checking the locked viewer never received it.
    const joinedMessage = `${this.userPage2.username} joined the session`;
    await hasRecordedToast(
      this.modPage,
      joinedMessage,
      'Moderator must still receive the join notification when hideUserList is active',
      ELEMENT_WAIT_LONGER_TIME,
    );

    // Locked viewer must NOT receive the join notification (regression for #24888).
    await hasNoRecordedToast(
      this.userPage,
      joinedMessage,
      'Locked viewer must not receive a join notification when hideUserList is active',
    );
  }

  /**
   * Regression test for issue #24888 — leave notification variant.
   * Same root cause: the leave notification also used NotifyAllInMeetingEvtMsg,
   * leaking the departing user's name to locked viewers.
   *
   * Flow:
   *   1. Mod joins.
   *   2. Mod enables lockUserList.
   *   3. Viewer1 joins (locked).
   *   4. Viewer2 joins (locked).
   *   5. Both mod and Viewer1 enable "user leave" push alerts.
   *   6. Viewer2 leaves.
   *   Expected: Viewer1 sees NO toast; Mod DOES see the toast.
   */
  async hideUserListSuppressesLeaveNotification() {
    // Step 2: enable hideUserList before viewers join.
    await applyUserListLock(this.modPage);

    // Steps 3 & 4: both viewers join while lockOnJoin=true → locked=true.
    await this.initUserPage();
    await this.initUserPage2();

    // Wait for Viewer2 to fully join before setting up notifications.
    await expect(
      this.modPage.page.locator(e.userListItem, { hasText: this.userPage2.username }),
      'Viewer2 should appear in the moderator user list',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // Step 5: enable leave push alerts on mod and Viewer1.
    await openSettings(this.modPage);
    await enableUserLeavePopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserLeavePopup(this.userPage);
    await saveSettings(this.userPage);

    // Clear any notifications accumulated during setup.
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    // Step 6: Viewer2 leaves the meeting.
    const leavingUsername = this.userPage2.username;
    await this.userPage2.waitAndClick(e.leaveMeetingDropdown, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage2.waitAndClick(e.directLogoutButton, ELEMENT_WAIT_LONGER_TIME);

    // Moderator MUST receive the notification. The leave notification is deferred:
    // the backend sets a userLeftFlag on V2, then after a 10s expiry the periodic
    // audit removes the user and sends the notification (monitor ticks every 10s),
    // so the toast can take up to ~20s to arrive — use a 30s timeout.
    await this.modPage.hasText(
      e.smallToastMsg,
      `${leavingUsername} left the session`,
      'Moderator must still receive the leave notification when hideUserList is active',
      USER_LEFT_NOTIFICATION_WAIT_TIME,
    );

    // Locked viewer must NOT have received any notification (regression for #24888).
    await this.userPage.wasRemoved(
      e.smallToastMsg,
      'Locked viewer must not receive a leave notification when hideUserList is active',
      ELEMENT_WAIT_TIME,
    );
  }

  /**
   * Regression test for issue #24888, including the unlocked-viewer route.
   *
   * Expected behavior when hideUserList is active:
   * - locked viewer: no join notification
   * - unlocked viewer: receives join notification
   * - moderator: receives join notification
   */
  async hideUserListJoinNotificationVisibleForUnlockedAndModOnly() {
    await applyUserListLock(this.modPage);

    // Viewer1 joins locked.
    await this.initUserPage();
    // Viewer2 joins locked, then is explicitly unlocked.
    await this.initUserPage2();

    const unlockedViewerName = this.userPage2.username;
    await this.modPage.page
      .locator(e.userListItem)
      .filter({ hasText: unlockedViewerName })
      .locator(e.moreOptionsUserItemButton)
      .click();
    // :visible - stale unmounted menus leave hidden duplicate menuitems; nth=1 can land on one
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    const unlockedViewer = this.userPage2;

    await openSettings(this.modPage);
    await enableUserJoinPopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserJoinPopup(this.userPage);
    await saveSettings(this.userPage);

    await openSettings(unlockedViewer);
    await enableUserJoinPopup(unlockedViewer);
    await saveSettings(unlockedViewer);

    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();
    await unlockedViewer.closeAllToastNotifications();

    // Record toasts before Viewer3 joins: the join toast can come and go before the join finishes.
    await recordToasts(this.modPage);
    await recordToasts(this.userPage);
    await recordToasts(unlockedViewer);

    // Viewer3 joins after subscriptions are active.
    await this.initUserPage2(undefined, { fullName: 'Attendee3' });
    const viewer3 = this.userPage2;

    await expect(
      this.modPage.page.locator(e.userListItem, { hasText: viewer3.username }),
      'Viewer3 should appear in moderator user list after joining',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // Assert positives first to confirm notifications were emitted before checking
    // the locked viewer never received one.
    const joinedMessage = `${viewer3.username} joined the session`;
    await hasRecordedToast(
      this.modPage,
      joinedMessage,
      'Moderator must receive join notification when hideUserList is active',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await hasRecordedToast(
      unlockedViewer,
      joinedMessage,
      'Unlocked viewer must receive join notification when hideUserList is active',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await hasNoRecordedToast(
      this.userPage,
      joinedMessage,
      'Locked viewer must not receive join notification when hideUserList is active',
    );
  }

  /**
   * Regression test for issue #24888, including the unlocked-viewer route.
   *
   * Expected behavior when hideUserList is active:
   * - locked viewer: no leave notification
   * - unlocked viewer: receives leave notification
   * - moderator: receives leave notification
   */
  async hideUserListLeaveNotificationVisibleForUnlockedAndModOnly() {
    await applyUserListLock(this.modPage);

    // Viewer1 joins locked.
    await this.initUserPage();
    // Viewer2 joins locked, then is explicitly unlocked.
    await this.initUserPage2();
    const unlockedViewerName = this.userPage2.username;
    await this.modPage.page
      .locator(e.userListItem)
      .filter({ hasText: unlockedViewerName })
      .locator(e.moreOptionsUserItemButton)
      .click();
    // :visible - stale unmounted menus leave hidden duplicate menuitems; nth=1 can land on one
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
    const unlockedViewer = this.userPage2;

    // Viewer3 stays locked and will leave.
    await this.initUserPage2(undefined, { fullName: 'Attendee3' });
    const leavingViewer = this.userPage2;

    await expect(
      this.modPage.page.locator(e.userListItem, { hasText: leavingViewer.username }),
      'Viewer3 should appear in moderator user list before leaving',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await openSettings(this.modPage);
    await enableUserLeavePopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserLeavePopup(this.userPage);
    await saveSettings(this.userPage);

    await openSettings(unlockedViewer);
    await enableUserLeavePopup(unlockedViewer);
    await saveSettings(unlockedViewer);

    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();
    await unlockedViewer.closeAllToastNotifications();

    await leavingViewer.waitAndClick(e.leaveMeetingDropdown, ELEMENT_WAIT_LONGER_TIME);
    await leavingViewer.waitAndClick(e.directLogoutButton, ELEMENT_WAIT_LONGER_TIME);

    await this.modPage.hasText(
      e.smallToastMsg,
      `${leavingViewer.username} left the session`,
      'Moderator must receive leave notification when hideUserList is active',
      USER_LEFT_NOTIFICATION_WAIT_TIME,
    );

    await unlockedViewer.hasText(
      e.smallToastMsg,
      `${leavingViewer.username} left the session`,
      'Unlocked viewer must receive leave notification when hideUserList is active',
      USER_LEFT_NOTIFICATION_WAIT_TIME,
    );

    await this.userPage.wasRemoved(
      e.smallToastMsg,
      'Locked viewer must not receive leave notification when hideUserList is active',
      ELEMENT_WAIT_TIME,
    );
  }

  /**
   * Regression test for Ramon's review on PR #24924.
   *
   * When hideUserList is active and a MODERATOR joins, even locked viewers must
   * receive the notification — moderators are never hidden by hideUserList.
   *
   * Flow:
   *   1. Mod1 joins.
   *   2. Mod1 enables lockUserList (lockOnJoin=true).
   *   3. Viewer joins (automatically locked).
   *   4. Both Mod1 and Viewer enable "user join" push alerts.
   *   5. Mod2 joins as a moderator.
   *   Expected: Viewer DOES see Mod2's join toast; Mod1 DOES see it too.
   */
  async hideUserListModeratorJoinNotificationVisibleToAll() {
    await applyUserListLock(this.modPage);

    await this.initUserPage();

    await openSettings(this.modPage);
    await enableUserJoinPopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserJoinPopup(this.userPage);
    await saveSettings(this.userPage);

    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    // Record toasts before Mod2 joins: the join toast can come and go before the join finishes.
    await recordToasts(this.modPage);
    await recordToasts(this.userPage);

    await this.initModPage2();
    const mod2Name = this.modPage2.username;

    await expect(
      this.modPage.page.locator(e.userListItem, { hasText: mod2Name }),
      'Mod2 should appear in Mod1 user list after joining',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await hasRecordedToast(
      this.modPage,
      `${mod2Name} joined the session`,
      'Mod1 must receive join notification when a moderator joins (hideUserList active)',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await hasRecordedToast(
      this.userPage,
      `${mod2Name} joined the session`,
      'Locked viewer must receive join notification when a MODERATOR joins (hideUserList active)',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  /**
   * Regression test for Ramon's review on PR #24924 — leave variant.
   *
   * When hideUserList is active and a MODERATOR leaves, even locked viewers must
   * receive the leave notification.
   *
   * Flow:
   *   1. Mod1 joins.
   *   2. Mod2 joins as moderator.
   *   3. Mod1 enables lockUserList.
   *   4. Viewer joins (automatically locked).
   *   5. Mod1 and Viewer enable "user leave" push alerts.
   *   6. Mod2 leaves.
   *   Expected: Viewer DOES see Mod2's leave toast; Mod1 DOES see it too.
   */
  async hideUserListModeratorLeaveNotificationVisibleToAll() {
    await this.initModPage2();
    const mod2Name = this.modPage2.username;

    await applyUserListLock(this.modPage);

    await this.initUserPage();

    await openSettings(this.modPage);
    await enableUserLeavePopup(this.modPage);
    await saveSettings(this.modPage);

    await openSettings(this.userPage);
    await enableUserLeavePopup(this.userPage);
    await saveSettings(this.userPage);

    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();

    await this.modPage2.waitAndClick(e.leaveMeetingDropdown, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage2.waitAndClick(e.directLogoutButton, ELEMENT_WAIT_LONGER_TIME);

    await this.modPage.hasText(
      e.smallToastMsg,
      `${mod2Name} left the session`,
      'Mod1 must receive leave notification when a moderator leaves (hideUserList active)',
      USER_LEFT_NOTIFICATION_WAIT_TIME,
    );

    await this.userPage.hasText(
      e.smallToastMsg,
      `${mod2Name} left the session`,
      'Locked viewer must receive leave notification when a MODERATOR leaves (hideUserList active)',
      USER_LEFT_NOTIFICATION_WAIT_TIME,
    );
  }

  /**
   * A silently ignored settings override would turn a variant into a duplicate of the run it
   * is meant to contrast with, passing for the wrong reason. The two audio states are served
   * by different talking-indicator paths, so confirm the client is really on the one asked for.
   */
  async assertLiveKitAudioStateOverride(clientSettingsOverrides?: ClientSettingsOverrides) {
    if (!clientSettingsOverrides) return;

    const inEffect = await this.userPage.page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => (window as any).meetingClientSettings?.public?.media?.livekit?.audio?.useLiveKitAudioState,
    );
    expect(inEffect, 'LiveKit audio state override should be in effect on the viewer page').toBe(true);
  }

  /**
   * Under "Hide user list", a locked viewer must not learn a hidden speaker's name from the
   * talking indicator.
   *
   * The indicator resolves a speaker's name from two independent sources, one per audio
   * path, and this test is registered against both (see user.spec.ts). The two are guarded
   * separately, so it fails if either guard is dropped.
   *
   * Flow:
   *   1. Mod joins.
   *   2. Mod enables lockUserList (hideUserList=true, lockOnJoin=true).
   *   3. Viewer1 and Viewer2 join → both locked.
   *   4. Viewer2 joins audio and talks.
   *   Expected: Viewer2 sees their own indicator, the Mod sees Viewer2's indicator,
   *   and Viewer1 never sees Viewer2's name.
   */
  async hideUserListSuppressesTalkingIndicator(clientSettingsOverrides?: ClientSettingsOverrides) {
    // Apply the lock before the viewers join so they are locked via lockOnJoin.
    await applyUserListLock(this.modPage);

    await this.initUserPage(this.modPage.context, { shouldCloseAudioModal: false, clientSettingsOverrides });
    await this.initUserPage2(this.modPage.context, { shouldCloseAudioModal: false, clientSettingsOverrides });
    await this.assertLiveKitAudioStateOverride(clientSettingsOverrides);

    // Both observers join audio muted, so the only thing separating them is the lock:
    // the moderator is exempt from hideUserList, Viewer1 is subject to it. Without this
    // the absence assertion on Viewer1 could pass simply because they render no
    // indicators at all.
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone({ shouldUnmute: false });
    await this.userPage.joinMicrophone({ shouldUnmute: false });

    // Viewer2 talks. joinMicrophone already asserts Viewer2 sees their OWN indicator,
    // which is the "a viewer always sees their own state" branch of the gate.
    await this.userPage2.joinMicrophone();

    // Positive control first: confirm the talking event really was emitted and rendered
    // for an exempt observer, so the absence assertion below cannot pass vacuously.
    await expect(
      this.modPage.page.locator(e.isTalking).locator(`:text-is("${this.userPage2.username}")`),
      'Moderator must still see the talking indicator for a hidden viewer',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // Second positive control, on the locked viewer's OWN page. Moderators are exempt from
    // hideUserList, so the locked viewer must still see the moderator talking. Without this
    // the test passes just as well when the gate blocks too much - a viewer who receives no
    // voice activity at all satisfies the absence assertion below. It also synchronises this
    // page, so that assertion is not resolving against a page that has simply not caught up.
    await this.modPage.waitAndClick(e.unmuteMicButton);
    await expect(
      this.userPage.page.locator(e.isTalking).locator(`:text-is("${this.modPage.username}")`),
      'Locked viewer must still see a moderator talking indicator',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    // The locked viewer must never learn the speaker's name. Matched against the whole
    // indicator, not the isTalking button: a speaker who fell silent moves to wasTalking
    // but keeps their name on screen.
    await expect(
      this.userPage.page.locator(e.talkingIndicator).locator(`:text-is("${this.userPage2.username}")`),
      'Locked viewer must not see a hidden viewer name in the talking indicator',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_TIME });
  }

  /**
   * The lock applied while a hidden viewer is already talking.
   *
   * The server signals the change by going quiet: it stops sending voice activity for the
   * users the viewer may no longer see, but it never retracts what it already sent. The
   * stream is a delta source, so any state the client holds for a now-hidden speaker has to
   * be dropped by the client itself.
   *
   * The sibling test above applies the lock before anyone joins, so no such state ever
   * exists; only this ordering exercises it.
   *
   * Flow:
   *   1. Mod and both viewers join UNLOCKED.
   *   2. Viewer2 talks; Viewer1 sees Viewer2's name (baseline - the indicator does work).
   *   3. Mod applies lockUserList mid-meeting.
   *   Expected: Viewer2's name disappears for Viewer1, while the Mod still sees it.
   */
  async hideUserListSuppressesTalkingIndicatorAppliedMidTalk(clientSettingsOverrides?: ClientSettingsOverrides) {
    await this.initUserPage(this.modPage.context, { shouldCloseAudioModal: false, clientSettingsOverrides });
    await this.initUserPage2(this.modPage.context, { shouldCloseAudioModal: false, clientSettingsOverrides });
    await this.assertLiveKitAudioStateOverride(clientSettingsOverrides);

    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone({ shouldUnmute: false });
    await this.userPage.joinMicrophone({ shouldUnmute: false });
    await this.userPage2.joinMicrophone();

    // Matched against the whole indicator rather than the isTalking button: a speaker who
    // merely fell silent moves to wasTalking but keeps their name on screen, so asserting
    // only on isTalking would report a leak as fixed the moment the speaker paused.
    const viewer2Name = `:text-is("${this.userPage2.username}")`;
    const viewer2OnViewer1 = this.userPage.page.locator(e.talkingIndicator).locator(viewer2Name);

    // Baseline: with no lock in place the indicator reaches Viewer1 normally. This is what
    // makes the disappearance below meaningful rather than a page that never rendered it.
    await expect(viewer2OnViewer1, 'Unlocked viewer should see another viewer talking indicator').toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    await applyUserListLock(this.modPage);

    await expect(
      viewer2OnViewer1,
      'Talking indicator name must be dropped once hide user list starts applying',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_LONGER_TIME });

    // The moderator is exempt, so the speaker is still audible and still identified there.
    await expect(
      this.modPage.page.locator(e.talkingIndicator).locator(viewer2Name),
      'Moderator must still see the talking indicator after the lock is applied',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
  }

  /**
   * Regression test for PR #25921.
   *
   * Moderators are exempt from hideUserList: a locked viewer keeps them on the user
   * list, so it must also keep receiving their voice state. On 3.0.38 the voice state
   * event carried no role, so a moderator's updates were withheld like any viewer's:
   * no talking indicator, and the moderator shown as muted while speaking.
   *
   * Flow:
   *   1. Mod joins and enables lockUserList.
   *   2. Viewer1 joins (locked).
   *   3. Mod joins audio and unmutes.
   *   Expected: Viewer1 sees Mod talking, and unmuted on the user list.
   *   4. Viewer2 joins (locked) while Mod is already unmuted.
   *   Expected: Viewer2 sees Mod unmuted, from the state replayed when it subscribes.
   *   5. Mod mutes.
   *   Expected: both viewers see Mod muted.
   *   6. Mod unmutes.
   *   Expected: both viewers see Mod talking, and unmuted on the user list.
   */
  async hideUserListModeratorVoiceStateVisibleToLockedViewer() {
    const modName = this.modPage.username;

    await applyUserListLock(this.modPage);
    await this.initUserPage();
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasElementCount(
      e.userListItem,
      1,
      'Locked viewer should see only the moderator on the user list',
    );

    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone();

    await expect(
      isTalkingLocator(this.userPage, modName),
      'Locked viewer must see the talking indicator of a moderator (hideUserList active)',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await hasUserListMicState(
      this.userPage,
      modName,
      'unmuted',
      'Locked viewer must see an unmuted moderator as unmuted on the user list',
    );

    // The talking indicator is not asserted here: it follows the moderator's next talking
    // event, and the fake microphone talks without a pause.
    await this.initUserPage2();
    await this.userPage2.waitAndClick(e.usersListSidebarButton);
    await hasUserListMicState(
      this.userPage2,
      modName,
      'unmuted',
      'Locked viewer joining later must see an already unmuted moderator as unmuted on the user list',
    );

    await this.modPage.waitAndClick(e.muteMicButton);
    await hasUserListMicState(this.userPage, modName, 'muted', 'Locked viewer must see the moderator muted again');
    await hasUserListMicState(
      this.userPage2,
      modName,
      'muted',
      'Locked viewer who joined later must see the moderator muted again',
    );
    await expect(
      isTalkingLocator(this.userPage, modName),
      'Locked viewer must stop seeing a muted moderator as talking',
    ).toHaveCount(0);

    // the client throttles mute toggles: wait so that this one is not dropped
    await this.modPage.page.waitForTimeout(1000);
    await this.modPage.waitAndClick(e.unmuteMicButton);
    await this.modPage.hasElement(e.muteMicButton, 'should display the mute mic button after unmuting again');
    await this.modPage.checkUserTalkingIndicator();
    await expect(
      isTalkingLocator(this.userPage, modName),
      'Locked viewer must see the talking indicator of a moderator who unmutes again',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      isTalkingLocator(this.userPage2, modName),
      'Locked viewer who joined later must see the talking indicator of a moderator who unmutes again',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await hasUserListMicState(
      this.userPage2,
      modName,
      'unmuted',
      'Locked viewer who joined later must see the moderator unmuted again',
    );
  }

  /**
   * hideUserList filters the data the server sends, not only the user list on screen: a locked
   * viewer's own GraphQL subscriptions carry no row of another viewer. The moderator reading the
   * same views is the control that those rows exist.
   *
   * Flow:
   *   1. Mod enables lockUserList; Viewer1 and Viewer2 join (automatically locked).
   *   Expected: user and user_presenceLog hold Viewer2 for the moderator; for Viewer1 they hold the moderator only.
   *   2. Viewer2 types in the public chat.
   *   Expected: user_typing_public holds Viewer2 for the moderator and, at the same moment, not for Viewer1.
   */
  async hideUserListKeepsOtherViewersOutOfLockedViewerData() {
    const USERS = 'subscription { user { userId } }';
    const PRESENCE_LOG = 'subscription { user_presenceLog { userId } }';
    const PUBLIC_TYPING = 'subscription { user_typing_public { userId } }';
    const userIds = async (testPage: MultiUsers['modPage'], query: string, view: string) =>
      (await readRows<{ userId: string }>(testPage, query, view)).map(({ userId }) => userId);

    await applyUserListLock(this.modPage);
    await this.initUserPage();
    await this.initUserPage2();
    const modId = await getOwnUserId(this.modPage);
    const viewer1Id = await getOwnUserId(this.userPage);
    const viewer2Id = await getOwnUserId(this.userPage2);

    expect(await userIds(this.modPage, USERS, 'user'), 'Moderator must have every user in user').toEqual(
      expect.arrayContaining([modId, viewer1Id, viewer2Id]),
    );
    // a locked viewer reads its own row from user_current
    expect(
      await userIds(this.userPage, USERS, 'user'),
      'Locked viewer must have only the moderator in user (hideUserList active)',
    ).toEqual([modId]);

    expect(
      await userIds(this.modPage, PRESENCE_LOG, 'user_presenceLog'),
      'Moderator must have the viewer in user_presenceLog',
    ).toContain(viewer2Id);
    const lockedViewerPresenceLog = await userIds(this.userPage, PRESENCE_LOG, 'user_presenceLog');
    expect(lockedViewerPresenceLog, 'Locked viewer must have the moderator in user_presenceLog').toContain(modId);
    expect(
      lockedViewerPresenceLog,
      'Locked viewer must not have another viewer in user_presenceLog (hideUserList active)',
    ).not.toContain(viewer2Id);

    // a typing row lasts five seconds, so type again and read both sides at the same moment
    await expect
      .poll(
        async () => {
          await this.userPage2.page.locator(e.chatBox).press('x');
          const [modTyping, lockedViewerTyping] = await Promise.all([
            userIds(this.modPage, PUBLIC_TYPING, 'user_typing_public'),
            userIds(this.userPage, PUBLIC_TYPING, 'user_typing_public'),
          ]);
          return { moderator: modTyping.includes(viewer2Id), lockedViewer: lockedViewerTyping.includes(viewer2Id) };
        },
        {
          message:
            'Locked viewer must not have another viewer in user_typing_public while the moderator has (hideUserList active)',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        },
      )
      .toEqual({ moderator: true, lockedViewer: false });
  }

  /**
   * Regression test for PR #25921 - role change variant.
   *
   * The exemption follows the speaker's current role. A viewer's voice state stays
   * hidden from locked viewers, becomes visible when that viewer is promoted, and is
   * taken off their screen again on demotion rather than left at its last state.
   *
   * Flow:
   *   1. Mod joins and enables lockUserList.
   *   2. Viewer1 and Viewer2 join (locked).
   *   3. Viewer2 joins audio and unmutes.
   *   Expected: Mod sees Viewer2 talking; Viewer1 does not.
   *   4. Mod promotes Viewer2.
   *   Expected: Viewer1 sees Viewer2 on the user list, unmuted and talking.
   *   5. Mod demotes Viewer2, who keeps talking.
   *   Expected: Viewer1 no longer sees Viewer2 on the user list nor a talking indicator.
   */
  async hideUserListVoiceStateFollowsRoleChange() {
    await applyUserListLock(this.modPage);
    await this.initUserPage();
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.initUserPage2();
    const speakerName = this.userPage2.username;
    const speakerMenuOnModUserList = this.modPage.page
      .locator(e.userListItem, { hasText: speakerName })
      .locator(e.moreOptionsUserItemButton);

    await this.userPage2.waitAndClick(e.joinAudio);
    await this.userPage2.joinMicrophone();

    await expect(
      isTalkingLocator(this.modPage, speakerName),
      'Moderator must see the talking indicator of a viewer (hideUserList active)',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(
      talkingIndicatorLocator(this.userPage, speakerName),
      'Locked viewer must not see the talking indicator of another viewer (hideUserList active)',
    ).toHaveCount(0);

    // Menus closed earlier leave hidden menu items in the DOM: act on the visible one.
    await speakerMenuOnModUserList.click();
    await this.modPage.getVisibleLocator(e.promoteToModerator).click();
    await this.userPage.hasElementCount(
      e.userListItem,
      2,
      'Locked viewer should see the promoted user on the user list',
    );
    await expect(
      isTalkingLocator(this.userPage, speakerName),
      'Locked viewer must see the talking indicator of a user promoted to moderator',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await hasUserListMicState(
      this.userPage,
      speakerName,
      'unmuted',
      'Locked viewer must see a user promoted to moderator as unmuted on the user list',
    );

    await speakerMenuOnModUserList.click();
    await this.modPage.getVisibleLocator(e.demoteToViewer).click();
    await this.userPage.hasElementCount(
      e.userListItem,
      1,
      'Locked viewer should no longer see the demoted user on the user list',
    );
    await expect(
      talkingIndicatorLocator(this.userPage, speakerName),
      'Locked viewer must have the talking indicator of a demoted user removed',
    ).toHaveCount(0);
    // The demoted user is still unmuted and talking: confirm it, then that it stays hidden.
    await expect(
      isTalkingLocator(this.modPage, speakerName),
      'Moderator must still see the demoted user talking',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await this.userPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await expect(
      talkingIndicatorLocator(this.userPage, speakerName),
      'Locked viewer must not get the later voice state of a demoted user',
    ).toHaveCount(0);
  }
}
