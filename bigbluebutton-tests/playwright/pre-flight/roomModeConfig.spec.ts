import { test } from '../core/setup/fixtures';
import { RoomModeConfig } from './roomModeConfig';

test.describe.parallel('Room modes declared in the settings', { tag: '@ci' }, () => {
  test('Lists, applies and names the declared modes, without the broken ones', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.usesDeclaredModes(page, { testInfo });
  });
});

// Edge cases: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Room modes declared in the settings: edge cases', { tag: '@nightly' }, () => {
  test('No panel and no tab when every mode is turned off', async ({ browser, context, page }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.hidesPanelWithoutModes(page, { testInfo });
  });

  test('Media locks reach the viewers in the room and come back on a switch', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.locksViewersInTheRoom(page, { testInfo });
  });

  test('Media locks apply as edited in the pre-flight', async ({ browser, context, page }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.appliesMediaLocksAsEdited(page, { testInfo });
  });

  test('No media locks in a room with lock settings disabled', async ({ browser, context, page }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.leavesMediaLocksOutWhenDisabled(page, { testInfo });
  });

  test('A tapped mode shows its summary on a phone with four modes', async ({ browser, context, page }, testInfo) => {
    const config = new RoomModeConfig(browser, context);
    await config.showsSummaryOfPickWithFourModes(page, { testInfo });
  });
});
