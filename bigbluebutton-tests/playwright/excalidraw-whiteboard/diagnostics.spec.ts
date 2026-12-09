import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// Client diagnostics of the Excalidraw whiteboard (public.excalidrawWhiteboard.diagnostics, D1). Off by
// default: the page publishes nothing and logs nothing. On (through a client settings override): every
// second window.bbbWhiteboardDiagnostics holds the last window, the frame queue counts close
// (received = delivered + errored + discardedOnError + pending) and the coalescer's writes add up
// (writes = scheduledWrites + flushNowWrites). With it off the coalescer keeps only its four counters.

const DIAGNOSTICS_ON = { public: { excalidrawWhiteboard: { diagnostics: true } } };
const SUMMARY_WAIT = 15000; // the first summary comes after five 1 s windows

async function drawStroke(page: PlaywrightPage, dy = 0) {
  await page.locator(e.wbPencilShape).click();
  const box = (await page.locator(e.whiteboard).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * (0.4 + dy));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * (0.45 + dy), { steps: 8 });
  await page.mouse.up();
}

test.describe.parallel('Excalidraw whiteboard client diagnostics', { tag: '@ci' }, () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Off by default: nothing published, no diagnostics log, no performance entries', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const logs: string[] = [];
    page.on('console', (msg) => logs.push(msg.text()));
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const board = page.locator(e.excalidrawWhiteboard);
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    await drawStroke(page);
    await page.waitForTimeout(6000);
    const state = await page.evaluate(() => ({
      published: 'bbbWhiteboardDiagnostics' in window,
      entries: performance.getEntriesByType('measure').filter((m) => m.name.startsWith('excalidraw-whiteboard:diag:'))
        .length,
      scene: (window as unknown as { bbbWhiteboardScene?: Record<string, number> }).bbbWhiteboardScene ?? null,
    }));
    expect(state.published).toBe(false);
    expect(state.entries).toBe(0);
    expect(logs.filter((l) => l.includes('excalidraw_whiteboard_diagnostics'))).toEqual([]);
    // The coalescer keeps only the four counters the probe reads; nothing of D1 is counted.
    expect(state.scene).not.toBeNull();
    expect(Object.keys(state.scene!).sort()).toEqual(['frames', 'ops', 'previewsDropped', 'writes']);
  });

  test('On: the latest second and the 5 s summary are published and their counts close', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo, clientSettingsOverrides: DIAGNOSTICS_ON });
    const board = page.locator(e.excalidrawWhiteboard);
    await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
    await drawStroke(page);
    await drawStroke(page, 0.1);
    // The summary, and the scene totals once they hold the strokes: the totals are sampled after a
    // scene write (here the acks of the strokes) at most once a second, so the summary may well be
    // out before the strokes are counted.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const d = (
              window as unknown as {
                bbbWhiteboardDiagnostics?: { summary: unknown; second: { totals: { freedrawPoints: number } | null } };
              }
            ).bbbWhiteboardDiagnostics;
            return Boolean(d && d.summary && (d.second.totals?.freedrawPoints ?? 0) > 0);
          }),
        { timeout: SUMMARY_WAIT },
      )
      .toBe(true);
    const snap = await page.evaluate(() => {
      type Snapshot = {
        summary: {
          seconds: number;
          window: {
            frames: { received: number };
            types: Record<string, number>;
            writeMs: { n: number };
            scene: { writes: number; scheduledWrites: number; flushNowWrites: number } | null;
          };
        };
        generation: {
          id: number;
          received: number;
          delivered: number;
          errored: number;
          discardedOnError: number;
          pending: number;
        };
        second: { totals: { elements: number; freedrawPoints: number } | null };
      };
      const w = window as unknown as { bbbWhiteboardDiagnostics: Snapshot; bbbWhiteboardScene: Record<string, number> };
      return {
        d: w.bbbWhiteboardDiagnostics,
        scene: w.bbbWhiteboardScene,
        entries: performance.getEntriesByType('measure').filter((m) => m.name.startsWith('excalidraw-whiteboard:diag:'))
          .length,
      };
    });
    const g = snap.d.generation;
    expect(g.id).toBeGreaterThanOrEqual(1);
    expect(g.received).toBeGreaterThan(0);
    expect(g.received).toBe(g.delivered + g.errored + g.discardedOnError + g.pending);
    expect(snap.d.summary.seconds).toBe(5);
    expect(Object.keys(snap.d.summary.window.types).length).toBeGreaterThan(0);
    const sc = snap.d.summary.window.scene!;
    expect(sc).not.toBeNull();
    expect(sc.writes).toBe(sc.scheduledWrites + sc.flushNowWrites);
    expect(Object.keys(snap.scene).sort()).toEqual(['frames', 'ops', 'previewsDropped', 'writes']);
    expect(snap.d.second.totals?.elements ?? 0).toBeGreaterThanOrEqual(1);
    expect(snap.d.second.totals?.freedrawPoints ?? 0).toBeGreaterThan(0);
    // Cleared at every summary: never more than one summary window of them.
    expect(snap.entries).toBeLessThan(5000);
  });
});
