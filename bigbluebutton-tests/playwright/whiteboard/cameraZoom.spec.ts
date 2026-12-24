import { expect, type Page as PlaywrightPage, type TestInfo } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { type ClientSettingsOverrides, type Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { uploadSinglePresentation } from '../presentation/util';
import { MultiUsers } from '../user/multiusers';
import { getPageIdByNum, getTldrawCamera, getTldrawEditor, type TldrawCamera } from './util';

// What earlier camera and zoom fixes established, apart from what slidePosition.ts,
// touchPinchZoom.ts, whiteboardResize.ts and slideChangeBlank.ts cover.

type Point = { x: number; y: number };

type CameraEditor = {
  screenToPage: (point: Point) => Point;
  getViewportPageBounds: () => { x: number; y: number; w: number; h: number };
  store: { allRecords: () => { typeName: string; userName?: string; cursor: Point }[] };
};

async function readEditor<T, A>(page: PlaywrightPage, read: (editor: CameraEditor, arg: A) => T, arg: A): Promise<T> {
  const editor = await getTldrawEditor(page);
  try {
    // evaluate cannot infer the unwrapped types of a generic argument
    return (await editor.evaluate(read as never, arg as never)) as T;
  } finally {
    await editor.dispose();
  }
}

const pageAt = (page: PlaywrightPage, point: Point) =>
  readEditor(page, (editor, at: Point) => editor.screenToPage(at), point);

const visibleRegion = (page: PlaywrightPage) =>
  readEditor(
    page,
    (editor) => {
      const { x, y, w, h } = editor.getViewportPageBounds();
      return { x, y, w, h };
    },
    null,
  );

async function settledCamera(page: PlaywrightPage, label: string): Promise<TldrawCamera> {
  await expect
    .poll(
      async () => {
        const before = await getTldrawCamera(page);
        await page.waitForTimeout(700);
        return JSON.stringify(before) === JSON.stringify(await getTldrawCamera(page));
      },
      { message: `${label}: the camera should settle`, timeout: ELEMENT_WAIT_LONGER_TIME },
    )
    .toBe(true);
  return (await getTldrawCamera(page))!;
}

test.describe.parallel('Camera and zoom', { tag: '@ci' }, () => {
  let users: MultiUsers;
  let zoom100 = 1;

  async function start(
    { browser, context, page }: Record<'browser' | 'context' | 'page', unknown>,
    ...[testInfo, clientSettingsOverrides]: [TestInfo, ClientSettingsOverrides?]
  ) {
    users = new MultiUsers(browser as never, context as never);
    await users.initModPage(page as never, { testInfo, clientSettingsOverrides });
    await users.initUserPage(context as never, { testInfo, clientSettingsOverrides });
    for (const user of [users.modPage, users.userPage]) {
      await user.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
      await expect
        .poll(
          async () => {
            const slide = await user.page.locator('#whiteboard-element .tl-image').first().boundingBox();
            const whiteboard = await user.page.locator(e.whiteboard).boundingBox();
            return slide && whiteboard ? Math.abs(slide.width - whiteboard.width) : Infinity;
          },
          { message: `${user.username}: the slide should fill the whiteboard`, timeout: ELEMENT_WAIT_LONGER_TIME },
        )
        .toBeLessThan(3);
    }
    zoom100 = (await settledCamera(users.modPage.page, 'joining')).z;
  }

  const percent = (camera: TldrawCamera) => (camera.z / zoom100) * 100;

  async function pointOn(testPage: Page, x: number, y: number): Promise<Point> {
    const box = await testPage.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    return { x: box.x + x * box.width, y: box.y + y * box.height };
  }

  // Keys work once the slide was clicked, here with a tool that leaves nothing behind.
  async function focusWhiteboard(at: Point) {
    await users.modPage.page.locator('button[data-testid="tools.select"]').click();
    await users.modPage.page.mouse.click(at.x, at.y);
  }

  // One notch at a time: the wheel handler is throttled and animates each step.
  async function wheel(deltaY: number, times = 1, key: 'Control' | '' = '') {
    const { page } = users.modPage;
    if (key) await page.keyboard.down(key);
    for (let i = 0; i < times; i += 1) {
      await page.mouse.wheel(0, deltaY);
      await page.waitForTimeout(450);
    }
    if (key) await page.keyboard.up(key);
    return settledCamera(page, 'wheel');
  }

  async function expectSameRegion(label: string) {
    const presenter = await visibleRegion(users.modPage.page);
    await expect
      .poll(() => visibleRegion(users.userPage.page), {
        message: `${label}: the viewer should see the part of the slide the presenter sees`,
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toMatchObject({
        x: expect.closeTo(presenter.x, -0.5),
        y: expect.closeTo(presenter.y, -0.5),
        w: expect.closeTo(presenter.w, -1),
        h: expect.closeTo(presenter.h, -1),
      });
  }

  // 1bcbff4c7e, 98779d8e72
  test('Ctrl+wheel zooms around the pointer, between 100% and 400%', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.7, 0.35);
    await page.mouse.move(pointer.x, pointer.y);
    const under = await pageAt(page, pointer);

    expect(percent(await wheel(-100, 1, 'Control')), 'one step should be 25%').toBeCloseTo(125, 0);
    const zoomed = await wheel(-100, 3, 'Control');
    expect(percent(zoomed)).toBeCloseTo(200, 0);
    const after = await pageAt(page, pointer);
    expect(Math.hypot(after.x - under.x, after.y - under.y) * zoomed.z, 'pixels the slide moved').toBeLessThan(3);
    await expectSameRegion('200%');

    expect(percent(await wheel(-100, 12, 'Control')), 'should stop at 400%').toBeCloseTo(400, 0);
    const whole = await wheel(100, 16, 'Control');
    expect(percent(whole), 'should stop at 100%').toBeCloseTo(100, 0);
    expect(whole.x).toBeCloseTo(0, 0);
    expect(whole.y).toBeCloseTo(0, 0);
    await expectSameRegion('back at 100%');
  });

  // 98779d8e72
  test('The wheel alone pans, and stops at the edge of the slide', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.5, 0.5);
    await page.mouse.move(pointer.x, pointer.y);
    expect((await wheel(100)).y, 'nothing to pan to at 100%').toBeCloseTo(0, 0);

    const zoomed = await wheel(-100, 4, 'Control');
    const panned = await wheel(20);
    expect(panned.z).toBeCloseTo(zoomed.z, 5);
    expect(panned.x).toBeCloseTo(zoomed.x, 1);
    expect(zoomed.y - panned.y, 'should scroll down').toBeGreaterThan(20);
    await expectSameRegion('panned');

    await wheel(400, 6);
    const slide = await page.locator('#whiteboard-element .tl-image').first().boundingBox();
    const whiteboard = await page.locator(e.whiteboard).boundingBox();
    expect(slide!.y + slide!.height, 'the slide should end where the whiteboard does').toBeCloseTo(
      whiteboard!.y + whiteboard!.height,
      -0.5,
    );
    await expectSameRegion('at the bottom');
  });

  // 0c0c73fbcd
  test('The wheel zooms without a key when wheelZoomRequiresCtrl is false', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page }, testInfo, { public: { whiteboard: { wheelZoomRequiresCtrl: false } } });
    const pointer = await pointOn(users.modPage, 0.5, 0.5);
    await page.mouse.move(pointer.x, pointer.y);
    expect(percent(await wheel(-100, 2))).toBeCloseTo(150, 0);
    await expectSameRegion('150%');
  });

  // b524015fdf, 6bbebcc14d
  test('The presenter cursor is on the same spot of the slide for viewers, at any zoom', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const cursorOffset = async () => {
      const expected = await pageAt(page, await pointOn(users.modPage, 0.4, 0.6));
      const cursor = await readEditor(
        users.userPage.page,
        (editor, name: string) =>
          editor.store.allRecords().find((r) => r.typeName === 'instance_presence' && r.userName === name)?.cursor,
        users.modPage.username,
      );
      return cursor ? Math.hypot(cursor.x - expected.x, cursor.y - expected.y) : Infinity;
    };
    const point = await pointOn(users.modPage, 0.4, 0.6);
    for (const steps of [0, 3]) {
      if (steps) await wheel(-100, steps, 'Control');
      await page.mouse.move(point.x - 40, point.y);
      await page.mouse.move(point.x, point.y, { steps: 5 });
      await expect
        .poll(cursorOffset, { message: `after ${steps} zoom steps`, timeout: ELEMENT_WAIT_LONGER_TIME })
        .toBeLessThan(2);
    }
  });

  // 0a4ad48237, 3b94bc9b3a, 2c6d156f4d
  test('Resizing keeps a wheel zoom and the part of the slide viewers see', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.7, 0.6);
    await page.mouse.move(pointer.x, pointer.y);
    const share = async () => {
      const slide = await page.locator('#whiteboard-element .tl-image').first().boundingBox();
      const whiteboard = await page.locator(e.whiteboard).boundingBox();
      return slide!.width / whiteboard!.width;
    };
    await wheel(-100, 2, 'Control');
    expect(await share()).toBeCloseTo(1.5, 1);
    const width = async () => (await page.locator(e.whiteboard).boundingBox())!.width;
    const fullWidth = await width();
    for (const size of [
      { width: 1000, height: 620 },
      { width: 1366, height: 768 },
    ]) {
      await page.setViewportSize(size);
      const isFull = size.width === 1366;
      await expect
        .poll(async () => Math.abs((await width()) - fullWidth) < 1, {
          message: `the whiteboard should ${isFull ? 'get its size back' : 'shrink'}`,
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBe(isFull);
      await expect
        .poll(share, { message: `zoom at ${size.width}x${size.height}`, timeout: ELEMENT_WAIT_LONGER_TIME })
        .toBeCloseTo(1.5, 1);
      await settledCamera(page, `${size.width}x${size.height}`);
    }
    await wheel(10);
    await expectSameRegion('after resizing');
  });

  test('Resizing in the middle of a wheel pan keeps the zoom', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.5, 0.5);
    await page.mouse.move(pointer.x, pointer.y);
    const zoomed = await wheel(-100, 2, 'Control');
    await page.setViewportSize({ width: 1000, height: 620 });
    await settledCamera(page, 'shrunk');
    await page.setViewportSize({ width: 1366, height: 768 });
    // the camera follows the layout about a second later: keep panning across that moment
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      await page.mouse.wheel(0, 4);
      await page.waitForTimeout(60);
    }
    expect(percent(await settledCamera(page, 'full size'))).toBeCloseTo(percent(zoomed), 0);
    await expectSameRegion('full size');
  });

  // 1015cf802e, ace88456d4
  test('A wheel zoom is restored on returning to the slide', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.6, 0.4);
    await page.mouse.move(pointer.x, pointer.y);
    const zoomed = await wheel(-100, 3, 'Control');
    await users.modPage.waitAndClick(e.nextSlide);
    await expect
      .poll(async () => (await getTldrawCamera(page))?.pageId, { timeout: ELEMENT_WAIT_LONGER_TIME })
      .toBe(`page:${await getPageIdByNum(page, 2)}`);
    expect(percent(await settledCamera(page, 'slide 2')), 'slide 2 should open at 100%').toBeCloseTo(100, 0);
    await users.modPage.waitAndClick(e.prevSlide);
    await expect
      .poll(async () => getTldrawCamera(page), { timeout: ELEMENT_WAIT_LONGER_TIME })
      .toMatchObject({
        pageId: `page:${await getPageIdByNum(page, 1)}`,
        x: expect.closeTo(zoomed.x, 0),
        y: expect.closeTo(zoomed.y, 0),
        z: expect.closeTo(zoomed.z, 3),
      });
    await settledCamera(page, 'back on slide 1');
    await expectSameRegion('back on slide 1');
  });

  test('A new presentation is shown whole when the previous one was zoomed in', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const pointer = await pointOn(users.modPage, 0.5, 0.5);
    await page.mouse.move(pointer.x, pointer.y);
    await wheel(-100, 4, 'Control');
    await uploadSinglePresentation(users.modPage, e.nonDefaultRatioPresentationFileName);
    await settledCamera(page, 'new presentation');
    await expect
      .poll(
        async () => {
          const slide = await page.locator('#whiteboard-element .tl-image').first().boundingBox();
          const whiteboard = await page.locator(e.whiteboard).boundingBox();
          return slide && whiteboard ? Math.abs(slide.height - whiteboard.height) : Infinity;
        },
        { message: 'the new slide should be shown whole', timeout: ELEMENT_WAIT_LONGER_TIME },
      )
      .toBeLessThan(3);
    await expectSameRegion('new presentation');
  });

  async function zoomWithKeyboard(key: '+' | '-', times: number) {
    const { page } = users.modPage;
    for (let i = 0; i < times; i += 1) {
      await page.keyboard.press(`Control+${key}`);
      await page.waitForTimeout(450);
    }
    return settledCamera(page, key);
  }

  test('The keyboard zooms around the middle, between 100% and 400%', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    const middle = await pointOn(users.modPage, 0.5, 0.5);
    await focusWhiteboard(middle);
    const under = await pageAt(page, middle);
    const zoomed = await zoomWithKeyboard('+', 2);
    expect(percent(zoomed)).toBeCloseTo(150, 0);
    const after = await pageAt(page, middle);
    expect(Math.hypot(after.x - under.x, after.y - under.y) * zoomed.z).toBeLessThan(3);
    expect(percent(await zoomWithKeyboard('-', 4))).toBeCloseTo(100, 0);
  });

  test('Viewers follow every step of a keyboard zoom', async ({ browser, context, page }, testInfo) => {
    await start({ browser, context, page }, testInfo);
    await focusWhiteboard(await pointOn(users.modPage, 0.5, 0.5));
    for (const [key, times] of [
      ['+', 1],
      ['+', 2],
      ['-', 1],
    ] as const) {
      const camera = await zoomWithKeyboard(key, times);
      await expectSameRegion(`${Math.round(percent(camera))}%`);
    }
  });

  // 204cc48be2, 6aa1d17ac4, 6232df8a5b, a2a6e40720
  test('Infinite whiteboard: 25% is reachable, and viewers who may pan keep their position', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await start({ browser, context, page }, testInfo, {
      public: { whiteboard: { allowInfiniteWhiteboard: true, allowInfiniteWhiteboardPanForViewers: true } },
    });
    await users.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await users.userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
    await users.modPage.waitAndClick(e.turnInfiniteWhiteboardOn);
    await page.waitForTimeout(1500);
    const pointer = await pointOn(users.modPage, 0.5, 0.5);
    await page.mouse.move(pointer.x, pointer.y);
    const viewerBefore = await settledCamera(users.userPage.page, 'viewer');
    const out = await wheel(100, 6, 'Control');
    expect(percent(out), 'should stop at 25%').toBeCloseTo(25, 0);
    const panned = await wheel(-40);
    expect(panned.y, 'should pan past the slide').toBeGreaterThan(0);
    expect(await settledCamera(users.userPage.page, 'viewer')).toMatchObject({
      x: expect.closeTo(viewerBefore.x, 1),
      y: expect.closeTo(viewerBefore.y, 1),
    });
  });
});
