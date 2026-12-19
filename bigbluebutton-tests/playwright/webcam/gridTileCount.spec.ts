import { test } from '../core/setup/fixtures';
import {
  BOT_LABEL_SETTINGS,
  FOUR_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE,
  GEOMETRY_CLIENT_SETTINGS_OVERRIDE,
  GridTileCount,
  LOCKED_VIEWER_CLIENT_SETTINGS_OVERRIDE,
  LOCKED_VIEWER_CREATE_PARAMETER,
  MAX_GRID_SIZE,
  PAGINATION_CLIENT_SETTINGS_OVERRIDE,
  ROOMY_GRID_CLIENT_SETTINGS_OVERRIDE,
  SMALL_GRID_SETTINGS,
  THREE_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE,
  USER_LIST_LOCK_CREATE_PARAMETER,
  WEBCAMS_OFF_CLIENT_SETTINGS_OVERRIDE,
} from './gridTileCount';

// Regression test for issue 25073 (backport of PR 25103):
// "Unified Layout: tile count plus aggregated users does not match total participant count".
//
// Each scenario provisions a small grid size per meeting through the
// clientSettingsOverride create module, so the overflow path can be exercised
// with a practical number of webcams. (The issue's own reproduction likewise
// required a custom pagination config.) The server must allow that module
// (allowOverrideClientSettingsOnCreateCall=true); Page.init fails with the
// remedy otherwise. When the effective grid size is larger than MAX_GRID_SIZE
// the test is skipped.
test.describe('Grid layout participant tile count', { tag: '@ci' }, () => {
  test('tile count plus aggregated overflow equals total participants', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const gridTileCount = new GridTileCount(browser, context);
    await gridTileCount.initModPage(page, {
      testInfo,
      createClientSettingsOverride: PAGINATION_CLIENT_SETTINGS_OVERRIDE,
    });

    const gridSize = await gridTileCount.getConfiguredGridSize();
    test.skip(
      !Number.isFinite(gridSize) || gridSize < 1 || gridSize > MAX_GRID_SIZE,
      `requires public.kurento.pagination.desktopGridSizes <= ${MAX_GRID_SIZE} ` +
        `to exercise the overflow path with a practical number of webcams (configured: ${gridSize})`,
    );

    // The test joins gridSize + 1 webcam users sequentially, so the timeout has to
    // scale with the grid size (the default would be too short for large grids).
    test.setTimeout((gridSize + 2) * 25_000 + 60_000);

    await gridTileCount.checkTileCountMatchesParticipants(gridSize);
  });

  // Regression: the overflow tile must never consume a camera slot (grid grows
  // to the page instead), its count must reflect the actually-hidden users, and
  // pagination must reach every camera, ie no camera stranded across pages.
  test('overflow tile never hides a camera and pagination reaches every camera', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const gridTileCount = new GridTileCount(browser, context);
    await gridTileCount.initModPage(page, {
      testInfo,
      createClientSettingsOverride: PAGINATION_CLIENT_SETTINGS_OVERRIDE,
    });

    const gridSize = await gridTileCount.getConfiguredGridSize();
    test.skip(
      !Number.isFinite(gridSize) || gridSize < 1 || gridSize > MAX_GRID_SIZE,
      `requires public.kurento.pagination.desktopGridSizes <= ${MAX_GRID_SIZE} ` +
        `to exercise the overflow path with a practical number of webcams (configured: ${gridSize})`,
    );

    // Encodes "page size == grid size" (full-camera first page + a second
    // page), provisioned above; the guard reads the effective settings.
    const pageSize = await gridTileCount.getEffectiveModeratorPageSize(gridSize + 2);
    test.skip(
      pageSize !== gridSize,
      `effective moderator page size (${pageSize}) must equal the grid size (${gridSize}) - ` +
        'configure a matching paginationThresholds entry',
    );

    test.setTimeout((gridSize + 2) * 25_000 + 60_000);

    await gridTileCount.checkCameraPrecedenceAcrossPages(gridSize);
  });

  // Regression: the overflow tile mounting on an otherwise unchanged grid (a
  // camera-less late join) must trigger a grid-template recompute; a stale
  // template squashes the tile into an implicit auto-height row. Provisions
  // the smallest grid (2) that exercises the mechanism to keep CI cost down.
  test('overflow tile keeps camera-cell geometry when appearing on a static grid', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const gridTileCount = new GridTileCount(browser, context);
    await gridTileCount.initModPage(page, {
      testInfo,
      createClientSettingsOverride: GEOMETRY_CLIENT_SETTINGS_OVERRIDE,
    });

    const gridSize = await gridTileCount.getConfiguredGridSize();
    test.skip(
      !Number.isFinite(gridSize) || gridSize < 1 || gridSize > MAX_GRID_SIZE,
      `requires public.kurento.pagination.desktopGridSizes <= ${MAX_GRID_SIZE} ` +
        `to exercise the overflow path with a practical number of webcams (configured: ${gridSize})`,
    );

    test.setTimeout((gridSize + 2) * 25_000 + 60_000);

    await gridTileCount.checkOverflowTileGeometryOnLateJoin(gridSize);
  });
});

