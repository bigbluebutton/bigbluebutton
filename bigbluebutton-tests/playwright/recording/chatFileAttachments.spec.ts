import { expect } from '@playwright/test';

import { choose, png, send } from '../chat/attachments';
import { allChatAttachmentsEnabled, fileAttachments } from '../chat/fileAttachments';
import { openPublicChat } from '../chat/util';
import { ELEMENT_WAIT_LONGER_TIME, RECORDING_PROCESSING_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { constants as c } from '../parameters/constants';
import { ChatAttachmentsRecording } from './chatAttachments';
import { RecordedMeeting, waitForPublishedRecording } from './recordedPlayback';

const firstImage = 'recorded-file-first.png';
const secondImage = 'recorded-file-second.png';
const pdfName = 'recorded-report.pdf';
const messageText = 'mixed recorded attachments';

class ChatFileAttachmentsRecording extends ChatAttachmentsRecording {
  async recordFileAttachments(): Promise<RecordedMeeting> {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await openPublicChat(this.modPage);
    const startedAt = await this.toggleRecording('Pause recording', 'the recording should start');
    await choose(this.modPage.page, [png(firstImage), png(secondImage), { ...fileAttachments[0], name: pdfName }]);
    await send(this.modPage.page, messageText);
    await this.modPage.page.waitForTimeout(2000);
    const endedAt = await this.endRecordedMeeting();
    const { recordId, recording } = await waitForPublishedRecording(this.modPage.page, this.modPage.meetingId, [
      'video',
    ]);
    return {
      meetingId: this.modPage.meetingId,
      recordId,
      recording,
      recordedSeconds: (endedAt - startedAt) / 1000,
      marks: {},
    };
  }
}

test.describe('Recorded chat file attachments', { tag: '@nightly' }, () => {
  let recorded: RecordedMeeting;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(RECORDING_PROCESSING_WAIT_TIME + 3 * 60000);
    const context = await browser.newContext();
    const page = await context.newPage();
    const recording = new ChatFileAttachmentsRecording(browser, context);
    await recording.initModPage(page, {
      createParameter: c.recordMeeting,
      createClientSettingsOverride: allChatAttachmentsEnabled,
    });
    await recording.initUserPage(context);
    recorded = await recording.recordFileAttachments();
    await context.close();
  });

  test.beforeEach(() => {
    test.info().annotations.push({
      type: 'recording',
      description: JSON.stringify({ recordId: recorded.recordId }),
    });
  });

  (['presentation', 'video'] as const).forEach((format) => {
    test(`downloads the PDF by display name in ${format} playback`, async ({ browser, context, page }) => {
      const recording = new ChatFileAttachmentsRecording(browser, context);
      recording.playbackPage = new Page(browser, page);
      await recording.openFormat(recorded, format);
      const link = page.locator(`#chat a[download="${pdfName}"]`);
      await expect(link).toBeAttached({ timeout: ELEMENT_WAIT_LONGER_TIME });
      const download = page.waitForEvent('download');
      await link.evaluate((element: HTMLAnchorElement) => element.click());
      expect((await download).suggestedFilename()).toBe(pdfName);
    });
  });

  test('keeps images, file link and text in order in both formats', async ({ browser, context, page }) => {
    const recording = new ChatFileAttachmentsRecording(browser, context);
    recording.playbackPage = new Page(browser, page);
    for (const format of ['presentation', 'video'] as const) {
      await recording.openFormat(recorded, format);
      const ordered = await page.locator('#chat').evaluate(
        (chat, values) => {
          const first = chat.querySelector(`img[alt="${values.firstImage}"]`);
          const second = chat.querySelector(`img[alt="${values.secondImage}"]`);
          const file = chat.querySelector(`a[download="${values.pdfName}"]`);
          if (
            !first ||
            !second ||
            !file ||
            first.parentNode !== second.parentNode ||
            second.parentNode !== file.parentNode
          ) {
            return false;
          }
          const siblings = Array.from(file.parentNode!.childNodes);
          const text = siblings.find((node) => node.textContent?.includes(values.text));
          return (
            Boolean(text) &&
            siblings.indexOf(first) < siblings.indexOf(second) &&
            siblings.indexOf(second) < siblings.indexOf(file) &&
            siblings.indexOf(file) < siblings.indexOf(text!)
          );
        },
        { firstImage, secondImage, pdfName, text: messageText },
      );
      expect(ordered, `${format} should keep images, the PDF and text in order`).toBe(true);
    }
  });
});
