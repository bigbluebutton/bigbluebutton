import { type BrowserContext, expect, type Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { MultiUsers } from '../user/multiusers';
import { dragAcrossWhiteboard } from '../whiteboard/util';

const element = '[data-test="wbElement"]';

/**
 * The whiteboard socket path the client is configured with (public.excalidrawWhiteboard.socketPath):
 * /whiteboard/ws by default; EXCALIDRAW_SOCKET_PATH sets another one.
 */
export const WHITEBOARD_SOCKET_PATH = process.env.EXCALIDRAW_SOCKET_PATH || '/whiteboard/ws';

/** Ids and main properties of the elements a user's board shows, sorted by id. */
async function boardState(page: PlaywrightPage) {
  return page.$$eval(element, (items) =>
    items
      .map((item) => ({
        id: item.getAttribute('data-element-id'),
        kind: item.getAttribute('data-element-kind'),
        text: item.textContent,
        left: Math.round(parseFloat((item as HTMLElement).style.left)),
        top: Math.round(parseFloat((item as HTMLElement).style.top)),
        stroke: getComputedStyle(item.querySelector('svg path')!).stroke,
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),
  );
}

/** Both users end up with the same board (ids, kinds, text, position and color). */
async function expectSameBoard(a: Page, b: Page, count: number) {
  await a.waitUntilHaveCountSelector(element, count, ELEMENT_WAIT_LONGER_TIME);
  await b.waitUntilHaveCountSelector(element, count, ELEMENT_WAIT_LONGER_TIME);
  await expect
    .poll(async () => JSON.stringify(await boardState(b.page)), { timeout: ELEMENT_WAIT_LONGER_TIME })
    .toBe(JSON.stringify(await boardState(a.page)));
}

type Stroke = { id: string; x: number; y: number; points: [number, number][]; inProgress: boolean };

/** The freedraw strokes of a user's scene, read through the test handle of the Excalidraw whiteboard. */
async function freedrawStrokes(page: PlaywrightPage): Promise<Stroke[]> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor?: { getFreedrawElements?: () => Stroke[] };
    } | null;
    return whiteboard?.bbbWhiteboardEditor?.getFreedrawElements?.() ?? [];
  });
}

/**
 * How far (scene units) the viewer's copy of the writer's in-progress stroke is from it, point by
 * point in scene coordinates; null while the viewer has not caught up with the writer's point count.
 */
async function inProgressGap(writer: PlaywrightPage, viewer: PlaywrightPage): Promise<number | null> {
  const drawing = (await freedrawStrokes(writer)).find((stroke) => stroke.inProgress);
  const seen = (await freedrawStrokes(viewer)).find((stroke) => stroke.id === drawing?.id);
  if (!drawing || !seen || seen.points.length !== drawing.points.length) return null;
  return Math.max(
    ...drawing.points.map(([x, y], i) => {
      const [vx, vy] = seen.points[i];
      return Math.max(Math.abs(seen.x + vx - (drawing.x + x)), Math.abs(seen.y + vy - (drawing.y + y)));
    }),
  );
}

/** The capabilities the whiteboard server granted to a user's socket (empty until the welcome). */
async function syncFeatures(page: PlaywrightPage): Promise<string[]> {
  return page.evaluate(() => {
    const whiteboard = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor?: { getSyncFeatures?: () => string[] };
    } | null;
    return whiteboard?.bbbWhiteboardEditor?.getSyncFeatures?.() ?? [];
  });
}

/**
 * Half a quantum (preview-delta sends 1/10 px) plus room for floating point: a point on a .x5
 * boundary differs by 0.05000000000000071, and the sum with the element's x adds error too.
 */
const PREVIEW_TOLERANCE = 0.05 + 1e-6;

