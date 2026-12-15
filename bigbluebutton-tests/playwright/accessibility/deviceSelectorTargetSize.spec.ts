import { devices, expect, Page as PlaywrightPage, TestInfo } from '@playwright/test';
import { randomUUID } from 'crypto';

import { audioCaptionsOverrides } from '../audio/audioCaptions';
import { elements as e } from '../core/elements';
import { graphql } from '../core/graphql';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// WCAG 2.2 SC 2.5.8 (Target Size, Minimum): the arrow that opens the device menu next to the
// microphone and camera buttons is a 24px target, so a near miss opens the menu instead of
// muting or stopping the camera, while the big button keeps working from its center.
// The big button has priority: at the smallest font size (12px) the arrow's target shrinks so
// the big button keeps a 24px strip of its own.
// On phones the camera has no arrow, and the big buttons are smaller and side by side: there the
// target hangs from the drawing's top and outer corner, so the big button keeps its top strip.
const MIN_TARGET = 24;
const RTL_LOCALE = 'userdata-bbb_override_default_locale=ar';
// Points 11px away from the arrow's center: inside a 24px square, outside the 14px drawing.
// The corners are only covered by a square target, not by a 24px circle.
const NEAR_POINTS = [
  [-11, 0],
  [0, -11],
  [-11, -11],
  [11, 11],
];
const SUBMIT_TEXT =
  'mutation SubmitText($transcriptId: String!, $start: Int!, $end: Int!, $text: String!, $transcript: String!, $locale: String!, $isFinal: Boolean!) { captionSubmitText(transcriptId: $transcriptId, start: $start, end: $end, text: $text, transcript: $transcript, locale: $locale, isFinal: $isFinal) }';
const CAPTIONS_ARROW = `${e.startClosedCaptions} + span > button`;
const PHONE_PAIRS = [
  { arrow: e.audioDropdownMenu, big: e.leaveListenOnly },
  { arrow: CAPTIONS_ARROW, big: e.startClosedCaptions },
];
const PAIRS = [
  { arrow: e.audioDropdownMenu, arrowId: 'audioDropdownMenu', big: e.unmuteMicButton },
  { arrow: e.videoDropdownMenu, arrowId: 'videoDropdownMenu', big: e.leaveVideo },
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

// Same font-size change as Settings > Application > Font size.
async function setFontSize(page: PlaywrightPage, size: string, bigButtonSize: number) {
  await page.evaluate((s) => {
    document.documentElement.style.fontSize = s;
  }, size);
  await page.mouse.move(0, 0);
  // the big buttons are 3em: wait until the layout has followed the new size
  await expect.poll(async () => (await page.locator(e.leaveVideo).boundingBox())?.width).toBeCloseTo(bigButtonSize, 0);
}

async function joinWithMicrophoneAndCamera(
  session: MultiUsers,
  page: PlaywrightPage,
  testInfo: TestInfo,
  joinParameter?: string,
) {
  await session.initModPage(page, { testInfo, shouldCloseAudioModal: false, joinParameter });
  await session.modPage.joinMicrophone({ shouldUnmute: false });
  await session.modPage.shareWebcam();
  await page.mouse.move(0, 0);
}

// A click on the arrow opens its menu and leaves the big button as it was.
async function expectArrowOpensMenu(
  page: PlaywrightPage,
  arrow: string,
  big: string,
  x: number,
  y: number,
  touch = false,
) {
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page.locator(arrow)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator(arrow)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator(big)).toBeVisible();
  // Closing the menu gives focus back to the arrow, and the pointer may still rest on it: both
  // show its tooltip over the buttons around it. Move them away so the next hit tests and
  // clicks reach the controls.
  await page.mouse.move(0, 0);
  await page.locator(arrow).blur();
  await expect(page.locator('.tippy-box[data-state="visible"]')).toHaveCount(0);
}

// The other side of the bound: the big buttons still work from their center.
async function expectBigButtonsToggleFromCenter(page: PlaywrightPage) {
  const mic = await centerOf(page, e.unmuteMicButton);
  await page.mouse.click(mic.x, mic.y);
  await expect(page.locator(e.muteMicButton)).toBeVisible();
  const camera = await centerOf(page, e.leaveVideo);
  await page.mouse.click(camera.x, camera.y);
  await expect(page.locator(e.joinVideo)).toBeVisible();
}

// At the default font size: a 24px square target around the arrow.
async function expectFullTargets(page: PlaywrightPage) {
  for (const { arrow, arrowId, big } of PAIRS) {
    const { box, x, y } = await centerOf(page, arrow);
    expect(box.width, `${arrowId} should be at least ${MIN_TARGET}px wide`).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(box.height, `${arrowId} should be at least ${MIN_TARGET}px tall`).toBeGreaterThanOrEqual(MIN_TARGET);
    for (const [dx, dy] of NEAR_POINTS) {
      expect(await buttonAt(page, x + dx, y + dy), `(${dx}, ${dy}) from ${arrowId}'s center should hit it`).toBe(
        arrowId,
      );
    }
    await expectArrowOpensMenu(page, arrow, big, x - 11, y);
  }
}

