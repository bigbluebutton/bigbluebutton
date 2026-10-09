import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME, RECORDING_PROCESSING_WAIT_TIME } from '../core/constants';
import { linkIssue } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { constants as c } from '../parameters/constants';
import {
  LIVE_CAPTION_LOCALE,
  playbackCaptionLocales,
  playbackCaptionText,
  RecordedPlayback,
  textTracks,
  uploadTextTrack,
} from './recordedPlayback';

const liveCaption = 'recorded live caption';
const uploaded = 'uploaded caption track';

test.describe('Uploaded caption track', { tag: '@nightly' }, () => {
  test('An uploaded caption track is published next to the live captions', async ({ browser, context, page }) => {
    linkIssue(26036);
    test.setTimeout(RECORDING_PROCESSING_WAIT_TIME + 2 * ELEMENT_WAIT_LONGER_TIME + 3 * 60000);
    const recording = new RecordedPlayback(browser, context);
    await recording.initModPage(page, { createParameter: c.recordMeeting, shouldCloseAudioModal: false });
    const { recordId } = await recording.recordMeetingWithLiveCaption(liveCaption);

    const response = await uploadTextTrack(
      recordId,
      'captions',
      'de-DE',
      'Deutsch',
      `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n${uploaded}\n`,
    );
    expect(response, 'the upload should be accepted').toContain('upload_text_track_success');

    // rap-caption-inbox converts the upload and adds it to the recording's tracks...
    await expect
      .poll(async () => (await textTracks(recordId)).map((track) => `${track.lang} ${track.source}`).sort(), {
        message: 'getRecordingTextTracks should list the live and the uploaded track',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual(['de-DE upload', `${LIVE_CAPTION_LOCALE} live`]);
    // ...and the presentation playback offers it next to the live captions
    await expect
      .poll(() => playbackCaptionLocales(recordId).catch(() => []), {
        message: 'the presentation playback should offer the uploaded and the live track',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual(['de-DE', LIVE_CAPTION_LOCALE].sort());
    expect(await playbackCaptionText(recordId, 'de-DE'), 'the playback should have the uploaded text').toBe(uploaded);
    expect(await playbackCaptionText(recordId, LIVE_CAPTION_LOCALE), 'the playback should keep the live caption').toBe(
      `Moderator: ${liveCaption}`,
    );
  });
});
