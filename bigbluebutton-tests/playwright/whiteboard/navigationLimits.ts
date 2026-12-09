import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { MultiUsers } from '../user/multiusers';

type Box = { x: number; y: number; width: number; height: number };

// Where the current slide is drawn on screen. The slide moves or changes size whenever the user's
// view of the whiteboard pans or zooms.
async function slideBox(testPage: Page): Promise<Box> {
  const box = await testPage.page.locator(e.currentSlideImg).first().boundingBox();
  if (!box) throw new Error('slide bounding box not available');
  return box;
}

// The slide once the page layout has settled (panels, notifications and the camera calibration
// move it for a moment after joining): three readings in a row, 300 ms apart, that agree.
async function settledSlideBox(testPage: Page): Promise<Box> {
  let previous = await slideBox(testPage);
  let stable = 0;
  for (let i = 0; i < 40 && stable < 2; i += 1) {
    await testPage.page.waitForTimeout(300);
    const current = await slideBox(testPage);
    const same =
      Math.abs(current.x - previous.x) <= 1 &&
      Math.abs(current.y - previous.y) <= 1 &&
      Math.abs(current.width - previous.width) <= 1;
    stable = same ? stable + 1 : 0;
    previous = current;
  }
  return previous;
}

function expectSameBox(actual: Box, expected: Box, description: string) {
  expect(Math.abs(actual.x - expected.x), `${description}: horizontal position`).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.y - expected.y), `${description}: vertical position`).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.width - expected.width), `${description}: size`).toBeLessThanOrEqual(1);
}