/** Keeps the WebSocket objects of the page so a test can drop the whiteboard connection. */
async function trackSockets(target: PlaywrightPage | BrowserContext) {
  await target.addInitScript((socketPath) => {
    const Native = window.WebSocket;
    const sockets: WebSocket[] = [];
    (window as unknown as { bbbSockets: WebSocket[] }).bbbSockets = sockets;
    window.WebSocket = new Proxy(Native, {
      construct(target, args) {
        // While `bbbBlockWhiteboard` is set, whiteboard sockets go to a path nginx refuses: the
        // client keeps retrying as on a lost network, the rest of the meeting stays connected.
        const blocked = (window as unknown as { bbbBlockWhiteboard?: boolean }).bbbBlockWhiteboard;
        const url = String(args[0]);
        const socketArgs =
          blocked && url.includes(socketPath)
            ? [url.replace(socketPath, '/whiteboard/blocked'), ...args.slice(1)]
            : args;
        const socket = Reflect.construct(target, socketArgs) as WebSocket;
        sockets.push(socket);
        return socket;
      },
    });
  }, WHITEBOARD_SOCKET_PATH);
}

async function blockWhiteboard(page: PlaywrightPage, blocked: boolean) {
  await page.evaluate((value) => {
    (window as unknown as { bbbBlockWhiteboard: boolean }).bbbBlockWhiteboard = value;
  }, blocked);
}

/** Draws `count` pencil strokes on its own band of the board, one after the other. */
async function drawStrokes(user: Page, count: number, band: number) {
  await user.waitAndClick(e.wbPencilShape);
  for (let i = 0; i < count; i += 1) {
    const y = 0.1 + band * 0.25 + (i % 10) * 0.02;
    const x = 0.1 + Math.floor(i / 10) * 0.4;
    const box = (await user.getElementBoundingBox(e.whiteboard))!;
    await user.page.mouse.move(box.x + x * box.width, box.y + y * box.height);
    await user.page.mouse.down();
    await user.page.mouse.move(box.x + (x + 0.3) * box.width, box.y + (y + 0.01) * box.height, { steps: 8 });
    await user.page.mouse.up();
  }
}

async function dropWhiteboardConnection(page: PlaywrightPage) {
  await page.evaluate((socketPath) => {
    (window as unknown as { bbbSockets: WebSocket[] }).bbbSockets
      .filter((socket) => socket.url.includes(socketPath) && socket.readyState === WebSocket.OPEN)
      .forEach((socket) => socket.close());
  }, WHITEBOARD_SOCKET_PATH);
}

/**
 * The right end, in CSS px from the page's left, of the dark pixels of a page screenshot in the
 * band of rows `y - 8` to `y + 8` between `xMin` and `xMax`; -1 when there are none. Dark means all
 * three channels under 110: the pencil's black, not the colored cursors and labels of other users.
 */
async function darkRightEnd(page: PlaywrightPage, shot: Buffer, y: number, xMin: number, xMax: number) {
  return page.evaluate(
    async ({ png, top, from, to }) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const ratio = bitmap.width / window.innerWidth;
      const x0 = Math.round(from * ratio);
      const x1 = Math.round(to * ratio);
      const y0 = Math.round((top - 8) * ratio);
      const rows = Math.round(16 * ratio);
      const { data } = context.getImageData(x0, y0, x1 - x0, rows);
      let end = -1;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 110 && data[i + 1] < 110 && data[i + 2] < 110) end = Math.max(end, (i / 4) % (x1 - x0));
      }
      return end < 0 ? -1 : (x0 + end) / ratio;
    },
    { png: shot.toString('base64'), top: y, from: xMin, to: xMax },
  );
}

/** The reconnect backoff cap of the client (30 s) plus a margin. */
const RECONNECT_CAP_WAIT = 35000;

