import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { checkTextContent, getDefaultLocaleValue } from '../core/util';
import { MultiUsers } from '../user/multiusers';
import {
  checkLastMessageSent,
  clearPublicChat,
  countPublicMessageCreatedAtTies,
  openPrivateChat,
  openPublicChat,
  sendPublicMessages,
  sendPublicMessagesInBatches,
} from './util';

export class Chat extends MultiUsers {
  async sendPublicMessage() {
    await openPublicChat(this.modPage);
    await this.modPage.hasElementCount(e.chatUserMessageText, 0, 'should have none message on the public chat');

    await this.modPage.fill(e.chatBox, e.message);
    await this.userPage.hasElement(e.typingIndicator, 'should display the typing indicator element');
    await this.modPage.page.click(e.sendButton);
    await this.modPage.hasElementCount(e.chatUserMessageText, 1, 'should have on message on the public chat');
  }

  async sendPrivateMessage() {
    await this.modPage.hasElement(e.chatBox, 'should display the chat box element when chat is open');
    await this.modPage.wasRemoved(
      e.publicChatButton,
      'should not display the public chat button when there is no private messages',
    );
    await this.modPage.wasRemoved(
      e.privateChatButton,
      'should not display the private chat button when there is no private messages',
    );
    await openPrivateChat(this.modPage);
    await this.modPage.hasElement(
      e.hidePrivateChat,
      'should display the hide private chat element when opening a private chat',
    );
    // prevent a race condition when running on a deployed server
    await this.modPage.page.waitForTimeout(500);
    // modPage send message
    await this.modPage.fill(e.chatBox, e.message1);
    await this.modPage.waitAndClick(e.sendButton);
    await this.userPage.waitAndClick(e.privateChatButton);
    await this.userPage.hasElement(
      e.privateChatItem,
      'should display the private chat item when user receives a private message',
    );
    await this.userPage.waitAndClick(e.privateChatItem);
    await this.userPage.hasElement(
      e.hidePrivateChat,
      'should display the hide private chat element when opening a private chat',
    );
    // check sent messages
    await this.modPage.hasText(e.chatUserMessageText, e.message1, 'should display the message sent by the moderator');
    await this.userPage.hasText(
      e.chatUserMessageText,
      e.message1,
      'should display the message sent by the moderator for the attendee',
    );
    // userPage send message
    await this.userPage.fill(e.chatBox, e.message2);
    await this.modPage.hasElement(
      e.typingIndicator,
      'should display the typing indicator for the moderator when user is typing a message',
    );
    await this.userPage.waitAndClick(e.sendButton);
    // check sent messages
    await this.modPage.hasText(
      `${e.chatUserMessageText}>>nth=1`,
      e.message2,
      'should display the message "Hello User1" for the moderator',
    );
    await this.userPage.hasText(
      `${e.chatUserMessageText}>>nth=1`,
      e.message2,
      'should display the message "Hello User1" for the moderator',
    );
    await this.modPage.waitAndClick(e.publicChatButton);
    await this.userPage.waitAndClick(e.publicChatButton);
  }

  async clearChat() {
    await openPublicChat(this.modPage);

    const userMessageTextCount = await this.modPage.getSelectorCount(e.chatUserMessageText);

    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(e.chatUserMessageText, 'should display a message sent by the moderator');

    // 1 message
    await this.modPage.hasElementCount(e.chatUserMessageText, userMessageTextCount + 1, 'should display one message');

    // clear
    await clearPublicChat(this.modPage);
    await this.modPage.hasText(
      e.chatNotificationMessageText,
      'The public chat history has been cleared by a moderator',
      'should display the message where the chat has been cleared',
    );
  }

