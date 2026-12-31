import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { assertSafeImageTraffic, choose, drop, join, png, send, watchNetwork } from './attachments';

const UPLOAD_ROUTE = '**/bigbluebutton/fileUpload/upload?**';

// Holds every client message that mentions the marker; the held messages are never released unless asked to.
async function holdGraphql(page: PlaywrightPage, marker: string) {
  let release: (() => void) | undefined;
  let held = 0;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.routeWebSocket('**/graphql', (browserSocket) => {
    const serverSocket = browserSocket.connectToServer();
    browserSocket.onMessage(async (message) => {
      if (typeof message === 'string' && message.includes(marker)) {
        held += 1;
        await released;
      }
      serverSocket.send(message);
    });
  });
  return { release: () => release?.(), held: () => held };
}

test.describe('Chat attachments follow-ups @ci', () => {
  test('retries a rejected upload once with the same token', async ({ browser, page }) => {
    const network = watchNetwork(page);
    await join(browser, page);
    let rejected = false;
    await page.route(UPLOAD_ROUTE, async (route) => {
      if (!rejected) {
        rejected = true;
        await route.fulfill({ status: 403, body: 'forbidden' });
      } else await route.continue();
    });
    await choose(page, [png('retried.png')]);
    await send(page, 'retry once');
    await expect((await page.locator(e.chatMessageItem).last()).locator(e.chatAttachmentImage)).toHaveCount(1);
    expect(rejected).toBe(true);
    await expect(page.locator(e.errorTypingIndicator)).toHaveCount(0);
    await assertSafeImageTraffic(network, page);
  });

  test('cancels a stalled token request and keeps the composer usable', async ({ browser, page }) => {
    const held = await holdGraphql(page, 'FileUploadRequestToken');
    await join(browser, page);
    await choose(page, [png('stalled.png')]);
    await expect(page.locator(e.chatStagedSummary)).toContainText('1 of 10 files');
    await page.locator(e.chatBox).fill('typed while waiting');
    await page.locator(e.sendButton).click();
    await expect.poll(() => held.held()).toBeGreaterThan(0);
    await expect(page.locator(e.sendButton)).toBeDisabled();
    await expect(page.locator(e.chatBox)).toBeEditable();
    await page.locator(e.chatBox).fill('typed while waiting, edited');
    await drop(page, [png('refused-before-cancel.png')]);
    await expect(page.locator(e.errorTypingIndicator)).toContainText('Wait for the current upload');
    await page.locator(e.chatAttachmentsCancel).click();
    await expect(page.locator(e.chatAttachmentsCancel)).toHaveCount(0);
    await expect(page.locator(e.errorTypingIndicator)).toHaveCount(0);
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('typed while waiting, edited');
    await expect(page.locator(e.chatBox)).toBeFocused();
    await expect(page.locator(e.sendButton)).toBeEnabled();
  });

  test('gives up on a token request that never answers', async ({ browser, page }) => {
    const held = await holdGraphql(page, 'FileUploadRequestToken');
    await join(browser, page, {
      public: { chat: { imageAttachments: { enabled: true } }, fileUpload: { tokenTimeoutMs: 2000 } },
    });
    await choose(page, [png('timeout.png')]);
    await page.locator(e.sendButton).click();
    await expect.poll(() => held.held()).toBeGreaterThan(0);
    await expect(page.locator(e.errorTypingIndicator)).toBeVisible({ timeout: 15000 });
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await expect(page.locator(e.sendButton)).toBeEnabled();
  });

  test('refuses more files while uploading and says why', async ({ browser, page }) => {
    await join(browser, page);
    let release: (() => void) | undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(UPLOAD_ROUTE, async (route) => {
      await released;
      await route.continue();
    });
    await choose(page, [png('busy.png')]);
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.chatAttachmentsCancel)).toBeVisible();
    await drop(page, [png('refused.png')]);
    await expect(page.locator(e.errorTypingIndicator)).toContainText('Wait for the current upload');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    release?.();
    await expect(page.locator(e.chatStagedFile)).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator(e.errorTypingIndicator)).toHaveCount(0);
    await expect(page.locator(e.chatBox)).toBeFocused();
  });

  test('keeps the files and says so when the message itself cannot be sent', async ({ browser, page }) => {
    // The upload goes through; the chat mutation is answered with a GraphQL error.
    await page.routeWebSocket('**/graphql', (browserSocket) => {
      const serverSocket = browserSocket.connectToServer();
      browserSocket.onMessage((message) => {
        if (typeof message === 'string' && message.includes('mutation ChatSendMessage')) {
          const { id } = JSON.parse(message) as { id: string };
          browserSocket.send(JSON.stringify({ id, type: 'error', payload: [{ message: 'forced failure' }] }));
        } else serverSocket.send(message);
      });
      serverSocket.onMessage((message) => browserSocket.send(message));
    });
    await join(browser, page);
    await choose(page, [png('kept.png')]);
    await page.locator(e.chatBox).fill('send fails');
    await page.locator(e.sendButton).click();
    await expect(page.locator(e.errorTypingIndicator)).toContainText('could not be sent');
    await expect(page.locator(e.errorTypingIndicator)).toContainText('still attached');
    await expect(page.locator(e.chatStagedFile)).toHaveCount(1);
    await expect(page.locator(e.chatBox)).toHaveValue('send fails');
    await expect(page.locator(e.sendButton)).toBeEnabled();
  });

  test('shows a named placeholder while the image address is being prepared', async ({ browser, page }) => {
    await join(browser, page);
    await choose(page, [png('slow.png')]);
    await send(page, 'slow image');
    // The placeholder only exists until the signed address is ready, so record it from page start.
    await page.addInitScript(() => {
      const w = window as typeof window & { seenPlaceholder?: string };
      new MutationObserver(() => {
        const found = document.querySelector('[data-test="chatAttachmentPlaceholder"]');
        if (found) w.seenPlaceholder = found.getAttribute('aria-label') ?? '';
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(page.locator(e.chatAttachmentImage)).toHaveCount(1, { timeout: 30000 });
    await expect(page.locator(e.chatAttachmentPlaceholder)).toHaveCount(0);
    expect(await page.evaluate(() => (window as typeof window & { seenPlaceholder?: string }).seenPlaceholder)).toBe(
      'slow.png',
    );
  });

  test('tells the person when a download fails', async ({ browser, page }) => {
    await join(browser, page);
    await choose(page, [png('download-fails.png')]);
    await send(page, 'download fails');
    const message = (await page.locator(e.chatMessageItem).last()).filter({ has: page.locator(e.chatAttachments) });
    await expect(message.locator(e.chatAttachmentImage)).toHaveCount(1);
    await page.route('**/bigbluebutton/fileUpload/*/*.png?*', (route) =>
      route.fulfill({ status: 500, body: 'failed' }),
    );
    await message.hover();
    await message.locator(e.chatMessageDownload).click();
    await expect(page.locator(e.toastContainer).filter({ hasText: '1 file could not be downloaded.' })).toBeVisible({
      timeout: 10000,
    });
  });

  test('closes the image viewer with one Escape', async ({ browser, page }) => {
    await join(browser, page);
    await choose(page, [png('viewer.png')]);
    await send(page, 'viewer');
    await page.locator(e.chatAttachmentImage).first().click();
    await expect(page.locator(e.chatImageViewer)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(e.chatImageViewer)).toHaveCount(0);
    await expect(page.locator(e.chatAttachmentImage).first()).toBeFocused();
  });
});
