import { expect, test } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e, playbackElements } from '../core/elements';
import { Page } from '../core/page';
import { pasteSharedNotesImage, SHARED_NOTES_IMAGES_SETTINGS } from '../sharednotes/blocknote/imagePaste';
import { getBlockNoteEditorLocator, startSharedNotesBlockNote } from '../sharednotes/blocknote/util';
import { RecordedMeeting, RecordedPlayback, RECORDING_FORMATS, waitForPublishedRecording } from './recordedPlayback';
import { findPlaybackFormat } from './recording';

const RECORDED_NOTES_TEXT = 'Recorded shared notes image';

function expectPdfImage(pdf: Buffer, description: string): void {
  expect(pdf.subarray(0, 5).toString('latin1'), `${description} should be a PDF`).toBe('%PDF-');
  expect(pdf.toString('latin1'), `${description} should contain a raster image object`).toMatch(/\/Subtype\s*\/Image/);
}

export class RecordedSharedNotesImages extends RecordedPlayback {
  static readonly settings = SHARED_NOTES_IMAGES_SETTINGS;

  async recordSharedNotesWithImage(includeText: boolean): Promise<RecordedMeeting> {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const startedAt = await this.toggleRecording('Pause recording', 'the notes recording should start');
    await startSharedNotesBlockNote(this.modPage);
    const editor = getBlockNoteEditorLocator(this.modPage);
    if (includeText) {
      await editor.click();
      await editor.pressSequentially(RECORDED_NOTES_TEXT);
      await expect(editor, 'the text should be in shared notes before archiving').toContainText(RECORDED_NOTES_TEXT);
    }
    await pasteSharedNotesImage(this.modPage, includeText ? 'recorded-text-and-image.png' : 'recorded-image-only.png');
    const image = this.modPage.page.locator(e.blockNoteImage);
    await expect(image, 'the image should be in shared notes before archiving').toHaveCount(1, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
        message: 'the recorded notes image should decode before the meeting ends',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
    await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    const endedAt = await this.endRecordedMeeting();
    const { recordId, recording } = await waitForPublishedRecording(this.modPage.page, this.modPage.meetingId, [
      'notes',
    ]);
    return {
      meetingId: this.modPage.meetingId,
      recordId,
      recording,
      recordedSeconds: (endedAt - startedAt) / 1000,
      marks: {},
    };
  }

  async presentationPlaybackShowsTextAndImage(recorded: RecordedMeeting): Promise<void> {
    const url = findPlaybackFormat(recorded.recording, 'presentation')?.url?.[0];
    expect(url, 'the recording should publish presentation playback').toBeTruthy();
    const response = await this.playbackPage.page.goto(url!);
    expect(response?.ok(), 'the presentation playback should be accessible').toBeTruthy();
    const notes = this.playbackPage.page.locator(playbackElements.notesContentArea);
    if (!(await notes.isVisible())) {
      await this.playbackPage.page
        .locator(playbackElements.applicationControlButton)
        .filter({ has: this.playbackPage.page.locator('span.icon-notes') })
        .click();
    }
    await expect(notes, 'the presentation playback should open its shared notes panel').toBeVisible({
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
    await expect(notes, 'the presentation playback should show the recorded text').toContainText(RECORDED_NOTES_TEXT);
    const image = notes.locator('img');
    await expect(image, 'the presentation playback should show the recorded image').toHaveCount(1);
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
        message: 'the presentation playback image should decode',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(0);
  }

  async notesPdfContainsImage(recorded: RecordedMeeting, description: string): Promise<void> {
    test.skip(!RECORDING_FORMATS.includes('notes'), 'RECORDING_FORMATS does not list the notes format');
    const url = findPlaybackFormat(recorded.recording, 'notes')?.url?.[0];
    expect(url, `${description} should publish notes.pdf`).toBeTruthy();
    const response = await this.playbackPage.page.request.get(url!);
    expect(response.ok(), `${description} notes.pdf should be retrievable`).toBeTruthy();
    expectPdfImage(await response.body(), `${description} notes.pdf`);
  }

  async setPlaybackPage(page: import('@playwright/test').Page): Promise<void> {
    this.playbackPage = new Page(this.browser, page);
  }
}
