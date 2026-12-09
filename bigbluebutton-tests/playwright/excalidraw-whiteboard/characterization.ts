import { expect, type Page as PlaywrightPage, type Route } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { dragAcrossWhiteboard, getPageIdByNum } from '../whiteboard/util';
import { ExcalidrawSync } from './sync';

// Characterization of the Excalidraw whiteboard component (bigbluebutton-html5 excalidraw-whiteboard/
// component.tsx) before its refactor: what the page shows today, read only through the existing
// observables (the test handle on #whiteboard-element, data-test and aria attributes, the element
// mirror, the canvas pixels).

const element = '[data-test="wbElement"]';
const board = '[data-test="excalidrawWhiteboard"]';
const cameraLayer = '[data-test="wbCameraLayer"]';
const editor = '#whiteboard-element .excalidraw';
const staticCanvas = '#whiteboard-element canvas.excalidraw__canvas.static';
const deleteSelectedButton = 'button[data-test="wbDeleteSelectedButton"]';
const pressedTool = 'button[data-test^="wbTool-"][aria-pressed="true"]';
const toolButton = (tool: string) => `button[data-test="wbTool-${tool}"]`;

/** HIGHLIGHT_STYLE of scene.ts: stroke #ffd43b, width 4 (the mirror shows both). */
const HIGHLIGHT_STROKE = 'rgb(255, 212, 59)';
const HIGHLIGHT_STROKE_WIDTH = '4px';

/** VIEWER_SNAP_BACK_MS (200) of the component plus a frame and a margin. */
const SNAP_BACK_WAIT = 1000;

type MirrorItem = { id: string; kind: string; left: number; top: number; stroke: string; strokeWidth: string };

/** Ids, kinds, positions and stroke style of the elements a user's board shows, sorted by id. */
async function mirrorItems(page: PlaywrightPage): Promise<MirrorItem[]> {
  return page.$$eval(element, (items) =>
    items
      .map((item) => {
        const path = getComputedStyle(item.querySelector('svg path')!);
        return {
          id: item.getAttribute('data-element-id') || '',
          kind: item.getAttribute('data-element-kind') || '',
          left: Math.round(parseFloat((item as HTMLElement).style.left)),
          top: Math.round(parseFloat((item as HTMLElement).style.top)),
          stroke: path.stroke,
          strokeWidth: path.strokeWidth,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
}

/** Both users list the same elements (ids and kinds). */
async function expectSameElements(a: Page, b: Page, count: number) {
  await a.waitUntilHaveCountSelector(element, count, ELEMENT_WAIT_LONGER_TIME);
  await b.waitUntilHaveCountSelector(element, count, ELEMENT_WAIT_LONGER_TIME);
  const ids = (items: MirrorItem[]) => items.map((item) => `${item.kind}:${item.id}`);
  await expect
    .poll(async () => ids(await mirrorItems(b.page)), { timeout: ELEMENT_WAIT_LONGER_TIME })
    .toEqual(ids(await mirrorItems(a.page)));
}

type Freedraw = { id: string; x: number; y: number; points: [number, number][]; inProgress: boolean; preview: boolean };

/** The freedraw strokes of a user's scene, with the preview flag, through the test handle. */
async function freedrawElements(page: PlaywrightPage): Promise<Freedraw[]> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor?: { getFreedrawElements?: () => Freedraw[] };
    } | null;
    return whiteboard?.bbbWhiteboardEditor?.getFreedrawElements?.() ?? [];
  });
}

type Camera = { x: number; y: number; z: number };

async function camera(page: PlaywrightPage): Promise<Camera> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor: { getCamera: () => Camera };
    };
    return whiteboard.bbbWhiteboardEditor.getCamera();
  });
}

/** 'page:<pageId>' of the page the board shows (the scene swapped in, not the page subscribed). */
/** 'page:<pageId>' of the page at position `num` of the current presentation. */
async function pageRef(page: PlaywrightPage, num: number): Promise<string> {
  return `page:${await getPageIdByNum(page, num)}`;
}

async function currentPageId(page: PlaywrightPage): Promise<string> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor: { getCurrentPageId: () => string };
    };
    return whiteboard.bbbWhiteboardEditor.getCurrentPageId();
  });
}

