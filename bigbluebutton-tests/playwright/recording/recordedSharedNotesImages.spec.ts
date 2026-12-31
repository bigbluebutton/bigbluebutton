import { RECORDING_PROCESSING_WAIT_TIME } from '../core/constants';
import { test } from '../core/setup/fixtures';
import { constants as c } from '../parameters/constants';
import { RecordedSharedNotesImages } from './recordedSharedNotesImages';

test.describe('Recorded shared notes images', { tag: '@nightly' }, () => {
  test('Presentation playback and notes.pdf archive text-and-image and image-only notes', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(2 * RECORDING_PROCESSING_WAIT_TIME + 6 * 60000);

    const withText = new RecordedSharedNotesImages(browser, context);
    await withText.initModPage(page, {
      createParameter: c.recordMeeting,
      createClientSettingsOverride: RecordedSharedNotesImages.settings,
      testInfo,
    });
    const textAndImageRecording = await withText.recordSharedNotesWithImage(true);
    await withText.setPlaybackPage(await context.newPage());
    await withText.presentationPlaybackShowsTextAndImage(textAndImageRecording);
    await withText.notesPdfContainsImage(textAndImageRecording, 'text-and-image shared notes');

    const imageOnlyContext = await browser.newContext();
    try {
      const imageOnly = new RecordedSharedNotesImages(browser, imageOnlyContext);
      await imageOnly.initModPage(await imageOnlyContext.newPage(), {
        createParameter: c.recordMeeting,
        createClientSettingsOverride: RecordedSharedNotesImages.settings,
        testInfo,
      });
      const imageOnlyRecording = await imageOnly.recordSharedNotesWithImage(false);
      await imageOnly.setPlaybackPage(await imageOnlyContext.newPage());
      await imageOnly.notesPdfContainsImage(imageOnlyRecording, 'image-only shared notes');
    } finally {
      await imageOnlyContext.close();
    }
  });
});
