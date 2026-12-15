import { expect, Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { ClientSettingsOverrides, Page } from '../core/page';
import { constants as c } from '../parameters/constants';
import { MultiUsers } from '../user/multiusers';

// Above this grid size, exceeding the grid would require too many simultaneous
// webcams to be practical in CI. The environment under test must therefore set
// public.kurento.pagination.desktopGridSizes to a small value (the issue's own
// reproduction also required a custom pagination config). It can be raised via
// GRID_TILE_COUNT_MAX_GRID_SIZE on a host with enough capacity to run the exact
// pagination config from the issue (e.g. 24).
export const MAX_GRID_SIZE = Number(process.env.GRID_TILE_COUNT_MAX_GRID_SIZE) || 8;

export const TARGET_GRID_SIZE = 4;

// Pagination config these scenarios encode, provisioned per meeting through the
// clientSettingsOverride create module (createClientSettingsOverride in Page.init,
// which fails the test with the remedy when the server ignored it).
export const PAGINATION_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: {
      pagination: {
        desktopGridSizes: { moderator: TARGET_GRID_SIZE, viewer: TARGET_GRID_SIZE },
      },
      paginationThresholds: {
        enabled: true,
        thresholds: [
          {
            users: TARGET_GRID_SIZE,
            desktopPageSizes: { moderator: TARGET_GRID_SIZE, viewer: TARGET_GRID_SIZE },
          },
        ],
      },
    },
  },
};

// The geometry scenario is grid-size-agnostic, so it provisions the smallest
// grid that exercises the mechanism: 3 participants instead of 5.
export const GEOMETRY_GRID_SIZE = 2;

export const GEOMETRY_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: {
      pagination: {
        desktopGridSizes: { moderator: GEOMETRY_GRID_SIZE, viewer: GEOMETRY_GRID_SIZE },
      },
    },
  },
};

export const BOT_LABEL_SETTINGS: ClientSettingsOverrides = {
  public: { user: { label: { bot: true } } },
};

export const SMALL_GRID_SETTINGS: ClientSettingsOverrides = {
  public: {
    user: { label: { bot: true } },
    app: { defaultSettings: { application: { paginationEnabled: true } } },
    kurento: {
      cameraSortingModes: { partitionPrivilegedStreams: false },
      pagination: {
        desktopGridSizes: { moderator: 2, viewer: 2 },
        desktopPageSizes: { moderator: 2, viewer: 2 },
      },
      paginationThresholds: { enabled: false },
    },
  },
};

// "See other viewers' webcams" off for viewers locked on join. A grid larger than the
// meeting keeps every participant on a moderator's first page.
export const LOCKED_VIEWER_CREATE_PARAMETER = 'webcamsOnlyForModerator=true&lockSettingsLockOnJoin=true';

export const LOCKED_VIEWER_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: {
      pagination: {
        desktopGridSizes: { moderator: 8, viewer: 8 },
      },
      paginationThresholds: { enabled: false },
    },
  },
};

// A grid with room for everyone in the own-avatar scenarios, with audio-only tiles on.
const ROOMY_GRID_SETTINGS = {
  kurento: {
    pagination: { desktopGridSizes: { moderator: 8, viewer: 8 } },
    paginationThresholds: { enabled: false },
    cameraSortingModes: { showAudioOnlyOnFirstPage: true },
  },
};

export const ROOMY_GRID_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: ROOMY_GRID_SETTINGS,
};

// Data savings: "Enable other participants webcams" off. Audio-only tiles on, for a speaker.
export const WEBCAMS_OFF_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: { ...ROOMY_GRID_SETTINGS.kurento, cameraSortingModes: { showAudioOnlyOnFirstPage: true } },
    app: { defaultSettings: { dataSaving: { viewParticipantsWebcams: false } } },
  },
};

// Three slots: a camera and two avatars fill the grid.
export const THREE_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: {
      pagination: { desktopGridSizes: { moderator: 3, viewer: 3 } },
      paginationThresholds: { enabled: false },
    },
  },
};