  async clearChatCancel() {
    const { clearPublicChatConfirmationStep } = this.modPage.settings || {};
    await openPublicChat(this.modPage);
    const clearedNotice = `${e.chatNotificationMessageText}:has-text("${getDefaultLocaleValue('app.chat.clearPublicChatMessage')}")`;
    const userMessageTextCount = await this.modPage.getSelectorCount(e.chatUserMessageText);

    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElementCount(
      e.chatUserMessageText,
      userMessageTextCount + 1,
      'should display the message for the moderator',
    );
    await this.userPage.hasElementCount(
      e.chatUserMessageText,
      userMessageTextCount + 1,
      'should display the message for the attendee',
    );

    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.waitAndClick(e.chatClear);
    if (clearPublicChatConfirmationStep === false) {
      await this.modPage.wasRemoved(
        e.confirmClearPublicChat,
        'should not ask for confirmation when the step is disabled',
      );
      await this.modPage.hasElement(clearedNotice, 'should clear the public chat at once when the step is disabled');
      return;
    }
    await this.modPage.waitAndClick(e.confirmationModalCancel);
    await this.modPage.wasRemoved(e.confirmClearPublicChat, 'should close the confirmation dialog on cancel');

    // a clear sent by mistake would reach both clients before this message does
    await this.modPage.fill(e.chatBox, e.message2);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElementCount(
      e.chatUserMessageText,
      userMessageTextCount + 2,
      'should keep the messages for the moderator after cancel',
    );
    await this.userPage.hasElementCount(
      e.chatUserMessageText,
      userMessageTextCount + 2,
      'should keep the messages for the attendee after cancel',
    );
    await this.modPage.wasRemoved(
      clearedNotice,
      'should not display the cleared notice for the moderator after cancel',
    );
    await this.userPage.wasRemoved(
      clearedNotice,
      'should not display the cleared notice for the attendee after cancel',
    );
  }

  async clearChatKeyboardFocus() {
    const { clearPublicChatConfirmationStep } = this.modPage.settings || {};
    await openPublicChat(this.modPage);
    if (clearPublicChatConfirmationStep === false) {
      await this.modPage.hasElement(e.chatOptions, 'should display the chat options menu button');
      return;
    }
    const clearedNotice = `${e.chatNotificationMessageText}:has-text("${getDefaultLocaleValue('app.chat.clearPublicChatMessage')}")`;
    const { page } = this.modPage;
    const optionsButton = page.locator(e.chatOptions);
    const clearItem = page.locator(e.chatClear);

    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(e.chatUserMessageText, 'should display the message sent by the moderator');

    const openDialogWithKeyboard = async () => {
      await optionsButton.focus();
      await this.modPage.press('Enter');
      await expect(clearItem, 'should open the chat options menu').toBeVisible();
      await expect(async () => {
        await this.modPage.press('ArrowDown');
        await expect(clearItem).toBeFocused({ timeout: 500 });
      }, 'should reach the clear option with the arrow keys').toPass();
      await this.modPage.press('Enter');
      await expect(page.locator(e.confirmationModalCancel), 'should focus cancel when the dialog opens').toBeFocused();
    };

    await openDialogWithKeyboard();
    await this.modPage.press('Enter');
    await expect(optionsButton, 'should return focus to chat options after cancel').toBeFocused();

    await openDialogWithKeyboard();
    await this.modPage.press('Escape');
    await expect(optionsButton, 'should return focus to chat options after escape').toBeFocused();
    await this.modPage.hasElement(e.chatUserMessageText, 'should keep the messages after cancel and escape');

    await openDialogWithKeyboard();
    await this.modPage.press('Tab');
    await expect(page.locator(e.confirmClearPublicChat), 'should reach the confirm button with tab').toBeFocused();
    await this.modPage.press('Enter');
    await expect(optionsButton, 'should return focus to chat options after confirm').toBeFocused();
    await this.modPage.hasElement(clearedNotice, 'should clear the public chat after confirm');
  }

