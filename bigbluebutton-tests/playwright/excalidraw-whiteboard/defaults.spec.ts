import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { dragAcrossWhiteboard } from '../whiteboard/util';
import { WHITEBOARD_SOCKET_PATH } from './sync';

// The style a user starts with on the Excalidraw whiteboard, without touching the style panel: clean
// strokes (no hand-drawn sloppiness), sharp corners, the Nunito font, shapes as thick as the former
// whiteboard's medium size and a thinner pen (its outline is 4.25 times its width). And the grid, which a user
// can turn on and off with Ctrl+' (Cmd+' on macOS): shapes then snap to it.
// The elements are read as bbb-whiteboard-server stores them, as authorForgery.spec.ts does.

const board = '[data-test="excalidrawWhiteboard"]';
const mirrorElement = '[data-test="wbElement"]';

type StoredElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  roughness?: number;
  roundness?: unknown;
  strokeWidth?: number;
  fontFamily?: number;
  isDeleted?: boolean;
};

// Runs in the browser: the elements of a page as the server sends them to a new subscriber.
function storedElements({ pageId, socketPath }: { pageId: string; socketPath: string }) {
  return new Promise<StoredElement[]>((resolve, reject) => {
    const raw = sessionStorage.getItem('sessionToken') || '';
    let token = raw;
    try {
      token = JSON.parse(raw);
    } catch {
      // plain value
    }
    const ws = new WebSocket(`wss://${window.location.host}${socketPath}?sessionToken=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => reject(new Error('no page from the whiteboard server')), 20000);
    const elements: StoredElement[] = [];
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', protocol: 1, clientId: `defaults-reader-${Date.now()}` }));
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.t === 'welcome') ws.send(JSON.stringify({ t: 'subscribe', pageId }));
      if (msg.t === 'page') {
        elements.push(...(msg.elements ?? []));
        if (msg.complete) {
          clearTimeout(timer);
          ws.close();
          resolve(elements.filter((el) => !el.isDeleted));
        }
      }
    };
    ws.onerror = () => reject(new Error('whiteboard socket error'));
  });
}

async function currentPageId(page: PlaywrightPage): Promise<string> {
  const pageId = await page.evaluate(() => {
    const url = document.querySelector('[data-test="wbSlideImage"]')?.getAttribute('style') || '';
    // .../<presentationId>/svg/<num>... -> "<presentationId>/<num>"
    const match = url.match(/\/([^/]+)\/svg\/(\d+)/);
    return match ? `${match[1]}/${match[2]}` : '';
  });
  expect(pageId, 'should know the current page id').not.toBe('');
  return pageId;
}

/** Drags across the board between two points given as fractions of its size. */
async function dragOnBoard(user: Page, from: [number, number], to: [number, number]) {
  const box = (await user.getElementBoundingBox(e.whiteboard))!;
  await user.page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height);
  await user.page.mouse.down();
  await user.page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 10 });
  await user.page.mouse.up();
}

async function waitForBoard(user: Page) {
  await user.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
  await expect(user.page.locator(board)).toHaveAttribute('data-sync-status', 'open', {
    timeout: ELEMENT_WAIT_LONGER_TIME,
  });
}

const onGrid = (el: StoredElement) =>
  [el.x, el.y, el.width, el.height].every((v) => Math.abs(v / 20 - Math.round(v / 20)) < 1e-6);

test.describe.parallel('Excalidraw whiteboard default style and grid', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Drawings start clean, with the BBB default stroke widths', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;
    await waitForBoard(modPage);

    await modPage.waitAndClick(e.wbRectangleShape);
    await dragOnBoard(modPage, [0.2, 0.2], [0.35, 0.35]);
    await modPage.waitAndClick(e.wbArrowShape);
    await dragOnBoard(modPage, [0.45, 0.35], [0.6, 0.2]);
    await modPage.waitAndClick(e.wbPencilShape);
    await dragAcrossWhiteboard(modPage, 0.6, 0.62);
    await modPage.waitAndClick(e.wbTextShape);
    const box = (await modPage.getElementBoundingBox(e.whiteboard))!;
    await modPage.page.mouse.click(box.x + 0.7 * box.width, box.y + 0.3 * box.height);
    await modPage.page.keyboard.type('Clean', { delay: 30 });
    await modPage.page.keyboard.press('Escape');
    await modPage.waitUntilHaveCountSelector(mirrorElement, 4, ELEMENT_WAIT_LONGER_TIME);

    const stored = await modPage.page.evaluate(storedElements, {
      pageId: await currentPageId(modPage.page),
      socketPath: WHITEBOARD_SOCKET_PATH,
    });
    const byType = (type: string) => {
      const found = stored.find((el) => el.type === type);
      expect(found, `a stored ${type}`).toBeDefined();
      return found!;
    };
    const rectangle = byType('rectangle');
    const arrow = byType('arrow');
    const pencil = byType('freedraw');
    const text = byType('text');

    for (const el of [rectangle, arrow, pencil, text]) {
      expect(el.roughness, `${el.type}: no hand-drawn sloppiness`).toBe(0);
    }
    expect(rectangle.roundness ?? null, 'rectangle: sharp corners').toBeNull();
    expect(text.fontFamily, 'text: the Nunito font').toBe(6);
    expect(rectangle.strokeWidth, 'rectangle: the shapes width').toBe(4);
    expect(arrow.strokeWidth, 'arrow: the shapes width').toBe(4);
    expect(pencil.strokeWidth, 'pencil: the pen width').toBe(2);
  });

  test('Grid toggles with Ctrl+Quote and shapes snap to it', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;
    await waitForBoard(modPage);
    const pageId = await currentPageId(modPage.page);
    const rectangles = async () =>
      (await modPage.page.evaluate(storedElements, { pageId, socketPath: WHITEBOARD_SOCKET_PATH })).filter(
        (el) => el.type === 'rectangle',
      );

    // Focus the editor (its shortcuts are not global), then the physical key right of ";" on a US
    // layout: event.code "Quote", the key right of "Ç" on a Brazilian ABNT2 layout.
    await modPage.waitAndClick(e.wbRectangleShape);
    await modPage.page.locator('#whiteboard-element .excalidraw').focus();
    await modPage.page.keyboard.press('Control+Quote');
    await dragOnBoard(modPage, [0.213, 0.217], [0.347, 0.371]);
    await modPage.waitUntilHaveCountSelector(mirrorElement, 1, ELEMENT_WAIT_LONGER_TIME);
    // The board shows a shape before the server has stored it: wait for the stored copy.
    await expect.poll(async () => (await rectangles()).length, { timeout: ELEMENT_WAIT_LONGER_TIME }).toBe(1);
    const [snapped] = await rectangles();
    expect(onGrid(snapped), `grid on: ${JSON.stringify(snapped)} snaps to the 20 px grid`).toBe(true);

    // Excalidraw goes back to the selection tool after a shape is drawn.
    await modPage.page.locator('#whiteboard-element .excalidraw').focus();
    await modPage.page.keyboard.press('Control+Quote');
    await modPage.waitAndClick(e.wbRectangleShape);
    await dragOnBoard(modPage, [0.513, 0.517], [0.647, 0.671]);
    await modPage.waitUntilHaveCountSelector(mirrorElement, 2, ELEMENT_WAIT_LONGER_TIME);
    await expect.poll(async () => (await rectangles()).length, { timeout: ELEMENT_WAIT_LONGER_TIME }).toBe(2);
    const free = (await rectangles()).find((el) => el.id !== snapped.id)!;
    expect(onGrid(free), `grid off: ${JSON.stringify(free)} is drawn where the pointer is`).toBe(false);
  });
});
