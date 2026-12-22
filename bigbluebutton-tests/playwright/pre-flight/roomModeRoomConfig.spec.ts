import { test } from '../core/setup/fixtures';
import { RoomModeRoomConfig } from './roomModeRoomConfig';

test.describe.parallel('Room features in the room modes', { tag: '@ci' }, () => {
  test('Features turned off in the pre-flight are applied once the room starts', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomConfig = new RoomModeRoomConfig(browser, context);
    await roomConfig.appliesFeaturesFromPreFlight(page, { testInfo });
  });
});

// Out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Room features in the room modes: limits and the tab', { tag: '@nightly' }, () => {
  test('Features turned off at create are not offered', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomModeRoomConfig(browser, context);
    await roomConfig.hidesFeaturesOffAtCreate(page, { testInfo });
  });

  test('Recording switch is not offered in a room that records on its own', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomConfig = new RoomModeRoomConfig(browser, context);
    await roomConfig.hidesRecordingWithAutoStart(page, { testInfo });
  });

  test('A feature is turned off and on again from the room modes tab', async ({ browser, context, page }, testInfo) => {
    const roomConfig = new RoomModeRoomConfig(browser, context);
    await roomConfig.switchesFeatureFromTab(page, { testInfo });
  });
});
