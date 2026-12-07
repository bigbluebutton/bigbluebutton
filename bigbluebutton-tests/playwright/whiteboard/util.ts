import { expect, type JSHandle, type Page as PlaywrightPage } from 'playwright/test';

import { CI } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { prepareForScreenshot, screenshotMask } from '../core/screenshots';

export type WhiteboardCamera = { pageId: string; x: number; y: number; z: number };

// What the tests read from or do to the whiteboard (DESIGN.md 10.3): the handle the whiteboard puts
// on #whiteboard-element as `bbbWhiteboardEditor` (excalidraw-whiteboard/domain/useEngineHandle.ts).
export type WhiteboardEditor = {
  getCamera: () => { x: number; y: number; z: number };
  getCurrentPageId: () => string;
  getViewportScreenBounds: () => { x: number; y: number; w: number; h: number };
  setCamera: (camera: { x: number; y: number; z: number }, options?: { immediate?: boolean }) => void;
};

export async function getWhiteboardEditor(page: PlaywrightPage): Promise<JSHandle<WhiteboardEditor>> {
  const editor = await page.evaluateHandle(() => {
    const whiteboard = document.getElementById('whiteboard-element');
    if (!whiteboard) return null;
    return (whiteboard as unknown as { bbbWhiteboardEditor?: WhiteboardEditor }).bbbWhiteboardEditor ?? null;
  });
  const isNull = await editor.evaluate((value) => value === null);
  if (isNull) {
    await editor.dispose();
    throw new Error('whiteboard editor not found');
  }
  return editor as JSHandle<WhiteboardEditor>;
}

export async function getWhiteboardCamera(page: PlaywrightPage): Promise<WhiteboardCamera | null> {
  const editor = await getWhiteboardEditor(page);
  try {
    return await editor.evaluate((value) => ({
      pageId: value.getCurrentPageId(),
      ...value.getCamera(),
    }));
  } finally {
    await editor.dispose();
  }
}

// Drags across the whiteboard with the tool currently selected on `testPage`, from
// 30% to 60% of its width, between the given fractions of its height.
export async function dragAcrossWhiteboard(testPage: Page, fromY: number, toY: number) {
  const wbBox = await testPage.getElementBoundingBox(e.whiteboard);
  if (!wbBox) throw new Error('whiteboard bounding box not available');
  await testPage.page.mouse.move(wbBox.x + 0.3 * wbBox.width, wbBox.y + fromY * wbBox.height);
  await testPage.page.mouse.down();
  await testPage.page.mouse.move(wbBox.x + 0.6 * wbBox.width, wbBox.y + toY * wbBox.height, { steps: 10 });
  await testPage.page.mouse.up();
}

// Leaves one stroke on the slide and the record of a newer, erased one in its
// history. The viewer draws, so every change the presenter's page shows has reached
// it through its own annotation-history stream: nothing is in flight on return.
export async function viewerDrawsTwoStrokesAndErasesOne(modPage: Page, userPage: Page) {
  await modPage.waitAndClick(e.multiUsersWhiteboardOn);
  await userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the viewer');
  await userPage.waitAndClick(e.wbPencilShape);
  await dragAcrossWhiteboard(userPage, 0.2, 0.3);
  await modPage.waitUntilHaveCountSelector(e.wbDraw, 1);
  await dragAcrossWhiteboard(userPage, 0.6, 0.7);
  await modPage.waitUntilHaveCountSelector(e.wbDraw, 2);
  await userPage.waitAndClick(e.wbEraser);
  await dragAcrossWhiteboard(userPage, 0.6, 0.7);
  await modPage.waitUntilHaveCountSelector(e.wbDraw, 1);
}

export async function openClearAnnotations(testPage: Page) {
  // The whiteboard options button sits at the top right of the slide, under the
  // toast container: the multi-user toasts would intercept the click.
  await testPage.closeAllToastNotifications();
  await testPage.waitAndClick(e.whiteboardOptionsButton);
  await testPage.waitAndClick(e.clearAnnotations);
  await testPage.hasElement(e.simpleModal, 'should display the clear annotations confirmation modal');
}

export async function snapshotComparison(modPage: Page, userPage: Page, snapshotName: string) {
  if (!CI) {
    const restoreModFocus = await prepareForScreenshot(modPage);
    const restoreUserFocus = await prepareForScreenshot(userPage);
    await expect(modPage.page).toHaveScreenshot(`moderator-${snapshotName}.png`, {
      maxDiffPixels: 1000,
      mask: screenshotMask(modPage.page),
    });
    await expect(userPage.page).toHaveScreenshot(`viewer-${snapshotName}.png`, {
      maxDiffPixels: 1000,
      mask: screenshotMask(userPage.page),
    });
    await restoreModFocus();
    await restoreUserFocus();
  }
}

// A page id is a lowercase UUID v4; slide URLs carry it as /svg/<pageId>.
export const PAGE_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The page id of the page at position num of the presentation on screen. pres_page only answers the
// presenter, so call it with the presenter's page; it opens its own graphql connection on that page.
export async function getPageIdByNum(page: PlaywrightPage, num: number): Promise<string> {
  return page.evaluate(
    (pageNum) =>
      new Promise<string>((resolve, reject) => {
        const sessionToken = sessionStorage.getItem('sessionToken');
        if (!sessionToken) {
          reject(new Error('no sessionToken in sessionStorage'));
          return;
        }
        const ws = new WebSocket(`wss://${window.location.host}/graphql`, 'graphql-transport-ws');
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error('page id query timed out'));
        }, 30000);
        const send = (obj: unknown) => ws.send(JSON.stringify(obj));
        let step = 0;
        ws.onopen = () =>
          send({
            type: 'connection_init',
            payload: {
              headers: {
                'X-Session-Token': sessionToken,
                'X-ClientSessionUUID': sessionStorage.getItem('clientSessionUUID') || 'page-id-probe',
                'X-ClientType': 'HTML5',
                'X-ClientIsMobile': 'false',
              },
            },
          });
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data as string);
          if (m.type === 'ping') send({ type: 'pong' });
          if (m.type === 'connection_ack') {
            send({
              id: 'current',
              type: 'subscribe',
              payload: { query: 'subscription { pres_page(where: {isCurrentPage: {_eq: true}}) { presentationId } }' },
            });
          }
          if (m.type !== 'next') return;
          if (m.id === 'current' && step === 0) {
            const presentationId = m.payload?.data?.pres_page?.[0]?.presentationId;
            if (!presentationId) return;
            step = 1;
            send({ id: 'current', type: 'complete' });
            send({
              id: 'byNum',
              type: 'subscribe',
              payload: {
                query:
                  'subscription P($p: String!, $n: Int!) { pres_page(where: {presentationId: {_eq: $p}, num: {_eq: $n}}) { pageId } }',
                variables: { p: presentationId, n: pageNum },
              },
            });
          } else if (m.id === 'byNum') {
            const pageId = m.payload?.data?.pres_page?.[0]?.pageId;
            if (!pageId) return;
            clearTimeout(timer);
            ws.close();
            resolve(pageId);
          }
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error('websocket error'));
        };
      }),
    num,
  );
}
