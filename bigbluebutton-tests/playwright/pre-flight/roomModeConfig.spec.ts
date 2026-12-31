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
});