// Four slots: two webcams and two avatars fill the grid.
export const FOUR_SLOT_GRID_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    kurento: {
      pagination: { desktopGridSizes: { moderator: 4, viewer: 4 } },
      paginationThresholds: { enabled: false },
    },
  },
};

export const USER_LIST_LOCK_CREATE_PARAMETER = `${c.lockSettingsHideUserList}&lockSettingsLockOnJoin=true`;

async function shareCamera(participant: Page): Promise<void> {
  expect(participant.settings?.webcamSharingEnabled, 'the test requires webcam sharing').toBe(true);
  await participant.shareWebcam();
}

// The grid's tiles, by user name and type, and the overflow tile's count when it shows.
async function readGridState(page: PlaywrightPage) {
  const videoList = page.locator(e.webcamVideoList);
  const tiles = await videoList.locator(e.webcamVideoItem).evaluateAll((items) =>
    items.map((item) => ({
      name: item.getAttribute('data-user-name'),
      type: item.getAttribute('data-video-type'),
    })),
  );
  const overflowCounts = await videoList
    .locator(e.overflowTile)
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-overflow-count')));
  return { tiles, overflowCounts };
}

// Stream tiles (camera or audio-only) and avatars by name, and "+N" (0 without the tile).
async function gridSummary(page: PlaywrightPage) {
  const { tiles, overflowCounts } = await readGridState(page);
  const names = (type: string) =>
    tiles
      .filter((tile) => tile.type === type)
      .map((tile) => tile.name ?? '')
      .sort();
  return { streams: names('stream'), avatars: names('grid'), overflow: Number(overflowCounts[0] ?? 0) };
}

// Gives the grid the whole area, as openGrid does for the moderator.
async function minimizePresentation(participant: Page): Promise<void> {
  await participant.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
  await participant.waitAndClick(e.minimizePresentation);
  await participant.hasElement(e.restorePresentation, 'should minimize the presentation');
}

export class GridTileCount extends MultiUsers {
  // Reads the effective grid size delivered to the client through meetingClientSettings.
  async getConfiguredGridSize(): Promise<number> {
    return this.modPage.page.evaluate(() => {
      // @ts-ignore - injected on window by the client at runtime
      const sizes = window.meetingClientSettings?.public?.kurento?.pagination?.desktopGridSizes;
      return Number(sizes?.viewer ?? sizes?.moderator);
    });
  }

  // Reproduces issue 25073: in the grid (video focus) layout, when the number of
  // webcams exceeds the grid size, the sum of the visible tiles and the aggregated
  // "+N" overflow tile must equal the total number of participants, and the number
  // of visible tiles must never exceed the configured grid size.
  async checkTileCountMatchesParticipants(gridSize: number): Promise<void> {
    // One webcam more than the grid size guarantees the overflow tile appears.
    const webcamUsers = gridSize + 1;
    const totalParticipants = webcamUsers + 1; // + the moderator (observer, no webcam)

    const viewers: Page[] = [];
    for (let i = 0; i < webcamUsers; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const viewerPage = await this.context.newPage();
      const viewer = new Page(this.browser, viewerPage, this.modPage.testInfo);
      // eslint-disable-next-line no-await-in-loop
      await viewer.init(false, {
        fullName: `Attendee${i + 1}`,
        meetingId: this.modPage.meetingId,
      });
      // eslint-disable-next-line no-await-in-loop
      await viewer.shareWebcam({ shouldConfirmSharing: true });
      viewers.push(viewer);
    }

    // Grid mode in this client (Unified Layout) = minimizing the presentation,
    // which renders every participant as a tile.
    await this.modPage.waitAndClick(e.minimizePresentation);

    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(
      overflowTile,
      'the aggregated overflow tile should appear when webcams exceed the grid size',
    ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });

