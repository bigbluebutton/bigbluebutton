import { test } from '../core/setup/fixtures';
import { RoomConfigSwitch } from './roomConfig';

test.describe.parallel('Runtime feature switch', { tag: '@ci' }, () => {
  test('Features turned off and back on, in the UI and on the server', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.turnsFeaturesOffAndOn(page, { testInfo });
  });

  test('Never turns on a feature the create turned off', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.neverEnablesWhatCreateDisabled(page, { testInfo });
  });

  test('Refuses a viewer and anything outside its keys', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.refusesViewerAndInvalidInput(page, { testInfo });
  });
});

// Side effects, breakout rooms and the recorded event: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Runtime feature switch: side effects and inheritance', { tag: '@nightly' }, () => {
  test('Raise hand turned off lowers every raised hand', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.lowersRaisedHands(page, { testInfo });
  });

  test('Polls turned off let a running poll go on until it ends', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.keepsRunningPoll(page, { testInfo });
  });

  test('Polls turned off close the poll creation form', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.closesPollCreation(page, { testInfo });
  });

  test('Quizzes turned off turn an open quiz draft into a poll', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.quizDraftBecomesPoll(page, { testInfo });
  });

  test('Quizzes turned off keep regular polls', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.quizzesOffKeepsPolls(page, { testInfo });
  });

  test('Breakout rooms created afterwards inherit it and cannot change it', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.breakoutRoomsInherit(page, { testInfo });
  });

  test('Virtual backgrounds turned off stop the active one and leave the pre-flight', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.virtualBackgroundsOff(page, { testInfo });
  });

  test('Virtual backgrounds turned off leave the webcam preview', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.virtualBackgroundsOffInPreview(page, { testInfo });
  });

  test('A room created with room modes or the pre-flight disabled keeps its features', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.refusedWhenRoomModesDisabled(page, { testInfo });
  });

  test('Recorded as it happens, with the room mode re-applied', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomConfigSwitch(browser, context);
    await roomConfig.recordedWithRoomMode(page, { testInfo });
  });
});