async function boardCenter(testPage: Page) {
  const box = await testPage.getElementBoundingBox(e.whiteboard);
  if (!box) throw new Error('whiteboard bounding box not available');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// A two-finger move on a touchpad reaches the page as wheel events without a modifier key; a
// pinch arrives as wheel events with Ctrl. The slide is read after every event, so a view that
// moves and is put back later still fails.
async function wheelKeepsSlide(
  testPage: Page,
  start: Box,
  deltaX: number,
  deltaY: number,
  description: string,
  modifier?: 'Control' | 'Shift',
) {
  const { page } = testPage;
  if (modifier) await page.keyboard.down(modifier);
  for (let i = 0; i < 6; i += 1) {
    await page.mouse.wheel(deltaX, deltaY);
    await page.waitForTimeout(50);
    expectSameBox(await slideBox(testPage), start, `${description} (event ${i + 1})`);
  }
  if (modifier) await page.keyboard.up(modifier);
  await page.waitForTimeout(300);
  expectSameBox(await slideBox(testPage), start, `${description} (after the gesture)`);
}

// The presenter's wheel setting: true (stock 4.0) means the wheel scrolls and Ctrl/Cmd + wheel
// zooms; false means every wheel event zooms (BBB 3.0 behaviour).
async function wheelZoomRequiresCtrl(testPage: Page): Promise<boolean> {
  return testPage.page.evaluate(
    () =>
      (window as unknown as { meetingClientSettings: { public: { whiteboard: { wheelZoomRequiresCtrl?: boolean } } } })
        .meetingClientSettings.public.whiteboard.wheelZoomRequiresCtrl ?? true,
  );
}

// The zoom of the presentation toolbar, in percent (it is rounded: 125% may read 124%).
async function zoomLabel(testPage: Page): Promise<number> {
  const text = (await testPage.page.locator(e.resetZoomButton).innerText()).trim();
  return parseInt(text, 10);
}

async function expectZoom(testPage: Page, expected: number, description: string) {
  expect(Math.abs((await zoomLabel(testPage)) - expected), `${description} (${expected}%)`).toBeLessThanOrEqual(1);
}

// One wheel notch over a point of the board, then time for the camera to settle (wheel events
// that come too close together may be merged).
async function wheelNotch(testPage: Page, at: { x: number; y: number }, deltaY: number, ctrl: boolean) {
  const { page } = testPage;
  await page.mouse.move(at.x, at.y);
  if (ctrl) await page.keyboard.down('Control');
  await page.mouse.wheel(0, deltaY);
  if (ctrl) await page.keyboard.up('Control');
  await page.waitForTimeout(600);
}

// Where a screen point falls on the slide, as fractions of the slide's width and height: a zoom
// "at the pointer" keeps them.
const onSlide = (box: Box, at: { x: number; y: number }) => ({
  fx: (at.x - box.x) / box.width,
  fy: (at.y - box.y) / box.height,
});

// From a fresh 100% (the reset button is disabled there), with the toolbar's zoom-in button.
async function zoomToStep(testPage: Page, percent: number) {
  for (let p = 100; p < percent; p += 25) {
    await testPage.waitAndClick(e.zoomInButton);
    await testPage.page.waitForTimeout(500);
  }
}

export class NavigationLimits extends MultiUsers {
  // The presenter cannot move or shrink the slide when it fits the whiteboard (100%) and the
  // whiteboard is not infinite.
  async presenterCannotMoveSlideAtFitZoom() {
    const presenter = this.modPage;
    await presenter.hasElement(e.whiteboard, 'should display the whiteboard');
    const center = await boardCenter(presenter);
    await presenter.page.mouse.move(center.x, center.y);
    const start = await settledSlideBox(presenter);

    await wheelKeepsSlide(presenter, start, 60, 40, 'two-finger touchpad move');
    await wheelKeepsSlide(presenter, start, 0, 80, 'Shift + wheel', 'Shift');
    await wheelKeepsSlide(presenter, start, 0, 100, 'Ctrl + wheel (touchpad pinch out)', 'Control');
    await presenter.waitAndClick(e.wbHandButton);
    await presenter.page.mouse.move(center.x, center.y);
    await presenter.page.mouse.down();
    await presenter.page.mouse.move(center.x - 200, center.y - 120, { steps: 10 });
    await presenter.page.mouse.up();
    await presenter.page.waitForTimeout(500);
    expectSameBox(await slideBox(presenter), start, 'hand tool drag');
    await expect(presenter.page.locator(e.resetZoomButton), 'zoom should stay at 100%').toContainText('100%');
  }

  // A viewer and a moderator who is not the presenter, with multi-user whiteboard off, can neither
  // draw nor move or zoom their view of the whiteboard.
  async nonWritersCannotInteract() {
    for (const [who, testPage] of [
      ['viewer', this.userPage],
      ['moderator who is not the presenter', this.modPage2],
    ] as const) {
      await testPage.hasElement(e.whiteboard, `should display the whiteboard for the ${who}`);
      await testPage.wasRemoved(e.wbToolbar, `should not display the whiteboard toolbar for the ${who}`);
      const center = await boardCenter(testPage);
      const start = await settledSlideBox(testPage);
      const drawsBefore = await this.modPage.getSelectorCount(e.wbDraw);

      const { page } = testPage;
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      await page.mouse.move(center.x - 200, center.y - 120, { steps: 10 });
      expectSameBox(await slideBox(testPage), start, `${who}: in the middle of a drag`);
      await page.mouse.up();
      await page.waitForTimeout(1000);
      expectSameBox(await slideBox(testPage), start, `${who}: after a drag`);
      await expect(this.modPage.page.locator(e.wbDraw), `the ${who}'s drag should not draw anything`).toHaveCount(
        drawsBefore,
      );

      await page.mouse.move(center.x, center.y);
      await wheelKeepsSlide(testPage, start, 60, 40, `${who}: two-finger touchpad move`);
      await wheelKeepsSlide(testPage, start, 0, 100, `${who}: Ctrl + wheel (touchpad pinch out)`, 'Control');
    }
  }

  // Issue 1: a viewer with whiteboard access on a small window (a 720p laptop) can open the style
  // panel and change the color of a shape.
  async writerChangesStyleInSmallWindow() {
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    const viewer = this.userPage;
    await viewer.page.setViewportSize({ width: 1028, height: 568 });
    await viewer.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar for the viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await viewer.page.waitForTimeout(1000);
    await viewer.waitAndClick(e.wbRectangleShape);
    const box = await viewer.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    await viewer.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await viewer.page.mouse.down();
    await viewer.page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 8 });
    await viewer.page.mouse.up();
    await viewer.page.keyboard.press('v');
    await viewer.waitAndClick(e.whiteboardStyles);
    await viewer.waitAndClick(e.wbColorRed);
    await viewer.press('Escape');
    await expect
      .poll(() => viewer.page.$eval(`${e.wbDrawnShape} svg path`, (element) => getComputedStyle(element).stroke), {
        message: 'the shape should become red',
        timeout: 5000,
      })
      .toBe('rgb(224, 49, 49)');
  }

  // Issue 2: the wheel zooms at the pointer in steps of 25% (with the stock setting, Ctrl/Cmd +
  // wheel; with wheelZoomRequiresCtrl false, the bare wheel); a touchpad pinch
  // (many small Ctrl + wheel events) moves in the same 25% steps.
  async wheelZoomsAtPointer() {
    const presenter = this.modPage;
    await presenter.hasElement(e.whiteboard, 'should display the whiteboard');
    const ctrl = await wheelZoomRequiresCtrl(presenter);
    const box = await presenter.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    const at = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.6 };
    const start = await settledSlideBox(presenter);
    await expectZoom(presenter, 100, 'should start at 100%');

    await wheelNotch(presenter, at, -100, ctrl);
    const once = await slideBox(presenter);
    await expectZoom(presenter, 125, 'one notch should zoom to 125%');
    const before = onSlide(start, at);
    const after = onSlide(once, at);
    expect(Math.abs(after.fx - before.fx), 'the point under the pointer should stay put (x)').toBeLessThanOrEqual(0.01);
    expect(Math.abs(after.fy - before.fy), 'the point under the pointer should stay put (y)').toBeLessThanOrEqual(0.01);

    await wheelNotch(presenter, at, -100, ctrl);
    await expectZoom(presenter, 150, 'a second notch should zoom to 150%');
    await wheelNotch(presenter, at, 100, ctrl);
    await expectZoom(presenter, 125, 'a notch back should zoom out to 125%');

    const { page } = presenter;
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down('Control');
    for (let i = 0; i < 10; i += 1) {
      await page.mouse.wheel(0, -4);
      await page.waitForTimeout(30);
    }
    await page.keyboard.up('Control');
    await page.waitForTimeout(600);
    // A fast stream climbs well past one step, and never beyond 400%.
    const pinched = await zoomLabel(presenter);
    expect(pinched, 'a touchpad pinch should zoom in by more than one step').toBeGreaterThan(175);
    expect(pinched, 'a touchpad pinch should stop at 400%').toBeLessThanOrEqual(400);
  }

  // Issue 3: a viewer with whiteboard access cannot move their view of a zoomed slide (hand tool,
  // Space + drag): they follow the presenter.
  async writerCannotMoveZoomedSlide() {
    const presenter = this.modPage;
    await presenter.waitAndClick(e.multiUsersWhiteboardOn);
    await zoomToStep(presenter, 125);
    const viewer = this.userPage;
    await viewer.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
    await viewer.page.waitForTimeout(1500);
    const center = await boardCenter(viewer);
    const start = await settledSlideBox(viewer);
    const { page } = viewer;
    const drag = async (description: string) => {
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      await page.mouse.move(center.x - 200, center.y - 120, { steps: 10 });
      expectSameBox(await slideBox(viewer), start, `${description}: in the middle of the drag`);
      await page.mouse.up();
      await page.waitForTimeout(800);
      expectSameBox(await slideBox(viewer), start, `${description}: after the drag`);
    };
    const hand = page.locator(e.wbHandButton).first();
    if (await hand.isVisible()) {
      await hand.click();
      await drag('hand tool drag');
    }
    await viewer.waitAndClick(e.wbPencilShape);
    await page.mouse.move(center.x, center.y);
    await page.keyboard.down('Space');
    await drag('Space + drag');
    await page.keyboard.up('Space');
    // A middle-button drag is not checked.
  }

  // Issue 4: the presenter's wheel on a zoomed slide: with the stock
  // setting the bare wheel scrolls the slide vertically only (Ctrl/Cmd + wheel zooms); with
  // wheelZoomRequiresCtrl false the wheel only ever zooms, it never scrolls.
  async presenterWheelOnZoomedSlide() {
    const presenter = this.modPage;
    await presenter.hasElement(e.whiteboard, 'should display the whiteboard');
    const ctrl = await wheelZoomRequiresCtrl(presenter);
    await zoomToStep(presenter, 125);
    const box = await presenter.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    const at = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.5 };
    const start = await settledSlideBox(presenter);

    await wheelNotch(presenter, at, 100, false);
    const after = await slideBox(presenter);
    if (ctrl) {
      await expectZoom(presenter, 125, 'the bare wheel should not zoom');
      expect(Math.abs(after.x - start.x), 'the bare wheel should not scroll sideways').toBeLessThanOrEqual(1);
      expect(start.y - after.y, 'the bare wheel down should scroll the slide up').toBeGreaterThan(5);
    } else {
      await expectZoom(presenter, 100, 'the bare wheel down should zoom out one step');
    }
    // Shift + wheel never scrolls sideways (there is no horizontal wheel scroll); with the wheel
    // zooming, Shift changes nothing either.
    await presenter.waitAndClick(e.zoomInButton);
    await presenter.page.waitForTimeout(600);
    const beforeShift = await settledSlideBox(presenter);
    await presenter.page.mouse.move(at.x, at.y);
    await presenter.page.keyboard.down('Shift');
    await presenter.page.mouse.wheel(0, 100);
    await presenter.page.keyboard.up('Shift');
    await presenter.page.waitForTimeout(600);
    const afterShift = await slideBox(presenter);
    if (ctrl) {
      expect(Math.abs(afterShift.x - beforeShift.x), 'Shift + wheel should not scroll sideways').toBeLessThanOrEqual(1);
    } else {
      await expectZoom(presenter, 100, 'Shift + wheel down should zoom out one step');
    }
  }

  // Issue 5 (not reproduced, kept as a guard): a viewer with whiteboard access on a small window
  // moves the rectangle and the sticky note they drew.
  async writerMovesOwnShapesInSmallWindow() {
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    const viewer = this.userPage;
    await viewer.page.setViewportSize({ width: 1028, height: 568 });
    await viewer.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar for the viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await viewer.page.waitForTimeout(1000);
    const box = await viewer.getElementBoundingBox(e.whiteboard);
    if (!box) throw new Error('whiteboard bounding box not available');
    const { page } = viewer;
    await viewer.waitAndClick(e.wbRectangleShape);
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.7, { steps: 6 });
    await page.mouse.up();
    await viewer.waitAndClick(e.wbStickyNoteShape);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.5);
    await page.waitForTimeout(600);
    await page.keyboard.type('mine');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);
    for (const [kind, selector, byOutline] of [
      ['rectangle', e.wbDrawnShape, true],
      ['sticky note', e.wbTypedStickyNote, false],
    ] as const) {
      // Back to the select tool (its shortcut).
      await page.keyboard.press('Escape');
      await page.keyboard.press('v');
      await page.waitForTimeout(300);
      const shape = page.locator(selector).last();
      const before = await shape.boundingBox();
      if (!before) throw new Error(`${kind} not found`);
      // The rectangle is grabbed by its outline, the note by its body away from its text.
      const sx = byOutline ? before.x + 2 : before.x + before.width * 0.15;
      const sy = byOutline ? before.y + before.height / 2 : before.y + before.height * 0.15;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(sx + 60, sy + 30, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(1200);
      const moved = await page.locator(selector).last().boundingBox();
      expect(moved && moved.x - before.x, `the viewer should move their own ${kind}`).toBeGreaterThan(20);
    }
  }
}
