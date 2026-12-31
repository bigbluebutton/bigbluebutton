import { type Browser, expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { readRows, requestFileUploadToken, sendMutation, waitForServerToCatchUp } from '../core/graphql';
import { type ClientSettingsOverrides } from '../core/page';
import { test } from '../core/setup/fixtures';
import { enableChatPopup, saveSettings } from '../notifications/util';
import {
  assertSafeImageTraffic,
  CHAT_SEND,
  choose,
  drop,
  enabled,
  join,
  joinViewer,
  lastMessage,
  paste,
  png,
  send,
  svgAsPng,
  watchNetwork,
} from './attachments';
import { openPrivateChat } from './util';

const CHAT_SET_PINNED =
  'mutation ChatSetPinned($chatId: String!, $messageId: String!, $pinned: Boolean!) { chatSetPinned(chatId: $chatId, messageId: $messageId, pinned: $pinned) }';
const PUBLIC_MESSAGES = 'subscription { chat_message_public { message } }';

async function joinViewerWithChatPopup(browser: Browser, meetingId: string) {
  const viewer = await joinViewer(browser, meetingId, 'Toast receiver');
  await viewer.page.closeAllToastNotifications();
  await viewer.page.waitAndClick(e.settingsSidebarButton);
  await enableChatPopup(viewer.page);
  await expect(viewer.page.page.locator(e.chatPopupAlertsBtn)).toBeChecked();
  await saveSettings(viewer.page);
  await viewer.page.closeAllToastNotifications();
  return viewer;
}

async function expectAttachmentToast(page: PlaywrightPage, filename: string, title: string) {
  const toast = page.locator(e.toastContainer).filter({ hasText: filename });
  await expect(toast).toBeVisible({ timeout: 10000 });
  await expect(toast.locator(e.smallToastMsg)).toContainText(title);
  await expect(toast).toContainText(`[Attached file] ${filename}`);
}

async function publicChatDraft(page: PlaywrightPage) {
  return page.evaluate(() => {
    const drafts = JSON.parse(window.sessionStorage.getItem('BBB_unsentMessages') || '{}') as Record<string, string>;
    const settings = (
      window as typeof window & {
        meetingClientSettings: { public: { chat: { public_group_id: string } } };
      }
    ).meetingClientSettings;
    return drafts[settings.public.chat.public_group_id] || '';
  });
}

async function holdGraphqlMutation(page: PlaywrightPage, marker: string) {
  let releaseMutation: (() => void) | undefined;
  let heldCount = 0;
  const released = new Promise<void>((resolve) => {
    releaseMutation = resolve;
  });

  await page.routeWebSocket('**/graphql', (browserSocket) => {
    const serverSocket = browserSocket.connectToServer();
    browserSocket.onMessage(async (message) => {
      if (typeof message === 'string' && message.includes(marker)) {
        heldCount += 1;
        await released;
      }
      serverSocket.send(message);
    });
  });

  return {
    release: () => releaseMutation?.(),
    waitUntilHeld: () => expect.poll(() => heldCount).toBeGreaterThan(0),
    heldCount: () => heldCount,
  };
}

test.describe('Chat image attachments @ci', () => {
  async function fieldTextStateTable(browser: Browser, page: PlaywrightPage) {
    const moderator = await join(browser, page, {
      public: {
        chat: {
          imageAttachments: { enabled: true },
          emojiPicker: { enable: true },
        },
      },
    });
    await joinViewer(browser, moderator.meetingId, 'Partner');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const chatBox = page.locator(e.chatBox);

    for (const source of ['keyboard', 'mention', 'emoji', 'paste'] as const) {
      let releaseUpload: (() => void) | undefined;
      const uploadReleased = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      await page.route(
        '**/bigbluebutton/fileUpload/upload?**',
        async (route) => {
          await uploadReleased;
          await route.continue();
        },
        { times: 1 },
      );
      await choose(page, [png(`state-${source}.png`)]);

      if (source === 'keyboard') await chatBox.pressSequentially('keyboard text');
      if (source === 'mention') {
        await chatBox.fill('mention @Par');
        await page.locator(e.chatMentionOption).first().click();
      }
      if (source === 'emoji') {
        await chatBox.fill('emoji ');
        await page.locator(e.emojiPickerButton).click();
        await page.getByLabel(e.thumbsUpEmoji).click();
        await expect(chatBox).toHaveValue('emoji 👍');
      }
      if (source === 'paste') {
        await page.evaluate(() => navigator.clipboard.writeText('pasted text'));
        await chatBox.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
      }

      const submitted = await chatBox.inputValue();
      if (source === 'keyboard') await expect.poll(() => publicChatDraft(page)).toBe(submitted);
      await page.locator(e.sendButton).click();
      await expect(page.locator(e.sendButton)).toBeDisabled();
      await expect(chatBox, `${source}/send-in-flight/send`).toHaveValue(submitted);
      releaseUpload?.();
      await expect(chatBox, `${source}/send-in-flight/success`).toHaveValue('');
      await expect.poll(() => publicChatDraft(page), `${source}/send-in-flight/draft`).toBe('');
    }
  }

  test('attaches one image per button, paste and drop gesture', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    const viewer = await joinViewer(browser, moderator.meetingId);
    for (const [gesture, image] of [
      ['button', png('button.png')],
      ['paste', png('paste.png')],
      ['drop', png('drop.png')],
    ] as const) {
      if (gesture === 'button') await choose(page, [image]);
      if (gesture === 'paste') await paste(page, [image]);
      if (gesture === 'drop') await drop(page, [image]);
      await send(page, `${gesture} text`);
    }
    await expect(viewer.page.page.locator(e.chatAttachments)).toHaveCount(3);
    await expect(viewer.page.page.locator(e.chatAttachmentImage)).toHaveCount(3);
    await expect(viewer.page.page.locator(e.chatMessageContent)).toContainText([
      'button text',
      'paste text',
      'drop text',
    ]);
    expect(network.uploads).toHaveLength(3);
    network.uploads.forEach(({ status }) => expect(status).toBe(201));
    await assertSafeImageTraffic(network, page, viewer.page.page);
  });

  test('pastes text without staging an image from the same clipboard item', async ({ browser, page }) => {
    await join(browser, page);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const text = 'Pasted text';
    const image = png('mixed.png');
    const chatBox = page.locator(e.chatBox);
    await chatBox.evaluate(
      async (target, { text, imageBase64 }) => {
        const bytes = Uint8Array.from(atob(imageBase64), (byte) => byte.charCodeAt(0));
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'image/png': new Blob([bytes], { type: 'image/png' }),
          }),
        ]);
        target.addEventListener(
          'paste',
          (event) => {
            const { clipboardData } = event as ClipboardEvent;
            target.setAttribute('data-pasted-image-type', clipboardData?.files[0]?.type ?? '');
            target.setAttribute('data-pasted-text', clipboardData?.getData('text/plain') ?? '');
          },
          { once: true },
        );
      },
      { text, imageBase64: image.buffer.toString('base64') },
    );

    await chatBox.press('ControlOrMeta+V');
    await expect(chatBox).toHaveAttribute('data-pasted-image-type', 'image/png');
    await expect(chatBox).toHaveAttribute('data-pasted-text', text);
    await expect(chatBox).toHaveValue(text);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
  });

  test('keeps image order, gallery layout, removal and attachment-only messages', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const settings: ClientSettingsOverrides = {
      public: { chat: { imageAttachments: { enabled: true }, min_message_length: 5 } },
    };
    const moderator = await join(browser, page, settings);
    const viewer = await joinViewer(browser, moderator.meetingId);
    await choose(page, [png('one.png'), png('remove.png'), png('two.png'), png('three.png'), png('four.png')]);
    await page.locator(e.chatStagedFile).filter({ hasText: 'remove.png' }).locator(e.chatStagedFileRemove).click();
    await send(page, 'four images');
    const images = (await lastMessage(viewer.page.page)).locator(e.chatAttachmentImage);
    await expect(images).toHaveCount(4);
    for (const [index, name] of ['one.png', 'two.png', 'three.png', 'four.png'].entries()) {
      await expect(images.nth(index).locator('img')).toHaveAttribute('alt', new RegExp(name.replace('.', '\\.')));
    }
    const rowsWide = await images.evaluateAll(
      (items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size,
    );
    expect(rowsWide).toBe(2);
    await viewer.page.page.setViewportSize({ width: 950, height: 768 });
    const rowsNarrow = await images.evaluateAll(
      (items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size,
    );
    expect(rowsNarrow).toBe(2);
    await choose(page, [png('only.png')]);
    await send(page);
    await expect((await lastMessage(viewer.page.page)).locator(e.chatAttachmentImage)).toHaveCount(1);
    await assertSafeImageTraffic(network, page, viewer.page.page);
  });

  async function attachmentPopupAlerts(browser: Browser, page: PlaywrightPage) {
    const moderator = await join(browser, page);
    const viewer = await joinViewerWithChatPopup(browser, moderator.meetingId);
    const receiver = viewer.page.page;

    await receiver.getByRole('button', { name: 'Minimize Messages' }).click();
    await choose(page, [png('toast-closed.png')]);
    await send(page);
    await expectAttachmentToast(receiver, 'toast-closed.png', e.publicChatToast);
    await viewer.page.hasNotificationIcon(
      e.messagesSidebarButton,
      'should display the unread badge on the messages sidebar button',
    );
    await viewer.page.waitAndClick(e.messagesSidebarButton);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentImage)).toHaveCount(1);

    await viewer.page.waitAndClick(e.usersListSidebarButton);
    await viewer.page.waitAndClick(e.startPrivateChat);
    await viewer.page.hasElement(e.privateChatBackButton, 'should open another conversation');
    await choose(page, [png('toast-other-chat.png')]);
    await send(page);
    await expectAttachmentToast(receiver, 'toast-other-chat.png', e.publicChatToast);
    await viewer.page.hasNotificationIcon(
      e.publicChatButton,
      'should display the unread badge on the public chat button',
    );
    await viewer.page.waitAndClick(e.publicChatButton);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentImage)).toHaveCount(1);

    await openPrivateChat(moderator);
    await choose(page, [png('toast-private.png')]);
    await send(page);
    await expectAttachmentToast(receiver, 'toast-private.png', e.privateChatToast);
    await viewer.page.hasNotificationIcon(
      e.privateChatButton,
      'should display the unread badge on the private chat button',
    );
    await viewer.page.waitAndClick(e.privateChatButton);
    await viewer.page.waitAndClick(e.privateChatItem);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentImage)).toHaveCount(1);

    await viewer.context.close();
  }

  test('reports local and server refusals and recovers with an accepted image', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page, enabled, 'fileUploadUserQuotaMb=1');
    await choose(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('text') }]);
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/notes\.txt|supported|type/i);
    expect(network.uploads).toHaveLength(0);
    await choose(
      page,
      Array.from({ length: 11 }, (_, i) => png(`limit-${i}.png`)),
    );
    await expect(page.locator(e.chatStagedFile)).toHaveCount(10);
    await expect(page.locator(e.errorTypingIndicator)).toContainText('10');
    for (let count = 10; count > 0; count -= 1) {
      await page.locator(e.chatStagedFileRemove).first().click();
      await expect(page.locator(e.chatStagedFile)).toHaveCount(count - 1);
    }
    await choose(page, [svgAsPng]);
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/declared-as-png\.png|type/i);
    expect(network.uploads).toHaveLength(1);
    await page.locator(e.chatStagedFileRemove).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await choose(page, [png('too-tall.png', 1, 4097)]);
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/too-tall\.png|4096|dimension/i);
    expect(network.uploads).toHaveLength(2);
    await page.locator(e.chatStagedFileRemove).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await choose(page, [png('accepted.png')]);
    await expect(page.locator(e.errorTypingIndicator)).toHaveCount(0);
    await send(page, 'accepted after failures');
    const maxFileSizeKb = await page.evaluate<number>('window.meetingClientSettings.public.fileUpload.maxFileSizeKb');
    await choose(page, [png('too-large.png', 24, 18, 255, maxFileSizeKb * 1024 + 1)]);
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/too-large\.png|larger/i);
    const dropPrevented = await drop(page, [{ name: 'dropped.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    expect(dropPrevented).toBe(true);
    await choose(page, [png('quota-one.png', 24, 18, 255, 600 * 1024)]);
    await send(page);
    await choose(page, [png('quota-two.png', 24, 18, 255, 600 * 1024)]);
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/quota-two\.png|upload limit/i);
    await assertSafeImageTraffic(network, page);
  });

  test('retains staged files after upload and mutation failures', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    await joinViewer(browser, moderator.meetingId, 'Draft partner');
    let failed = false;
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      if (!failed) {
        failed = true;
        await route.fulfill({ status: 500, body: 'failed' });
      } else await route.continue();
    });
    await choose(page, [png('first.png'), png('second.png'), png('third.png')]);
    await page.locator(e.chatBox).fill('retry upload');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(3);
    await expect(page.locator(e.errorTypingIndicator)).toBeVisible();
    await expect(page.locator(e.sendButton)).toBeEnabled();
    await drop(page, [png('drop-after-failure.png')]);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(4);
    await page
      .locator(e.chatStagedFile)
      .filter({ hasText: 'drop-after-failure.png' })
      .locator(e.chatStagedFileRemove)
      .click();
    await page.unroute('**/bigbluebutton/fileUpload/upload?**');
    await send(page);
    await choose(page, [png('mutation-one.png'), png('mutation-two.png'), png('mutation-three.png')]);
    await page.locator(e.chatBox).fill('retry mutation');
    let uploadedForMutation = 0;
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      const response = await route.fetch();
      uploadedForMutation += 1;
      if (uploadedForMutation === 3) await page.context().setOffline(true);
      await route.fulfill({ response });
    });
    await page.locator(e.sendButton).click();
    await expect.poll(() => uploadedForMutation).toBe(3);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(3);
    const uploadsBeforeMutationRetry = network.uploads.length;
    await page.context().setOffline(false);
    await page.unroute('**/bigbluebutton/fileUpload/upload?**');
    await send(page);
    expect(network.uploads).toHaveLength(uploadsBeforeMutationRetry);
    await assertSafeImageTraffic(network, page);
  });

  test('keeps a send in flight and the private draft while the chat is switched', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    const partner = await joinViewer(browser, moderator.meetingId, 'Draft partner');
    let releaseUploads: (() => void) | undefined;
    const uploadsReleased = new Promise<void>((resolve) => {
      releaseUploads = resolve;
    });
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      await uploadsReleased;
      await route.continue();
    });
    await choose(page, [png('switch-one.png'), png('switch-two.png')]);
    await page.locator(e.chatBox).fill('sent to public while switching');
    const uploadsBeforeSwitch = network.uploads.length;
    await page.locator(e.sendButton).click();
    await expect.poll(() => network.uploads.length).toBeGreaterThan(uploadsBeforeSwitch);
    await drop(page, [png('ignored-during-upload.png')]);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(2);
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await page.locator(e.chatBox).fill('private draft stays');
    releaseUploads?.();
    await expect(
      partner.page.page.locator(e.chatUserMessageText).filter({ hasText: 'sent to public while switching' }),
    ).toBeVisible();
    await expect(page.locator(e.chatBox)).toHaveValue('private draft stays');
    await page.unroute('**/bigbluebutton/fileUpload/upload?**');
    await assertSafeImageTraffic(network, page, partner.page.page);
  });

  test('refuses files while editing and keeps the draft per chat', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    const partner = await joinViewer(browser, moderator.meetingId, 'Draft partner');
    await send(page, 'message to edit');
    await page.locator(e.chatBox).fill('draft survives edit');
    await choose(page, [png('waiting-during-edit.png')]);
    const editable = page.locator(e.chatMessageItem).filter({ hasText: 'message to edit' });
    await expect(editable).toBeVisible();
    await editable.hover();
    await editable.locator(e.editMessageButton).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await paste(page, [png('paste-during-edit.png')]);
    await drop(page, [png('drop-during-edit.png')]);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await page.locator(e.chatBox).fill('edited without attachment');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('draft survives edit');
    const edited = page.locator(e.chatMessageItem).filter({ hasText: 'edited without attachment' });
    await edited.hover();
    await edited.locator(e.editMessageButton).click();
    await page.locator(e.chatBox).fill('');
    await page.locator(e.chatBox).press('Enter');
    await expect(page.locator(e.chatEditingWarningContainer)).toBeVisible();
    await page.locator(e.cancelEditingButton).click();
    await expect(page.locator(e.chatBox)).toHaveValue('draft survives edit');
    await page.locator(e.chatStagedFileRemove).click();
    await send(page, 'following text has no attachment');
    await expect((await lastMessage(page)).locator(e.chatAttachments)).toHaveCount(0);
    await page.locator(e.chatBox).fill('text clears before response');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await choose(page, [png('draft.png')]);
    await page.locator(e.chatBox).fill('draft text');
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await page.locator(e.publicChatButton).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('draft text');
    await page.reload();
    await expect(page.locator(e.chatBox)).toHaveValue('draft text');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await assertSafeImageTraffic(network, page, partner.page.page);
  });

  for (const [name, cell] of [
    ['state table: field text remains authoritative during attachment sends', fieldTextStateTable],
    ['attachment-only popup alerts outside the active chat', attachmentPopupAlerts],
    ['keyboard/edit-pending/send', delayedEditCell],
    ['keyboard/text-only/send-in-flight', pendingTextOnlyCell],
    ['keyboard/upload-in-flight/remount', remountCell],
    ['keyboard/upload-in-flight/switch-chat', switchChatCell],
    ['mention/failed-upload/retry', mentionRetryCell],
    ['keyboard/send-in-flight/edit', editRefusalCell],
    ['keyboard/failed-upload/switch-chat', inactiveChatFailureCell],
  ] as const) {
    test(name, async ({ browser, page }) => {
      await cell(browser, page);
    });
  }

  async function delayedEditCell(browser: Browser, page: PlaywrightPage) {
    const held = await holdGraphqlMutation(page, 'chatEditMessage');
    const moderator = await join(browser, page);
    await joinViewer(browser, moderator.meetingId, 'Edit switch partner');
    await send(page, 'edit once');
    const messagesBefore = await readRows<{ message: string }>(moderator, PUBLIC_MESSAGES, 'chat_message_public');
    const editable = page.locator(e.chatMessageItem).filter({ hasText: 'edit once' });
    await editable.hover();
    await editable.locator(e.editMessageButton).click();
    await page.locator(e.chatBox).fill('edited once');
    await page.locator(e.chatBox).press('Enter');
    await held.waitUntilHeld();
    await page.locator(e.chatBox).press('Enter');
    expect(held.heldCount()).toBe(1);
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    held.release();
    await send(page, 'new chat message');
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'new chat message' })).toHaveCount(1);
    await page.locator(e.publicChatButton).click();
    await expect(page.locator(e.chatMessageItem).filter({ hasText: 'edited once' })).toHaveCount(1);
    await expect
      .poll(async () => (await readRows<{ message: string }>(moderator, PUBLIC_MESSAGES, 'chat_message_public')).length)
      .toBe(messagesBefore.length);
  }

  async function pendingTextOnlyCell(browser: Browser, page: PlaywrightPage) {
    const held = await holdGraphqlMutation(page, 'ChatSendMessage');
    await join(browser, page);
    const chatBox = page.locator(e.chatBox);
    await chatBox.fill('OK');
    await chatBox.press('Enter');
    await expect(chatBox).toHaveValue('');
    await held.waitUntilHeld();
    await chatBox.pressSequentially('OK');
    held.release();
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'OK' })).toHaveCount(1);
    await expect(chatBox).toHaveValue('OK');
    await expect.poll(() => publicChatDraft(page)).toBe('OK');
  }

  async function remountCell(browser: Browser, page: PlaywrightPage) {
    await join(browser, page);
    let releaseUpload: (() => void) | undefined;
    const uploadReleased = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadRequests = 0;
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      uploadRequests += 1;
      await uploadReleased;
      await route.continue();
    });
    await choose(page, [png('remount.png')]);
    await page.locator(e.chatBox).fill('one message after remount');
    await page.locator(e.sendButton).click();
    await expect.poll(() => uploadRequests).toBe(1);
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.messagesSidebarButton).click();
    await expect(page.locator(e.sendButton)).toBeDisabled();
    releaseUpload?.();
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'one message after remount' })).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    expect(uploadRequests).toBe(1);
    await page.locator(e.chatBox).press('Enter');
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'one message after remount' })).toHaveCount(1);
  }

  async function switchChatCell(browser: Browser, page: PlaywrightPage) {
    const moderator = await join(browser, page);
    const receiver = await joinViewerWithChatPopup(browser, moderator.meetingId);
    const receiverPage = receiver.page.page;
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await send(page, 'open private chat from toast');
    const toast = receiverPage.locator(e.toastContainer).filter({ hasText: 'open private chat from toast' });
    await expect(toast).toBeVisible({ timeout: 15000 });
    await toast.locator('div[role="button"]').first().click();

    let releaseUpload: (() => void) | undefined;
    const uploadReleased = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadRequests = 0;
    await receiverPage.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      uploadRequests += 1;
      await uploadReleased;
      await route.continue();
    });
    await choose(receiverPage, [png('switch-chat.png')]);
    await receiverPage.locator(e.chatBox).fill('private attachment send');
    await receiverPage.locator(e.sendButton).click();
    await expect.poll(() => uploadRequests).toBe(1);
    await receiverPage.locator(e.publicChatButton).click();
    releaseUpload?.();
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'private attachment send' })).toHaveCount(1);
    await receiverPage.locator(e.privateChatButton).click();
    if (
      await receiverPage
        .locator(e.privateChatItem)
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await receiverPage.locator(e.privateChatItem).first().click();
    }
    await expect(receiverPage.locator(e.chatBox)).toHaveValue('');
    await expect(receiverPage.locator(e.chatStagedFile)).toHaveCount(0);
  }

  async function mentionRetryCell(browser: Browser, page: PlaywrightPage) {
    const moderator = await join(browser, page);
    const partner = await joinViewer(browser, moderator.meetingId, 'Partner');
    let uploadAttempts = 0;
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      uploadAttempts += 1;
      if (uploadAttempts === 1) {
        await route.fulfill({ status: 500, body: 'failed' });
      } else {
        await route.continue();
      }
    });

    await choose(page, [png('mention-retry.png')]);
    const chatBox = page.locator(e.chatBox);
    await chatBox.fill('look @Par');
    await page.locator(e.chatMentionOption).first().click();
    await expect(chatBox).toHaveValue('look @Partner ');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.errorTypingIndicator)).toBeVisible();
    await expect(chatBox).toHaveValue('look @Partner ');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);

    await page.locator(e.sendButton).click();
    const delivered = partner.page.page.locator(e.chatMessageItem).filter({ hasText: 'look @Partner' });
    await expect(delivered).toHaveCount(1);
    await expect(delivered.locator(e.chatMention)).toHaveText('@Partner');
    await expect(delivered.locator(e.chatAttachmentImage)).toHaveCount(1);
    await expect(chatBox).toHaveValue('');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await expect.poll(() => publicChatDraft(page)).toBe('');
    expect(uploadAttempts).toBe(2);
  }

  async function editRefusalCell(browser: Browser, page: PlaywrightPage) {
    await join(browser, page);
    await send(page, 'older own message');
    let releaseUpload: (() => void) | undefined;
    const uploadReleased = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      await uploadReleased;
      await route.continue();
    });

    await choose(page, [png('edit-during-upload.png')]);
    const chatBox = page.locator(e.chatBox);
    await chatBox.fill('caption being sent');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.sendButton)).toBeDisabled();
    const older = page.locator(e.chatMessageItem).filter({ hasText: 'older own message' });
    await older.hover();
    await older.locator(e.editMessageButton).click();
    await expect(page.locator(e.chatEditingWarningContainer)).toHaveCount(0);
    await expect(chatBox).toHaveValue('caption being sent');

    releaseUpload?.();
    await expect(page.locator(e.chatMessageItem).filter({ hasText: 'caption being sent' })).toHaveCount(1);
    await expect(chatBox).toHaveValue('');
    await expect.poll(() => publicChatDraft(page)).toBe('');

    await older.hover();
    await older.locator(e.editMessageButton).click();
    await expect(page.locator(e.chatEditingWarningContainer)).toBeVisible();
    await chatBox.fill('older message edited after upload');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.chatEditingWarningContainer)).toHaveCount(0);
    await expect(page.locator(e.chatMessageItem).filter({ hasText: 'older message edited after upload' })).toHaveCount(
      1,
    );
    await expect(chatBox).toHaveValue('');
    await expect.poll(() => publicChatDraft(page)).toBe('');
  }

  async function inactiveChatFailureCell(browser: Browser, page: PlaywrightPage) {
    const moderator = await join(browser, page);
    await joinViewer(browser, moderator.meetingId, 'Failure switch partner');
    let releaseUpload: (() => void) | undefined;
    const heldUpload = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    await page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      await heldUpload;
      await route.fulfill({ status: 500, body: 'failed' });
    });
    await choose(page, [png('public-failure.png')]);
    await page.locator(e.sendButton).click();
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await page.locator(e.chatBox).fill('private draft');
    releaseUpload?.();
    await expect(page.locator(e.sendButton)).toBeEnabled();
    await expect(page.locator(e.chatBox)).toHaveValue('private draft');
    await expect(page.locator(e.errorTypingIndicator)).toHaveCount(0);
  }

  test('opens the selected image in a keyboard-contained full-screen viewer', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page);
    await choose(page, [png('first-message.png')]);
    await send(page, 'first viewer message');
    const first = page.locator(e.chatAttachmentImage).first();
    const chatBox = page.locator(e.chatBox);
    const expectFocusContained = async () => {
      await expect
        .poll(() =>
          page.evaluate(() => {
            const modal = document.querySelector('[data-test="chatImageViewerModal"]');
            return Boolean(modal?.contains(document.activeElement));
          }),
        )
        .toBe(true);
      for (let index = 0; index < 3; index += 1) {
        await page.keyboard.press('Tab');
        await expect
          .poll(() =>
            page.evaluate(() => {
              const modal = document.querySelector('[data-test="chatImageViewerModal"]');
              return Boolean(modal?.contains(document.activeElement));
            }),
          )
          .toBe(true);
      }
      await page.keyboard.type('viewer text must not reach composer');
      await expect(chatBox).not.toHaveValue(/viewer text must not reach composer/);
    };
    await first.click();
    const viewer = page.locator(e.chatImageViewer);
    await expect(viewer).toBeVisible();
    await expectFocusContained();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(first).toBeFocused();
    await choose(page, [png('wide.png'), png('transparent.png', 30, 30, 0), png('tall.png', 50, 4000)]);
    await send(page, 'viewer');
    const galleryMessage = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const transparentBackground = await galleryMessage
      .locator(e.chatAttachmentImage)
      .nth(1)
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(transparentBackground).not.toBe('rgba(0, 0, 0, 0)');
    const third = galleryMessage.locator(e.chatAttachmentImage).nth(2);
    await third.focus();
    await third.press('Enter');
    await expect(viewer).toBeVisible();
    await expectFocusContained();
    const modalBox = await page.locator('[data-test="chatImageViewerModal"]').boundingBox();
    const viewport = page.viewportSize();
    expect(modalBox).toMatchObject({ x: 0, y: 0, width: viewport?.width, height: viewport?.height });
    const image = viewer.locator('img');
    await expect(image).toHaveAttribute('alt', /tall\.png/);
    const imageBox = await image.boundingBox();
    expect(imageBox!.width).toBeLessThanOrEqual(viewport!.width);
    expect(imageBox!.height).toBeLessThanOrEqual(viewport!.height);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(third).toBeFocused();

    await galleryMessage.focus();
    await expect(galleryMessage).toBeFocused();
    await galleryMessage.dispatchEvent('keydown', { key: 'Tab' });
    await expect(galleryMessage).toHaveClass(/chat-message-container-keyboard-focused/);
    const focusOrder = [
      'replyMessageButton',
      'reactMessageButton',
      'pinMessageButton',
      'chatMessageDownload',
      'editMessageButton',
      'deleteMessageButton',
    ];
    for (const dataTest of focusOrder) {
      await expect(page.locator(':focus')).toHaveAttribute('data-test', dataTest);
      await page.keyboard.press('Tab');
    }
    // The reactions container is a tab stop of its own between the toolbar and the content
    await expect(page.locator(':focus')).toHaveClass(/bbb-chat-message__reactions/);
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('data-test', 'chatAttachmentImage');
    await page.keyboard.press('Escape');
    await expect(galleryMessage).not.toHaveClass(/chat-message-container-keyboard-focused/);
    await expect(galleryMessage).toBeFocused();
    await galleryMessage.dispatchEvent('keydown', { key: 'Tab' });
    await expect(galleryMessage).toHaveClass(/chat-message-container-keyboard-focused/);
    for (const dataTest of focusOrder) {
      await expect(page.locator(':focus')).toHaveAttribute('data-test', dataTest);
      await page.keyboard.press('Tab');
    }
    // The reactions container is a tab stop of its own between the toolbar and the content
    await expect(page.locator(':focus')).toHaveClass(/bbb-chat-message__reactions/);
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('data-test', 'chatAttachmentImage');
    const keyboardThumbnailAlt = await page.locator(':focus img').getAttribute('alt');
    expect(keyboardThumbnailAlt).toBeTruthy();
    const keyboardThumbnail = page
      .locator(e.chatAttachmentImage)
      .filter({ has: page.locator(`img[alt="${keyboardThumbnailAlt}"]`) });
    await keyboardThumbnail.press('Enter');
    await expect(viewer).toBeVisible();
    await expectFocusContained();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(keyboardThumbnail).toBeFocused();

    await test.step('returns focus to the exact same-name thumbnail without scrolling', async () => {
      const context = await browser.newContext();
      const sameNamePage = await context.newPage();
      try {
        await join(browser, sameNamePage);
        await paste(sameNamePage, [png('image.png', 400, 300)]);
        await send(sameNamePage, 'old pasted image');
        for (let index = 0; index < 18; index += 1) {
          await send(sameNamePage, `scroll filler ${index}`);
        }
        await paste(sameNamePage, [png('image.png', 400, 300)]);
        await send(sameNamePage, 'new pasted image');
        const thumbs = sameNamePage.locator(`${e.chatAttachmentImage}:has(img[alt="image.png"])`);
        await expect(thumbs).toHaveCount(2);
        const newestMessage = sameNamePage.locator(e.chatMessageItem).filter({ hasText: 'new pasted image' });
        const chatList = sameNamePage.locator('#chat-list');

        for (const open of ['click', 'enter'] as const) {
          if (open === 'click') await thumbs.nth(1).click();
          else {
            await thumbs.nth(1).focus();
            await thumbs.nth(1).press('Enter');
          }
          await expect(sameNamePage.locator(e.chatImageViewer)).toBeVisible();
          await sameNamePage.keyboard.press('Escape');
          await expect(sameNamePage.locator(e.chatImageViewer)).toHaveCount(0);
          await expect(thumbs.nth(1)).toBeFocused();
          await expect(thumbs.nth(0)).not.toBeFocused();
          const [messageBox, listBox] = await Promise.all([newestMessage.boundingBox(), chatList.boundingBox()]);
          expect(messageBox!.y + messageBox!.height).toBeGreaterThan(listBox!.y);
          expect(messageBox!.y).toBeLessThan(listBox!.y + listBox!.height);
        }
      } finally {
        await context.close();
      }
    });

    await test.step('returns focus to the second same-name thumbnail in one message', async () => {
      const context = await browser.newContext();
      const sameMessagePage = await context.newPage();
      try {
        await join(browser, sameMessagePage);
        await paste(sameMessagePage, [png('image.png', 400, 300), png('image.png', 400, 300)]);
        await send(sameMessagePage, 'same message images');
        const thumbs = sameMessagePage.locator(e.chatAttachmentImage);
        await expect(thumbs).toHaveCount(2);
        await thumbs.nth(1).click();
        await expect(sameMessagePage.locator(e.chatImageViewer)).toBeVisible();
        await sameMessagePage.keyboard.press('Escape');
        await expect(sameMessagePage.locator(e.chatImageViewer)).toHaveCount(0);
        await expect(thumbs.nth(1)).toBeFocused();
        await expect(thumbs.nth(0)).not.toBeFocused();
      } finally {
        await context.close();
      }
    });
    await assertSafeImageTraffic(network, page);
  });

  test('previews attachments in replies and pins and removes them after deletion', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    await choose(page, [png('first.png'), png('second.png'), png('third.png')]);
    await send(page, 'source');
    let source = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    await expect(source).toBeVisible();
    const messageId = await source.locator('[data-chat-message-id]').first().getAttribute('data-chat-message-id');
    expect(messageId).toBeTruthy();
    source = page.locator(e.chatMessageItem).filter({ has: page.locator(`[data-chat-message-id="${messageId}"]`) });
    await source.hover();
    await source.locator(e.replyMessageButton).click();
    await expect(page.locator(e.chatAttachmentPreview)).toContainText('+2');
    await page.locator(e.chatBox).fill('reply');
    await page.locator(e.sendButton).click();
    await expect((await lastMessage(page)).locator(e.chatAttachmentPreview)).toContainText('+2');
    await expect(page.locator(e.closeChatReplyIntentionButton)).toHaveAttribute('aria-hidden', 'true');
    const attachmentMessageCount = await page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .count();
    await choose(page, [png('image-only-reply.png')]);
    await send(page);
    const attachmentMessages = page.locator(e.chatMessageItem).filter({ has: page.locator(e.chatAttachments) });
    await expect(attachmentMessages).toHaveCount(attachmentMessageCount + 1);
    const imageOnly = attachmentMessages.last();
    await imageOnly.scrollIntoViewIfNeeded();
    await imageOnly.hover();
    await imageOnly.locator(e.replyMessageButton).click();
    await expect(
      page.locator('[data-test="chatReplyIntentionContainer"]').locator(e.chatAttachmentPreview),
    ).toBeVisible();
    await expect(page.locator(e.closeChatReplyIntentionButton)).toBeVisible();
    await page.locator(e.closeChatReplyIntentionButton).click();
    await sendMutation(moderator, CHAT_SET_PINNED, 'chatSetPinned', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      messageId,
      pinned: true,
    });
    await expect(page.locator(e.pinnedMessage).locator(e.chatAttachmentPreview)).toBeVisible();
    await source.hover();
    await source.locator(e.deleteMessageButton).click();
    await page.locator(e.confirmDeleteChatMessageButton).click();
    await expect(source.locator(e.chatAttachments)).toHaveCount(0);
    const late = await joinViewer(browser, moderator.meetingId, 'Late viewer');
    await expect(
      late.page.page.locator(`[data-chat-message-id="${messageId}"]`).locator(e.chatAttachments),
    ).toHaveCount(0);
    await openPrivateChat(moderator);
    await choose(page, [png('private-preview.png')]);
    await send(page);
    await late.page.waitAndClick(e.privateChatButton);
    await expect(late.page.page.locator(e.privateChatItem).first().locator(e.privateChatListContent)).toContainText(
      '[Attached file] private-preview.png',
    );
    await late.context.close();
    await assertSafeImageTraffic(network, page);
  });

  test('downloads every attachment by display name and saves labels without URLs', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page);
    await choose(page, [png('first-name.png'), png('second-name.png')]);
    await send(page, 'downloads');
    const message = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    await expect(message).toBeVisible();
    await message.hover();
    const downloadNames: string[] = [];
    page.on('download', (download) => downloadNames.push(download.suggestedFilename()));
    await message.locator(e.chatMessageDownload).click();
    await expect.poll(() => downloadNames).toEqual(['first-name.png', 'second-name.png']);
    await page.locator(e.chatOptions).click();
    const saved = page.waitForEvent('download');
    await page.locator(e.chatSave).click();
    const body = await (await saved).createReadStream().then(async (stream) => {
      const chunks: Buffer[] = [];
      for await (const part of stream!) chunks.push(Buffer.from(part));
      return Buffer.concat(chunks).toString();
    });
    expect(body).toContain('[Attached file] first-name.png');
    expect(body).toContain('[Attached file] second-name.png');
    expect(body).not.toContain('/fileUpload/');
    const toolbarContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const toolbarPage = await toolbarContext.newPage();
    await join(browser, toolbarPage, {
      public: { chat: { imageAttachments: { enabled: true }, toolbar: [] } },
    });
    await send(toolbarPage, 'text without toolbar');
    const textOnly = await lastMessage(toolbarPage);
    await textOnly.hover();
    await expect(textOnly.locator(e.messageToolbar)).toHaveCount(0);
    await choose(toolbarPage, [png('download-only.png')]);
    await send(toolbarPage);
    const attachmentOnly = toolbarPage
      .locator(e.chatMessageItem)
      .filter({ has: toolbarPage.locator(e.chatAttachments) })
      .last();
    await expect(attachmentOnly).toBeVisible();
    await attachmentOnly.hover();
    await expect(attachmentOnly.locator(e.messageToolbar)).toBeVisible();
    await expect(attachmentOnly.locator(e.chatMessageDownload)).toBeVisible();
    await toolbarContext.close();
    await assertSafeImageTraffic(network, page);
  });

  test('keeps the surface disabled by defaults and disabledFeatures', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page, {});
    await expect(page.locator(e.chatAttachButton)).toHaveCount(0, { timeout: 30000 });
    await paste(page, [png('paste.png')]);
    await drop(page, [png('drop.png')]);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    expect(network.uploads).toHaveLength(0);
    const forgedToken = await requestFileUploadToken(moderator, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect(forgedToken.token).toBeFalsy();
    expect(forgedToken.errorCode).toBe('surface_disabled');
    const forged = png('forged.png');
    await sendMutation(moderator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'forged',
      metadata: {
        attachments: [
          {
            url: '/bigbluebutton/fileUpload/other/0f8fad5b-d9cb-469f-a165-70867728950e.png',
            name: forged.name,
            size: forged.buffer.length,
            mime: forged.mimeType,
          },
        ],
      },
    });
    await expect((await lastMessage(page)).locator(e.chatAttachments)).toHaveCount(0);
    const disabledContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const disabledRaw = await disabledContext.newPage();
    await join(browser, disabledRaw, enabled, 'disabledFeatures=chatImageAttachments');
    await expect(disabledRaw.locator(e.chatAttachButton)).toHaveCount(0);
  });

  test('drops every forged attachment payload while preserving valid text', async ({ browser, page }) => {
    const moderator = await join(browser, page);
    const seed = png('valid.png');
    await choose(page, [seed]);
    await send(page, 'valid seed');
    const seedMessage = page.locator(e.chatMessageItem).filter({ hasText: 'valid seed' });
    const seedImage = seedMessage.locator(e.chatAttachmentImage).locator('img');
    await expect(seedImage).toHaveAttribute('src', /fileUpload/);
    const rows = await readRows<{
      message: string;
      messageMetadata: string;
    }>(moderator, 'subscription { chat_message_public { message messageMetadata } }', 'chat_message_public');
    const metadata = JSON.parse(rows.find(({ message }) => message === 'valid seed')!.messageMetadata);
    const valid = metadata.attachments[0];
    await sendMutation(moderator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'valid control',
      metadata: { attachments: [valid] },
    });
    const validControl = page.locator(e.chatMessageItem).filter({ hasText: 'valid control' });
    await expect(validControl.locator(e.chatAttachmentImage)).toHaveCount(1, { timeout: 30000 });
    const invalid = [
      [{ ...valid, url: 'https://example.com/evil.png' }],
      [{ ...valid, name: 'evil.svg' }],
      [{ ...valid, size: -1 }],
      'not-a-list',
      {},
      [],
      null,
      [42],
    ];
    for (let index = 0; index < invalid.length; index += 1) {
      await sendMutation(moderator, CHAT_SEND, 'chatSendMessage', {
        chatId: 'MAIN-PUBLIC-GROUP-CHAT',
        chatMessageInMarkdownFormat: `forged ${index}`,
        metadata: { attachments: invalid[index] },
      });
    }
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: /^forged/ })).toHaveCount(invalid.length, {
      timeout: 30000,
    });
    await expect(
      page
        .locator(e.chatMessageItem)
        .filter({ hasText: /^forged/ })
        .locator(e.chatAttachments),
    ).toHaveCount(0);
    await sendMutation(moderator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'mixed payload',
      metadata: { attachments: [valid, { ...valid, url: 'https://example.com/evil.png' }] },
    });
    const mixed = page.locator(e.chatMessageItem).filter({ hasText: 'mixed payload' });
    await expect(mixed.locator(e.chatAttachmentImage)).toHaveCount(0);
    const messagesBeforeEmpty = await readRows<{ message: string }>(moderator, PUBLIC_MESSAGES, 'chat_message_public');
    await sendMutation(moderator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: '',
      metadata: { attachments: [{ ...valid, url: 'https://example.com/evil.png' }] },
    });
    await waitForServerToCatchUp(moderator);
    const messagesAfterEmpty = await readRows<{ message: string }>(moderator, PUBLIC_MESSAGES, 'chat_message_public');
    expect(messagesAfterEmpty).toHaveLength(messagesBeforeEmpty.length);
    const limitedContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const limitedRaw = await limitedContext.newPage();
    const limitedModerator = await join(browser, limitedRaw, {
      public: { chat: { imageAttachments: { enabled: true }, maxAttachmentsPerMessage: 2 } },
    });
    await choose(limitedRaw, [png('one.png'), png('two.png'), png('three.png')]);
    await expect(limitedRaw.locator(e.chatStagedFile)).toHaveCount(2);
    await expect(limitedRaw.locator(e.errorTypingIndicator)).toContainText('2');
    await send(limitedRaw, 'limited seed');
    const limitedSeed = limitedRaw.locator(e.chatMessageItem).filter({ hasText: 'limited seed' });
    const limitedImage = limitedSeed.locator(e.chatAttachmentImage).first().locator('img');
    await expect(limitedImage).toHaveAttribute('src', /fileUpload/);
    const limitedUrl = await limitedImage.getAttribute('src');
    const limitedValid = {
      ...valid,
      url: limitedUrl!.startsWith('http') ? new URL(limitedUrl!).pathname : limitedUrl!,
    };
    await sendMutation(limitedModerator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'over limit forged',
      metadata: { attachments: [limitedValid, limitedValid, limitedValid] },
    });
    const overLimit = limitedRaw.locator(e.chatMessageItem).filter({ hasText: 'over limit forged' });
    await expect(overLimit.locator(e.chatAttachments)).toHaveCount(0);
  });

  test('removes upload controls when public or private chat cannot send', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    const viewer = await joinViewer(browser, moderator.meetingId);
    const viewerNetwork = watchNetwork(viewer.page.page);
    await choose(page, [png('before-lock.png')]);
    await send(page, 'before lock');
    await expect(viewer.page.page.locator(e.chatAttachmentImage)).toHaveCount(1);
    await moderator.page.locator(e.usersListSidebarButton).click();
    await moderator.page.locator(e.lockViewersButton).click();
    await moderator.page.locator(e.participantPermissionsTab).click();
    await moderator.page.locator(e.lockPublicChat).click();
    await moderator.page.locator(e.applyLockSettings).click();
    await expect(viewer.page.page.locator(e.chatAttachButton)).toHaveCount(0);
    const lockedMessage = viewer.page.page
      .locator(e.chatMessageItem)
      .filter({ has: viewer.page.page.locator(e.chatAttachments) })
      .last();
    await lockedMessage.hover();
    await expect(lockedMessage.locator(e.chatMessageDownload)).toBeVisible();
    await expect(lockedMessage.locator(e.replyMessageButton)).toHaveCount(0);
    await expect(lockedMessage.locator(e.reactMessageButton)).toHaveCount(0);
    const before = viewerNetwork.uploads.length;
    await paste(viewer.page.page, [png('locked.png')]);
    expect(viewerNetwork.uploads).toHaveLength(before);
    await moderator.page.locator(e.messagesSidebarButton).click();
    await openPrivateChat(moderator);
    await viewer.context.close();
    await expect(page.locator(e.chatAttachButton)).toHaveCount(0, { timeout: 30000 });
    await assertSafeImageTraffic(network, page);
  });
});
