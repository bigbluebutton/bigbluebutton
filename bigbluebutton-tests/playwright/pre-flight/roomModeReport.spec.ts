import { test } from '../core/setup/fixtures';
import { RoomModeReport } from './roomModeReport';

test.describe.parallel("Room mode recorded in the meeting's events", { tag: '@ci' }, () => {
  test('Every apply of a mode is recorded once, with its settings', async ({ browser, context, page }, testInfo) => {
    const report = new RoomModeReport(browser, context);
    await report.recordsEveryApply(page, { testInfo });
  });

  test('A room created with room modes or the pre-flight disabled refuses a mode and records none', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    // Two rooms, each joined and watched for a while: twice a single room's time.
    test.setTimeout(2 * 3 * 60 * 1000);
    const report = new RoomModeReport(browser, context);
    await report.refusesModeWhenCreateDisablesIt(page, { testInfo });
  });

  test('A second claim on a room with no mode changes and records nothing', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const report = new RoomModeReport(browser, context);
    await report.recordsOnlyTheWinningClaim(page, { testInfo });
  });
});

// Fault injection, races and edge cases: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel("Room mode recorded in the meeting's events: kept as it is", { tag: '@nightly' }, () => {
  test('The record stays as it is through a reload, a second moderator and the end', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const report = new RoomModeReport(browser, context);
    await report.keepsTheRecordAsItIs(page, { testInfo });
  });

  test('A second claim for the mode in use changes and records nothing', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const report = new RoomModeReport(browser, context);
    await report.recordsOnlyTheWinningClaim(page, { testInfo }, 'class');
  });
});