// At the 12px font size: the big button keeps a 24px strip of its own (the side away from the
// arrow), the arrow's target never gets smaller than its drawing, and it still opens the menu.
async function expectBigButtonsKeepTheirOwnArea(page: PlaywrightPage, rtl: boolean) {
  for (const { arrow, arrowId, big } of PAIRS) {
    const arrowBox = await centerOf(page, arrow);
    const bigBox = (await centerOf(page, big)).box;
    const ownStrip = rtl ? bigBox.x + bigBox.width - (arrowBox.box.x + arrowBox.box.width) : arrowBox.box.x - bigBox.x;
    expect(ownStrip, `${big} should keep a ${MIN_TARGET}px strip of its own`).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(arrowBox.box.width, `${arrowId} should not be smaller than its 12px drawing`).toBeGreaterThanOrEqual(12);
    const inside = rtl ? arrowBox.box.x + arrowBox.box.width + 1 : arrowBox.box.x - 1;
    expect(await buttonAt(page, inside, arrowBox.y), `the point next to ${arrowId} should hit the big button`).toBe(
      big.match(/data-test="([^"]+)"/)?.[1],
    );
    await expectArrowOpensMenu(page, arrow, big, arrowBox.x, arrowBox.y);
  }
}

// On a phone: the arrow's whole 24px box opens its menu, its corner away from the big button
// included, and the big button keeps its 24px top strip and still works from its center.
async function expectPhoneTargets(page: PlaywrightPage) {
  for (const { arrow, big } of PHONE_PAIRS) {
    const arrowBox = (await centerOf(page, arrow)).box;
    const bigBox = (await centerOf(page, big)).box;
    expect(arrowBox.width, `${arrow} should be at least ${MIN_TARGET}px wide`).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(arrowBox.height, `${arrow} should be at least ${MIN_TARGET}px tall`).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(arrowBox.y - bigBox.y, `${big} should keep a ${MIN_TARGET}px strip of its own`).toBeGreaterThanOrEqual(
      MIN_TARGET,
    );
    const bigId = big.match(/data-test="([^"]+)"/)?.[1];
    const arrowX = arrowBox.x + arrowBox.width / 2;
    expect(await buttonAt(page, arrowX, arrowBox.y - 1), `the point above ${arrow} should hit the big button`).toBe(
      bigId,
    );
    // the corner of the box farthest from the drawing: inside the big button, below the drawing
    await expectArrowOpensMenu(page, arrow, big, arrowBox.x + 2, arrowBox.y + arrowBox.height - 2, true);
  }
  const captions = await centerOf(page, e.startClosedCaptions);
  await page.touchscreen.tap(captions.x, captions.y);
  await expect(page.locator(e.stopClosedCaptions)).toBeVisible();
}

test.describe('Device selector arrows target size', { tag: '@ci' }, () => {
  test('gives the microphone and camera arrows a 24px target and keeps the big buttons usable', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await joinWithMicrophoneAndCamera(session, page, testInfo);

    await expectFullTargets(page);
    await expectBigButtonsToggleFromCenter(page);
  });

  for (const rtl of [false, true]) {
    test(`keeps 24px of the big buttons at the smallest font size${rtl ? ' (RTL)' : ''}`, async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const session = new MultiUsers(browser, context);
      await joinWithMicrophoneAndCamera(session, page, testInfo, rtl ? RTL_LOCALE : undefined);
      if (rtl) await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      await expectFullTargets(page);
      await setFontSize(page, '12px', 36);
      await expectBigButtonsKeepTheirOwnArea(page, rtl);
      await expectBigButtonsToggleFromCenter(page);
    });
  }

  test('gives the arrows a 24px target on a phone and keeps the big buttons usable', async ({ browser }, testInfo) => {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await context.newPage();
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, {
      testInfo,
      shouldCloseAudioModal: false,
      clientSettingsOverrides: audioCaptionsOverrides('disabled'),
    });
    await session.modPage.joinMicrophone({ shouldUnmute: false });
    // a caption in a language makes the closed captions button show its arrow
    const result = await graphql(session.modPage, SUBMIT_TEXT, {
      transcriptId: randomUUID(),
      start: 0,
      end: 0,
      text: 'a caption',
      transcript: 'a caption',
      locale: 'en-US',
      isFinal: true,
    });
    expect(result.errors, 'should accept the caption').toBeUndefined();
    await expect(page.locator(CAPTIONS_ARROW)).toBeVisible();
    await page.mouse.move(0, 0);

    await expectPhoneTargets(page);
  });
});
