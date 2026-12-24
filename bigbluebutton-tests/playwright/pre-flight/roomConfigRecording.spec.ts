import { test } from '../core/setup/fixtures';
import { RoomConfigRecording } from './roomConfigRecording';

test.describe.parallel('Recording availability switched at runtime', { tag: '@ci' }, () => {
  test('Recording turned off and back on, in the UI and on the server', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.turnsRecordingOffAndOn(page, { testInfo });
  });
});

// Limits, the running recording and breakout rooms: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Recording availability at runtime: limits and side effects', { tag: '@nightly' }, () => {
  test('Never turns on recording the create did not allow', async ({ browser, context, page }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.neverEnablesRecording(page, { testInfo });
  });

  test('Turned off while recording, the recording stops', async ({ browser, context, page }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.stopsRunningRecording(page, { testInfo });
  });

  test('Keeps a recording the create started and did not let moderators stop', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.keepsLockedAutoStartedRecording(page, { testInfo });
  });

  test('Turned off, a room that records on its own does not start again', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.autoStartStaysOff(page, { testInfo });
  });

  test('Turned off with the confirmation open, the confirmation does not come back', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.closesRecordingConfirmation(page, { testInfo });
  });

  test('Breakout rooms created afterwards neither record on their own nor can be recorded', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const recording = new RoomConfigRecording(browser, context);
    await recording.breakoutRoomsInherit(page, { testInfo });
  });
});