export class ExcalidrawSync extends MultiUsers {
  async giveViewerWriteAccess() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
  }

  // Two writers draw at the same time: both strokes reach both users, nothing is lost.
  async twoWritersAtOnce() {
    await this.giveViewerWriteAccess();
    await this.modPage.waitAndClick(e.wbPencilShape);
    await this.userPage.waitAndClick(e.wbPencilShape);
    await Promise.all([dragAcrossWhiteboard(this.modPage, 0.2, 0.4), dragAcrossWhiteboard(this.userPage, 0.5, 0.7)]);
    await Promise.all([
      dragAcrossWhiteboard(this.modPage, 0.25, 0.45),
      dragAcrossWhiteboard(this.userPage, 0.55, 0.75),
    ]);
    await expectSameBoard(this.modPage, this.userPage, 4);
  }

  // One element edited by two users at once (DESIGN.md 6.4): the viewer moves its rectangle
  // while the presenter recolors it; both changes survive on both boards.
  async concurrentEditOfOneElement() {
    await this.giveViewerWriteAccess();
    await this.userPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(this.userPage, 0.3, 0.5);
    await this.modPage.waitUntilHaveCountSelector(e.wbDrawnShape, 1, ELEMENT_WAIT_LONGER_TIME);
    const before = (await boardState(this.modPage.page))[0];

    // The presenter selects the rectangle and opens the style panel.
    const box = (await this.modPage.page.locator(e.wbDrawnShape).boundingBox())!;
    await this.modPage.waitAndClick(e.wbShapesButton);
    await this.modPage.page.mouse.click(box.x + 2, box.y + box.height / 2);
    await this.modPage.waitAndClick(e.whiteboardStyles);

    // The viewer starts dragging its rectangle by the edge, the presenter recolors it meanwhile.
    const userBox = (await this.userPage.page.locator(e.wbDrawnShape).boundingBox())!;
    await this.userPage.waitAndClick(e.wbShapesButton);
    await this.userPage.page.mouse.move(userBox.x + 2, userBox.y + userBox.height / 2);
    await this.userPage.page.mouse.down();
    await this.userPage.page.mouse.move(userBox.x + 80, userBox.y + userBox.height / 2 + 60, { steps: 10 });
    await this.modPage.waitAndClick(e.wbColorRed);
    await this.modPage.page.waitForTimeout(500);
    await this.userPage.page.mouse.up();

    await expect
      .poll(async () => (await boardState(this.userPage.page))[0], { timeout: ELEMENT_WAIT_LONGER_TIME })
      .toMatchObject({ stroke: 'rgb(224, 49, 49)' });
    const after = (await boardState(this.userPage.page))[0];
    expect(after.left, 'should keep the move of the viewer').toBeGreaterThan(before.left + 20);
    await expectSameBoard(this.userPage, this.modPage, 1);
  }

  // The connection drops in the middle of a stroke: the stroke is committed after the reconnect,
  // once, and the other user gets it without reloading.
  async reconnectMidStroke() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.wbPencilShape);
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    await this.modPage.page.mouse.move(box.x + 0.3 * box.width, box.y + 0.3 * box.height);
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(box.x + 0.4 * box.width, box.y + 0.4 * box.height, { steps: 10 });
    await dropWhiteboardConnection(this.modPage.page);
    await this.modPage.page.mouse.move(box.x + 0.6 * box.width, box.y + 0.5 * box.height, { steps: 10 });
    await this.modPage.page.mouse.up();
    await expect(this.modPage.page.locator('[data-test="excalidrawWhiteboard"]')).toHaveAttribute(
      'data-sync-status',
      'open',
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    );
    await expectSameBoard(this.modPage, this.userPage, 1);
    // Still one stroke a moment later: the re-sent commit was not applied twice.
    await this.modPage.page.waitForTimeout(2000);
    await expectSameBoard(this.modPage, this.userPage, 1);
  }

  // The other user sees a stroke while it is being drawn (a preview, sent in the server's batch of
  // the page's previews), before the pointer goes up and the stroke is committed.
  // With EXCALIDRAW_PREVIEW_DELTA=true the run must use the incremental previews (M3): both sockets
  // must have been granted preview-delta, which needs public.excalidrawWhiteboard.features to list it
  // (features: [batch, preview-delta]) and the server to offer it with the tick on.
  async previewWhileDrawing() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    // The status turns open with the welcome, which carries the granted features.
    for (const user of [this.modPage, this.userPage]) {
      await expect(user.page.locator('[data-test="excalidrawWhiteboard"]')).toHaveAttribute(
        'data-sync-status',
        'open',
        {
          timeout: ELEMENT_WAIT_LONGER_TIME,
        },
      );
    }
    const granted = await Promise.all([this.modPage, this.userPage].map((user) => syncFeatures(user.page)));
    const delta = granted.every((features) => features.includes('preview-delta'));
    // Which preview path this run checked, in the report (v1 previews give a gap of exactly 0).
    this.modPage.testInfo?.annotations.push({
      type: 'preview mode',
      description: `${delta ? 'preview-delta' : 'v1'} (granted ${JSON.stringify(granted)})`,
    });
    if (process.env.EXCALIDRAW_PREVIEW_DELTA === 'true') {
      expect(granted, 'both whiteboard sockets are granted preview-delta').toEqual([
        expect.arrayContaining(['preview-delta']),
        expect.arrayContaining(['preview-delta']),
      ]);
    }
    await this.modPage.waitAndClick(e.wbPencilShape);
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    await this.modPage.page.mouse.move(box.x + 0.3 * box.width, box.y + 0.3 * box.height);
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(box.x + 0.5 * box.width, box.y + 0.5 * box.height, { steps: 15 });
    await expect(this.userPage.page.locator(element), 'the stroke shows before it is finished').toHaveCount(1, {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await this.modPage.page.mouse.move(box.x + 0.6 * box.width, box.y + 0.4 * box.height, { steps: 10 });
    // The pointer rests, still down: the viewer's copy reaches the writer's points (with
    // preview-delta they travel in 1/10 px, so within 0.05 px; whole floats otherwise).
    await expect
      .poll(async () => inProgressGap(this.modPage.page, this.userPage.page), {
        message: "the viewer's in-progress stroke matches the writer's points within 0.05 px",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeLessThanOrEqual(PREVIEW_TOLERANCE);
    // Evidence for a look at the viewer mid-stroke (attached to the report).
    await this.userPage.testInfo?.attach('viewer-mid-stroke', {
      body: await this.userPage.page.screenshot(),
      contentType: 'image/png',
    });
    await this.modPage.page.mouse.up();
    await expectSameBoard(this.modPage, this.userPage, 1);
  }

  static async prepareReconnect(target: PlaywrightPage | BrowserContext) {
    await trackSockets(target);
  }

  // Three writers draw continuously at the same time (DESIGN.md 10.2, Phase 7): every stroke
  // reaches every user once, with nothing lost and nothing duplicated.
  async sustainedConcurrentDrawing() {
    await this.giveViewerWriteAccess();
    await this.initUserPage2(this.modPage.context);
    await this.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage2.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar for the second viewer',
      ELEMENT_WAIT_LONGER_TIME,
    );
    const strokes = 20;
    await Promise.all([
      drawStrokes(this.modPage, strokes, 0),
      drawStrokes(this.userPage, strokes, 1),
      drawStrokes(this.userPage2, strokes, 2),
    ]);
    await expectSameBoard(this.modPage, this.userPage, strokes * 3);
    await expectSameBoard(this.modPage, this.userPage2, strokes * 3);
    const ids = (await boardState(this.modPage.page)).map((item) => item.id);
    expect(new Set(ids).size, 'should not show any element twice').toBe(strokes * 3);
  }

  // The whiteboard connection of one writer is down for a while (DESIGN.md 7, brief network
  // loss): both users keep drawing, and once it is back both boards converge, without a reload.
  async offlineDrawingConverges() {
    await this.giveViewerWriteAccess();
    await this.userPage.page.evaluate(() => {
      (window as unknown as { bbbNotReloaded: boolean }).bbbNotReloaded = true;
    });
    await drawStrokes(this.userPage, 1, 0);
    await expectSameBoard(this.modPage, this.userPage, 1);

    await blockWhiteboard(this.userPage.page, true);
    await dropWhiteboardConnection(this.userPage.page);
    await expect(this.userPage.page.locator('[data-test="excalidrawWhiteboard"]')).not.toHaveAttribute(
      'data-sync-status',
      'open',
    );
    // The notice comes 2 s after the connection is lost, however often the client retries.
    await expect(
      this.userPage.page.locator('[data-test="wbReconnecting"]'),
      'should tell the user the whiteboard is reconnecting',
    ).toBeVisible({ timeout: 3500 });
    await drawStrokes(this.userPage, 3, 1);
    await drawStrokes(this.modPage, 3, 2);
    await this.modPage.waitUntilHaveCountSelector(element, 4, ELEMENT_WAIT_LONGER_TIME);

    await blockWhiteboard(this.userPage.page, false);
    // The client reconnects with full jitter (spec-protocolo-saida.md 5.8): after a few failed tries
    // the next one can be up to min(30 s, 1 s x 2^attempt) away, so allow the whole cap.
    await expect(this.userPage.page.locator('[data-test="excalidrawWhiteboard"]')).toHaveAttribute(
      'data-sync-status',
      'open',
      { timeout: RECONNECT_CAP_WAIT },
    );
    await expectSameBoard(this.modPage, this.userPage, 7);
    expect(
      await this.userPage.page.evaluate(() => (window as unknown as { bbbNotReloaded?: boolean }).bbbNotReloaded),
      'should converge without reloading the page',
    ).toBe(true);
  }

  // A user joining late gets the whole page.
  async lateJoin() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(this.modPage, 0.2, 0.3);
    await this.modPage.waitAndClick(e.wbEllipseShape);
    await dragAcrossWhiteboard(this.modPage, 0.5, 0.6);
    await this.modPage.waitAndClick(e.wbPencilShape);
    await dragAcrossWhiteboard(this.modPage, 0.7, 0.8);
    await this.modPage.waitUntilHaveCountSelector(element, 3, ELEMENT_WAIT_LONGER_TIME);
    // Persisted before the late user joins.
    await this.modPage.page.waitForTimeout(1000);
    await this.initUserPage(this.modPage.context);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await expectSameBoard(this.modPage, this.userPage, 3);
  }

  // Presenter change: the new presenter draws, the old one keeps seeing everything.
  async presenterChange() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.wbRectangleShape);
    await dragAcrossWhiteboard(this.modPage, 0.2, 0.3);
    await this.userPage.waitUntilHaveCountSelector(e.wbDrawnShape, 1, ELEMENT_WAIT_LONGER_TIME);
    await this.makePresenter();
    await this.userPage.waitAndClick(e.wbPencilShape);
    await dragAcrossWhiteboard(this.userPage, 0.6, 0.7);
    await expectSameBoard(this.userPage, this.modPage, 2);
  }

  // Write access taken away: the viewer's board turns read-only and keeps what was drawn.
  async writeAccessRevoked() {
    await this.giveViewerWriteAccess();
    await this.userPage.waitAndClick(e.wbPencilShape);
    await dragAcrossWhiteboard(this.userPage, 0.4, 0.5);
    await expectSameBoard(this.userPage, this.modPage, 1);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOff);
    await this.userPage.wasRemoved(e.wbToolbar, 'should remove the toolbar of the viewer');
    // A drag of the read-only viewer draws nothing.
    await dragAcrossWhiteboard(this.userPage, 0.6, 0.7);
    await this.userPage.page.waitForTimeout(1000);
    await expectSameBoard(this.modPage, this.userPage, 1);
  }

  // A pencil stroke drawn fast, in few long segments, keeps its end where the pointer stopped: for
  // the writer after the pointer goes up, for the other user and after that user reloads. Excalidraw
  // draws a stroke without its last committed point as one still being drawn, its end trailing the
  // last point by most of the last segment, and its scene import drops that point.
  async fastStrokeKeepsItsEnd() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.closeAllToastNotifications();
    await this.userPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.wbPencilShape);
    // A blank band of the default slide, between the feature cards and the closing line.
    const [startX, endX, bandY] = [0.15, 0.75, 0.8];
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    const userBox = (await this.userPage.getElementBoundingBox(e.whiteboard))!;
    const at = (b: typeof box, fx: number, fy: number) => [b.x + fx * b.width, b.y + fy * b.height] as const;
    const [modEnd, modY] = at(box, endX, bandY);
    const [userEnd, userY] = at(userBox, endX, bandY);
    const ends = async (user: Page, end: number, y: number, b: typeof box) =>
      darkRightEnd(user.page, await user.page.screenshot(), y, b.x + 0.05 * b.width, end + 0.1 * b.width);
    expect(await ends(this.modPage, modEnd, modY, box), 'the band is blank before the stroke').toBe(-1);
    expect(await ends(this.userPage, userEnd, userY, userBox), "the band is blank on the viewer's board").toBe(-1);

    const [fromX, fromY] = at(box, startX, bandY);
    await this.modPage.page.mouse.move(fromX, fromY);
    await this.modPage.page.mouse.down();
    for (let i = 1; i <= 4; i += 1) {
      await this.modPage.page.mouse.move(fromX + ((modEnd - fromX) * i) / 4, fromY + (i % 2 ? 6 : -6));
    }
    await this.modPage.page.mouse.up();
    await this.userPage.waitUntilHaveCountSelector(e.wbDraw, 1, ELEMENT_WAIT_LONGER_TIME);

    // The pen's round end reaches about 6 px short of the pointer; a trailing end stops some 90 px short.
    const reach = 15;
    await expect
      .poll(async () => modEnd - (await ends(this.modPage, modEnd, modY, box)), {
        message: "the writer's stroke ends where the pointer stopped",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeLessThanOrEqual(reach);
    await expect
      .poll(async () => userEnd - (await ends(this.userPage, userEnd, userY, userBox)), {
        message: "the viewer's copy ends where the writer's pointer stopped",
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeLessThanOrEqual(reach);

    await this.userPage.page.reload();
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitUntilHaveCountSelector(e.wbDraw, 1, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.closeAllToastNotifications();
    const reloadedBox = (await this.userPage.getElementBoundingBox(e.whiteboard))!;
    const [reloadedEnd, reloadedY] = at(reloadedBox, endX, bandY);
    await expect
      .poll(async () => reloadedEnd - (await ends(this.userPage, reloadedEnd, reloadedY, reloadedBox)), {
        message: 'the stroke loaded after a reload ends where the pointer stopped',
        timeout: ELEMENT_WAIT_LONGER_TIME,
      })
      .toBeLessThanOrEqual(reach);
  }

  // Images pasted or dropped on the board are refused with the BBB toast for unsupported
  // content (DESIGN.md 5.4); nothing reaches the other user.
  async imagePasteAndDropRefused() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.wbShapesButton);
    const box = (await this.modPage.getElementBoundingBox(e.whiteboard))!;
    await this.modPage.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    for (const kind of ['paste', 'drop'] as const) {
      await this.modPage.page.evaluate(async (eventKind) => {
        // A 1x1 PNG
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
        const canvas = document.querySelector('#whiteboard-element canvas.interactive')!;
        if (eventKind === 'paste') {
          (document.activeElement || canvas).dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
          );
        } else {
          const { left, top, width, height } = canvas.getBoundingClientRect();
          const at = { clientX: left + width / 2, clientY: top + height / 2 };
          canvas.dispatchEvent(
            new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true, ...at }),
          );
          canvas.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, ...at }));
        }
      }, kind);
      await this.modPage.hasText(
        e.smallToastMsg,
        'You are not allowed to make this change',
        `should refuse the ${kind}`,
      );
      await this.modPage.closeAllToastNotifications();
    }
    await this.modPage.page.waitForTimeout(1000);
    await this.modPage.waitUntilHaveCountSelector(element, 0);
    await this.userPage.waitUntilHaveCountSelector(element, 0);
  }
}
