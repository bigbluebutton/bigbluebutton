import { test } from '../core/setup/fixtures';
import {
  THRESHOLD_LIMIT_CLIENT_SETTINGS_OVERRIDE,
  TILES_PER_PAGE_CLIENT_SETTINGS_OVERRIDE,
  TilesPerPage,
  WEBCAM_GRID_DISABLED_PARAMETER,
  WEBCAM_USERS,
} from './tilesPerPage';

// docs/docs/testing/release-testing.md#participants-per-page-partially-automated
test.describe.parallel('Participants per page', { tag: '@ci' }, () => {
  test('The grid pages through every participant, by the tiles per page the moderator sets', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    // Six users join in turn, three of them sharing a webcam: 170-200 s on a two-core box.
    test.setTimeout((WEBCAM_USERS + 3) * 40_000 + 60_000);
    const tilesPerPage = new TilesPerPage(browser, context);
    await tilesPerPage.initModPage(page, {
      testInfo,
      createClientSettingsOverride: TILES_PER_PAGE_CLIENT_SETTINGS_OVERRIDE,
    });
    await tilesPerPage.initUserPage(context, { testInfo });
    await tilesPerPage.gridPagesThroughEveryone();
  });

  test('Layout view shows only the tiles per page slider without the webcam grid', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const tilesPerPage = new TilesPerPage(browser, context);
    await tilesPerPage.initModPage(page, { createParameter: WEBCAM_GRID_DISABLED_PARAMETER, testInfo });
    await tilesPerPage.sliderWithoutWebcamGrid();
  });

  test('The slider names the camera cap a pagination threshold sets', async ({ browser, context, page }, testInfo) => {
    const tilesPerPage = new TilesPerPage(browser, context);
    await tilesPerPage.initModPage(page, {
      testInfo,
      createClientSettingsOverride: THRESHOLD_LIMIT_CLIENT_SETTINGS_OVERRIDE,
    });
    await tilesPerPage.initUserPage(context, { testInfo });
    await tilesPerPage.sliderNamesThresholdLimit();
  });
});
