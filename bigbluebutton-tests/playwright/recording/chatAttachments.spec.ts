import { expect } from '@playwright/test';

import { RECORDING_PROCESSING_WAIT_TIME } from '../core/constants';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { constants as c } from '../parameters/constants';
import {
  attachmentNames,
  ChatAttachmentsRecording,
  enabled,
  expectPrivateAttachmentAbsentFromRaw,
  playbackNetwork,
  RecordedChatAttachments,
} from './chatAttachments';

test.describe('Recorded chat attachments', { tag: '@nightly' }, () => {
  let recorded: RecordedChatAttachments;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(RECORDING_PROCESSING_WAIT_TIME + 3 * 60000);
    const context = await browser.newContext();
    const page = await context.newPage();
    const recording = new ChatAttachmentsRecording(browser, context);
    await recording.initModPage(page, {
      createParameter: c.recordMeeting,
      createClientSettingsOverride: enabled,
    });
    await recording.initUserPage(context);
    recorded = await recording.recordChatAttachments();
    await context.close();
  });

  test.beforeEach(() => {
    test.info().annotations.push({
      type: 'recording',
      description: JSON.stringify({ recordId: recorded.recordId, marks: recorded.marks }),
    });
  });

  test('loads a chat image inside both playback chat columns', async ({ browser, context, page }) => {
    const recording = new ChatAttachmentsRecording(browser, context);
    recording.playbackPage = new Page(browser, page);
    const assertSafeTraffic = playbackNetwork(page);
    for (const format of ['presentation', 'video'] as const) {
      await recording.openFormat(recorded, format);
      const image = page.locator(`#chat img[alt="${attachmentNames.single}"]`);
      await expect(image, `${format} should render the recorded image`).toHaveJSProperty('complete', true);
      expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      const size = await image.evaluate((element: HTMLImageElement) => ({
        image: element.getBoundingClientRect().width,
        chat: document.querySelector('#chat')!.getBoundingClientRect().width,
        maxWidth: getComputedStyle(element).maxWidth,
      }));
      if (size.image > 0) {
        expect(size.image, `${format} image should fit the chat column`).toBeLessThanOrEqual(size.chat);
      } else {
        expect(size.maxWidth, `${format} should constrain images hidden by its playback timeline`).toBe('100%');
      }
    }
    await assertSafeTraffic();
  });

  test('keeps two images in order and places text below them', async ({ browser, context, page }) => {
    const recording = new ChatAttachmentsRecording(browser, context);
    recording.playbackPage = new Page(browser, page);
    const assertSafeTraffic = playbackNetwork(page);
    await recording.openFormat(recorded, 'presentation');
    const first = page.locator(`#chat img[alt="${attachmentNames.first}"]`);
    const content = first.locator('..');
    const children = await content.evaluate((node) =>
      Array.from(node.children).map((child) => ({ tag: child.tagName, text: child.textContent?.trim() })),
    );
    expect(children.filter(({ tag }) => tag === 'IMG')).toHaveLength(2);
    await expect(content.locator('img').nth(0)).toHaveAttribute('alt', attachmentNames.first);
    await expect(content.locator('img').nth(1)).toHaveAttribute('alt', attachmentNames.second);
    expect(children[children.length - 1]).toEqual({ tag: 'P', text: 'two attachments' });
    await assertSafeTraffic();
  });

  test('leaves deleted and private images out of published packages', async ({ browser, context, page }) => {
    const recording = new ChatAttachmentsRecording(browser, context);
    recording.playbackPage = new Page(browser, page);
    const assertSafeTraffic = playbackNetwork(page);
    for (const format of ['presentation', 'video'] as const) {
      await recording.openFormat(recorded, format);
      await expect(page.locator(`img[alt="${attachmentNames.deleted}"]`)).toHaveCount(0);
      await expect(page.locator(`img[alt="${attachmentNames.private}"]`)).toHaveCount(0);
      const presentSource = await page.locator(`img[alt="${attachmentNames.single}"]`).getAttribute('src');
      for (const storedName of [recorded.storedNames.deleted, recorded.storedNames.private]) {
        const assetUrl = new URL(presentSource!, page.url());
        assetUrl.hostname = new URL(process.env.BBB_URL!).hostname;
        assetUrl.pathname = assetUrl.pathname.replace(/[^/]+$/, storedName);
        const response = await page.request.get(assetUrl.href);
        expect(response.status(), `${storedName} should be absent from the ${format} package`).toBe(404);
      }
    }
    await assertSafeTraffic();
  });

  test('does not archive the private chat image in raw recording files', async () => {
    expectPrivateAttachmentAbsentFromRaw(recorded);
  });

  test('keeps a pre-clear image available until the clear event', async ({ browser, context, page }) => {
    const recording = new ChatAttachmentsRecording(browser, context);
    recording.playbackPage = new Page(browser, page);
    const assertSafeTraffic = playbackNetwork(page);
    let presentationSource: URL | undefined;
    for (const format of ['presentation', 'video'] as const) {
      await recording.openFormat(recorded, format);
      const image = page.locator(`#chat img[alt="${attachmentNames.beforeClear}"]`);
      await expect(image, `${format} should include the image before the clear event`).toHaveCount(1);
      const source = new URL((await image.getAttribute('src'))!, page.url());
      source.hostname = new URL(process.env.BBB_URL!).hostname;
      const response = await page.request.get(source.href);
      expect(response.status(), `${format} should publish the pre-clear attachment`).toBe(200);
      if (format === 'presentation') presentationSource = source;
    }
    const source = presentationSource!;
    source.pathname = source.pathname.replace(/file-uploads\/[^/]+$/, 'slides_new.xml');
    const slides = await (await page.request.get(source.href)).text();
    const event = slides.match(/<chattimeline in="([^"]+)"[^>]+recorded-before-clear\.png[^>]+out="([^"]+)"/);
    expect(event, 'the pre-clear message should have a bounded playback interval').toBeTruthy();
    expect(Number(event![2]), 'the message should remain until the clear event').toBeGreaterThan(Number(event![1]));
    await assertSafeTraffic();
  });
});
