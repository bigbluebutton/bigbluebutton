import { type BrowserContext, expect, type Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { RECONNECTION_TIME, routeGraphqlSockets } from '../reconnection/util';
import { MultiUsers } from '../user/multiusers';
import { getTldrawEditor } from './util';

// public.whiteboard.liveStrokes: others see a stroke while it is being drawn, within the limits of
// the setting. The tests for values the server does not have are skipped. To run all of them, use
// the defaults, then enabled: false, then presenterOnly: false, then userLimit: 3.

type LiveStrokes = { enabled: boolean; userLimit: number; presenterOnly: boolean };
type Settings = { public: { whiteboard: { liveStrokes?: Partial<LiveStrokes> } } };

type Stroke = { id: string; isPreview: boolean; segments: { type: string; points: unknown[] }[] };

async function strokesOn(page: PlaywrightPage): Promise<Stroke[]> {
  const editor = await getTldrawEditor(page);
  try {
    return await editor.evaluate((value) =>
      (
        value.getCurrentPageShapes() as unknown as {
          id: string;
          type: string;
          meta: { isPreview?: boolean };
          props: { segments: Stroke['segments'] };
        }[]
      )
        .filter(({ type }) => type === 'draw' || type === 'highlight')
        .map(({ id, meta, props }) => ({ id, isPreview: Boolean(meta.isPreview), segments: props.segments }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  } finally {
    await editor.dispose();
  }
}

const countPoints = (strokes: Stroke[]) =>
  strokes.flatMap(({ segments }) => segments).reduce((count, { points }) => count + points.length, 0);

const pointsOn = async (testPage: Page) => countPoints(await strokesOn(testPage.page));

test.describe.parallel('Live strokes', { tag: '@ci' }, () => {
  let users: MultiUsers;

  async function start(
    { browser, context, page }: { browser: never; context: never; page: PlaywrightPage },
    testInfo: never,
    needed: Partial<LiveStrokes> = { enabled: true },
  ) {
    users = new MultiUsers(browser, context);
    // akka-apps applies the setting too, so patching it in the browser is not enough
    await users.initModPage(page, { testInfo });
    const settings = await page.evaluate(
      () =>
        (window as unknown as { meetingClientSettings: Settings }).meetingClientSettings.public.whiteboard.liveStrokes,
    );
    const actual: LiveStrokes = { enabled: false, userLimit: 50, presenterOnly: true, ...settings };
    test.skip(
      Object.entries({ enabled: true, ...needed }).some(([key, value]) => actual[key as keyof LiveStrokes] !== value),
      `needs a server with public.whiteboard.liveStrokes ${JSON.stringify(needed)}`,
    );
    await users.initUserPage(context, { testInfo });
    await users.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.modPage.waitAndClick(e.wbPencilShape);
  }

  // Leaves the pen down. `row` separates the strokes of a test.
  async function drawWithoutLifting(testPage: Page, points = 60, row = 0.3) {
    const box = await testPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    const { mouse } = testPage.page;
    const at = (i: number) =>
      [box.x + box.width * (0.25 + (0.4 * i) / points), box.y + box.height * row + 25 * Math.sin(i / 6)] as const;
    await mouse.move(...at(0));
    await mouse.down();
    for (let i = 1; i <= points; i += 1) {
      await mouse.move(...at(i));
      await testPage.page.waitForTimeout(8);
    }
  }

  async function expectSavedEverywhere(author: Page, others: Page[]) {
    const expected = await strokesOn(author.page);
    for (const other of others) {
      await expect
        .poll(() => strokesOn(other.page), {
          message: `${other.username} should have the points of ${author.username}`,
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toEqual(expected);
    }
    expect(expected.some(({ isPreview }) => isPreview)).toBe(false);
    return expected;
  }

  test('Viewer and late joiner see a stroke before the pen is lifted', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never);
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage);
    await expect.poll(() => pointsOn(userPage), { message: 'should show most of the stroke' }).toBeGreaterThan(50);
    expect((await strokesOn(userPage.page))[0].isPreview).toBe(true);

    await users.initUserPage2(context);
    await users.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await expect
      .poll(() => pointsOn(users.userPage2), {
        message: 'should show what was drawn before joining',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeGreaterThan(50);

    await modPage.page.mouse.up();
    const strokes = await expectSavedEverywhere(modPage, [userPage, users.userPage2]);
    expect(strokes).toHaveLength(1);
  });

  test('Viewer sees a stroke only when it is finished if the setting is off', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never, { enabled: false });
    await drawWithoutLifting(users.modPage);
    await users.modPage.page.waitForTimeout(1500);
    expect(await strokesOn(users.userPage.page)).toHaveLength(0);
    await users.modPage.page.mouse.up();
    expect(await expectSavedEverywhere(users.modPage, [users.userPage])).toHaveLength(1);
  });

  test('A long stroke, which tldraw splits, is the same for everyone', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never);
    await drawWithoutLifting(users.modPage, 1100);
    await expect.poll(() => pointsOn(users.userPage)).toBeGreaterThan(1050);
    await expect
      .poll(async () => (await strokesOn(users.userPage.page)).filter(({ isPreview }) => !isPreview).length, {
        message: 'should have saved the full parts already',
      })
      .toBeGreaterThan(0);
    await users.modPage.page.mouse.up();
    expect((await expectSavedEverywhere(users.modPage, [users.userPage])).length).toBeGreaterThan(1);
  });

  test('A stroke extended with shift-click is the same for everyone', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never);
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage, 20);
    await modPage.page.mouse.up();
    await expectSavedEverywhere(modPage, [userPage]);

    const box = await modPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    await modPage.page.keyboard.down('Shift');
    await modPage.page.mouse.move(box.x + 0.4 * box.width, box.y + 0.6 * box.height);
    await modPage.page.mouse.down();
    await modPage.page.mouse.move(box.x + 0.5 * box.width, box.y + 0.7 * box.height, { steps: 8 });
    await expect
      .poll(async () => (await strokesOn(userPage.page))[0].segments.length, {
        message: 'should show the extension while it is being drawn',
      })
      .toBeGreaterThan(1);
    await modPage.page.mouse.up();
    await modPage.page.keyboard.up('Shift');
    expect(await expectSavedEverywhere(modPage, [userPage])).toHaveLength(1);
  });

  test('A cancelled stroke disappears', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never);
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage, 30);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(20);
    // what a second finger or the undo key does to the stroke
    const editor = await getTldrawEditor(modPage.page);
    await editor.evaluate((value) => (value as unknown as { bail: () => void }).bail());
    await editor.dispose();
    await expect.poll(() => strokesOn(userPage.page), { timeout: 3000 }).toEqual([]);
    await modPage.page.mouse.up();
  });

  test('Previews go away when the slide changes', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never);
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage, 30);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(20);
    // without lifting the pen
    await modPage.page.locator(e.nextSlide).dispatchEvent('click');
    await expect.poll(() => strokesOn(userPage.page), { timeout: ELEMENT_WAIT_LONGER_TIME }).toEqual([]);
    await modPage.page.mouse.up();
    // whatever the author keeps of it is on both screens or on neither
    await expect
      .poll(
        async () => JSON.stringify(await strokesOn(userPage.page)) === JSON.stringify(await strokesOn(modPage.page)),
        {
          message: 'should show the same strokes to both',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        },
      )
      .toBe(true);
  });

  test('A stroke is dropped when its author loses access while drawing', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never, { presenterOnly: false });
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
    await userPage.waitAndClick(e.wbPencilShape);
    await drawWithoutLifting(userPage, 30);
    await expect.poll(() => pointsOn(modPage)).toBeGreaterThan(20);
    await modPage.waitAndClick(e.multiUsersWhiteboardOff);
    await expect
      .poll(() => strokesOn(modPage.page), {
        message: 'should remove the preview of a stroke that can no longer be saved',
        timeout: 15000,
      })
      .toEqual([]);
    await userPage.page.mouse.up();
    await modPage.page.waitForTimeout(1000);
    expect(await strokesOn(modPage.page)).toEqual([]);
  });

  test('Others cannot select or erase a stroke being drawn', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never, { presenterOnly: false });
    const { modPage, userPage } = users;
    await modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
    await drawWithoutLifting(modPage, 60);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(50);
    await userPage.waitAndClick(e.wbEraser);
    const box = await userPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    await userPage.page.mouse.move(box.x + 0.45 * box.width, box.y + 0.1 * box.height);
    await userPage.page.mouse.down();
    await userPage.page.mouse.move(box.x + 0.45 * box.width, box.y + 0.5 * box.height, { steps: 20 });
    await userPage.page.mouse.up();
    expect(await strokesOn(userPage.page)).toHaveLength(1);
    await modPage.page.mouse.up();
    expect(await expectSavedEverywhere(modPage, [userPage])).toHaveLength(1);
  });

  // The stroke in progress when the limit is reached stays on the screens, and is saved as usual.
  async function expectOnlyFinished(author: Page, others: Page[], row: number, count: number) {
    await drawWithoutLifting(author, 40, row);
    await author.page.waitForTimeout(1500);
    for (const other of others) expect(await strokesOn(other.page)).toHaveLength(count - 1);
    await author.page.mouse.up();
    expect(await expectSavedEverywhere(author, others)).toHaveLength(count);
  }

  test('Strokes are live only while nobody but the presenter can draw', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never, { presenterOnly: true });
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage, 40, 0.2);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(30);
    // without lifting the pen
    await modPage.page.locator(e.multiUsersWhiteboardOn).dispatchEvent('click');
    await userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
    expect(await strokesOn(userPage.page), 'should keep the stroke in progress').toHaveLength(1);
    await modPage.page.mouse.up();
    expect(await expectSavedEverywhere(modPage, [userPage])).toHaveLength(1);

    await expectOnlyFinished(modPage, [userPage], 0.4, 2);
    await userPage.waitAndClick(e.wbPencilShape);
    await expectOnlyFinished(userPage, [modPage], 0.55, 3);

    await modPage.waitAndClick(e.multiUsersWhiteboardOff);
    await modPage.waitAndClick(e.wbPencilShape);
    await drawWithoutLifting(modPage, 40, 0.7);
    await expect.poll(async () => (await strokesOn(userPage.page)).some(({ isPreview }) => isPreview)).toBe(true);
    await modPage.page.mouse.up();
    expect(await expectSavedEverywhere(modPage, [userPage])).toHaveLength(4);
  });

  test('Strokes are live only below the user limit', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page } as never, testInfo as never, { userLimit: 3 });
    const { modPage, userPage } = users;
    await drawWithoutLifting(modPage, 40, 0.2);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(30);
    await modPage.page.mouse.up();
    await expectSavedEverywhere(modPage, [userPage]);

    await users.initUserPage2(context);
    await users.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await expectOnlyFinished(modPage, [userPage, users.userPage2], 0.4, 2);

    // The server counts who left for a while longer: they could be reconnecting.
    await users.userPage2.logoutFromMeeting();
    await expect(async () => {
      await drawWithoutLifting(modPage, 40, 0.6);
      await modPage.page.waitForTimeout(500);
      const isLive = (await strokesOn(userPage.page)).some(({ isPreview }) => isPreview);
      await modPage.page.mouse.up();
      expect(isLive, 'should show live strokes again').toBe(true);
    }).toPass({ timeout: 60000, intervals: [1000] });
    await expectSavedEverywhere(modPage, [userPage]);
  });

  async function loseConnection(
    who: 'author' | 'viewer',
    fixtures: { context: BrowserContext; page: PlaywrightPage },
    testInfo: unknown,
  ) {
    const { context, page } = fixtures;
    const authorSockets = await routeGraphqlSockets(page, []);
    let viewerSockets = Promise.resolve(authorSockets);
    if (who === 'viewer') {
      context.once('page', (viewer: PlaywrightPage) => {
        viewerSockets = routeGraphqlSockets(viewer, []);
      });
    }
    await start(fixtures as never, testInfo as never);
    const { modPage, userPage } = users;
    const sockets = await viewerSockets;

    await drawWithoutLifting(modPage, 40);
    await expect.poll(() => pointsOn(userPage)).toBeGreaterThan(30);
    const before = sockets.opened();
    expect(sockets.drop(), 'should drop the connection').toBeGreaterThan(0);

    // goes on drawing for about 5 seconds without a connection, in the same stroke
    const box = await modPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    for (let i = 0; i < 100; i += 1) {
      await modPage.page.mouse.move(box.x + box.width * (0.65 - 0.004 * i), box.y + box.height * 0.6 + (i % 9));
      await modPage.page.waitForTimeout(50);
    }
    await modPage.page.mouse.up();
    await expect.poll(() => sockets.opened(), { timeout: RECONNECTION_TIME }).toBeGreaterThan(before);

    await expect
      .poll(async () => (await strokesOn(userPage.page)).some(({ isPreview }) => isPreview), {
        message: 'should replace the preview by the saved stroke',
        timeout: RECONNECTION_TIME,
      })
      .toBe(false);
    const strokes = await expectSavedEverywhere(modPage, [userPage]);
    expect(strokes).toHaveLength(1);
    expect(countPoints(strokes), 'should keep what was drawn while disconnected').toBeGreaterThan(120);
  }

  test('Connection of the author is lost during a stroke', async ({ browser, context, page }, testInfo) => {
    await loseConnection('author', { browser, context, page } as never, testInfo);
  });

  test('Connection of the viewer is lost during a stroke', async ({ browser, context, page }, testInfo) => {
    await loseConnection('viewer', { browser, context, page } as never, testInfo);
  });
});