type SceneCounters = { frames: number; ops: number; previewsDropped: number; writes: number };

/** The scene coalescer counters the component exposes as window.bbbWhiteboardScene. */
async function sceneCounters(page: PlaywrightPage): Promise<SceneCounters> {
  return page.evaluate(() => {
    const counters = (window as unknown as { bbbWhiteboardScene?: SceneCounters }).bbbWhiteboardScene;
    if (!counters) throw new Error('window.bbbWhiteboardScene is not set');
    return { ...counters };
  });
}

/** The camera the mirror follows: the transform of its layer, "scale(z) translate(xpx, ypx)". */
async function cameraLayerTransform(page: PlaywrightPage): Promise<string> {
  return page.$eval(cameraLayer, (layer) => (layer as HTMLElement).style.transform);
}

/** Keeps every transform the mirror layer goes through from now on (window.bbbCameraLayerLog). */
async function recordCameraLayerTransforms(page: PlaywrightPage) {
  await page.$eval(cameraLayer, (layer) => {
    const log: string[] = [];
    (window as unknown as { bbbCameraLayerLog: string[] }).bbbCameraLayerLog = log;
    new MutationObserver(() => log.push((layer as HTMLElement).style.transform)).observe(layer, {
      attributes: true,
      attributeFilter: ['style'],
    });
  });
}

async function recordedCameraLayerTransforms(page: PlaywrightPage): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { bbbCameraLayerLog?: string[] }).bbbCameraLayerLog ?? []);
}

/**
 * Emulates the tab going to the background and back: document.visibilityState is shadowed on the
 * document (the component reads it on every preview and in its visibilitychange handler) and the
 * event is dispatched. Back to visible, the own property goes and the real state shows again.
 */