// Regression tests for issue 25826. A bot without a camera must not count as a hidden grid user.
test.describe('Grid layout with bots', { tag: '@ci' }, () => {
  test('a bot joining and leaving does not replace the moderator avatar', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, { testInfo, clientSettingsOverrides: BOT_LABEL_SETTINGS });
    await grid.checkModeratorAvatarWithBot();
  });

  test('a bot without a camera does not add an overflow tile beside the moderator camera', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, { testInfo, clientSettingsOverrides: BOT_LABEL_SETTINGS });
    await grid.checkModeratorCameraWithBot();
  });

  test(
    'a bot joining and leaving does not change the hidden human count',
    { tag: '@nightly' },
    async ({ browser, context, page }, testInfo) => {
      const grid = new GridTileCount(browser, context);
      await grid.initModPage(page, { testInfo, clientSettingsOverrides: SMALL_GRID_SETTINGS });
      await grid.checkHumanOverflowWithBot();
    },
  );

  test('a bot camera is reachable across pages and stops counting when its camera stops', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, { testInfo, clientSettingsOverrides: SMALL_GRID_SETTINGS });
    await grid.checkBotCameraAcrossPages();
  });
});

// A locked viewer who can't see other viewers' webcams gets neither their cameras nor
// their avatars in the grid.
test.describe('Grid layout with locked viewers', { tag: '@ci' }, () => {
  test("a viewer who can't see other viewers' webcams sees only moderators in the grid", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(4 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, {
      testInfo,
      createParameter: LOCKED_VIEWER_CREATE_PARAMETER,
      createClientSettingsOverride: LOCKED_VIEWER_CLIENT_SETTINGS_OVERRIDE,
    });
    await grid.checkLockedViewerGrid();
  });
});

// The overflow tile must not take the viewer's own avatar while the grid has room, nor
// leave the viewer out when a lock drops them from the users query.
test.describe("Grid layout keeps the viewer's own avatar", { tag: '@ci' }, () => {
  test("with other participants' webcams off, the overflow tile takes a free slot", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, { testInfo, createClientSettingsOverride: WEBCAMS_OFF_CLIENT_SETTINGS_OVERRIDE });
    await grid.checkOwnAvatarWithWebcamsOff();
  });

  test("a speaker's audio-only tile counts once with other participants' webcams off", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, { testInfo, createClientSettingsOverride: WEBCAMS_OFF_CLIENT_SETTINGS_OVERRIDE });
    await grid.checkOverflowCountWithSpeakerAndWebcamsOff();
  });

  test("a viewer who can't see other viewers' webcams keeps their avatar beside the overflow tile", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, {
      testInfo,
      createParameter: LOCKED_VIEWER_CREATE_PARAMETER,
      createClientSettingsOverride: ROOMY_GRID_CLIENT_SETTINGS_OVERRIDE,
    });
    await grid.checkOwnAvatarUnderWebcamLock();
  });

  test("a viewer who can't see other participants in the user list keeps their avatar", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, {
      testInfo,
      createParameter: USER_LIST_LOCK_CREATE_PARAMETER,
      createClientSettingsOverride: THREE_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE,
    });
    await grid.checkOwnAvatarUnderUserListLock();
  });

  test("a viewer who can't see other viewers' webcams sees a moderator's audio-only tile", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, {
      testInfo,
      createParameter: LOCKED_VIEWER_CREATE_PARAMETER,
      createClientSettingsOverride: ROOMY_GRID_CLIENT_SETTINGS_OVERRIDE,
    });
    await grid.checkModeratorSpeakerUnderWebcamLock();
  });

  test("other viewers' webcams count in the overflow tile under the user-list lock", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(3 * 60_000);
    const grid = new GridTileCount(browser, context);
    await grid.initModPage(page, {
      testInfo,
      createParameter: USER_LIST_LOCK_CREATE_PARAMETER,
      createClientSettingsOverride: FOUR_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE,
    });
    await grid.checkOverflowUnderUserListLockWithViewerWebcams();
  });
});
