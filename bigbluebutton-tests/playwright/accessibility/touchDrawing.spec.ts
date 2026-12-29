import { devices, expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { touchPinch } from '../whiteboard/touchPinchZoom';
import { getTldrawCamera, getTldrawEditor } from '../whiteboard/util';

type Point = { x: number; y: number };
type PinchTarget = 'offPresentation' | 'whiteboard';

const pageScale = (page: PlaywrightPage) => page.evaluate(() => window.visualViewport?.scale ?? 1);

// A pinch centre whose two fingers (`distance` apart, above and below it, as `touchPinch` places
// them) and centre all land on the target: an empty spot off the presentation, or the whiteboard
// canvas. Polled, so a toast covering the spot is waited out.
async function findPinchCenter(page: PlaywrightPage, target: PinchTarget, distance: number): Promise<Point> {
  let center: Point | null = null;
  await expect
    .poll(
      async () => {
        center = await page.evaluate(
          ({ target, distance, whiteboard }) => {
            const onTarget = (x: number, y: number) => {
              if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
              const element = document.elementFromPoint(x, y);
              if (!element || element.closest('.Toastify')) return false;
              if (target === 'whiteboard') return element.closest(whiteboard) !== null;
              return (
                element.closest('#presentationInnerWrapper') === null &&
                element.closest('button, a, input, textarea, [role="button"], [tabindex]') === null
              );
            };
            for (let y = window.innerHeight - 1 - distance / 2; y >= distance / 2; y -= 10) {
              for (let x = 10; x < window.innerWidth; x += 10) {
                if ([y - distance / 2, y, y + distance / 2].every((fingerY) => onTarget(x, fingerY))) return { x, y };
              }
            }
            return null;
          },
          { target, distance, whiteboard: e.whiteboard },
        );
        return center !== null;
      },
      { message: `no spot for a ${distance} px pinch on the ${target}` },
    )
    .toBe(true);
  return center as unknown as Point;
}

test.use({ ...devices['Pixel 7'] });

test.describe('Touch drawing with browser zoom enabled', { tag: '@ci' }, () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'CDP touch input is Chromium-only');

  test('supports page pinch zoom and keeps whiteboard drawing functional', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    // The notifications shown while joining stack up over the whiteboard and take the touch
    await session.modPage.closeAllToastNotifications();

    const cdp = await context.newCDPSession(page);
    const whiteboard = page.locator(e.whiteboard);
    const box = await whiteboard.boundingBox();
    if (!box) throw new Error('whiteboard has no bounding box');

    await page.locator(e.wbPencilShape).click();
    const editor = await getTldrawEditor(page);
    const before = await editor.evaluate((value) => value.getCurrentPageShapes().length);
    const start = { x: box.x + 0.3 * box.width, y: box.y + 0.7 * box.height };
    const end = { x: box.x + 0.6 * box.width, y: box.y + 0.8 * box.height };
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 0, ...start }],
    });
    for (let step = 1; step <= 10; step += 1) {
      await page.waitForTimeout(16);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            id: 0,
            x: start.x + ((end.x - start.x) * step) / 10,
            y: start.y + ((end.y - start.y) * step) / 10,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => editor.evaluate((value) => value.getCurrentPageShapes().length)).toBeGreaterThan(before);

    // Off the presentation, a two-finger pinch zooms the page.
    await expect.poll(() => pageScale(page)).toBe(1);
    const offPresentation = await findPinchCenter(page, 'offPresentation', 180);
    await touchPinch(page, cdp, offPresentation, 60, 180);
    await expect.poll(() => pageScale(page)).toBeGreaterThan(1.2);

    // On the whiteboard, the pinch zooms the slide, not the page.
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await expect.poll(() => pageScale(page)).toBe(1);
    const onWhiteboard = await findPinchCenter(page, 'whiteboard', 150);
    const cameraBefore = await getTldrawCamera(page);
    if (!cameraBefore) throw new Error('tldraw camera not available');
    await touchPinch(page, cdp, onWhiteboard, 50, 150);
    await expect
      .poll(async () => (await getTldrawCamera(page))?.z, { message: 'the slide camera should zoom' })
      .toBeGreaterThan(cameraBefore.z * 1.05);
    expect(await pageScale(page)).toBe(1);
  });
});