async function setTabHidden(page: PlaywrightPage, hidden: boolean) {
  await page.evaluate((isHidden) => {
    if (isHidden) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
      delete (document as unknown as { visibilityState?: string }).visibilityState;
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await expect
    .poll(() => page.evaluate(() => document.visibilityState), { timeout: 2000 })
    .toBe(hidden ? 'hidden' : 'visible');
}

/** One pencil stroke across the board (30% to 60% of its width) at `y` (fraction of its height). */
async function pencilStroke(user: Page, y: number) {
  await user.waitAndClick(e.wbPencilShape);
  await dragAcrossWhiteboard(user, y, y + 0.02);
}

/** A band of the board, in page coordinates. */
type Band = { x0: number; y0: number; x1: number; y1: number };

type CanvasPixels = { opaqueOutsideBand: number; darkInBand: number };

/**
 * Pixels of Excalidraw's static canvas (the one the slide and the drawings are painted on): how many
 * are painted at all outside `band` (the slide shows there when it is painted) and how many are dark
 * inside it (the pencil strokes drawn there, stroke #1e1e1e).
 */
async function canvasPixels(page: PlaywrightPage, band: Band): Promise<CanvasPixels> {
  return page.evaluate(
    ({ selector, area }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(selector);
      if (!canvas) throw new Error('static canvas not found');
      const rect = canvas.getBoundingClientRect();
      const sx = canvas.width / rect.width;
      const sy = canvas.height / rect.height;
      const x0 = Math.round((area.x0 - rect.left) * sx);
      const x1 = Math.round((area.x1 - rect.left) * sx);
      const y0 = Math.round((area.y0 - rect.top) * sy);
      const y1 = Math.round((area.y1 - rect.top) * sy);
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let opaqueOutsideBand = 0;
      let darkInBand = 0;
      for (let y = 0; y < canvas.height; y += 1) {
        const inRow = y >= y0 && y < y1;
        for (let x = 0; x < canvas.width; x += 1) {
          const i = (y * canvas.width + x) * 4;
          const alpha = data[i + 3];
          const inBand = inRow && x >= x0 && x < x1;
          if (alpha > 0 && !inBand) opaqueOutsideBand += 1;
          if (inBand && alpha > 128 && data[i] < 96 && data[i + 1] < 96 && data[i + 2] < 96) darkInBand += 1;
        }
      }
      return { opaqueOutsideBand, darkInBand };
    },
    { selector: staticCanvas, area: band },
  );
}

/** Holds every request of the slide at position `num` of the presentation until `release()`; later ones pass. */
async function holdSlide(page: PlaywrightPage, num: number) {
  const held: Route[] = [];
  let released = false;
  const pageId = await getPageIdByNum(page, num);
  const matches = (url: URL) => url.pathname.endsWith(`/svg/${pageId}`);
  await page.route(matches, async (route) => {
    if (released) {
      await route.continue().catch(() => {});
      return;
    }
    held.push(route);
  });
  return {
    held,
    release: async () => {
      released = true;
      await Promise.all(held.splice(0).map((route) => route.continue().catch(() => {})));
      await page.unroute(matches).catch(() => {});
    },
  };
}

export class ExcalidrawCharacterization extends ExcalidrawSync {
  /** Both boards shown and their whiteboard sockets open (the welcome brought the permissions). */
  async waitForBoards() {
    for (const user of [this.modPage, this.userPage]) {
      await user.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
      await expect(user.page.locator(board)).toHaveAttribute('data-sync-status', 'open', {
        timeout: ELEMENT_WAIT_LONGER_TIME,
      });
    }
  }

  // -------------------------------------------------------------------------------------------
  // visibility.spec.ts

  // A hidden viewer tab shows no preview (component.tsx: onPreview and applyPreviews return while
  // hidden, the visibilitychange handler ends the ones shown) and writes nothing to its scene until
  // it is shown again; back in the foreground, every committed stroke of the writer is there.
  async hiddenTabDropsPreviewsAndAppliesHeldChanges() {
    await this.waitForBoards();
    // One committed stroke on both boards before the tab goes to the background.
    await pencilStroke(this.modPage, 0.15);
    await expectSameElements(this.modPage, this.userPage, 1);

    await setTabHidden(this.userPage.page, true);

    // A slow in-progress stroke of the writer: its previews reach the hidden viewer and are dropped.
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    await this.modPage.waitAndClick(e.wbPencilShape);
    await this.modPage.page.mouse.move(box.x + 0.3 * box.width, box.y + 0.35 * box.height);
    await this.modPage.page.mouse.down();
    for (let i = 1; i <= 8; i += 1) {
      await this.modPage.page.mouse.move(
        box.x + (0.3 + i * 0.035) * box.width,
        box.y + (0.35 + (i % 2) * 0.02) * box.height,
        { steps: 4 },
      );
      await this.modPage.page.waitForTimeout(150);
      const drawing = await freedrawElements(this.modPage.page);
      expect(
        drawing.some((stroke) => stroke.inProgress),
        'the writer is in the middle of a stroke',
      ).toBe(true);
      const seen = await freedrawElements(this.userPage.page);
      expect(
        seen.filter((stroke) => stroke.preview),
        'no preview is flagged on the hidden viewer',
      ).toEqual([]);
      expect(seen, 'the hidden viewer still shows only the stroke it had').toHaveLength(1);
    }
    await this.modPage.page.mouse.up();
    // Two more committed strokes while the tab is still hidden: held, not applied.
    await pencilStroke(this.modPage, 0.55);
    await pencilStroke(this.modPage, 0.65);
    await this.modPage.waitUntilHaveCountSelector(element, 4, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.page.waitForTimeout(1000);
    const whileHidden = await freedrawElements(this.userPage.page);
    expect(whileHidden, 'the committed strokes are held while the tab is hidden').toHaveLength(1);
    expect(whileHidden.filter((stroke) => stroke.preview)).toEqual([]);

    await setTabHidden(this.userPage.page, false);
    await expect
      .poll(async () => (await freedrawElements(this.userPage.page)).length, {
        message: 'every committed stroke of the writer reaches the viewer once it is shown again',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBe(4);
    const back = await freedrawElements(this.userPage.page);
    expect(
      back.filter((stroke) => stroke.preview),
      'no element is flagged preview after the return',
    ).toEqual([]);
    await expectSameElements(this.modPage, this.userPage, 4);
  }

  // The remote changes of a viewer go through the scene coalescer (component.tsx sceneUpdates):
  // frames, operations and writes advance while another user draws, one write per frame at most.
  async sceneCoalescerCountersAdvance() {
    await this.waitForBoards();
    const before = await sceneCounters(this.userPage.page);
    await pencilStroke(this.modPage, 0.2);
    await pencilStroke(this.modPage, 0.4);
    await pencilStroke(this.modPage, 0.6);
    await expectSameElements(this.modPage, this.userPage, 3);
    await expect
      .poll(async () => (await sceneCounters(this.userPage.page)).writes, { timeout: ELEMENT_WAIT_LONGER_TIME })
      .toBeGreaterThan(before.writes);
    const after = await sceneCounters(this.userPage.page);
    this.userPage.testInfo?.annotations.push({
      type: 'scene counters',
      description: `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`,
    });
    expect(after.frames, 'frames advance').toBeGreaterThan(before.frames);
    expect(after.ops, 'operations advance').toBeGreaterThan(before.ops);
    expect(after.writes, 'writes advance').toBeGreaterThan(0);
    expect(after.ops, 'at least one operation per write').toBeGreaterThanOrEqual(after.writes);
  }

  // -------------------------------------------------------------------------------------------
  // tools.spec.ts

  // The highlighter sets its own stroke style and puts the previous one back when another tool is
  // picked (component.tsx selectTool / restoreStyle); the highlight stroke is marked as such.
  async highlighterRestoresPreviousStyle() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    // A stroke color that is not the default, so a restore reads differently from a reset.
    await this.modPage.waitAndClick(e.wbPencilShape);
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await this.modPage.waitAndClick(e.wbColorRed);
    await this.modPage.waitAndClick(e.whiteboardStyles);
    await pencilStroke(this.modPage, 0.2);
    await this.modPage.waitUntilHaveCountSelector(element, 1, ELEMENT_WAIT_LONGER_TIME);

    await this.modPage.waitAndClick(toolButton('highlight'));
    await expect(this.modPage.page.locator(toolButton('highlight'))).toHaveAttribute('aria-pressed', 'true');
    await dragAcrossWhiteboard(this.modPage, 0.4, 0.42);
    await this.modPage.waitUntilHaveCountSelector(element, 2, ELEMENT_WAIT_LONGER_TIME);

    await pencilStroke(this.modPage, 0.6);
    await this.modPage.waitUntilHaveCountSelector(element, 3, ELEMENT_WAIT_LONGER_TIME);
    // The highlight mark is set as the stroke is committed; the mirror shows it a moment later.
    await expect(this.modPage.page.locator(`${element}[data-element-kind="highlight"]`)).toHaveCount(1, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });

    const items = await mirrorItems(this.modPage.page);
    const highlight = items.find((item) => item.kind === 'highlight')!;
    const pencil = items.filter((item) => item.kind === 'draw').sort((a, b) => a.top - b.top);
    expect(pencil, 'two pencil strokes, the one before and the one after the highlighter').toHaveLength(2);
    expect(highlight.stroke, 'the highlighter stroke has the highlight color').toBe(HIGHLIGHT_STROKE);
    expect(highlight.strokeWidth, 'the highlighter stroke has the highlight width').toBe(HIGHLIGHT_STROKE_WIDTH);
    expect(pencil[0].stroke, 'the first pencil stroke has the color picked').toBe('rgb(224, 49, 49)');
    expect(pencil[1].stroke, 'the pencil stroke after the highlighter has the color used before it').toBe(
      pencil[0].stroke,
    );
    expect(pencil[1].strokeWidth, 'and its width').toBe(pencil[0].strokeWidth);
  }

  // The first time a user can draw, the configured initial tool is selected for them
  // (component.tsx: the initialToolSetRef effect on permissions.canWrite).
  async initialToolOnFirstWriteAccess() {
    await this.waitForBoards();
    await expect(this.userPage.page.locator(e.wbToolbar), 'the viewer has no toolbar yet').toHaveCount(0);
    const initialTool = await this.userPage.page.evaluate(
      () =>
        (
          window as unknown as {
            meetingClientSettings: { public: { excalidrawWhiteboard: { toolbar: { initialSelectedTool: string } } } };
          }
        ).meetingClientSettings.public.excalidrawWhiteboard.toolbar.initialSelectedTool,
    );
    this.userPage.testInfo?.annotations.push({ type: 'initial tool', description: initialTool });

    await this.giveViewerWriteAccess();
    await expect(this.userPage.page.locator(toolButton(initialTool))).toHaveAttribute('aria-pressed', 'true', {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect(this.userPage.page.locator(pressedTool), 'one tool pressed').toHaveCount(1);
  }

  // The hand tool is only for users who may move their view; a presenter on it who loses the role
  // (and keeps writing through multi-user access) is put on the fallback tool, select.
  async toolFallsBackWhenPresenterRoleIsLost() {
    await this.giveViewerWriteAccess();
    await this.modPage.waitAndClick(toolButton('hand'));
    await expect(this.modPage.page.locator(toolButton('hand'))).toHaveAttribute('aria-pressed', 'true');

    // The presenter role goes to the viewer (the steps of MultiUsers.makePresenter, without its check
    // that the moderator loses the toolbar: with multi-user on, the moderator keeps writing).
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.userListItem);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.makePresenter);
    await this.userPage.hasElement(
      e.presentationToolbarWrapper,
      'should display the presentation toolbar for the new presenter',
      ELEMENT_WAIT_LONGER_TIME,
    );

    await expect(this.modPage.page.locator(toolButton('hand')), 'the hand tool leaves the toolbar').toHaveCount(0, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect(this.modPage.page.locator(e.wbToolbar), 'the moderator still writes').toBeVisible();
    await expect(this.modPage.page.locator(toolButton('select')), 'the fallback tool is select').toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(this.modPage.page.locator(pressedTool), 'one tool pressed').toHaveCount(1);
  }

  // The presenter's arrow keys change the slide only when nothing is selected or edited
  // (component.tsx onKeyDownCapture).
  async presenterArrowKeysChangeSlidesOnlyWithNothingSelected() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    expect(await currentPageId(this.modPage.page)).toBe(await pageRef(this.modPage.page, 1));
    // A rectangle just drawn is selected (Excalidraw selects the new shape).
    await this.modPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(this.modPage, 0.3, 0.5);
    await this.modPage.hasElement(e.wbDrawnShape, 'should draw the rectangle', ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElementEnabled(deleteSelectedButton, 'the rectangle is selected');

    const excalidraw = this.modPage.page.locator(editor);
    await excalidraw.focus();
    await this.modPage.page.keyboard.press('ArrowRight');
    await this.modPage.page.waitForTimeout(1500);
    expect(await currentPageId(this.modPage.page), 'the page stays with a shape selected').toBe(
      await pageRef(this.modPage.page, 1),
    );

    // A click on an empty spot of the board with the selection tool clears the selection (Escape
    // finalizes an edit but keeps the selection on this Excalidraw).
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    await this.modPage.page.mouse.click(box.x + 0.85 * box.width, box.y + 0.85 * box.height);
    await this.modPage.hasElementDisabled(deleteSelectedButton, 'nothing is selected');
    await excalidraw.focus();
    await this.modPage.page.keyboard.press('ArrowRight');
    await expect
      .poll(() => currentPageId(this.modPage.page), {
        message: 'the next page shows with nothing selected',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBe(await pageRef(this.modPage.page, 2));
  }

  // -------------------------------------------------------------------------------------------
  // view.spec.ts

  // A viewer without write access follows the presenter: a keyboard shortcut Excalidraw handles on
  // its container (zoom in: Ctrl and =) moves their view, and the component puts it back after
  // VIEWER_SNAP_BACK_MS (component.tsx onScrollChange). The mirror layer follows every scroll change
  // of Excalidraw, so it shows the move and the return; the test handle's camera is the one applied.
  async viewerViewSnapsBackAfterKeyboardScroll() {
    await this.waitForBoards();
    await expect(this.userPage.page.locator(e.wbToolbar), 'the viewer cannot write').toHaveCount(0);
    // The presenter's viewport reached the viewer and is applied; nothing moves it now.
    await this.userPage.page.waitForTimeout(1000);
    const initialCamera = await camera(this.userPage.page);
    const initialTransform = await cameraLayerTransform(this.userPage.page);
    expect(initialTransform).toContain('scale(');
    await recordCameraLayerTransforms(this.userPage.page);

    await this.userPage.page.$eval(editor, (target) => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: '=', code: 'Equal', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await expect
      .poll(async () => (await recordedCameraLayerTransforms(this.userPage.page)).some((t) => t !== initialTransform), {
        message: 'the shortcut moved the view of the viewer',
        timeout: 2000,
      })
      .toBe(true);
    await expect
      .poll(() => cameraLayerTransform(this.userPage.page), {
        message: 'the view is back on the presenter camera',
        timeout: SNAP_BACK_WAIT,
      })
      .toBe(initialTransform);
    expect(await camera(this.userPage.page), 'the camera is the one the viewer had').toEqual(initialCamera);
    expect(await currentPageId(this.userPage.page)).toBe(await pageRef(this.modPage.page, 1));
  }

  // The next slide's SVG is held past slideSwapDecodeTimeoutMs: the page is shown without it and can
  // be drawn on; when the SVG arrives it is painted under the drawings (component.tsx swapToPage with
  // a null slide, then addLateSlide).
  async lateSlideIsPlacedUnderTheDrawings() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    expect(await currentPageId(this.modPage.page)).toBe(await pageRef(this.modPage.page, 1));
    const timeoutMs = await this.modPage.page.evaluate(
      () =>
        (
          window as unknown as {
            meetingClientSettings: { public: { whiteboard: { slideSwapDecodeTimeoutMs: number } } };
          }
        ).meetingClientSettings.public.whiteboard.slideSwapDecodeTimeoutMs,
    );
    this.modPage.testInfo?.annotations.push({ type: 'slideSwapDecodeTimeoutMs', description: String(timeoutMs) });

    const slide = await holdSlide(this.modPage.page, 2);
    try {
      await this.modPage.waitAndClick(e.nextSlide);
      await expect
        .poll(() => currentPageId(this.modPage.page), {
          message: 'the page is shown once the slide wait times out',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBe(await pageRef(this.modPage.page, 2));
      await expect.poll(() => slide.held.length, { message: 'the slide request is held' }).toBeGreaterThan(0);
      await expect(this.modPage.page.locator(e.whiteboard)).toHaveAttribute('data-ready', 'true');

      // Drawings on the page before its slide: three pencil strokes in a band near the top, where
      // slide 2 of the default presentation has nothing painted.
      const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
      const band: Band = {
        x0: box.x + 0.28 * box.width,
        y0: box.y + 0.1 * box.height,
        x1: box.x + 0.62 * box.width,
        y1: box.y + 0.26 * box.height,
      };
      const empty = await canvasPixels(this.modPage.page, band);
      expect(empty.darkInBand, 'nothing dark in the band before drawing').toBeLessThan(50);
      await pencilStroke(this.modPage, 0.13);
      await pencilStroke(this.modPage, 0.17);
      await pencilStroke(this.modPage, 0.21);
      await this.modPage.waitUntilHaveCountSelector(e.wbDraw, 3, ELEMENT_WAIT_LONGER_TIME);
      await expect
        .poll(async () => (await canvasPixels(this.modPage.page, band)).darkInBand, {
          message: 'the strokes are painted',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBeGreaterThan(200);
      const drawn = await canvasPixels(this.modPage.page, band);

      await slide.release();
      await expect
        .poll(async () => (await canvasPixels(this.modPage.page, band)).opaqueOutsideBand, {
          message: 'the slide is painted once its request is released',
          timeout: ELEMENT_WAIT_LONGER_TIME,
        })
        .toBeGreaterThan(drawn.opaqueOutsideBand + 200);
      const withSlide = await canvasPixels(this.modPage.page, band);
      this.modPage.testInfo?.annotations.push({
        type: 'canvas pixels',
        description: `drawn ${JSON.stringify(drawn)} with slide ${JSON.stringify(withSlide)}`,
      });
      expect(withSlide.darkInBand, 'the strokes stay visible over the slide').toBeGreaterThanOrEqual(
        Math.floor(drawn.darkInBand * 0.7),
      );
      await this.modPage.hasElementCount(e.wbDraw, 3, 'the mirror still lists the three strokes');
      expect(await freedrawElements(this.modPage.page)).toHaveLength(3);
      expect(await currentPageId(this.modPage.page)).toBe(await pageRef(this.modPage.page, 2));
    } finally {
      await slide.release();
    }
  }
}
