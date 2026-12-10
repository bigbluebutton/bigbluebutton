import { type Browser, expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { readRows, sendMutation, waitForServerToCatchUp } from '../core/graphql';
import { test } from '../core/setup/fixtures';
import { enableChatPopup, saveSettings } from '../notifications/util';
import { CHAT_SEND, choose, enabled, join, joinViewer, lastMessage, png, send, watchNetwork } from './attachments';
import {
  allChatAttachmentsEnabled,
  fileAttachments,
  fileAttachmentsEnabled,
  fileLabels,
  uploadDirect,
} from './fileAttachments';
import { openPrivateChat } from './util';

const CHAT_SET_PINNED =
  'mutation ChatSetPinned($chatId: String!, $messageId: String!, $pinned: Boolean!) { chatSetPinned(chatId: $chatId, messageId: $messageId, pinned: $pinned) }';
const PUBLIC_MESSAGES =
  'subscription { chat_message_public(order_by: { createdAt: asc }) { message messageMetadata } }';

async function joinViewerWithChatPopup(browser: Browser, meetingId: string) {
  const viewer = await joinViewer(browser, meetingId, 'File toast receiver');
  await viewer.page.closeAllToastNotifications();
  await viewer.page.waitAndClick(e.settingsSidebarButton);
  await enableChatPopup(viewer.page);
  await expect(viewer.page.page.locator(e.chatPopupAlertsBtn)).toBeChecked();
  await saveSettings(viewer.page);
  await viewer.page.closeAllToastNotifications();
  return viewer;
}

async function expectFileAttachmentToast(page: PlaywrightPage, filename: string, title: string) {
  const toast = page.locator(e.toastContainer).filter({ hasText: filename });
  await expect(toast).toBeVisible({ timeout: 10000 });
  await expect(toast.locator(e.smallToastMsg)).toContainText(title);
  await expect(toast).toContainText(`[Attached file] ${filename}`);
}

test.describe.configure({ mode: 'serial' });

test.describe('Chat file attachments @ci', () => {
  test('clears a file send only after it succeeds and keeps the cleared draft after remount and reload', async ({
    browser,
    page,
  }) => {
    await join(browser, page, fileAttachmentsEnabled);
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

    await choose(page, [{ ...fileAttachments[0], name: 'cleared-after-send.pdf' }]);
    await page.locator(e.chatBox).fill('file send clears after success');
    await page.locator(e.sendButton).click();
    await expect.poll(() => uploadRequests).toBe(1);
    await expect(page.locator(e.chatBox)).toBeDisabled();
    await expect(page.locator(e.sendButton)).toBeDisabled();
    await expect(page.locator(e.chatStagedFile)).toContainText('cleared-after-send.pdf');

    releaseUpload?.();
    const sent = page.locator(e.chatUserMessageText).filter({ hasText: 'file send clears after success' });
    await expect(sent).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    expect(uploadRequests).toBe(1);

    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.messagesSidebarButton).click();
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await page.reload();
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
  });

  test('keeps a file send locked when the chat panel is closed and reopened', async ({ browser, page }) => {
    await join(browser, page, fileAttachmentsEnabled);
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

    await choose(page, [{ ...fileAttachments[0], name: 'panel-remount.pdf' }]);
    await page.locator(e.chatBox).fill('one file message after remount');
    await page.locator(e.sendButton).click();
    await expect.poll(() => uploadRequests).toBe(1);
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.messagesSidebarButton).click();
    await expect(page.locator(e.chatBox)).toBeDisabled();
    await expect(page.locator(e.sendButton)).toBeDisabled();
    await expect(page.locator(e.chatStagedFile)).toContainText('panel-remount.pdf');

    releaseUpload?.();
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'one file message after remount' })).toHaveCount(
      1,
    );
    await expect(page.locator(e.chatBox)).toHaveValue('');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    expect(uploadRequests).toBe(1);
  });

  test('clears the origin file draft after switching away during its upload', async ({ browser, page }) => {
    const moderator = await join(browser, page, fileAttachmentsEnabled);
    const viewer = await joinViewerWithChatPopup(browser, moderator.meetingId);
    const viewerPage = viewer.page.page;
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await send(page, 'open file chat from toast');
    const toast = viewerPage.locator(e.toastContainer).filter({ hasText: 'open file chat from toast' });
    await expect(toast).toBeVisible({ timeout: 15000 });
    await toast.locator('div[role="button"]').first().click();

    let releaseUpload: (() => void) | undefined;
    const uploadReleased = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadRequests = 0;
    await viewerPage.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      uploadRequests += 1;
      await uploadReleased;
      await route.continue();
    });
    await choose(viewerPage, [{ ...fileAttachments[0], name: 'switch-chat.pdf' }]);
    await viewerPage.locator(e.chatBox).fill('private file send');
    await viewerPage.locator(e.sendButton).click();
    await expect.poll(() => uploadRequests).toBe(1);
    await viewerPage.locator(e.publicChatButton).click();

    releaseUpload?.();
    await expect(page.locator(e.chatUserMessageText).filter({ hasText: 'private file send' })).toHaveCount(1);
    await viewerPage.locator(e.privateChatButton).click();
    if (
      await viewerPage
        .locator(e.privateChatItem)
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await viewerPage.locator(e.privateChatItem).first().click();
    }
    await expect(viewerPage.locator(e.chatBox)).toHaveValue('');
    await expect(viewerPage.locator(e.chatStagedFile)).toHaveCount(0);
    await expect(viewerPage.locator(e.chatUserMessageText).filter({ hasText: 'private file send' })).toHaveCount(1);
    expect(uploadRequests).toBe(1);
    await viewer.context.close();
  });

  test('shows every file type and label to the sender and a second participant', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page, allChatAttachmentsEnabled);
    const viewer = await joinViewer(browser, moderator.meetingId);
    await choose(page, fileAttachments);
    const staged = page.locator(e.chatStagedFile);
    await expect(staged).toHaveCount(fileAttachments.length);
    for (let index = 0; index < fileAttachments.length; index += 1) {
      await expect(staged.nth(index)).toContainText(fileAttachments[index].name);
      await expect(staged.nth(index)).toContainText(fileLabels[index]);
      await expect(staged.nth(index).locator('img')).toHaveCount(0);
    }
    await send(page, 'eight file types');

    for (const raw of [page, viewer.page.page]) {
      const message = await lastMessage(raw);
      const rows = message.locator(e.chatAttachmentFile);
      await expect(rows).toHaveCount(fileAttachments.length);
      for (let index = 0; index < fileAttachments.length; index += 1) {
        await expect(rows.nth(index)).toContainText(fileAttachments[index].name);
        await expect(rows.nth(index)).toContainText(fileLabels[index]);
        await expect(rows.nth(index)).toContainText(/\d+ (?:B|KB)/);
      }
    }
    expect(network.uploads).toHaveLength(fileAttachments.length);
    network.uploads.forEach(({ status }) => expect(status).toBe(201));
    await viewer.context.close();
  });

  test('shows popup alerts for attachment-only files outside the active chat', async ({ browser, page }) => {
    const moderator = await join(browser, page, fileAttachmentsEnabled);
    const viewer = await joinViewerWithChatPopup(browser, moderator.meetingId);
    const receiver = viewer.page.page;
    const pdf = (name: string) => ({ ...fileAttachments[0], name });

    await receiver.getByRole('button', { name: 'Minimize Messages' }).click();
    await choose(page, [pdf('toast-file-closed.pdf')]);
    await send(page);
    await expectFileAttachmentToast(receiver, 'toast-file-closed.pdf', e.publicChatToast);
    await viewer.page.hasNotificationIcon(
      e.messagesSidebarButton,
      'should display the unread badge on the messages sidebar button',
    );
    await viewer.page.waitAndClick(e.messagesSidebarButton);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentFile)).toHaveCount(1);

    await viewer.page.waitAndClick(e.usersListSidebarButton);
    await viewer.page.waitAndClick(e.startPrivateChat);
    await viewer.page.hasElement(e.privateChatBackButton, 'should open another conversation');
    await choose(page, [pdf('toast-file-other-chat.pdf')]);
    await send(page);
    await expectFileAttachmentToast(receiver, 'toast-file-other-chat.pdf', e.publicChatToast);
    await viewer.page.hasNotificationIcon(
      e.publicChatButton,
      'should display the unread badge on the public chat button',
    );
    await viewer.page.waitAndClick(e.publicChatButton);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentFile)).toHaveCount(1);

    await openPrivateChat(moderator);
    await choose(page, [pdf('toast-file-private.pdf')]);
    await send(page);
    await expectFileAttachmentToast(receiver, 'toast-file-private.pdf', e.privateChatToast);
    await viewer.page.hasNotificationIcon(
      e.privateChatButton,
      'should display the unread badge on the private chat button',
    );
    await viewer.page.waitAndClick(e.privateChatButton);
    await viewer.page.waitAndClick(e.privateChatItem);
    await expect((await lastMessage(receiver)).locator(e.chatAttachmentFile)).toHaveCount(1);

    await viewer.context.close();
  });

  test('downloads a file from its row and from the message toolbar', async ({ browser, page }) => {
    await join(browser, page, fileAttachmentsEnabled);
    await choose(page, [fileAttachments[0]]);
    await send(page, 'download file');
    const message = await lastMessage(page);

    const rowResponse = page.waitForResponse((response) => response.url().includes('/fileUpload/'));
    const rowDownload = page.waitForEvent('download');
    await message.locator(e.chatAttachmentDownload).click();
    const [response, download] = await Promise.all([rowResponse, rowDownload]);
    expect(response.headers()['content-disposition']).toBe('attachment');
    expect(download.suggestedFilename()).toBe('report.pdf');

    await message.hover();
    const toolbarDownload = page.waitForEvent('download');
    await message.locator(e.chatMessageDownload).click();
    expect((await toolbarDownload).suggestedFilename()).toBe('report.pdf');
  });

  test('previews files in replies, pins and saved chat', async ({ browser, page }) => {
    const moderator = await join(browser, page, allChatAttachmentsEnabled);
    const viewer = await joinViewer(browser, moderator.meetingId, 'File viewer');
    await choose(page, [fileAttachments[0], png('preview.png')]);
    await send(page, 'preview source');
    const source = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    await expect(source).toBeVisible();
    const messageId = await source.locator('[data-chat-message-id]').first().getAttribute('data-chat-message-id');
    expect(messageId).toBeTruthy();
    await source.hover();
    await source.locator(e.replyMessageButton).click();
    await expect(page.locator(e.chatAttachmentPreview)).toContainText('[Attached file] report.pdf');
    await expect(page.locator(e.chatAttachmentPreview)).toContainText('+1');
    await send(page, 'reply');
    await expect((await lastMessage(page)).locator(e.chatAttachmentPreview)).toContainText('+1');

    await sendMutation(moderator, CHAT_SET_PINNED, 'chatSetPinned', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      messageId,
      pinned: true,
    });
    await expect(page.locator(e.pinnedMessage).locator(e.chatAttachmentPreview)).toContainText(
      '[Attached file] report.pdf',
    );

    await page.locator(e.chatOptions).click();
    const saved = page.waitForEvent('download');
    await page.locator(e.chatSave).click();
    const savedBody = await (await saved).createReadStream().then(async (stream) => {
      const chunks: Buffer[] = [];
      for await (const part of stream!) chunks.push(Buffer.from(part));
      return Buffer.concat(chunks).toString();
    });
    expect(savedBody).toContain('[Attached file] report.pdf');

    await viewer.context.close();
  });

  test('keeps mixed attachment order and refuses executable and macro files locally', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page, allChatAttachmentsEnabled);
    await choose(page, [png('one.png'), png('two.png'), fileAttachments[0]]);
    await send(page, 'mixed content');
    const message = await lastMessage(page);
    const children = await message
      .locator(e.chatAttachments)
      .evaluate((node) => Array.from(node.children).map((child) => child.className));
    expect(children[0]).toContain('bbb-chat-attachments__gallery');
    await expect(message.locator(e.chatAttachmentImage)).toHaveCount(2);
    await expect(message.locator(e.chatAttachmentFile)).toHaveCount(1);
    await expect(message.locator(e.chatMessageContent)).toContainText('mixed content');
    expect(
      await message.evaluate(
        (node, selectors) => {
          const gallery = node.querySelector(selectors.gallery);
          const file = node.querySelector(selectors.file);
          const text = node.querySelector(selectors.text);
          if (!gallery || !file || !text) return false;
          const before = (left: Element, right: Element) =>
            // eslint-disable-next-line no-bitwise
            Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
          return before(gallery, file) && before(file, text);
        },
        {
          gallery: '.bbb-chat-attachments__gallery',
          file: e.chatAttachmentFile,
          text: '[data-test="messageContent"]',
        },
      ),
    ).toBe(true);

    const uploadsBefore = network.uploads.length;
    for (const refused of [
      { name: 'program.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') },
      { name: 'macro.docm', mimeType: 'application/zip', buffer: Buffer.from('PK\x03\x04') },
    ]) {
      await choose(page, [refused]);
      await expect(page.locator(e.errorTypingIndicator)).toContainText(refused.name);
      expect(network.uploads).toHaveLength(uploadsBefore);
    }
  });

  test('keeps image and file settings independent and removes forged files', async ({ browser, page }) => {
    const imageNetwork = watchNetwork(page);
    const imageModerator = await join(browser, page, enabled);
    await choose(page, [fileAttachments[0]]);
    await expect(page.locator(e.errorTypingIndicator)).toContainText(/report\.pdf|supported|type/i);
    expect(imageNetwork.uploads).toHaveLength(0);
    expect((await uploadDirect(imageModerator, fileAttachments[0])).status).toBe(415);
    const imageUpload = await uploadDirect(imageModerator, png('probe.png'));
    expect(imageUpload.status).toBe(201);
    const imageMeetingId = imageUpload.body.url.match(/^\/bigbluebutton\/fileUpload\/([^/]+)\//)?.[1];
    const imageFileId = imageUpload.body.url.match(/\/([^/]+)\.[^.]+$/)?.[1];
    expect(imageMeetingId).toBeTruthy();
    expect(imageFileId).toBeTruthy();
    const forgedImageMeetingUrl = `/bigbluebutton/fileUpload/${imageMeetingId}/${imageFileId}.pdf`;
    await sendMutation(imageModerator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'forged pdf',
      metadata: {
        attachments: [
          {
            url: forgedImageMeetingUrl,
            name: 'forged.pdf',
            size: 10,
            mime: 'application/pdf',
          },
        ],
      },
    });
    await waitForServerToCatchUp(imageModerator);
    const rows = await readRows<{ message: string; messageMetadata: string }>(
      imageModerator,
      PUBLIC_MESSAGES,
      'chat_message_public',
    );
    const forged = rows.find(({ message }) => message === 'forged pdf');
    expect(JSON.parse(forged?.messageMetadata || '{}').attachments).toBeUndefined();

    const filesContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const filesRaw = await filesContext.newPage();
    const filesModerator = await join(browser, filesRaw, fileAttachmentsEnabled);
    await choose(filesRaw, [fileAttachments[0]]);
    await send(filesRaw, 'file only');
    await expect((await lastMessage(filesRaw)).locator(e.chatAttachmentFile)).toHaveCount(1);
    const fileUpload = await uploadDirect(filesModerator, fileAttachments[0]);
    expect(fileUpload.status).toBe(201);
    const fileMeetingId = fileUpload.body.url.match(/^\/bigbluebutton\/fileUpload\/([^/]+)\//)?.[1];
    const fileId = fileUpload.body.url.match(/\/([^/]+)\.[^.]+$/)?.[1];
    expect(fileMeetingId).toBeTruthy();
    expect(fileId).toBeTruthy();
    const forgedFileMeetingUrl = `/bigbluebutton/fileUpload/${fileMeetingId}/${fileId}.pdf`;
    await sendMutation(filesModerator, CHAT_SEND, 'chatSendMessage', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      chatMessageInMarkdownFormat: 'allowed forged pdf',
      metadata: {
        attachments: [
          {
            url: forgedFileMeetingUrl,
            name: 'forged.pdf',
            size: 10,
            mime: 'application/pdf',
          },
        ],
      },
    });
    await waitForServerToCatchUp(filesModerator);
    const fileRows = await readRows<{ message: string; messageMetadata: string }>(
      filesModerator,
      PUBLIC_MESSAGES,
      'chat_message_public',
    );
    const allowed = fileRows.find(({ message }) => message === 'allowed forged pdf');
    expect(JSON.parse(allowed?.messageMetadata || '{}').attachments).toHaveLength(1);
    const fileNetwork = watchNetwork(filesRaw);
    await choose(filesRaw, [png('refused.png')]);
    await expect(filesRaw.locator(e.errorTypingIndicator)).toContainText(/refused\.png|supported|type/i);
    expect(fileNetwork.uploads).toHaveLength(0);
    await filesContext.close();
  });
});
