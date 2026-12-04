import { expect, Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// WCAG 2.2 SC 2.5.8 (Target Size, Minimum): the arrow that opens the device menu next to the
// microphone and camera buttons is a 24px target, so a near miss opens the menu instead of
// muting or stopping the camera, while the big button keeps working from its center.
const MIN_TARGET = 24;
// Points 11px away from the arrow's center: inside a 24px square, outside the 14px drawing.
// The corners are only covered by a square target, not by a 24px circle.
const NEAR_POINTS = [
  [-11, 0],
  [0, -11],
  [-11, -11],
  [11, 11],
];

async function buttonAt(page: PlaywrightPage, x: number, y: number): Promise<string | null> {
  return page.evaluate(
    ([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.getAttribute('data-test') ?? null,
    [x, y],
  );
}

async function centerOf(page: PlaywrightPage, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} has no bounding box`);
  return { box, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe('Device selector arrows target size', { tag: '@ci' }, () => {
  test('gives the microphone and camera arrows a 24px target and keeps the big buttons usable', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, shouldCloseAudioModal: false });
    const { modPage } = session;
    await modPage.joinMicrophone({ shouldUnmute: false });
    await modPage.shareWebcam();
    await page.mouse.move(0, 0);

    const pairs = [
      { arrow: e.audioDropdownMenu, arrowId: 'audioDropdownMenu', big: e.unmuteMicButton },
      { arrow: e.videoDropdownMenu, arrowId: 'videoDropdownMenu', big: e.leaveVideo },
    ];
    for (const { arrow, arrowId, big } of pairs) {
      const { box, x, y } = await centerOf(page, arrow);
      expect(box.width, `${arrowId} should be at least ${MIN_TARGET}px wide`).toBeGreaterThanOrEqual(MIN_TARGET);
      expect(box.height, `${arrowId} should be at least ${MIN_TARGET}px tall`).toBeGreaterThanOrEqual(MIN_TARGET);

      for (const [dx, dy] of NEAR_POINTS) {
        expect(await buttonAt(page, x + dx, y + dy), `(${dx}, ${dy}) from ${arrowId}'s center should hit it`).toBe(
          arrowId,
        );
      }

      // A near miss opens the arrow's menu and leaves the big button as it was.
      await page.mouse.click(x - 11, y);
      await expect(page.locator(arrow)).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(page.locator(arrow)).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator(big)).toBeVisible();
    }

    // The other side of the bound: the big buttons still work from their center.
    const mic = await centerOf(page, e.unmuteMicButton);
    await page.mouse.click(mic.x, mic.y);
    await expect(page.locator(e.muteMicButton)).toBeVisible();
    const camera = await centerOf(page, e.leaveVideo);
    await page.mouse.click(camera.x, camera.y);
    await expect(page.locator(e.joinVideo)).toBeVisible();
  });
});
