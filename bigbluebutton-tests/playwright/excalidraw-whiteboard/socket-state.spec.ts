import { inflateRawSync } from 'node:zlib';

import { expect, type Page as PlaywrightPage, type WebSocketRoute } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { WHITEBOARD_SOCKET_PATH } from './sync';

// Socket states the whiteboard shows to the user: a final close, and a storage outage reported by the
// server, cleared by an ack or by the socket opening again. The whiteboard socket is proxied with
// page.routeWebSocket, installed before the page joins: frames pass both ways unchanged, and the test
// injects the server's own error frame (bbb-whiteboard-server src/index.ts) or closes from the server
// side.

const STORAGE_ERROR = JSON.stringify({
  t: 'error',
  code: 'storage-unavailable',
  message: 'changes are kept and retried',
});
const NOTICE_WAIT = 3500; // the notice comes 2 s after the client stops being synced

type Proxy = { routes: WebSocketRoute[]; serverFrames: string[] };

/** The frame kinds of a server message: plain text, a 0x00 JSON frame or a 0x01 deflate frame. */
function frameKinds(message: string | Buffer): string[] {
  let text: string;
  if (typeof message === 'string') text = message;
  else if (message[0] === 0) text = message.subarray(1).toString('utf8');
  else if (message[0] === 1) text = inflateRawSync(message.subarray(1)).toString('utf8');
  else return [];
  try {
    const msg = JSON.parse(text);
    if (msg.t === 'batch' && Array.isArray(msg.items)) return msg.items.map((item: { t: string }) => item.t);
    return [msg.t];
  } catch {
    return [];
  }
}

async function proxyWhiteboardSocket(page: PlaywrightPage): Promise<Proxy> {
  const proxy: Proxy = { routes: [], serverFrames: [] };
  await page.routeWebSocket(
    (url) => url.pathname === WHITEBOARD_SOCKET_PATH,
    (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => server.send(message));
      server.onMessage((message) => {
        proxy.serverFrames.push(...frameKinds(message));
        ws.send(message);
      });
      ws.onClose((code, reason) => server.close({ code, reason }));
      server.onClose((code, reason) => ws.close({ code, reason }));
      proxy.routes.push(ws);
    },
  );
  return proxy;
}

const current = (proxy: Proxy) => proxy.routes[proxy.routes.length - 1];

async function drawStroke(page: PlaywrightPage) {
  await page.locator(e.wbPencilShape).click();
  const box = (await page.locator(e.whiteboard).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.45, { steps: 8 });
  await page.mouse.up();
}

test.describe.parallel('Excalidraw whiteboard socket state', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('A final close shows the connection ended notice', async ({ browser, context, page }, testInfo) => {
    const proxy = await proxyWhiteboardSocket(page);
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const board = page.locator(e.excalidrawWhiteboard);
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    await current(proxy).close({ code: 4003, reason: 'test final close' });
    await expect(board).toHaveAttribute('data-sync-status', 'ended');
    await expect(page.locator('[data-test="wbConnectionEnded"]')).toBeVisible();
    await page.waitForTimeout(NOTICE_WAIT);
    await expect(page.locator('[data-test="wbReconnecting"]')).toBeHidden();
    expect(proxy.routes.length, 'no reconnect after a final close').toBe(1);
  });

  test('Storage unavailable shows the reconnecting notice until an ack', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const proxy = await proxyWhiteboardSocket(page);
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const board = page.locator(e.excalidrawWhiteboard);
    const notice = page.locator('[data-test="wbReconnecting"]');
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    await page.locator(e.whiteboard).waitFor();
    current(proxy).send(STORAGE_ERROR);
    await expect(notice).toBeVisible({ timeout: NOTICE_WAIT });
    await expect(board).toHaveAttribute('data-sync-status', 'open');
    const acksBefore = proxy.serverFrames.filter((t) => t === 'ack').length;
    await drawStroke(page);
    await expect
      .poll(() => proxy.serverFrames.filter((t) => t === 'ack').length, { timeout: 10000 })
      .toBeGreaterThan(acksBefore);
    await expect(notice).toBeHidden({ timeout: 5000 });
    expect(proxy.routes.length, 'cleared without a reconnect').toBe(1);
  });

  test('Storage unavailable clears when the socket opens again', async ({ browser, context, page }, testInfo) => {
    const proxy = await proxyWhiteboardSocket(page);
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const board = page.locator(e.excalidrawWhiteboard);
    const notice = page.locator('[data-test="wbReconnecting"]');
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    current(proxy).send(STORAGE_ERROR);
    await expect(notice).toBeVisible({ timeout: NOTICE_WAIT });
    const acksBefore = proxy.serverFrames.filter((t) => t === 'ack').length;
    await current(proxy).close({ code: 1012, reason: 'test reconnect' });
    await expect.poll(() => proxy.routes.length, { timeout: 30000 }).toBe(2);
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    await expect(notice).toBeHidden({ timeout: 5000 });
    expect(proxy.serverFrames.filter((t) => t === 'ack').length, 'cleared by the open, not by an ack').toBe(acksBefore);
  });
});
