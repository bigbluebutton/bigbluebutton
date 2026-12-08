import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { sendMutation } from '../core/graphql';
import { type ClientSettingsOverrides } from '../core/page';
import { test } from '../core/setup/fixtures';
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

test.describe.configure({ mode: 'serial' });

test.describe('Chat image attachments @ci', () => {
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
    assertSafeImageTraffic(network);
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
    assertSafeImageTraffic(network);
  });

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
    assertSafeImageTraffic(network);
  });

  test('retains staged files after upload and mutation failures and isolates drafts per chat', async ({
    browser,
    page,
  }) => {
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
    await page.unroute('**/bigbluebutton/fileUpload/upload?**');
    await send(page);
    await choose(page, [png('draft.png')]);
    await page.locator(e.chatBox).fill('draft text');
    await page.locator(e.usersListSidebarButton).click();
    await page.locator(e.startPrivateChat).last().click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    await page.locator(e.publicChatButton).click();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await page.reload();
    await expect(page.locator(e.chatBox)).toHaveValue('draft text');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    assertSafeImageTraffic(network);
  });

  test('opens the selected image in a keyboard-contained full-screen viewer', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page);
    await choose(page, [png('first-message.png')]);
    await send(page, 'first viewer message');
    const first = page.locator(e.chatAttachmentImage).first();
    await first.click();
    const viewer = page.locator(e.chatImageViewer);
    await expect(viewer).toBeVisible();
    await page.locator('[data-test="chatImageViewerModal"]').evaluate((modal) => {
      (modal.parentElement as HTMLElement).click();
    });
    await expect(viewer).toHaveCount(0);
    await expect(first).toBeFocused();
    await choose(page, [png('wide.png'), png('transparent.png', 30, 30, 0), png('tall.png', 50, 4000)]);
    await send(page, 'viewer');
    const galleryMessage = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    const third = galleryMessage.locator(e.chatAttachmentImage).nth(2);
    await third.focus();
    await third.press('Enter');
    await expect(viewer).toBeVisible();
    const modalBox = await page.locator('[data-test="chatImageViewerModal"]').boundingBox();
    expect(modalBox).toMatchObject({ x: 0, y: 0, width: 1366, height: 768 });
    const image = viewer.locator('img');
    await expect(image).toHaveAttribute('alt', /tall\.png/);
    const imageBox = await image.boundingBox();
    expect(imageBox!.width).toBeLessThanOrEqual(1366);
    expect(imageBox!.height).toBeLessThanOrEqual(768);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(third).toBeFocused();
    assertSafeImageTraffic(network);
  });

  test('previews attachments in replies and pins and removes them after deletion', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    await choose(page, [png('first.png'), png('second.png'), png('third.png')]);
    await send(page, 'source');
    const source = page
      .locator(e.chatMessageItem)
      .filter({ has: page.locator(e.chatAttachments) })
      .last();
    await expect(source).toBeVisible();
    await source.hover();
    await source.locator(e.replyMessageButton).click();
    await expect(page.locator(e.chatAttachmentPreview)).toContainText('+2');
    await page.locator(e.chatBox).fill('reply');
    await page.locator(e.sendButton).click();
    await expect((await lastMessage(page)).locator(e.chatAttachmentPreview)).toContainText('+2');
    const messageId = await source.locator('[data-chat-message-id]').first().getAttribute('data-chat-message-id');
    expect(messageId).toBeTruthy();
    await sendMutation(moderator, CHAT_SET_PINNED, 'chatSetPinned', {
      chatId: 'MAIN-PUBLIC-GROUP-CHAT',
      messageId,
      pinned: true,
    });
    await expect(page.locator(e.pinnedMessage).locator(e.chatAttachmentPreview)).toContainText('+2');
    await source.hover();
    await source.locator(e.deleteMessageButton).click();
    await page.locator(e.confirmDeleteChatMessageButton).click();
    await expect(source.locator(e.chatAttachments)).toHaveCount(0);
    const late = await joinViewer(browser, moderator.meetingId, 'Late viewer');
    await expect(late.page.page.locator(e.chatAttachments)).toHaveCount(0);
    await openPrivateChat(moderator);
    await choose(page, [png('private-preview.png')]);
    await send(page);
    await late.page.waitAndClick(e.privateChatButton);
    await expect(late.page.page.locator(e.privateChatItem).first().locator(e.privateChatListContent)).toContainText(
      '[Attached file] private-preview.png',
    );
    await late.context.close();
    assertSafeImageTraffic(network);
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
    assertSafeImageTraffic(network);
  });

  test('keeps the surface disabled by defaults and disabledFeatures', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page, {});
    await expect(page.locator(e.chatAttachButton)).toHaveCount(0);
    await paste(page, [png('paste.png')]);
    await drop(page, [png('drop.png')]);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0);
    expect(network.uploads).toHaveLength(0);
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
    const valid = {
      url: '/bigbluebutton/fileUpload/bad/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      name: 'valid.png',
      size: 10,
      mime: 'image/png',
    };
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
    await expect(page.locator(e.chatAttachments)).toHaveCount(0);
    const limitedContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const limitedRaw = await limitedContext.newPage();
    await join(browser, limitedRaw, {
      public: { chat: { imageAttachments: { enabled: true }, maxAttachmentsPerMessage: 2 } },
    });
    await choose(limitedRaw, [png('one.png'), png('two.png'), png('three.png')]);
    await expect(limitedRaw.locator(e.chatStagedFile)).toHaveCount(2);
    await expect(limitedRaw.locator(e.errorTypingIndicator)).toContainText('2');
  });

  test('removes upload controls when public or private chat cannot send', async ({ browser, page }) => {
    const network = watchNetwork(page);
    const moderator = await join(browser, page);
    const viewer = await joinViewer(browser, moderator.meetingId);
    await choose(page, [png('before-lock.png')]);
    await send(page, 'before lock');
    await expect(viewer.page.page.locator(e.chatAttachmentImage)).toHaveCount(1);
    await moderator.page.locator(e.usersListSidebarButton).click();
    await moderator.page.locator(e.lockViewersButton).click();
    await moderator.page.locator(e.participantPermissionsTab).click();
    await moderator.page.locator(e.lockPublicChat).click();
    await moderator.page.locator(e.applyLockSettings).click();
    await expect(viewer.page.page.locator(e.chatAttachButton)).toHaveCount(0);
    const before = network.uploads.length;
    await paste(viewer.page.page, [png('locked.png')]);
    expect(network.uploads).toHaveLength(before);
    await viewer.context.close();
    assertSafeImageTraffic(network);
  });
});