    const visibleTiles = await videoList.locator(e.webcamVideoItem).count();
    const overflowCount = Number(await overflowTile.getAttribute('data-overflow-count'));

    // Core invariant from the bug report: visible tiles + aggregated users === total participants.
    expect(
      visibleTiles + overflowCount,
      `visible tiles (${visibleTiles}) plus aggregated overflow (${overflowCount}) ` +
        `should equal the ${totalParticipants} participants`,
    ).toBe(totalParticipants);

    // The grid must never render more tiles than its configured size.
    expect(
      visibleTiles,
      `visible tiles (${visibleTiles}) should not exceed the grid size (${gridSize})`,
    ).toBeLessThanOrEqual(gridSize);
  }

  // Effective moderator page size for a given user count, mirroring the
  // client's threshold resolution: paginationThresholds (when enabled)
  // override the base desktopPageSizes once the user count reaches them.
  async getEffectiveModeratorPageSize(userCount: number): Promise<number> {
    return this.modPage.page.evaluate((count) => {
      // @ts-ignore - injected on window by the client at runtime
      const pagination = window.meetingClientSettings?.public?.kurento?.pagination;
      // @ts-ignore - injected on window by the client at runtime
      const thresholdsConf = window.meetingClientSettings?.public?.kurento?.paginationThresholds;
      let size = Number(pagination?.desktopPageSizes?.moderator ?? 0);
      if (thresholdsConf?.enabled && Array.isArray(thresholdsConf.thresholds)) {
        const applicable = thresholdsConf.thresholds
          .filter((t: { users: number }) => t.users <= count)
          .sort((a: { users: number }, b: { users: number }) => b.users - a.users)[0];
        if (applicable?.desktopPageSizes?.moderator != null) {
          size = Number(applicable.desktopPageSizes.moderator);
        }
      }
      return size;
    }, userCount);
  }

  // Regression for the grid-mode camera-precedence bug: the "+N" overflow tile
  // must never consume a camera's slot (a full page of cameras stays fully
  // visible, ie "grid == page"), the aggregated count must reflect the users
  // actually hidden, and page navigation must reach every active camera (no
  // camera may be unreachable on all pages).
  async checkCameraPrecedenceAcrossPages(gridSize: number): Promise<void> {
    // One camera more than the page size forces both a full-camera first page
    // and a second page.
    const webcamUsers = gridSize + 1;
    const totalParticipants = webcamUsers + 1; // + the moderator (observer, no webcam)
    const expectedNames: string[] = [];

    for (let i = 0; i < webcamUsers; i += 1) {
      const name = `Attendee${i + 1}`;
      // eslint-disable-next-line no-await-in-loop
      const viewerPage = await this.context.newPage();
      const viewer = new Page(this.browser, viewerPage, this.modPage.testInfo);
      // eslint-disable-next-line no-await-in-loop
      await viewer.init(false, {
        fullName: name,
        meetingId: this.modPage.meetingId,
      });
      // eslint-disable-next-line no-await-in-loop
      await viewer.shareWebcam({ shouldConfirmSharing: true });
      expectedNames.push(name);
    }

    // Grid mode in this client (Unified Layout) = minimizing the presentation.
    await this.modPage.waitAndClick(e.minimizePresentation);

    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(overflowTile, 'the aggregated overflow tile should appear (hidden users exist)').toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    const cameraTiles = videoList.locator(e.webcamStreamItem);

    // Camera precedence: the first page holds pageSize (== grid size here)
    // cameras, and the overflow tile must not have eaten one of them.
    await expect(
      cameraTiles,
      `a full page of ${gridSize} cameras must stay visible, ie the overflow tile must not consume a camera slot`,
    ).toHaveCount(gridSize, { timeout: ELEMENT_WAIT_LONGER_TIME });

    // Truthful aggregation: hidden users = participants − visible cameras
    // (no avatar was replaced, so no +1 correction applies).
    const overflowCount = Number(await overflowTile.getAttribute('data-overflow-count'));
    expect(
      overflowCount,
      `the overflow tile should count exactly the hidden users (${totalParticipants} − ${gridSize} visible cameras)`,
    ).toBe(totalParticipants - gridSize);

    // Geometry: the tile occupies a regular grid cell. A stale grid template
    // (not recomputed for the extra tile) drops it into an implicit auto-height
    // row, rendering it as a thin strip instead of a camera-sized cell.
    const tileBox = await overflowTile.boundingBox();
    const cameraBox = await cameraTiles.first().boundingBox();
    expect(tileBox, 'the overflow tile must have a bounding box').not.toBeNull();
    expect(cameraBox, 'camera tiles must have a bounding box').not.toBeNull();
    expect(
      Math.abs((tileBox?.height ?? 0) - (cameraBox?.height ?? 1)),
      `the overflow tile (${tileBox?.height}px) must be as tall as a camera cell (${cameraBox?.height}px)`,
    ).toBeLessThanOrEqual(2);

    // Reachability: every camera must be visible on some page.
    const cameraNames = async () =>
      cameraTiles.evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('data-user-name') ?? ''));
    const seenNames = new Set<string>(await cameraNames());
    const page1Signature = [...seenNames].sort().join('|');

    await this.modPage.waitAndClick(e.nextPageVideoPagination);
    await expect
      .poll(async () => (await cameraNames()).sort().join('|'), {
        message: 'navigating to the next page should change the visible cameras',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .not.toBe(page1Signature);

    (await cameraNames()).forEach((name) => seenNames.add(name));
    expectedNames.forEach((name) => {
      expect(seenNames.has(name), `camera of ${name} must be reachable on some page (no camera may be stranded)`).toBe(
        true,
      );
    });
  }

  // Regression for the squashed overflow tile: when the tile mounts on an
  // otherwise unchanged grid (a user joins without a camera, so no stream or
  // dock resize accompanies it), the grid template must be recomputed for the
  // extra tile; a stale template drops it into an implicit auto-height row.
  async checkOverflowTileGeometryOnLateJoin(gridSize: number): Promise<void> {
    // Everyone on the grid has a camera: moderator + (gridSize - 1) attendees.
    await this.modPage.shareWebcam();
    for (let i = 0; i < gridSize - 1; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const viewerPage = await this.context.newPage();
      const viewer = new Page(this.browser, viewerPage, this.modPage.testInfo);
      // eslint-disable-next-line no-await-in-loop
      await viewer.init(false, {
        fullName: `Attendee${i + 1}`,
        meetingId: this.modPage.meetingId,
      });
      // eslint-disable-next-line no-await-in-loop
      await viewer.shareWebcam({ shouldConfirmSharing: true });
    }

    // Grid mode with a full page of cameras and no hidden users: no tile yet.
    await this.modPage.waitAndClick(e.minimizePresentation);
    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const overflowTile = videoList.locator(e.overflowTile);
    const cameraTiles = videoList.locator(e.webcamStreamItem);
    await expect(cameraTiles, `all ${gridSize} cameras should be on the grid before the late join`).toHaveCount(
      gridSize,
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );
    await expect(overflowTile, 'no overflow tile while nobody is hidden').toBeHidden();

    // A user joins WITHOUT a camera: the tile mounts with no stream change.
    const lateViewerPage = await this.context.newPage();
    const lateViewer = new Page(this.browser, lateViewerPage, this.modPage.testInfo);
    await lateViewer.init(false, {
      fullName: 'LateJoiner',
      meetingId: this.modPage.meetingId,
    });
    await expect(overflowTile, 'the overflow tile should appear for the camera-less late joiner').toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    // The tile must occupy a regular, camera-sized grid cell.
    const tileBox = await overflowTile.boundingBox();
    const cameraBox = await cameraTiles.first().boundingBox();
    expect(tileBox, 'the overflow tile must have a bounding box').not.toBeNull();
    expect(cameraBox, 'camera tiles must have a bounding box').not.toBeNull();
    expect(
      Math.abs((tileBox?.height ?? 0) - (cameraBox?.height ?? 1)),
      `the overflow tile (${tileBox?.height}px) must be as tall as a camera cell (${cameraBox?.height}px)`,
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs((tileBox?.width ?? 0) - (cameraBox?.width ?? 1)),
      `the overflow tile (${tileBox?.width}px) must be as wide as a camera cell (${cameraBox?.width}px)`,
    ).toBeLessThanOrEqual(2);
  }

  private async openGrid(): Promise<void> {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.minimizePresentation);
    const usersButton = this.modPage.page.locator(e.usersListSidebarButton);
    if ((await usersButton.getAttribute('aria-expanded')) !== 'true') {
      await usersButton.click();
    }
  }

  private async waitForParticipantCount(count: number): Promise<void> {
    // The sidebar and the grid use the same total-user subscription.
    // Wait for it before checking that a bot has no effect on the grid.
    await expect(this.modPage.page.locator(e.usersListSidebarButton)).toHaveText(String(count), {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
  }

  private async joinViewer(name: string, count: number, bot = false): Promise<Page> {
    const viewer = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
    await viewer.init(false, {
      fullName: name,
      meetingId: this.modPage.meetingId,
      joinParameter: bot ? 'bot=true' : undefined,
    });
    const userRow = this.modPage.page.locator(e.userListItem).filter({ hasText: name });
    await expect(userRow, `${name} must appear in the moderator user list`).toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    if (bot) {
      await expect(userRow.locator(e.userNameSubs), 'the server must identify the joined user as a bot').toContainText(
        'Automated',
      );
    }
    await this.waitForParticipantCount(count);
    return viewer;
  }

  private async leaveBot(bot: Page, remainingCount: number): Promise<void> {
    await bot.logoutFromMeeting();
    await expect(this.modPage.page.locator(e.userListItem).filter({ hasText: bot.username })).toHaveCount(0, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await this.waitForParticipantCount(remainingCount);
  }

  private async attachGridState(name: string): Promise<void> {
    const { page, testInfo } = this.modPage;
    if (!testInfo) return;

    const { tiles, overflowCounts } = await readGridState(page);
    await testInfo.attach(`${name}-grid`, {
      body: JSON.stringify({ tiles, overflowCounts }, null, 2),
      contentType: 'application/json',
    });
    await testInfo.attach(`${name}-screenshot`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  }

  async checkModeratorAvatarWithBot(): Promise<void> {
    await this.openGrid();
    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const moderatorAvatar = videoList.locator(
      `${e.webcamVideoItem}[data-video-type="grid"][data-user-name="${this.modPage.username}"]`,
    );
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(moderatorAvatar, 'the moderator avatar must appear before the bot joins').toBeVisible();
    await expect(overflowTile).toHaveCount(0);

    const bot = await this.joinViewer('BotWithoutCamera', 2, true);
    await this.attachGridState('avatar-after-bot-join');
    // Soft checks let the test also check recovery when the bot leaves.
    await expect.soft(moderatorAvatar, 'a bot must not replace the moderator avatar').toBeVisible();
    await expect.soft(overflowTile, 'a bot without a camera must not create an overflow tile').toHaveCount(0);

    await this.leaveBot(bot, 1);
    await expect(moderatorAvatar, 'the moderator avatar must remain after the bot leaves').toBeVisible();
    await expect(overflowTile).toHaveCount(0);
  }

  async checkModeratorCameraWithBot(): Promise<void> {
    await shareCamera(this.modPage);
    await this.openGrid();
    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const cameras = videoList.locator(e.webcamStreamItem);
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(cameras).toHaveCount(1);
    await expect(overflowTile).toHaveCount(0);

    const bot = await this.joinViewer('BotWithoutCamera', 2, true);
    await this.attachGridState('camera-after-bot-join');
    await expect(cameras, 'the moderator camera must remain visible').toHaveCount(1);
    await expect.soft(overflowTile, 'a bot without a camera must not create an overflow tile').toHaveCount(0);

    await this.leaveBot(bot, 1);
    await expect(cameras).toHaveCount(1);
    await expect(overflowTile).toHaveCount(0);
  }

  async checkHumanOverflowWithBot(): Promise<void> {
    expect(await this.getConfiguredGridSize(), 'the test requires two grid cells').toBe(2);
    await shareCamera(this.modPage);
    await this.openGrid();
    const viewer = await this.joinViewer('HumanWithCamera', 2);
    await shareCamera(viewer);
    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const cameras = videoList.locator(e.webcamStreamItem);
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(cameras).toHaveCount(2, { timeout: ELEMENT_WAIT_LONGER_TIME });
    await expect(overflowTile).toHaveCount(0);

    await this.joinViewer('HumanWithoutCamera', 3);
    await expect(overflowTile, 'one human is hidden by the two visible cameras').toHaveAttribute(
      'data-overflow-count',
      '1',
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );

    const bot = await this.joinViewer('BotWithoutCamera', 4, true);
    await this.attachGridState('human-overflow-after-bot-join');
    await expect(cameras, 'both human cameras must remain visible').toHaveCount(2);
    await expect
      .soft(overflowTile, 'the overflow tile must count only the one hidden human')
      .toHaveAttribute('data-overflow-count', '1');

    await this.leaveBot(bot, 3);
    await expect(cameras).toHaveCount(2);
    await expect(overflowTile).toHaveAttribute('data-overflow-count', '1');
  }

  async checkBotCameraAcrossPages(): Promise<void> {
    expect(await this.getConfiguredGridSize(), 'the test requires two grid cells').toBe(2);
    expect(await this.getEffectiveModeratorPageSize(3), 'the test requires two cameras per page').toBe(2);
    await shareCamera(this.modPage);
    await this.openGrid();
    const viewer = await this.joinViewer('HumanWithCamera', 2);
    await shareCamera(viewer);
    const videoList = this.modPage.page.locator(e.webcamVideoList);
    const cameras = videoList.locator(e.webcamStreamItem);
    const overflowTile = videoList.locator(e.overflowTile);
    await expect(cameras).toHaveCount(2, { timeout: ELEMENT_WAIT_LONGER_TIME });

    const bot = await this.joinViewer('BotWithCamera', 3, true);
    await shareCamera(bot);
    await expect(this.modPage.page.locator(e.nextPageVideoPagination)).toBeVisible({
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect(cameras).toHaveCount(2);
    await expect(overflowTile, 'one camera user is on the second page').toHaveAttribute('data-overflow-count', '1');

    const cameraNames = () =>
      cameras.evaluateAll((items) => items.map((item) => item.getAttribute('data-user-name') ?? ''));
    const firstPageNames = await cameraNames();
    await this.modPage.waitAndClick(e.nextPageVideoPagination);
    await expect
      .poll(cameraNames, { message: 'the next page must show a different set of cameras' })
      .not.toEqual(firstPageNames);
    await expect(cameras).toHaveCount(1);
    await expect(overflowTile, 'two camera users are on the first page').toHaveAttribute('data-overflow-count', '2');
    const allNames = new Set([...firstPageNames, ...(await cameraNames())]);
    expect([...allNames].sort(), 'the moderator, human, and bot cameras must all be reachable').toEqual(
      [this.modPage.username, viewer.username, bot.username].sort(),
    );

    await bot.waitAndClick(e.leaveVideo);
    await expect(cameras, 'the two human cameras must return to one page').toHaveCount(2, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect(videoList.locator(`${e.webcamStreamItem}[data-user-name="${bot.username}"]`)).toHaveCount(0);
    await this.waitForParticipantCount(3);
    await this.attachGridState('bot-camera-stopped');
    await expect.soft(overflowTile, 'the bot must stop counting when its camera stops').toHaveCount(0);

    await this.leaveBot(bot, 2);
    await expect(cameras).toHaveCount(2);
    await expect(overflowTile).toHaveCount(0);
  }

  // With "See other viewers' webcams" off, a locked viewer sees moderators only, and
  // themselves. Other viewers stay out of the grid, whether they share a camera or not.
  // Moderators see everyone.
  async checkLockedViewerGrid(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initModPage2(undefined, { fullName: 'ModeratorWithoutCamera' });
    await this.initUserPage(undefined, { fullName: 'ViewerWithCamera' });
    await shareCamera(this.userPage);
    await this.initUserPage2(undefined, { fullName: 'LockedViewer' });
    await this.openGrid();
    // Named to sort first: the overflow tile takes the last avatar's slot.
    await this.joinViewer('AnotherViewer', 5);

    const tilesOf = async (participant: Page) => {
      // Give the grid the whole area, when a presentation is open.
      await expect(participant.page.locator(`${e.whiteboard}, ${e.webcamVideoList}`).first()).toBeVisible({
        timeout: ELEMENT_WAIT_LONGER_TIME,
      });
      const minimize = participant.page.locator(e.minimizePresentation);
      if (await minimize.isVisible()) await minimize.click();
      const items = participant.page.locator(e.webcamVideoList).locator(e.webcamVideoItem);
      return async () => {
        const tiles = await items.evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.getAttribute('data-user-name') ?? '',
            type: node.getAttribute('data-video-type'),
          })),
        );
        const names = (type: string) =>
          tiles
            .filter((tile) => tile.type === type)
            .map((tile) => tile.name)
            .sort();
        return { cameras: names('stream'), avatars: names('grid') };
      };
    };

    const moderatorTiles = await tilesOf(this.modPage2);
    await expect
      .poll(moderatorTiles, {
        message: 'a moderator must see every camera and everyone else as an avatar',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({
        cameras: [this.modPage.username, this.userPage.username].sort(),
        avatars: [this.modPage2.username, this.userPage2.username, 'AnotherViewer'].sort(),
      });

    // The overflow tile may take an avatar's slot, so check who is left out rather than
    // the full set: no viewer but themselves, as a camera or as an avatar.
    const lockedViewerTiles = await tilesOf(this.userPage2);
    const allowedAvatars = [this.modPage2.username, this.userPage2.username];
    await expect
      .poll(
        async () => {
          const { cameras, avatars } = await lockedViewerTiles();
          return {
            cameras,
            hasAvatars: avatars.length > 0,
            otherAvatars: avatars.filter((name) => !allowedAvatars.includes(name)),
          };
        },
        {
          message: 'a locked viewer must see only the moderators and themselves, as cameras or avatars',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        },
      )
      .toEqual({ cameras: [this.modPage.username], hasAvatars: true, otherAvatars: [] });
  }

  // With other participants' webcams turned off, those cameras only count in "+N". With
  // room in the grid, the overflow tile takes a free slot, not the viewer's own avatar.
  async checkOwnAvatarWithWebcamsOff(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initUserPage(undefined, { fullName: 'ViewerWithCamera' });
    await shareCamera(this.userPage);
    await this.initUserPage2(undefined, { fullName: 'Observer' });

    await minimizePresentation(this.userPage2);
    await expect
      .poll(() => gridSummary(this.userPage2.page), {
        message: "the viewer's own avatar must stay, with both cameras counted in the overflow tile",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({ streams: [], avatars: [this.userPage2.username], overflow: 2 });
  }

  // Once the viewer has spoken they get an audio-only tile instead of their avatar. They
  // count once, so both cameras turned off still count in full in "+N".
  async checkOverflowCountWithSpeakerAndWebcamsOff(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initUserPage(undefined, { fullName: 'ViewerWithCamera' });
    await shareCamera(this.userPage);
    await this.initUserPage2(undefined, { fullName: 'Speaker' });
    await this.userPage2.waitAndClick(e.joinAudio);
    await this.userPage2.joinMicrophone();

    await minimizePresentation(this.userPage2);
    await expect
      .poll(() => gridSummary(this.userPage2.page), {
        message: "the speaker's audio-only tile must count once, with both cameras in the overflow tile",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({ streams: [this.userPage2.username], avatars: [], overflow: 2 });
  }

  // A viewer who can't see other viewers' webcams is shown only the moderators and
  // themselves; the other viewer counts in "+N", in a free slot.
  async checkOwnAvatarUnderWebcamLock(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initUserPage(undefined, { fullName: 'Alice' });
    await this.initUserPage2(undefined, { fullName: 'Bob' });

    await minimizePresentation(this.userPage);
    await expect
      .poll(() => gridSummary(this.userPage.page), {
        message: "the locked viewer's own avatar must stay, with the other viewer in the overflow tile",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({ streams: [this.modPage.username], avatars: [this.userPage.username], overflow: 1 });
  }

  // Under the user-list lock the viewer's own row is left out of the users query too. The
  // grid re-adds them and counts them, so on a full grid the overflow tile still counts the
  // moderators it hides.
  async checkOwnAvatarUnderUserListLock(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initModPage2(undefined, { fullName: 'Moderator2' });
    const moderator3 = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
    await moderator3.init(true, { fullName: 'Moderator3', meetingId: this.modPage.meetingId });
    // Named to sort before the moderators, so the overflow tile takes a moderator's slot.
    await this.initUserPage(undefined, { fullName: 'Alice' });

    await minimizePresentation(this.userPage);
    await expect
      .poll(() => gridSummary(this.userPage.page), {
        message: "the locked viewer's own avatar must stay, with both hidden moderators in the overflow tile",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({ streams: [this.modPage.username], avatars: [this.userPage.username], overflow: 2 });
  }

  // Under the user-list lock other viewers' webcams are still shown. They count in "+N"
  // too, so when the grid is full the viewer cut by name order is in the overflow tile.
  async checkOverflowUnderUserListLockWithViewerWebcams(): Promise<void> {
    await this.initModPage2(undefined, { fullName: 'Moderator2' });
    await this.initUserPage(undefined, { fullName: 'Viewer1' });
    await shareCamera(this.userPage);
    await this.initUserPage2(undefined, { fullName: 'Viewer2' });
    await shareCamera(this.userPage2);
    // Named to sort after the moderators, so the full grid leaves them out.
    const zoe = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
    await zoe.init(false, { fullName: 'Zoe', meetingId: this.modPage.meetingId });

    await minimizePresentation(zoe);
    await expect
      .poll(() => gridSummary(zoe.page), {
        message: 'the overflow tile must count the locked viewer and the moderator it hides',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({
        streams: [this.userPage.username, this.userPage2.username].sort(),
        avatars: [this.modPage.username],
        overflow: 2,
      });
  }

  // A moderator without a webcam who has spoken gets an audio-only tile. A viewer who
  // can't see other viewers' webcams must still see it, as they see moderators' webcams.
  async checkModeratorSpeakerUnderWebcamLock(): Promise<void> {
    await shareCamera(this.modPage);
    await this.initModPage2(undefined, { fullName: 'Speaker' });
    await this.modPage2.waitAndClick(e.joinAudio);
    await this.modPage2.joinMicrophone();
    await this.initUserPage(undefined, { fullName: 'Alice' });

    await minimizePresentation(this.userPage);
    await expect
      .poll(() => gridSummary(this.userPage.page), {
        message: "the locked viewer must see the moderator's audio-only tile",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toEqual({
        streams: [this.modPage.username, this.modPage2.username].sort(),
        avatars: [this.userPage.username],
        overflow: 0,
      });
  }
}
