import { expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

// React render durations of the Excalidraw whiteboard's subtrees in the client diagnostics
// (public.excalidrawWhiteboard.diagnostics). React reports them only in its profiling build: the client
// built with REACT_PROFILING=1 (webpack aliases react-dom to react-dom/profiling). Each test needs its
// build: REACT_PROFILING_BUILD=1 against the profiling build, NORMAL_BUILD_CHECK=1 against the normal one.

const DIAGNOSTICS_ON = { public: { excalidrawWhiteboard: { diagnostics: true } } };
const SUMMARY_WAIT = 15000; // a summary every five 1 s windows
const PROFILER_IDS = ['ElementMirror', 'ExcalidrawCanvas', 'RemoteCursors', 'Toolbar'];

type ReactRenders = {
  commits: number;
  ids: Record<string, { n: number; sum: number; p95: number; max: number; nested: { n: number } }>;
};
type Snapshot = {
  second: { at: number; react: ReactRenders };
  summary: { at: number; window: { react: ReactRenders } } | null;
};

async function drawStroke(page: PlaywrightPage, dy = 0) {
  await page.locator(e.wbPencilShape).click();
  const box = (await page.locator(e.whiteboard).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * (0.4 + dy));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * (0.45 + dy), { steps: 8 });
  await page.mouse.up();
}

function snapshot(page: PlaywrightPage) {
  return page.evaluate(
    () => (window as unknown as { bbbWhiteboardDiagnostics?: Snapshot }).bbbWhiteboardDiagnostics ?? null,
  );
}

/** Opens the board with the diagnostics on, draws two strokes, and returns the page clock after them. */
async function drawTwoStrokes(page: PlaywrightPage) {
  const board = page.locator(e.excalidrawWhiteboard);
  await expect(board).toHaveAttribute('data-sync-status', 'open', { timeout: 30000 });
  await drawStroke(page);
  await drawStroke(page, 0.1);
  return page.evaluate(() => performance.now());
}

test.describe.parallel('Excalidraw whiteboard React render durations', () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium only, like the whiteboard suite');
  });

  test('Profiling build: the four subtrees report their renders', async ({ browser, context, page }, testInfo) => {
    test.skip(!process.env.REACT_PROFILING_BUILD, 'Needs the client built with REACT_PROFILING=1');
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo, clientSettingsOverrides: DIAGNOSTICS_ON });
    await drawTwoStrokes(page);
    // Every id seen in any window or summary published since the strokes.
    const seen = new Map<string, number>();
    await expect
      .poll(
        async () => {
          const d = await snapshot(page);
          [d?.second.react, d?.summary?.window.react].forEach((react) => {
            Object.entries(react?.ids ?? {}).forEach(([id, s]) => {
              seen.set(id, Math.max(seen.get(id) ?? 0, s.n + s.nested.n));
            });
          });
          return PROFILER_IDS.filter((id) => (seen.get(id) ?? 0) > 0);
        },
        { timeout: SUMMARY_WAIT },
      )
      .toEqual(PROFILER_IDS);
    const d = (await snapshot(page))!;
    const react = d.summary?.window.react ?? d.second.react;
    expect(react.commits).toBeGreaterThan(0);
    Object.values(react.ids).forEach((s) => {
      expect(s.sum).toBeGreaterThanOrEqual(0);
      expect(s.max).toBeGreaterThanOrEqual(s.p95);
    });
  });

  test('Normal build: no React render is recorded, even with the diagnostics on', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.skip(!process.env.NORMAL_BUILD_CHECK, 'Needs NORMAL_BUILD_CHECK=1 against the normal client build');
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo, clientSettingsOverrides: DIAGNOSTICS_ON });
    const after = await drawTwoStrokes(page);
    // A summary that covers the strokes.
    await expect
      .poll(async () => ((await snapshot(page))?.summary?.at ?? 0) > after, { timeout: SUMMARY_WAIT })
      .toBe(true);
    const d = (await snapshot(page))!;
    expect(d.summary!.window.react).toEqual({ commits: 0, ids: {} });
    expect(d.second.react).toEqual({ commits: 0, ids: {} });
  });
});
