import fs from 'node:fs';
import path from 'node:path';

import { expect, type Page as PlaywrightPage, type Route } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import type { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { WHITEBOARD_SOCKET_PATH } from './sync';

// The shared laser of the Excalidraw whiteboard (docs/whiteboard-excalidraw/scale/L1-RESULTS.md): one
// user points with the laser, the others see its trail through Excalidraw's collaborator laser layer,
// and no laser ever becomes an element of any scene or element mirror.
//
// Environment:
//   LASER_EXPECT_MODE=delta|v1   assert the preview mode both sockets were granted (preview-delta or not)
//   LASER_TIERS=on               the server runs receiver tiers: a viewer gets laser items at most 5 times a second
//   LASER_METRICS_URL            the server's /metrics (default 127.0.0.1:8788 or :8789 from the socket path)
//   PRIOR_CLIENT_DIR             the mixed-client case: the viewer runs the client of this directory (served by
//                                page.route), a build without the laser; skipped when unset

const LASER_PREFIX = 'bbb-slide-laser-';
const TRAIL = '#whiteboard-element .SVGLayer svg path';
const BOARD = '[data-test="excalidrawWhiteboard"]';
const LASER_TOOL = 'button[data-test="wbTool-laser"]';
const RELEASE_MS = 2500;
const METRICS_URL =
  process.env.LASER_METRICS_URL ||
  (WHITEBOARD_SOCKET_PATH.includes('v2') ? 'http://127.0.0.1:8789/metrics' : 'http://127.0.0.1:8788/metrics');

type LaserState = {
  generation: number;
  suspended: boolean;
  collaborators: { by: string; button: 'up' | 'down' }[];
  queued: Record<string, number>;
  ids: Record<string, string[]>;
  gaps: Record<string, number>;
  pendingRaf: number;
  pendingTimers: number;
  ownId: string | null;
};

const handle = (page: PlaywrightPage, method: string) =>
  page.evaluate((m) => {
    const wb = document.getElementById('whiteboard-element') as unknown as {
      bbbWhiteboardEditor?: Record<string, () => unknown>;
    };
    return wb?.bbbWhiteboardEditor?.[m]?.() ?? null;
  }, method);
const laserState = async (page: PlaywrightPage) => (await handle(page, 'getLaserState')) as LaserState | null;
const trailPaths = (page: PlaywrightPage) => page.locator(TRAIL).count();

/** Every id a user's scene and element mirror hold (freedraw elements by the test handle, all kinds in the mirror). */
async function sceneIds(page: PlaywrightPage): Promise<string[]> {
  const freedraw = ((await handle(page, 'getFreedrawElements')) as { id: string }[] | null) ?? [];
  const mirror = await page.$$eval('[data-test="wbElement"]', (items) =>
    items.map((i) => i.getAttribute('data-element-id') || ''),
  );
  return [...freedraw.map((el) => el.id), ...mirror];
}
async function mirrorState(page: PlaywrightPage) {
  return page.$$eval('[data-test="wbElement"]', (items) =>
    items.map((i) => `${i.getAttribute('data-element-kind')}:${i.getAttribute('data-element-id')}`).sort(),
  );
}
const sceneWrites = (page: PlaywrightPage) =>
  page.evaluate(
    () => (window as unknown as { bbbWhiteboardScene?: { writes: number } }).bbbWhiteboardScene?.writes ?? 0,
  );

/** Fails the test at the first sample where a laser id is in either user's scene or mirror. */
function watchScenes(pages: PlaywrightPage[]) {
  let stop = false;
  const seen: string[] = [];
  const done = (async () => {
    while (!stop) {
      for (const page of pages) {
        const ids = await sceneIds(page).catch(() => []);
        ids.filter((id) => id.startsWith(LASER_PREFIX)).forEach((id) => seen.push(id));
      }
      await new Promise((r) => {
        setTimeout(r, 100);
      });
    }
  })();
  return {
    async finish() {
      stop = true;
      await done;
      expect(seen, 'no laser id ever in a scene or element mirror').toEqual([]);
    },
  };
}

async function metric(reason: string): Promise<number> {
  const text = await (await fetch(METRICS_URL)).text();
  const line = text.split('\n').find((l) => l.startsWith(`wb_previews_dropped_total{reason="${reason}"}`));
  return line ? Number(line.split(' ').pop()) : 0;
}

/** The whiteboard frames a page sends, with their time. */
function captureSent(page: PlaywrightPage) {
  const frames: { at: number; text: string }[] = [];
  page.on('websocket', (ws) => {
    if (!ws.url().includes(WHITEBOARD_SOCKET_PATH)) return;
    ws.on('framesent', (f) => {
      if (typeof f.payload === 'string') frames.push({ at: Date.now(), text: f.payload });
    });
  });
  return frames;
}

/** The whiteboard messages a page receives that carry a laser item, with their time. */
function captureLaserReceived(page: PlaywrightPage) {
  const frames: number[] = [];
  page.on('websocket', (ws) => {
    if (!ws.url().includes(WHITEBOARD_SOCKET_PATH)) return;
    ws.on('framereceived', (f) => {
      if (typeof f.payload === 'string' && f.payload.includes(LASER_PREFIX)) frames.push(Date.now());
    });
  });
  return frames;
}

async function waitOpen(user: Page) {
  await expect(user.page.locator(BOARD)).toHaveAttribute('data-sync-status', 'open', {
    timeout: ELEMENT_WAIT_LONGER_TIME,
  });
}

async function grantedMode(user: Page): Promise<'delta' | 'v1'> {
  const features = ((await handle(user.page, 'getSyncFeatures')) as string[] | null) ?? [];
  return features.includes('preview-delta') ? 'delta' : 'v1';
}

/** The laser over the board for `ms`: a pointer move every `stepMs`, a wave across the middle. */
async function emitLaser(user: Page, ms: number, stepMs = 16, y = 0.4) {
  const box = (await user.getElementBoundingBox(e.whiteboard))!;
  await user.page.mouse.move(box.x + box.width * 0.2, box.y + box.height * y);
  await user.page.mouse.down();
  const start = Date.now();
  let i = 0;
  while (Date.now() - start < ms) {
    i += 1;
    const t = (Date.now() - start) / ms;
    await user.page.mouse.move(box.x + box.width * (0.2 + 0.6 * t), box.y + box.height * (y + 0.08 * Math.sin(i / 6)));
    await user.page.waitForTimeout(stepMs);
  }
  await user.page.mouse.up();
  return Date.now();
}

/** Polls `fn` every 100 ms until it holds or `ms` passes; returns the elapsed time (or -1). */
async function within(ms: number, fn: () => Promise<boolean>): Promise<number> {
  const start = Date.now();
  while (Date.now() - start <= ms) {
    if (await fn()) return Date.now() - start;
    await new Promise((r) => {
      setTimeout(r, 100);
    });
  }
  return -1;
}

async function released(page: PlaywrightPage) {
  const st = await laserState(page);
  return !!st && st.collaborators.length === 0 && Object.keys(st.queued).length === 0;
}

async function pickLaser(user: Page) {
  await user.waitAndClick(LASER_TOOL);
}

test.describe.parallel('Excalidraw whiteboard laser', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test("The presenter's laser trail shows on the other user, never in a scene, and goes after the release", async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    // The viewer's page is the next one of the context: its whiteboard socket is watched from the start.
    const nextPage = context.waitForEvent('page');
    const joining = users.initUserPage(context, { testInfo });
    const viewerFrames = captureLaserReceived(await nextPage);
    await joining;
    const viewerReceived = viewerFrames;
    for (const u of [users.modPage, users.userPage]) await waitOpen(u);
    const modes = [await grantedMode(users.modPage), await grantedMode(users.userPage)];
    testInfo.annotations.push({ type: 'preview mode', description: modes.join(',') });
    if (process.env.LASER_EXPECT_MODE)
      expect(modes).toEqual([process.env.LASER_EXPECT_MODE, process.env.LASER_EXPECT_MODE]);

    const mirrorsBefore = [await mirrorState(users.modPage.page), await mirrorState(users.userPage.page)];
    const writesBefore = await sceneWrites(users.userPage.page);
    const watch = watchScenes([users.modPage.page, users.userPage.page]);
    await pickLaser(users.modPage);
    let maxTrail = 0;
    let down = false;
    const sampler = (async () => {
      const end = Date.now() + 3500;
      while (Date.now() < end) {
        maxTrail = Math.max(maxTrail, await trailPaths(users.userPage.page));
        const st = await laserState(users.userPage.page);
        if (st?.collaborators.some((c) => c.button === 'down')) down = true;
        await users.userPage.page.waitForTimeout(80);
      }
    })();
    const releasedAt = await emitLaser(users.modPage, 3000);
    await sampler;
    expect(maxTrail, "the viewer draws the presenter's laser trail").toBeGreaterThan(0);
    expect(down, 'the viewer shows the presenter as a laser collaborator, button down').toBe(true);
    const gone = await within(RELEASE_MS + 500, () => released(users.userPage.page));
    expect(gone, 'the collaborator goes at most 2.5 s after the release').toBeGreaterThanOrEqual(0);
    expect(Date.now() - releasedAt).toBeLessThanOrEqual(RELEASE_MS + 1500);
    await expect.poll(() => trailPaths(users.userPage.page), { timeout: 3000 }).toBe(0);
    await watch.finish();
    expect([await mirrorState(users.modPage.page), await mirrorState(users.userPage.page)]).toEqual(mirrorsBefore);
    expect(await sceneWrites(users.userPage.page), "the laser writes nothing to the viewer's scene").toBe(writesBefore);
    if (process.env.LASER_TIERS === 'on') {
      // A viewer (no write access) gets previews at the viewer tier's cadence: at most 5 a second.
      for (let i = 0; i < viewerReceived.length; i += 1) {
        const inSecond = viewerReceived.filter((t) => t >= viewerReceived[i] && t < viewerReceived[i] + 1000).length;
        expect(inSecond, 'laser items reach a viewer at most 5 times a second (+1 for the edge)').toBeLessThanOrEqual(
          6,
        );
      }
    }
    await users.userPage.testInfo?.attach('laser-state', {
      body: JSON.stringify(await laserState(users.userPage.page)),
    });
  });

  test('Two users point at once: a third sees two laser collaborators, one per user', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    // The second author is another moderator (every tool, the laser included, with multi-user on); the
    // viewer watches both.
    await users.initModPage2(context, { testInfo });
    await users.initUserPage(context, { testInfo });
    for (const u of [users.modPage, users.modPage2, users.userPage]) await waitOpen(u);
    await users.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await users.modPage2.hasElement(e.wbToolbar, 'the second moderator gets the toolbar');
    const watch = watchScenes([users.modPage.page, users.modPage2.page, users.userPage.page]);
    await pickLaser(users.modPage);
    await pickLaser(users.modPage2);
    let maxAuthors = 0;
    const sampler = (async () => {
      const end = Date.now() + 3500;
      while (Date.now() < end) {
        const st = await laserState(users.userPage.page);
        maxAuthors = Math.max(maxAuthors, new Set(st?.collaborators.map((c) => c.by)).size);
        await users.userPage.page.waitForTimeout(80);
      }
    })();
    await Promise.all([emitLaser(users.modPage, 3000, 16, 0.3), emitLaser(users.modPage2, 3000, 16, 0.6)]);
    await sampler;
    expect(maxAuthors, 'two collaborators keyed by the two authors').toBe(2);
    await watch.finish();
    expect(await within(RELEASE_MS + 500, () => released(users.userPage.page))).toBeGreaterThanOrEqual(0);
  });

  test('A 10 s laser at 250 Hz stays within its rate budget, with one id, continuous, and goes after the release', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(120000);
    const users = new MultiUsers(browser, context);
    const sent = captureSent(page);
    await users.initModPage(page, { testInfo });
    await users.initUserPage(context, { testInfo });
    for (const u of [users.modPage, users.userPage]) await waitOpen(u);
    const mode = await grantedMode(users.modPage);
    testInfo.annotations.push({ type: 'preview mode', description: mode });
    const dropsBefore = [await metric('bytes-rate'), await metric('stream-cap')];
    const watch = watchScenes([users.modPage.page, users.userPage.page]);
    await pickLaser(users.modPage);
    const startedAt = Date.now();
    let maxLiveIds = 0;
    const authors = new Set<string>();
    let gaps = 0;
    let stop = false;
    const sampler = (async () => {
      while (!stop) {
        const st = await laserState(users.userPage.page);
        if (st) {
          const most = Math.max(0, ...Object.values(st.ids).map((ids) => ids.length));
          if (most > maxLiveIds) maxLiveIds = most;
          Object.keys(st.ids).forEach((by) => authors.add(by));
          gaps = Math.max(gaps, ...Object.values(st.gaps), 0);
        }
        await users.userPage.page.waitForTimeout(100);
      }
    })();
    const releasedAt = await emitLaser(users.modPage, 10000, 4);
    const gone = await within(RELEASE_MS + 500, () => released(users.userPage.page));
    stop = true;
    await sampler;
    await watch.finish();
    expect(gone, 'released at most 2.5 s after the presenter stops').toBeGreaterThanOrEqual(0);
    expect(Date.now() - releasedAt).toBeLessThanOrEqual(RELEASE_MS + 1500);
    expect(maxLiveIds, 'never more than one live laser id per author').toBe(1);
    expect(authors.size, 'one author').toBe(1);
    if (mode === 'delta') expect(gaps, 'a delta stream reaches the viewer without a gap across the trims').toBe(0);

    const laser = sent
      .filter(
        ({ text }) => text.includes(LASER_PREFIX) || /"t":"preview","pageId":"[^"]+","id":"bbb-slide-laser-/.test(text),
      )
      .map(({ at, text }) => ({ at, text, f: JSON.parse(text) }))
      .filter(({ at, f }) => f.t === 'preview' && at >= startedAt);
    const ids = new Set(laser.map(({ f }) => f.id ?? f.element?.id));
    expect([...ids].length, 'exactly one laser id was ever sent').toBe(1);
    const perAuthor = mode === 'delta' ? 2048 : 3072;
    const maxMessages = mode === 'delta' ? 20 : 10;
    let worst = { deltaBytes: 0, allBytes: 0, messages: 0 };
    for (let w = startedAt; w <= releasedAt; w += 100) {
      const inWin = laser.filter(({ at }) => at >= w && at < w + 1000);
      const deltaBytes = inWin
        .filter(({ f }) => Array.isArray(f.pts))
        .reduce((a, { f }) => a + f.pts.join(',').length + 2, 0);
      const allBytes = inWin.reduce((a, { text }) => a + text.length, 0);
      worst = {
        deltaBytes: Math.max(worst.deltaBytes, deltaBytes),
        allBytes: Math.max(worst.allBytes, allBytes),
        messages: Math.max(worst.messages, inWin.length),
      };
    }
    fs.writeFileSync(
      testInfo.outputPath('laser-frames.json'),
      JSON.stringify(laser.map(({ at, text }) => ({ at: at - startedAt, n: text.length, head: text.slice(0, 200) }))),
    );
    testInfo.annotations.push({
      type: 'laser budget',
      description: JSON.stringify({ mode, ...worst, frames: laser.length }),
    });
    expect(worst.deltaBytes, 'per stream: delta bytes as the server counts them').toBeLessThanOrEqual(1024);
    expect(worst.allBytes, 'per author: all laser bytes on the wire').toBeLessThanOrEqual(perAuthor);
    expect(worst.messages, 'laser messages a second (+1 for the window edge)').toBeLessThanOrEqual(maxMessages + 1);
    const dropsAfter = [await metric('bytes-rate'), await metric('stream-cap')];
    expect(dropsAfter, 'the server dropped no preview for bytes or the stream cap').toEqual(dropsBefore);
  });

  test('Hidden tab, page change, reconnect and reload during a laser: nothing stays, nothing comes back', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(240000);
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    await context.addInitScript((socketPath) => {
      const Native = window.WebSocket;
      const sockets: WebSocket[] = [];
      (window as unknown as { laserSockets: WebSocket[] }).laserSockets = sockets;
      window.WebSocket = new Proxy(Native, {
        construct(target, args) {
          const socket = Reflect.construct(target, args) as WebSocket;
          if (String(args[0]).includes(socketPath)) sockets.push(socket);
          return socket;
        },
      });
    }, WHITEBOARD_SOCKET_PATH);
    await users.initUserPage(context, { testInfo });
    for (const u of [users.modPage, users.userPage]) await waitOpen(u);
    const viewer = () => users.userPage.page;
    const watch = watchScenes([users.modPage.page, viewer()]);
    const mirrorsBefore = [await mirrorState(users.modPage.page), await mirrorState(viewer())];
    await pickLaser(users.modPage);

    const settledEmpty = async (label: string) => {
      expect(
        await within(RELEASE_MS + 1000, async () => {
          const st = await laserState(viewer());
          return !!st && st.collaborators.length === 0 && Object.keys(st.queued).length === 0 && st.pendingRaf === 0;
        }),
        `${label}: nothing shown or queued`,
      ).toBeGreaterThanOrEqual(0);
    };

    const setHidden = (hidden: boolean) =>
      viewer().evaluate((isHidden) => {
        if (isHidden) Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        else delete (document as unknown as { visibilityState?: string }).visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    // A hide/show cycle without the laser: the scene writes hiding and showing cost by themselves (the
    // catch-up after show), against which the laser's cycle is compared.
    const control0 = await sceneWrites(viewer());
    await setHidden(true);
    await viewer().waitForTimeout(1500);
    await setHidden(false);
    await viewer().waitForTimeout(1500);
    const controlWrites = (await sceneWrites(viewer())) - control0;

    // Hidden: during the laser the viewer's tab goes to the background, then comes back after it ended.
    const writes0 = await sceneWrites(viewer());
    const hiddenRun = emitLaser(users.modPage, 2500);
    await viewer().waitForTimeout(800);
    await viewer().evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const hiddenState = await laserState(viewer());
    expect(hiddenState?.suspended, 'suspended while hidden').toBe(true);
    expect(hiddenState?.collaborators.length).toBe(0);
    await hiddenRun;
    await viewer().waitForTimeout(500);
    expect((await laserState(viewer()))?.collaborators.length, 'nothing received while hidden').toBe(0);
    const generationHidden = (await laserState(viewer()))!.generation;
    await viewer().evaluate(() => {
      delete (document as unknown as { visibilityState?: string }).visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await viewer().waitForTimeout(1500);
    const shownState = await laserState(viewer());
    expect(shownState?.collaborators.length, 'nothing from while it was hidden comes back').toBe(0);
    expect(shownState?.generation, 'data never starts a generation').toBe(generationHidden);
    expect(await trailPaths(viewer())).toBe(0);
    expect((await sceneWrites(viewer())) - writes0, 'no scene write for the laser while hidden or after').toBe(
      controlWrites,
    );

    // Page change during the laser: the presenter turns the page while pointing.
    const pageRun = emitLaser(users.modPage, 2500);
    await users.modPage.page.waitForTimeout(800);
    await users.modPage.page.mouse.up();
    await users.modPage.waitAndClick(e.nextSlide);
    await pageRun;
    await settledEmpty('page change');

    // Reconnect: the viewer's whiteboard socket drops during the laser.
    await pickLaser(users.modPage);
    const reconnectRun = emitLaser(users.modPage, 3000);
    await viewer().waitForTimeout(800);
    await viewer().evaluate(() => {
      (window as unknown as { laserSockets: WebSocket[] }).laserSockets
        .filter((s) => s.readyState === WebSocket.OPEN)
        .forEach((s) => s.close());
    });
    const afterDrop = await laserState(viewer());
    expect(afterDrop?.collaborators.length, 'socket closed: the collaborators go at once').toBe(0);
    await reconnectRun;
    await waitOpen(users.userPage);
    await settledEmpty('reconnect');

    // Reload (unmount and a new board) during the laser.
    const reloadRun = emitLaser(users.modPage, 3000);
    await viewer().waitForTimeout(500);
    await viewer().reload();
    await waitOpen(users.userPage);
    await reloadRun;
    await settledEmpty('reload');

    await watch.finish();
    // Durable scenes unchanged by all of it (the page change shows page 2 on both: compare there).
    expect(await mirrorState(viewer())).toEqual(await mirrorState(users.modPage.page));
    expect(mirrorsBefore[0]).toEqual(mirrorsBefore[1]);
  });

  test('A viewer on the client before the laser never puts a laser in its scene', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const dir = process.env.PRIOR_CLIENT_DIR;
    test.skip(!dir, 'PRIOR_CLIENT_DIR: the client build without the laser, to serve to the viewer');
    test.setTimeout(240000);
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const types: Record<string, string> = {
      '.js': 'application/javascript',
      '.mjs': 'application/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
      '.wasm': 'application/wasm',
      '.woff2': 'font/woff2',
    };
    // The viewer joins through the same Page helper on a page whose /html5client comes from the prior build.
    const priorContext = await browser.newContext({ ignoreHTTPSErrors: true });
    await priorContext.route('**/html5client/**', async (route: Route) => {
      const url = new URL(route.request().url());
      const rel = decodeURIComponent(url.pathname.replace(/^\/html5client\/?/, '')) || 'index.html';
      // The client's pages (join, any route of the app) are its index.html, as nginx serves them.
      const isDocument = route.request().resourceType() === 'document';
      const file = isDocument ? path.join(dir!, 'index.html') : path.join(dir!, rel);
      if (!file.startsWith(dir!) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.continue();
      return route.fulfill({
        body: fs.readFileSync(file),
        contentType: types[path.extname(file)] ?? 'application/octet-stream',
      });
    });
    const errors: string[] = [];
    await users.initUserPage(priorContext, { testInfo });
    // The join redirects to the client page without going through the route: loaded again, the page
    // and all it loads come from the prior build.
    await users.userPage.page.reload();
    users.userPage.page.on('pageerror', (err) => errors.push(String(err.message ?? err)));
    for (const u of [users.modPage, users.userPage]) await waitOpen(u);
    expect(await laserState(users.userPage.page), 'the viewer runs the client before the laser').toBeNull();
    const watch = watchScenes([users.modPage.page, users.userPage.page]);
    const mirrorBefore = await mirrorState(users.userPage.page);
    await pickLaser(users.modPage);
    await emitLaser(users.modPage, 3000);
    await users.userPage.page.waitForTimeout(RELEASE_MS);
    // Reconnect during a laser.
    const run = emitLaser(users.modPage, 2500);
    await users.userPage.page.waitForTimeout(600);
    await users.userPage.page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await run;
    // Page change during a laser.
    const run2 = emitLaser(users.modPage, 2500);
    await users.modPage.page.waitForTimeout(600);
    await users.modPage.page.mouse.up();
    await users.modPage.waitAndClick(e.nextSlide);
    await run2;
    await users.userPage.page.waitForTimeout(RELEASE_MS);
    await watch.finish();
    expect(errors, 'no page error on the prior client').toEqual([]);
    expect(await trailPaths(users.userPage.page), 'the prior client shows no trail (it has no laser)').toBe(0);
    // Nothing was drawn: the prior client's mirror held nothing before and holds nothing after.
    expect(mirrorBefore).toEqual([]);
    expect(await mirrorState(users.userPage.page)).toEqual([]);
    await priorContext.close();
  });
});