  async clearConfirmationReleasedOnExportError(exportRequest: { isHeld: () => boolean; fail: () => void }) {
    const { clearPublicChatConfirmationStep, publicChatOptionsEnabled } = this.modPage.settings || {};
    await openPublicChat(this.modPage);
    if (clearPublicChatConfirmationStep === false || !publicChatOptionsEnabled) {
      await this.modPage.hasElement(e.chatOptions, 'should display the chat options menu button');
      return;
    }

    // a Save is still waiting for the chat history when the clear confirmation opens
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.waitAndClick(e.chatSave);
    await expect.poll(exportRequest.isHeld, { message: 'should send the chat history request' }).toBe(true);
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.waitAndClick(e.chatClear);
    await this.modPage.hasElement(e.confirmClearPublicChat, 'should open the clear confirmation');

    exportRequest.fail();
    await this.modPage.wasRemoved(
      e.confirmClearPublicChat,
      'should remove the clear confirmation when the export fails',
    );

    // the closed confirmation must not keep the modal slot, so a lower priority dialog still opens
    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.endMeetingButton);
    await this.modPage.hasElement(e.confirmEndMeetingButton, 'should open the end meeting confirmation');
  }

  async copyChat() {
    const { publicChatOptionsEnabled } = this.modPage.settings || {};
    await openPublicChat(this.modPage);

    if (!publicChatOptionsEnabled) {
      await this.modPage.waitAndClick(e.chatOptions);
      await this.modPage.hasElement(e.chatClear, 'should display the option to clear the chat');
      await this.modPage.wasRemoved(e.chatCopy, 'should not display the option to copy the chat');
      return;
    }
    // sending a message
    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);

    await this.modPage.waitAndClick(e.chatOptions);

    await this.modPage.hasElement(e.chatUserMessageText, 'should display the message sent by the moderator');
    await this.modPage.grantClipboardPermissions();
    await this.modPage.waitAndClick(e.chatCopy);
    await expect
      .poll(() => this.modPage.getCopiedText(), {
        message: 'should display on the copied chat the same message that was sent on the public chat',
      })
      .toContain(`[${this.modPage.username} : MODERATOR]: ${e.message}`);
  }

  async saveChat() {
    const { publicChatOptionsEnabled } = this.modPage.settings || {};
    await openPublicChat(this.modPage);
    if (!publicChatOptionsEnabled) {
      await this.modPage.waitAndClick(e.chatOptions);
      await this.modPage.wasRemoved(e.chatSave, 'chat save option should not be displayed');
      return;
    }

    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(
      e.chatUserMessageText,
      'should display the message sent by the moderator on the public chat',
    );
    await this.modPage.waitAndClick(e.chatOptions);

    const chatSaveLocator = this.modPage.page.locator(e.chatSave);
    const { content } = await this.modPage.handleDownload(chatSaveLocator);
    const dataToCheck = [this.modPage.username, e.message];
    await checkTextContent(
      content,
      dataToCheck,
      'should display the same message on the saved chat message and the message sent on the public chat',
    );
  }

  async characterLimit() {
    const { maxMessageLength = 0 } = this.modPage.settings || {};
    expect(maxMessageLength, 'should read chat.max_message_length from the client settings').toBeGreaterThan(0);
    const longestMessage = e.uniqueCharacterMessage.repeat(maxMessageLength);
    const receivedMessages = this.userPage.page.locator(e.chatUserMessageText);

    await openPublicChat(this.modPage);
    await this.modPage.fill(e.chatBox, longestMessage);
    await this.modPage.wasRemoved(
      e.errorTypingIndicator,
      'should not warn about a message of exactly the maximum length',
    );
    await this.modPage.waitAndClick(e.sendButton);
    await expect(receivedMessages, 'should deliver the message of the maximum length').toHaveText([longestMessage]);

    // what is typed past the limit is dropped, with a warning
    await this.modPage.fill(e.chatBox, longestMessage);
    await this.modPage.type(e.chatBox, '123');
    await this.modPage.hasValue(e.chatBox, longestMessage, 'should keep only the maximum number of characters');
    await this.modPage.hasText(
      e.errorTypingIndicator,
      `${e.chatMaxLengthWarning} ${maxMessageLength} characters`,
      'should warn that the message is too long',
    );
    await this.modPage.waitAndClick(e.sendButton);
    await expect(receivedMessages, 'should deliver the message cut at the maximum length').toHaveText([
      longestMessage,
      longestMessage,
    ]);
    await this.modPage.wasRemoved(e.errorTypingIndicator, 'should remove the warning once the message is sent');
    await this.modPage.hasValue(e.chatBox, '', 'should empty the chat box once the message is sent');
  }

  async lateJoinerLoadsOlderMessages() {
    const messages = Array.from(
      { length: 120 },
      (_v, index) => `History message ${String(index + 1).padStart(3, '0')}`,
    );
    await openPublicChat(this.modPage);
    await sendPublicMessages(this.modPage, messages);
    await checkLastMessageSent(this.modPage, messages[messages.length - 1]);

    await this.initUserPage();
    const receivedMessages = this.userPage.page.locator(e.chatUserMessageText);
    const firstMessage = receivedMessages.filter({ hasText: messages[0] });
    await checkLastMessageSent(this.userPage, messages[messages.length - 1]);
    // the client loads the most recent pages of 50 messages on join
    await expect(firstMessage, 'should not load the oldest messages on join').toHaveCount(0);

    const chatMessagesBox = await this.userPage.page.locator(e.chatMessages).boundingBox();
    if (!chatMessagesBox) throw new Error('chat messages boundingBox is null');
    await this.userPage.page.mouse.move(
      chatMessagesBox.x + chatMessagesBox.width / 2,
      chatMessagesBox.y + chatMessagesBox.height / 2,
    );
    await expect(async () => {
      await this.userPage.page.mouse.wheel(0, -2000);
      await expect(firstMessage).toBeVisible({ timeout: 1000 });
    }, 'should load the oldest message when scrolling up').toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(receivedMessages, 'should show the whole history').toHaveCount(messages.length);
    expect((await receivedMessages.allInnerTexts()).sort(), 'should show every message of the history').toEqual(
      [...messages].sort(),
    );
  }

  async lateJoinerLoadsMessagesInSequence() {
    const messages = Array.from(
      { length: 120 },
      (_v, index) => `Ordered history message ${String(index + 1).padStart(3, '0')}`,
    );
    await openPublicChat(this.modPage);
    await sendPublicMessagesInBatches(this.modPage, messages, 20);
    await checkLastMessageSent(this.modPage, messages[messages.length - 1]);
    const createdAtTieCount = await countPublicMessageCreatedAtTies(this.modPage);
    this.modPage.testInfo?.annotations.push({
      type: 'createdAt ties in oldest page',
      description: String(createdAtTieCount),
    });

    await this.initUserPage();
    const receivedMessages = this.userPage.page.locator(e.chatUserMessageText);
    const firstMessage = receivedMessages.filter({ hasText: messages[0] });
    await checkLastMessageSent(this.userPage, messages[messages.length - 1]);
    const chatMessagesBox = await this.userPage.page.locator(e.chatMessages).boundingBox();
    if (!chatMessagesBox) throw new Error('chat messages boundingBox is null');
    await this.userPage.page.mouse.move(
      chatMessagesBox.x + chatMessagesBox.width / 2,
      chatMessagesBox.y + chatMessagesBox.height / 2,
    );
    await expect(async () => {
      await this.userPage.page.mouse.wheel(0, -2000);
      await expect(firstMessage).toBeVisible({ timeout: 1000 });
    }, 'should load the oldest message when scrolling up').toPass({ timeout: ELEMENT_WAIT_LONGER_TIME });

    await expect(receivedMessages, 'should show every user message').toHaveCount(messages.length);
    const sequences = await this.userPage.page
      .locator(e.chatMessageItem)
      .evaluateAll((items) => items.map((item) => Number(item.getAttribute('data-sequence'))));
    expect(sequences, 'should not repeat a message sequence').toHaveLength(new Set(sequences).size);
    expect(sequences, 'should show chat messages in their server sequence').toEqual(
      Array.from({ length: sequences.length }, (_v, index) => index + 1),
    );
  }

  async emptyMessage() {
    await openPublicChat(this.modPage);

    const userMessageTextCount = await this.modPage.getSelectorCount(e.chatUserMessageText);

    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElementCount(
      e.chatUserMessageText,
      userMessageTextCount,
      'should have none messages on the chat',
    );
  }

  async copyPastePublicMessage() {
    await this.modPage.fill(e.chatBox, 'test');
    await this.modPage.waitAndClick(e.sendButton);
    await checkLastMessageSent(this.modPage, /test/);

    const messageElementBoundingBox = await this.modPage.page.locator(e.chatUserMessageText).last().boundingBox();
    if (!messageElementBoundingBox) throw Error('Failed to get message text element bounding box');

    await this.modPage.mouseDoubleClick(messageElementBoundingBox.x, messageElementBoundingBox.y);
    await this.modPage.press('Control+KeyC');
    await this.modPage.page.locator(e.chatBox).focus();
    await this.modPage.press('Control+KeyV');
    await this.modPage.type(e.chatBox, '2');
    await this.modPage.waitAndClick(e.sendButton);

    await checkLastMessageSent(this.modPage, /test2/);
  }

  async sendEmoji() {
    await openPublicChat(this.modPage);

    const message = this.modPage.page.locator(e.chatUserMessageText);
    await expect(message, 'should not display any messages on the public chat').toHaveCount(0);

    await this.modPage.waitAndClick(e.emojiPickerButton);
    await this.modPage.getByLabelAndClick(e.thumbsUpEmoji);
    await this.modPage.waitAndClick(e.sendButton);

    await this.modPage.waitForSelector(e.chatUserMessageText);
    await expect(message, 'should display only one message that contains an emoji on the public chat').toHaveCount(1);
    await checkLastMessageSent(this.modPage, e.thumbsUpEmoji);
  }

  async emojiCopyChat() {
    await openPublicChat(this.modPage);

    await this.modPage.waitAndClick(e.emojiPickerButton);
    await this.modPage.getByLabelAndClick(e.thumbsUpEmoji);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.hasElement(
      e.chatUserMessageText,
      'should have one message that contains an emoji on the public chat',
    );
    await this.modPage.grantClipboardPermissions();
    await this.modPage.waitAndClick(e.chatCopy);
    await expect
      .poll(() => this.modPage.getCopiedText(), {
        message: 'should the copied text be the same as the message on the chat',
      })
      .toContain(`[${this.modPage.username} : MODERATOR]: ${e.thumbsUpEmoji}`);
  }

  async hidePublicMessages() {
    await openPublicChat(this.modPage);
    await this.modPage.hasElement(e.chatTitle, 'should display the chat title element');
    await this.modPage.hasElement(e.chatOptions, 'should display the chat options element');
    await this.modPage.hasElement(e.chatBox, 'should display the chat box element');
    await this.modPage.hasElement(e.sendButton, 'should display the send button element');
    await this.modPage.waitAndClick(e.hidePublicChat);
    await this.modPage.wasRemoved(e.chatTitle, 'should not display the chat title element after hiding the messages');
    await this.modPage.wasRemoved(
      e.chatOptions,
      'should not display the chat options element after hiding the messages',
    );
    await this.modPage.wasRemoved(e.chatBox, 'should not display the chat box element after hiding the messages');
    await this.modPage.wasRemoved(e.sendButton, 'should not display the send button element after hiding the messages');
  }

  async closePrivateChat() {
    await openPrivateChat(this.modPage);
    await this.modPage.waitUntilHaveCountSelector(e.chatButton, 2);
    const privateChatLocator = this.modPage.getLocatorByIndex(e.chatButton, -1);
    await expect(privateChatLocator, 'should the private chat contain the user name').toContainText(
      this.userPage.username,
    );

    const chatMessageCount = await this.modPage.getSelectorCount(e.chatUserMessageText);

    await this.modPage.hasElement(
      e.hidePrivateChat,
      'the private chat should display the hide private chat element when opened',
    );
    await this.modPage.hasElement(
      e.privateChatBackButton,
      'the private chat should display the back button element when opened',
    );
    await this.modPage.hasElementCount(
      e.chatUserMessageText,
      chatMessageCount,
      'should not display any new messages on the private chat',
    );
    await this.modPage.fill(e.chatBox, e.message1);
    await this.modPage.waitAndClick(e.sendButton);
    await this.userPage.waitUntilHaveCountSelector(e.chatButton, 2);
    await this.modPage.waitAndClick(e.privateChatBackButton);
    await this.modPage.wasRemoved(e.privateChatBackButton, 'should not display the back button element');
    await this.userPage.hasElementCount(e.chatButton, 2, 'should display both chat buttons for the viewer');
  }

  async emojiSaveChat() {
    await openPublicChat(this.modPage);
    await this.modPage.waitAndClick(e.emojiPickerButton);
    await this.modPage.getByLabelAndClick(e.thumbsUpEmoji);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(e.chatUserMessageText, 'should display a message on the public chat with an emoji');
    await this.modPage.waitAndClick(e.chatOptions);
    const chatSaveLocator = this.modPage.page.locator(e.chatSave);
    const { content } = await this.modPage.handleDownload(chatSaveLocator);

    const dataToCheck = [this.modPage.username, e.thumbsUpEmoji];
    await checkTextContent(
      content,
      dataToCheck,
      'should the save chat message with an emoji be the same as message sent on the public chat',
    );
  }

  async emojiSendPrivateChat() {
    await openPrivateChat(this.modPage);
    await this.modPage.hasElement(
      e.hidePrivateChat,
      'should display the hide private chat element when a private chat is open',
    );
    // prevent a race condition when running on a deployed server
    await this.modPage.page.waitForTimeout(500);
    // modPage send message
    await this.modPage.waitAndClick(e.emojiPickerButton);
    // chat messages are labelled with their text, so look for the emoji inside the picker only
    await this.modPage.page
      .locator(e.emojiPicker)
      .getByLabel(e.thumbsUpEmoji)
      .first()
      .click({ timeout: ELEMENT_WAIT_TIME });
    await this.modPage.waitAndClick(e.sendButton);
    await this.userPage.waitAndClick(e.privateChatButton);
    await this.userPage.waitAndClick(e.privateChatItem);
    await this.userPage.hasElement(
      e.hidePrivateChat,
      'should display the hide private chat element when the attendee opens the private chat',
    );
    // check sent messages
    await this.modPage.hasText(
      e.chatUserMessageText,
      e.thumbsUpEmoji,
      'should display the emoji sent by the moderator on the private chat',
    );
    await this.userPage.hasText(
      e.chatUserMessageText,
      e.thumbsUpEmoji,
      'should display for the user the emoji sent by the moderator on the private chat',
    );
    // userPage send message
    await this.userPage.waitAndClick(e.emojiPickerButton);
    await this.userPage.page
      .locator(e.emojiPicker)
      .getByLabel(e.thumbsUpEmoji)
      .first()
      .click({ timeout: ELEMENT_WAIT_TIME });
    await this.userPage.waitAndClick(e.sendButton);
    // check sent messages
    await this.modPage.hasText(
      e.privateChat,
      e.thumbsUpEmoji,
      'should display the emoji sent by the attendee on the private chat',
    );
    await this.userPage.hasText(
      e.privateChat,
      e.thumbsUpEmoji,
      'should display the emoji on the private chat for the user',
    );
  }

  async autoConvertEmojiPublicChat() {
    const { autoConvertEmojiEnabled } = this.modPage.settings || {};

    try {
      await this.modPage.hasElement(
        e.hidePrivateChat,
        'should display the hide private chat element for the moderator when private chat is open',
      );
      await this.modPage.waitAndClick(e.messagesSidebarButton);
    } catch {
      await this.modPage.hasElement(
        e.hidePublicChat,
        'should display the hide public chat element for the moderator when public chat is open',
      );
    }

    await clearPublicChat(this.modPage);

    await this.modPage.hasElementCount(e.chatUserMessageText, 0, 'should not display any messages on the public chat');

    await this.modPage.fill(e.chatBox, e.autoConvertEmojiMessage);
    await this.modPage.waitAndClick(e.sendButton);

    if (!autoConvertEmojiEnabled) {
      await this.modPage.hasElement(e.chatBox, 'should display a chat box on the public chat');
      await this.modPage.hasText(`${e.chatUserMessageText}>>nth=1`, ':)', 'should not display the emoji converted');
      return;
    }
    await this.modPage.hasElement(e.chatUserMessageText, 'should display the user messages sent on the chat');
    await this.modPage.hasElementCount(e.chatUserMessageText, 1, 'should display only one message on the public chat');
  }

  async autoConvertEmojiEscapePublicChat() {
    const { autoConvertEmojiEnabled } = this.modPage.settings || {};

    try {
      await this.modPage.hasElement(
        e.hidePrivateChat,
        'should display the hide private chat element for the moderator when private chat is open',
      );
      await this.modPage.waitAndClick(e.chatButton);
    } catch {
      await this.modPage.hasElement(
        e.hidePublicChat,
        'should display the hide public chat element for the moderator when public chat is open',
      );
    }

    await clearPublicChat(this.modPage);
    await this.modPage.hasElementCount(e.chatUserMessageText, 0, 'should not display any messages on the public chat');

    // a backslash before an emoticon escapes the auto conversion (issue #23344)
    await this.modPage.fill(e.chatBox, e.escapedEmojiMessage);
    await this.modPage.waitAndClick(e.sendButton);

    if (!autoConvertEmojiEnabled) {
      // with auto conversion disabled nothing is converted and the backslash is kept as typed
      await checkLastMessageSent(this.modPage, e.escapedEmojiMessage);
      return;
    }

    // the emoticon is not converted to an emoji and the escaping backslash is consumed
    await checkLastMessageSent(this.modPage, e.autoConvertEmojiMessage);
  }

  async autoConvertEmojiCopyChat() {
    const { autoConvertEmojiEnabled } = this.modPage.settings || {};

    await openPublicChat(this.modPage);
    await this.modPage.fill(e.chatBox, e.autoConvertEmojiMessage);
    await this.modPage.waitAndClick(e.sendButton);
    if (!autoConvertEmojiEnabled) {
      await this.modPage.hasElement(e.chatBox, 'should display chat box on the public chat for the moderator');
      await this.modPage.hasText(
        `${e.chatUserMessageText}>>nth=1`,
        ':)',
        'should display a message on the public chat with an emoji no converted',
      );
      return;
    }
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.hasElement(e.chatUserMessageText, 'should display a message sent by user on the public chat');
    await this.modPage.grantClipboardPermissions();
    await this.modPage.waitAndClick(e.chatCopy);

    await expect
      .poll(() => this.modPage.getCopiedText(), {
        message: 'should the copied text be the same as the message on the chat',
      })
      .toContain(`[${this.modPage.username} : MODERATOR]: ${e.convertedEmojiMessage}`);
  }

  async autoConvertEmojiSaveChat() {
    const { autoConvertEmojiEnabled } = this.modPage.settings || {};

    await openPublicChat(this.modPage);
    await this.modPage.fill(e.chatBox, e.autoConvertEmojiMessage);
    await this.modPage.waitAndClick(e.sendButton);
    if (!autoConvertEmojiEnabled) {
      await this.modPage.hasElement(e.chatBox, 'should display the chat box on the public chat');
      await this.modPage.hasText(
        `${e.chatUserMessageText}>>nth=1`,
        ':)',
        'should display a message containing the emoji not converted',
      );
      return;
    }
    await this.modPage.hasElement(e.chatUserMessageText, 'should display a message on the public chat');
    await this.modPage.waitAndClick(e.chatOptions);
    const chatSaveLocator = this.modPage.page.locator(e.chatSave);
    const { content } = await this.modPage.handleDownload(chatSaveLocator);

    const dataToCheck = [this.modPage.username, e.convertedEmojiMessage];
    await checkTextContent(
      content,
      dataToCheck,
      'should the saved emoji from the chat be the same as the emoji sent on the chat',
    );
  }

  async autoConvertEmojiSendPrivateChat() {
    const { autoConvertEmojiEnabled, emojiPickerEnabled } = this.modPage.settings || {};

    await openPrivateChat(this.modPage);
    await this.modPage.hasElement(
      e.hidePrivateChat,
      'should display the hide private chat element when the moderator has the private chat opened',
    );
    // prevent a race condition when running on a deployed server
    await this.modPage.page.waitForTimeout(500);
    // modPage send message
    await this.modPage.fill(e.chatBox, e.autoConvertEmojiMessage);
    await this.modPage.waitAndClick(e.sendButton);
    if (!autoConvertEmojiEnabled && !emojiPickerEnabled) {
      await this.modPage.hasElement(e.chatBox, 'should display the chat box on the private chat');
      await this.modPage.hasText(
        `${e.chatUserMessageText}>>nth=0`,
        ':)',
        'should display the message that the emoji is not converted',
      );
      return;
    }
    if (!autoConvertEmojiEnabled) {
      await this.modPage.hasElement(e.chatBox, 'should the chat box be displayed on the private chat');
      await this.modPage.hasText(
        `${e.chatUserMessageText}>>nth=2`,
        ':)',
        'should display the emoji not converted on the private chat',
      );
      return;
    }
    await this.userPage.waitAndClick(e.privateChatButton);
    await this.userPage.hasElement(
      e.privateChatItem,
      'should display the private chat item when the user receives a private message',
    );
    await this.userPage.waitAndClick(e.privateChatItem);
    // check sent messages
    await checkLastMessageSent(this.modPage, e.convertedEmojiMessage);
    await checkLastMessageSent(this.userPage, e.convertedEmojiMessage);
    // userPage send message
    await this.userPage.fill(e.chatBox, e.autoConvertEmojiMessage);
    await this.userPage.waitAndClick(e.sendButton);
    // check sent messages
    const lastMessageLocator = this.modPage.page.locator(e.chatUserMessageText).last();
    await expect(
      lastMessageLocator,
      'should the last message sent on private chat to be the auto converted emoji',
    ).toHaveText(e.convertedEmojiMessage);
    const lastMessageLocatorUser = this.userPage.page.locator(e.chatUserMessageText).last();
    await expect(
      lastMessageLocatorUser,
      'should the last message sent on private chat to be the auto converted emoji',
    ).toHaveText(e.convertedEmojiMessage);
  }

  async presenterChangeAnnouncement() {
    const moderatorName = this.modPage.username;
    const attendeeName = this.userPage.username;
    const announcement = (testPage: Page, text: string | RegExp) =>
      testPage.page.locator(e.chatNotificationMessageText).filter({ hasText: text });

    await expect(
      announcement(this.userPage, new RegExp(`^${moderatorName} is now the presenter$`)),
      'should announce the moderator, who became presenter on joining, without anyone setting it',
    ).toBeVisible();

    await this.modPage.waitAndClick(e.usersListSidebarButton);
    const attendeeRow = this.modPage.page.locator(e.userListItem).filter({ hasText: attendeeName });
    await attendeeRow.locator(e.moreOptionsUserItemButton).click();
    await this.modPage.getVisibleLocator(e.makePresenter).click();
    const attendeeIsPresenter = `${attendeeName} is now the presenter, set by ${moderatorName}`;
    await expect(
      announcement(this.userPage, attendeeIsPresenter),
      'should announce the new presenter and who set it to the attendee',
    ).toBeVisible();

    await this.modPage.page.locator(e.currentUser).locator(e.moreOptionsUserItemButton).click();
    await this.modPage.getVisibleLocator(e.takePresenter).click();
    const moderatorIsPresenter = `${moderatorName} is now the presenter, set by ${moderatorName}`;
    await expect(
      announcement(this.userPage, moderatorIsPresenter),
      'should announce the moderator taking the presenter role back to the attendee',
    ).toBeVisible();

    await this.modPage.waitAndClick(e.messagesSidebarButton);
    await expect(
      announcement(this.modPage, attendeeIsPresenter),
      'should announce the new presenter to the moderator',
    ).toBeVisible();
    await expect(
      announcement(this.modPage, moderatorIsPresenter),
      'should announce the moderator taking the presenter role back to the moderator',
    ).toBeVisible();
  }

  async chatDisabledUserLeaves() {
    await openPrivateChat(this.modPage);
    await this.modPage.hasElement(e.sendButton, 'should display the send button on the private chat');
    await this.userPage.logoutFromMeeting();
    await this.modPage.hasElement(
      e.partnerDisconnectedMessage,
      'should the attendee be disconnected',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.wasRemoved(
      e.sendButton,
      'should the send button be removed because the attendee left the meeting',
    );
  }
}
