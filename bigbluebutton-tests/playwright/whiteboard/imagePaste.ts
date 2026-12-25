/* eslint-disable max-classes-per-file -- request auditing must attach before the tested pages initialize */
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page as PlaywrightPage,
  type Route,
  type TestInfo,
} from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  UPLOAD_PDF_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { signedFileUrl } from '../core/fileUpload';
import { getOwnUserId, readRows, requestFileUploadToken, sendMutation, waitForServerToCatchUp } from '../core/graphql';
import { Page } from '../core/page';
import { MultiUsers } from '../user/multiusers';

const IMAGE = 'uploadTest.png';
const IMAGE_EXPORT_WAIT_TIME = 4 * UPLOAD_PDF_WAIT_TIME;
const fixture = (name = IMAGE) => fs.readFileSync(path.join(__dirname, `../core/media/${name}`));
const CURRENT_PAGE = 'subscription { pres_page_curr { pageId } }';
const CURRENT_ANNOTATIONS =
  'subscription CurrentAnnotations($pageId: String!) { pres_annotation_curr(where: {pageId: {_eq: $pageId}}) { annotationId annotationInfo } }';
const SUBMIT_ANNOTATIONS =
  'mutation SubmitAnnotations($pageId: String!, $annotations: json!) { presAnnotationSubmit(pageId: $pageId, annotations: $annotations) }';
const SET_LOCK_SETTINGS =
  'mutation SetLockSettings($disableCam: Boolean!, $disableMic: Boolean!, $disablePrivChat: Boolean!, $disablePubChat: Boolean!, $disableNotes: Boolean!, $hideUserList: Boolean!, $hideViewersCursor: Boolean!, $lockOnJoin: Boolean!, $lockOnJoinConfigurable: Boolean!, $hideViewersAnnotation: Boolean!, $presenterPolicy: String!) { meetingLockSettingsSetProps(disableCam: $disableCam, disableMic: $disableMic, disablePrivChat: $disablePrivChat, disablePubChat: $disablePubChat, disableNotes: $disableNotes, hideUserList: $hideUserList, lockOnJoin: $lockOnJoin, lockOnJoinConfigurable: $lockOnJoinConfigurable, hideViewersCursor: $hideViewersCursor, hideViewersAnnotation: $hideViewersAnnotation, presenterPolicy: $presenterPolicy) }';
const SET_USER_LOCKED =
  'mutation SetUserLocked($userId: String!, $locked: Boolean!) { userSetLocked(userId: $userId, locked: $locked) }';
const HIDE_VIEWER_ANNOTATIONS = {
  disableCam: false,
  disableMic: false,
  disablePrivChat: false,
  disablePubChat: false,
  disableNotes: false,
  hideUserList: false,
  hideViewersCursor: false,
  lockOnJoin: false,
  lockOnJoinConfigurable: false,
  hideViewersAnnotation: true,
  presenterPolicy: 'requireApproval',
};

type ImageShape = {
  id: string;
  typeName: 'shape';
  type: 'image';
  x: number;
  y: number;
  rotation: number;
  index: string;
  parentId: string;
  isLocked: boolean;
  opacity: number;
  props: { assetId: string; w: number; h: number; url: string; crop: unknown };
  meta: { bbbImageSrc: string };
};

type AnnotationRow = { annotationId: string; annotationInfo: ImageShape | string };

const storedShapeState = (row: AnnotationRow | undefined) => {
  if (!row) return undefined;
  const shape = typeof row.annotationInfo === 'string' ? JSON.parse(row.annotationInfo) : row.annotationInfo;
  return {
    id: shape.id,
    type: shape.type,
    x: shape.x,
    y: shape.y,
    rotation: shape.rotation,
    props: shape.props,
  };
};

// The audit has per-test state and must attach before the pages open their GraphQL sockets.
class ImageRequestAudit {
  private pages = new Set<PlaywrightPage>();

  private failures401: string[] = [];

  private externalRequests: string[] = [];

  private sessionTokenRequests: string[] = [];

  private tokenRequests = new Map<PlaywrightPage, number>();

  private submittedFrames: string[] = [];

  private uploadsInFlight = 0;

  uploadRequests = 0;

  maxUploadsInFlight = 0;

  constructor(context: BrowserContext) {
    context.pages().forEach((page) => this.attach(page));
    context.on('page', (page) => this.attach(page));
  }

  private attach(page: PlaywrightPage) {
    if (this.pages.has(page)) return;
    this.pages.add(page);
    this.tokenRequests.set(page, 0);
    page.on('websocket', (socket) => {
      socket.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string') return;
        if (payload.includes('fileUploadRequestToken')) {
          this.tokenRequests.set(page, (this.tokenRequests.get(page) ?? 0) + 1);
        }
        if (payload.includes('presAnnotationSubmit')) this.submittedFrames.push(payload);
      });
    });
    page.on('response', (response) => {
      if (response.status() === 401) this.failures401.push(response.url());
    });
    page.on('request', async (request) => {
      const url = new URL(request.url());
      const current = page.url().startsWith('http') ? new URL(page.url()) : null;
      if (current && ['http:', 'https:'].includes(url.protocol) && url.host !== current.host) {
        this.externalRequests.push(request.url());
      }
      if (url.pathname.includes('/fileUpload/')) {
        const token = await page.evaluate(() => sessionStorage.getItem('sessionToken')).catch(() => null);
        if (token && `${url.pathname}${url.search}`.includes(token)) this.sessionTokenRequests.push(request.url());
      }
      if (url.pathname.endsWith('/fileUpload/upload')) {
        this.uploadRequests += 1;
        this.uploadsInFlight += 1;
        this.maxUploadsInFlight = Math.max(this.maxUploadsInFlight, this.uploadsInFlight);
      }
    });
    const finishUpload = (request: { url(): string }) => {
      if (new URL(request.url()).pathname.endsWith('/fileUpload/upload')) this.uploadsInFlight -= 1;
    };
    page.on('requestfinished', finishUpload);
    page.on('requestfailed', finishUpload);
  }

  tokenRequestCount(page: Page) {
    return this.tokenRequests.get(page.page) ?? 0;
  }

  presAnnotationSubmitFrames() {
    return this.submittedFrames;
  }

  assertSafe() {
    expect(this.failures401, 'image cases must receive no 401 response').toEqual([]);
    expect(this.externalRequests, 'image cases must make no request to an external host').toEqual([]);
    expect(this.sessionTokenRequests, 'file requests must not carry sessionToken in path or query').toEqual([]);
  }
}

async function installClipboardImage(testPage: Page, bytes: Buffer, mime = 'image/png', nativeItem = false) {
  await testPage.page.evaluate(
    ({ data, type, useNativeItem }) => {
      const blob = new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type });
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => {
          const target = window as typeof window & { clipboardImageReadCount?: number };
          target.clipboardImageReadCount = (target.clipboardImageReadCount ?? 0) + 1;
          return useNativeItem ? [new ClipboardItem({ [type]: blob })] : [{ types: [type], getType: async () => blob }];
        },
      });
    },
    { data: bytes.toString('base64'), type: mime, useNativeItem: nativeItem },
  );
}

async function clipboardImageReadCount(testPage: Page) {
  return testPage.page.evaluate(
    () => (window as typeof window & { clipboardImageReadCount?: number }).clipboardImageReadCount ?? 0,
  );
}

async function restoreClipboardRead(testPage: Page) {
  await testPage.page.evaluate(() => {
    const clipboard = navigator.clipboard as unknown as { read?: Clipboard['read'] };
    delete clipboard.read;
  });
}

async function pasteImage(testPage: Page, bytes = fixture()) {
  await installClipboardImage(testPage, bytes);
  await testPage.page.locator('#whiteboard-element .tl-container').focus();
  await testPage.page.keyboard.press('ControlOrMeta+v');
}

async function pasteImageFromEvent(testPage: Page, bytes = fixture()) {
  await testPage.page.evaluate(
    ({ selector, data, name }) => {
      const target = document.querySelector(selector);
      if (!target) throw new Error(`Paste target not found: ${selector}`);
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => {
          throw new Error('clipboard denied');
        },
      });
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], name, { type: 'image/png' }),
      );
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          key: 'v',
        }),
      );
      target.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer,
        }),
      );
    },
    { selector: '#whiteboard-element .tl-container', data: bytes.toString('base64'), name: IMAGE },
  );
}

async function dropFiles(testPage: Page, files: Array<{ name: string; type: string; bytes: Buffer }>) {
  await testPage.page.evaluate(
    ({ selector, serializedFiles }) => {
      const target = document.querySelector(selector);
      if (!target) throw new Error(`Drop target not found: ${selector}`);
      const transfer = new DataTransfer();
      serializedFiles.forEach(({ name, type, data }) => {
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
      });
      const bounds = target.getBoundingClientRect();
      const eventInit = {
        bubbles: true,
        cancelable: true,
        clientX: bounds.left + bounds.width / 2,
        clientY: bounds.top + bounds.height / 2,
        dataTransfer: transfer,
      };
      target.dispatchEvent(new DragEvent('dragover', eventInit));
      target.dispatchEvent(new DragEvent('drop', eventInit));
    },
    {
      selector: e.whiteboard,
      serializedFiles: files.map(({ name, type, bytes }) => ({ name, type, data: bytes.toString('base64') })),
    },
  );
}

async function uploadWithToken(
  testPage: Page,
  token: string,
  userId: string,
  file: Buffer,
  name: string,
  type: string,
) {
  const url = await signedFileUrl(testPage, '/bigbluebutton/fileUpload/upload', token, userId);
  return testPage.page.evaluate(
    async ({ target, data, fileName, mime }) => {
      const form = new FormData();
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      form.append('file', new File([bytes], fileName, { type: mime }));
      return fetch(target, { method: 'POST', body: form, credentials: 'include' }).then((response) => response.status);
    },
    { target: url, data: file.toString('base64'), fileName: name, mime: type },
  );
}

async function expectLoadedImages(testPage: Page, count: number) {
  await expect
    .poll(async () => testPage.page.locator(e.wbImageShape).count(), {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    })
    .toBeGreaterThanOrEqual(count);
  await expect
    .poll(
      async () => {
        const images = testPage.page.locator(`${e.wbImageShape} .tl-image`);
        return images.evaluateAll((nodes) =>
          Promise.all(
            nodes.map(
              (node) =>
                new Promise<boolean>((resolve) => {
                  const source = /url\(["']?(.*?)["']?\)/.exec(getComputedStyle(node).backgroundImage)?.[1];
                  if (!source) {
                    resolve(false);
                    return;
                  }
                  const image = new Image();
                  image.onload = () => resolve(image.naturalWidth > 0);
                  image.onerror = () => resolve(false);
                  image.src = source;
                }),
            ),
          ).then((loaded) => loaded.filter(Boolean).length),
        );
      },
      {
        timeout: ELEMENT_WAIT_LONGER_TIME,
      },
    )
    .toBeGreaterThanOrEqual(count);
}

async function shapeCount(testPage: Page, type: string) {
  return testPage.page.evaluate((shapeType) => {
    const { editor } = window as unknown as { editor?: { getCurrentPageShapes(): { type: string }[] } };
    return editor?.getCurrentPageShapes().filter((shape) => shape.type === shapeType).length ?? 0;
  }, type);
}

async function drawStroke(testPage: Page) {
  await testPage.waitAndClick(e.wbPencilShape);
  const box = await testPage.page.locator(e.whiteboard).boundingBox();
  if (!box) throw new Error('whiteboard boundingBox is null');
  await testPage.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await testPage.page.mouse.down();
  await testPage.page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.4, { steps: 10 });
  await testPage.page.mouse.up();
}

async function currentImageShape(testPage: Page): Promise<ImageShape> {
  return testPage.page.evaluate(() => {
    const { editor } = window as unknown as { editor?: { getCurrentPageShapes(): ImageShape[] } };
    const shape = editor
      ?.getCurrentPageShapes()
      .find((candidate) => candidate.type === 'image' && candidate.meta?.bbbImageSrc);
    if (!shape) throw new Error('uploaded image shape is not present in the editor');
    return shape;
  });
}

async function submitShapesAndReadBack(testPage: Page, shapes: ImageShape[]) {
  return testPage.page.evaluate(
    ({ submittedShapes }) =>
      new Promise<Record<string, ImageShape>>((resolve, reject) => {
        const sessionToken = sessionStorage.getItem('sessionToken');
        const clientSessionUUID = sessionStorage.getItem('clientSessionUUID') || 'image-paste-forgery-probe';
        if (!sessionToken) {
          reject(new Error('no sessionToken in sessionStorage'));
          return;
        }

        const ws = new WebSocket(`wss://${window.location.host}/graphql`, 'graphql-transport-ws');
        const probe = `image-paste-${Math.random().toString(36).slice(2, 10)}`;
        const sentinelId = `shape:${probe}`;
        let operation = 0;
        const timer = setTimeout(() => reject(new Error('forged image probe timed out')), 60000);
        const send = (message: unknown) => ws.send(JSON.stringify(message));
        const request = (query: string, variables: Record<string, unknown>) =>
          new Promise<Record<string, unknown> | null>((done) => {
            const id = `operation-${(operation += 1)}`;
            const listener = (event: MessageEvent) => {
              const message = JSON.parse(event.data as string);
              if (message.type === 'ping') {
                send({ type: 'pong' });
                return;
              }
              if (message.id !== id) return;
              if (message.type === 'next') {
                ws.removeEventListener('message', listener);
                send({ id, type: 'complete' });
                done(message.payload);
              } else if (message.type === 'error' || message.type === 'complete') {
                ws.removeEventListener('message', listener);
                done(message.type === 'error' ? { errors: message.payload } : null);
              }
            };
            ws.addEventListener('message', listener);
            send({ id, type: 'subscribe', payload: { query, variables } });
          });

        ws.onerror = () => reject(new Error('forged image websocket failed'));
        ws.onopen = () =>
          send({
            type: 'connection_init',
            payload: {
              headers: {
                'X-Session-Token': sessionToken,
                'X-ClientSessionUUID': clientSessionUUID,
                'X-ClientType': 'HTML5',
                'X-ClientIsMobile': 'false',
              },
            },
          });

        const onAcknowledged = async (event: MessageEvent) => {
          const message = JSON.parse(event.data as string);
          if (message.type !== 'connection_ack') return;
          ws.removeEventListener('message', onAcknowledged);
          try {
            const userResult = await request('subscription Me { user_current { userId } }', {});
            const [user] = (userResult?.data as { user_current?: { userId: string }[] })?.user_current ?? [];
            const pageResult = await request(
              'subscription Page { pres_page(where: {isCurrentPage: {_eq: true}}) { pageId } }',
              {},
            );
            const [currentPage] = (pageResult?.data as { pres_page?: { pageId: string }[] })?.pres_page ?? [];
            if (!user?.userId || !currentPage?.pageId) throw new Error('could not resolve current user or page');

            const annotations = [
              ...submittedShapes.map((shape) => ({
                id: shape.id,
                annotationInfo: { ...shape, parentId: `page:${currentPage.pageId}` },
                wbId: currentPage.pageId,
                userId: user.userId,
              })),
              {
                id: sentinelId,
                annotationInfo: {
                  id: sentinelId,
                  typeName: 'shape',
                  type: 'geo',
                  x: 20,
                  y: 20,
                  rotation: 0,
                  index: `z${probe}`,
                  parentId: `page:${currentPage.pageId}`,
                  isLocked: false,
                  opacity: 1,
                  props: {
                    color: 'black',
                    labelColor: 'black',
                    fill: 'none',
                    dash: 'draw',
                    size: 's',
                    font: 'draw',
                    align: 'middle',
                    verticalAlign: 'middle',
                    geo: 'rectangle',
                    w: 1,
                    h: 1,
                    growY: 0,
                    url: '',
                    text: '',
                  },
                  meta: { probe },
                },
                wbId: currentPage.pageId,
                userId: user.userId,
              },
            ];
            const submitted = await request(
              'mutation Submit($pageId: String!, $annotations: json!) { presAnnotationSubmit(pageId: $pageId, annotations: $annotations) }',
              { pageId: currentPage.pageId, annotations },
            );
            if (submitted?.errors) throw new Error(`presAnnotationSubmit failed: ${JSON.stringify(submitted.errors)}`);

            let stored: Record<string, ImageShape> | null = null;
            for (let attempt = 0; attempt < 30 && !stored; attempt += 1) {
              const result = await request(
                'subscription Stored($pageId: String!) { pres_annotation_curr(where: {pageId: {_eq: $pageId}}) { annotationId annotationInfo } }',
                { pageId: currentPage.pageId },
              );
              const rows =
                (
                  result?.data as {
                    pres_annotation_curr?: { annotationId: string; annotationInfo: ImageShape | string }[];
                  }
                )?.pres_annotation_curr ?? [];
              if (rows.some((row) => row.annotationId === sentinelId)) {
                stored = Object.fromEntries(
                  rows.map((row) => [
                    row.annotationId,
                    typeof row.annotationInfo === 'string' ? JSON.parse(row.annotationInfo) : row.annotationInfo,
                  ]),
                );
              } else {
                await new Promise((wait) => {
                  setTimeout(wait, 500);
                });
              }
            }
            if (!stored) throw new Error('server did not store the ordering sentinel');
            clearTimeout(timer);
            ws.close();
            resolve(stored);
          } catch (error) {
            clearTimeout(timer);
            ws.close();
            reject(error);
          }
        };
        ws.addEventListener('message', onAcknowledged);
      }),
    { submittedShapes: shapes },
  );
}

async function currentPageId(testPage: Page) {
  let page: { pageId: string } | undefined;
  await expect
    .poll(
      async () => {
        [page] = await readRows<{ pageId: string }>(testPage, CURRENT_PAGE, 'pres_page_curr');
        return page;
      },
      { timeout: ELEMENT_WAIT_LONGER_TIME },
    )
    .toBeTruthy();
  if (!page) throw new Error('current presentation page is unavailable');
  return page.pageId;
}

async function annotationRows(testPage: Page, requestedPageId?: string) {
  const pageId = requestedPageId ?? (await currentPageId(testPage));
  return readRows<AnnotationRow>(testPage, CURRENT_ANNOTATIONS, 'pres_annotation_curr', { pageId });
}

async function submitShapesWithGraphql(testPage: Page, observer: Page, shapes: ImageShape[]) {
  const pageId = await currentPageId(testPage);
  const userId = await getOwnUserId(testPage);
  const annotations = shapes.map((shape) => ({
    id: shape.id,
    annotationInfo: { ...shape, parentId: `page:${pageId}` },
    wbId: pageId,
    userId,
  }));
  await sendMutation(testPage, SUBMIT_ANNOTATIONS, 'presAnnotationSubmit', { pageId, annotations });
  await waitForServerToCatchUp(observer);
  const rows = await annotationRows(testPage, pageId);
  return Object.fromEntries(
    rows.map((row) => [
      row.annotationId,
      typeof row.annotationInfo === 'string' ? JSON.parse(row.annotationInfo) : row.annotationInfo,
    ]),
  ) as Record<string, ImageShape>;
}

async function exportSlideSnapshot(testPage: Page): Promise<Buffer> {
  await testPage.closeAllToastNotifications();
  await testPage.waitAndClick(e.whiteboardOptionsButton);
  const { download } = await testPage.handleDownload(
    testPage.page.locator(e.presentationSnapshot),
    undefined,
    IMAGE_EXPORT_WAIT_TIME,
  );
  return fs.promises.readFile((await download.path())!);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function backgroundAssetSource(testPage: Page) {
  return testPage.page.evaluate(() => {
    const { editor } = window as unknown as { editor: any };
    const shape = editor.getCurrentPageShapes().find(({ id }: { id: string }) => id.startsWith('shape:BG-'));
    return String(editor.store.get(shape.props.assetId).props.src);
  });
}

async function watchBackgroundAsset(testPage: Page) {
  await testPage.page.evaluate(() => {
    const target = window as unknown as { editor: any; snapshotBackgroundChanges: string[] };
    const shape = target.editor.getCurrentPageShapes().find(({ id }: { id: string }) => id.startsWith('shape:BG-'));
    const asset = target.editor.store.get(shape.props.assetId);
    target.snapshotBackgroundChanges = [];
    target.editor.store.listen(
      (entry: any) => {
        Object.values(entry.changes.updated).forEach((pair: any) => {
          if (pair[1].id === asset.id) target.snapshotBackgroundChanges.push(String(pair[1].props?.src ?? ''));
        });
      },
      { scope: 'all', source: 'all' },
    );
  });
}

async function requestTwoSnapshots(testPage: Page) {
  return testPage.page.evaluate(
    (timeout) =>
      new Promise<string[]>((resolve) => {
        const results: string[] = [];
        window.addEventListener('CURRENT_PAGE_SNAPSHOT', (event: Event) => {
          results.push(String((event as CustomEvent).detail?.base64Png ?? ''));
          if (results.length === 2) resolve(results);
        });
        window.dispatchEvent(new Event('UI_DATA_GETTER_SUBSCRIBED-CURRENT_PAGE_SNAPSHOT'));
        window.dispatchEvent(new Event('UI_DATA_GETTER_SUBSCRIBED-CURRENT_PAGE_SNAPSHOT'));
        setTimeout(() => resolve(results), timeout);
      }),
    IMAGE_EXPORT_WAIT_TIME,
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */

async function downloadAnnotatedPresentation(testPage: Page, testInfo: TestInfo, name: string): Promise<string> {
  if (!(await testPage.page.locator(e.chatMessages).isVisible())) await testPage.waitAndClick(e.messagesSidebarButton);
  const existingLinks = await testPage.page.locator(e.downloadPresentation).count();
  await testPage.waitAndClick(e.mediaAreaButton);
  await testPage.waitAndClick(e.managePresentations);
  await testPage.waitAndClick(e.presentationOptionsDownloadBtn);
  await testPage.waitAndClick(e.sendPresentationInCurrentStateBtn);
  await testPage.page.keyboard.press('Escape');
  const link = testPage.page.locator(e.downloadPresentation).nth(existingLinks);
  await link.waitFor({ state: 'visible', timeout: IMAGE_EXPORT_WAIT_TIME });
  const output = testInfo.outputPath(name);
  let lastFailure = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [download] = await Promise.all([testPage.page.waitForEvent('download'), link.click()]);
    const failure = await download.failure();
    if (!failure) {
      await download.saveAs(output);
      return output;
    }
    lastFailure = failure;
    await testPage.page.waitForTimeout(500);
  }
  throw new Error(`annotated PDF download failed twice: ${lastFailure}`);
}

function renderFirstPdfPage(pdf: string, outputPrefix: string): Buffer {
  execFileSync('pdftoppm', ['-f', '1', '-singlefile', '-png', '-r', '96', pdf, outputPrefix]);
  return fs.readFileSync(`${outputPrefix}.png`);
}

async function differentPixelCount(testPage: Page, before: Buffer, after: Buffer): Promise<number> {
  return testPage.page.evaluate(
    async ({ first, second }) => {
      const decode = async (data: string) => {
        const image = new Image();
        await new Promise<void>((resolve, reject) => {
          image.onload = () => resolve();
          image.onerror = () => reject(new Error('could not decode image comparison input'));
          image.src = `data:image/png;base64,${data}`;
        });
        return image;
      };
      const [firstImage, secondImage] = await Promise.all([decode(first), decode(second)]);
      const canvas = document.createElement('canvas');
      canvas.width = 1000;
      canvas.height = 750;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.drawImage(firstImage, 0, 0, canvas.width, canvas.height);
      const firstPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(secondImage, 0, 0, canvas.width, canvas.height);
      const secondPixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let changed = 0;
      for (let offset = 0; offset < firstPixels.length; offset += 4) {
        const difference =
          Math.abs(firstPixels[offset] - secondPixels[offset]) +
          Math.abs(firstPixels[offset + 1] - secondPixels[offset + 1]) +
          Math.abs(firstPixels[offset + 2] - secondPixels[offset + 2]);
        if (difference > 45) changed += 1;
      }
      return changed;
    },
    { first: before.toString('base64'), second: after.toString('base64') },
  );
}

export class WhiteboardImagePaste extends MultiUsers {
  private requestAudit: ImageRequestAudit;

  constructor(browser: Browser, context: BrowserContext) {
    super(browser, context);
    this.requestAudit = new ImageRequestAudit(context);
  }

  private assertRequestSafety() {
    this.requestAudit.assertSafe();
  }

  async pasteDropAndSync() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    await this.modPage.waitAndClick(e.wbHandButton);
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as { editor?: { getCurrentToolId(): string } };
          return editor?.getCurrentToolId();
        }),
      )
      .toBe('hand');
    await pasteImage(this.modPage);
    await expectLoadedImages(this.userPage, baseline + 1);
    await pasteImageFromEvent(this.modPage);
    await expectLoadedImages(this.userPage, baseline + 2);
    await restoreClipboardRead(this.modPage);
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as { editor?: { getCurrentToolId(): string } };
          return editor?.getCurrentToolId();
        }),
      )
      .toBe('hand');
    await dropFiles(this.modPage, [{ name: IMAGE, type: 'image/png', bytes: fixture() }]);
    await expectLoadedImages(this.userPage, baseline + 3);
    await dropFiles(this.modPage, [{ name: 'empty-mime.png', type: '', bytes: fixture() }]);
    await expectLoadedImages(this.userPage, baseline + 4);
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as { editor?: { getCurrentToolId(): string } };
          return editor?.getCurrentToolId();
        }),
      )
      .toBe('hand');

    const laserBaseline = await this.userPage.page.locator(e.wbImageShape).count();
    const existingImageIds = await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: {
          getCurrentPageShapes(): { id: string; type: string }[];
          updateInstanceState(state: { isFocused: boolean }): void;
        };
      };
      editor?.updateInstanceState({ isFocused: true });
      return (
        editor
          ?.getCurrentPageShapes()
          .filter(({ type }) => type === 'image')
          .map(({ id }) => id) ?? []
      );
    });
    await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
    await this.modPage.page.keyboard.press('k');
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as { editor?: { getCurrentToolId(): string } };
          return editor?.getCurrentToolId();
        }),
      )
      .toBe('laser');
    await pasteImage(this.modPage);
    await expectLoadedImages(this.userPage, laserBaseline + 1);
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as { editor?: { getCurrentToolId(): string } };
          return editor?.getCurrentToolId();
        }),
      )
      .toBe('laser');
    const laserImageId = await this.modPage.page.evaluate((ids) => {
      const { editor } = window as unknown as {
        editor?: { getCurrentPageShapes(): { id: string; type: string }[] };
      };
      const image = editor?.getCurrentPageShapes().find(({ id, type }) => type === 'image' && !ids.includes(id));
      if (!image) throw new Error('laser image shape was not found');
      return image.id;
    }, existingImageIds);
    await expect
      .poll(async () => (await annotationRows(this.modPage)).filter((row) => row.annotationId === laserImageId).length)
      .toBe(1);

    await dropFiles(
      this.modPage,
      Array.from({ length: 3 }, (_, index) => ({
        name: `image-${index}.png`,
        type: 'image/png',
        bytes: fixture(),
      })),
    );
    await expectLoadedImages(this.userPage, baseline + 8);
    expect(
      this.requestAudit.maxUploadsInFlight,
      'three dropped files must use at most two concurrent uploads',
    ).toBeLessThanOrEqual(2);
    await this.initUserPage2(this.context, { testInfo: this.modPage.testInfo });
    await this.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await expectLoadedImages(this.userPage2, baseline + 8);
    await this.userPage.page.reload();
    await expectLoadedImages(this.userPage, baseline + 8);
    this.assertRequestSafety();
  }

  async viewerAccess() {
    const baseline = await this.userPage.page.locator(e.wbImageShape).count();
    const tokenRequests = this.requestAudit.tokenRequestCount(this.userPage);
    await this.userPage.closeAllToastNotifications();
    await pasteImage(this.userPage);
    await this.userPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await expect(this.userPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
    expect(await clipboardImageReadCount(this.userPage), 'a viewer without access must not read the clipboard').toBe(0);
    expect(this.requestAudit.tokenRequestCount(this.userPage), 'a viewer without access must not request a token').toBe(
      tokenRequests,
    );
    await expect(this.userPage.page.locator(e.toastContainer)).toHaveCount(0);
    expect((await requestFileUploadToken(this.userPage, 'whiteboard')).errorCode).toBe('not_allowed');
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.userPage.waitForSelector(e.wbPencilShape, ELEMENT_WAIT_EXTRA_LONG_TIME);
    await pasteImage(this.userPage);
    await expectLoadedImages(this.modPage, baseline + 1);
    await expectLoadedImages(this.userPage, baseline + 1);

    await this.initUserPage2(this.context);
    await this.userPage2.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await sendMutation(this.modPage, SET_LOCK_SETTINGS, 'meetingLockSettingsSetProps', HIDE_VIEWER_ANNOTATIONS);
    const lockedUserId = await getOwnUserId(this.userPage2);
    await sendMutation(this.modPage, SET_USER_LOCKED, 'userSetLocked', { userId: lockedUserId, locked: true });
    await waitForServerToCatchUp(this.userPage);
    const hiddenShapeId = `shape:hidden-image-${Date.now()}`;
    const visible = await currentImageShape(this.userPage);
    const hiddenShape = {
      ...visible,
      id: hiddenShapeId,
      index: `${visible.index}z`,
      props: { ...visible.props },
    };
    const stored = await submitShapesWithGraphql(this.userPage, this.modPage, [hiddenShape]);
    expect(stored).toHaveProperty(hiddenShapeId);
    const viewerRows = await annotationRows(this.userPage2);
    expect(viewerRows.find((row) => row.annotationId === hiddenShapeId)).toBeUndefined();
    expect(JSON.stringify(viewerRows)).not.toContain(hiddenShape.meta.bbbImageSrc);
    this.assertRequestSafety();
  }

  async transformationsKeepSource() {
    const imageBaseline = await this.modPage.page.locator(e.wbImageShape).count();
    await drawStroke(this.modPage);
    await expect.poll(() => shapeCount(this.userPage, 'draw')).toBe(1);

    await this.modPage.waitAndClick(e.wbRectangleShape);
    const whiteboardBox = await this.modPage.page.locator(e.whiteboard).boundingBox();
    if (!whiteboardBox) throw new Error('whiteboard boundingBox is null');
    await this.modPage.page.mouse.move(
      whiteboardBox.x + 0.15 * whiteboardBox.width,
      whiteboardBox.y + 0.15 * whiteboardBox.height,
    );
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(
      whiteboardBox.x + 0.25 * whiteboardBox.width,
      whiteboardBox.y + 0.25 * whiteboardBox.height,
    );
    await this.modPage.page.mouse.up();
    await expect.poll(() => shapeCount(this.userPage, 'geo')).toBe(1);
    const geoId = await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: {
          getCurrentPageShapes(): { id: string; type: string }[];
          updateInstanceState(state: { isFocused: boolean }): void;
          setCurrentTool(tool: string): void;
          select(id: string): void;
        };
      };
      if (!editor) throw new Error('whiteboard editor is not exposed');
      const geo = editor.getCurrentPageShapes().find(({ type }: { type: string }) => type === 'geo');
      if (!geo) throw new Error('drawn geo shape was not found');
      editor.updateInstanceState({ isFocused: true });
      editor.setCurrentTool('select');
      editor.select(geo.id);
      return geo.id;
    });
    await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
    await waitForServerToCatchUp(this.userPage);
    const storedGeoBeforeFlip = (await annotationRows(this.modPage)).find((row) => row.annotationId === geoId);
    expect(storedGeoBeforeFlip).toBeTruthy();
    await this.modPage.page.keyboard.press('Shift+H');
    await waitForServerToCatchUp(this.userPage);
    await this.modPage.page.keyboard.press('ControlOrMeta+z');
    await waitForServerToCatchUp(this.userPage);
    expect(
      await this.modPage.page.evaluate((id) => {
        const { editor } = window as unknown as { editor?: { getShape(shapeId: string): unknown } };
        return Boolean(editor?.getShape(id));
      }, geoId),
    ).toBe(true);
    const storedGeoAfterUndo = (await annotationRows(this.modPage)).find((row) => row.annotationId === geoId);
    expect(storedShapeState(storedGeoAfterUndo)).toEqual(storedShapeState(storedGeoBeforeFlip));
    await pasteImage(this.modPage);
    await expectLoadedImages(this.userPage, imageBaseline + 1);
    await this.modPage.page.keyboard.press('ControlOrMeta+z');
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(imageBaseline);
    await expect.poll(() => shapeCount(this.userPage, 'draw')).toBe(1);
    await dropFiles(this.modPage, [{ name: IMAGE, type: 'image/png', bytes: fixture() }]);
    await expectLoadedImages(this.userPage, imageBaseline + 1);
    await this.modPage.page.keyboard.press('ControlOrMeta+z');
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(imageBaseline);
    await expect.poll(() => shapeCount(this.userPage, 'draw')).toBe(1);

    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, imageBaseline + 1);
    await expectLoadedImages(this.userPage, imageBaseline + 1);
    const original = await currentImageShape(this.modPage);
    const updated = await this.modPage.page.evaluate((shapeId) => {
      const { editor } = window as unknown as {
        editor?: { getShape(id: string): ImageShape; updateShape(shape: Partial<ImageShape> & { id: string }): void };
      };
      if (!editor) throw new Error('whiteboard editor is not exposed');
      const shape = editor.getShape(shapeId);
      const next = {
        x: shape.x + 40,
        y: shape.y + 30,
        w: shape.props.w + 20,
        h: shape.props.h + 10,
      };
      editor.updateShape({
        id: shape.id,
        type: 'image',
        x: next.x,
        y: next.y,
        props: { ...shape.props, w: next.w, h: next.h },
      });
      return next;
    }, original.id);
    await expect
      .poll(async () => {
        const remote = await this.userPage.page.evaluate((shapeId) => {
          const { editor } = window as unknown as { editor?: { getShape(id: string): ImageShape | undefined } };
          const shape = editor?.getShape(shapeId);
          return shape && { x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h };
        }, original.id);
        return remote;
      })
      .toEqual(updated);
    const shape = this.modPage.page.locator(`${e.wbImageShape} .tl-image`).last();
    await shape.dblclick({ force: true });
    await expect(shape).toBeVisible();
    expect((await currentImageShape(this.modPage)).props.crop).toBeNull();
    await waitForServerToCatchUp(this.userPage);
    const storedBeforeFlip = (await annotationRows(this.modPage)).find((row) => row.annotationId === original.id);
    expect(storedBeforeFlip).toBeTruthy();
    await this.modPage.page.keyboard.press('Shift+H');
    await this.modPage.page.keyboard.press('Shift+V');
    await waitForServerToCatchUp(this.userPage);
    const storedAfterFlip = (await annotationRows(this.modPage)).find((row) => row.annotationId === original.id);
    expect(storedAfterFlip?.annotationInfo).toEqual(storedBeforeFlip?.annotationInfo);
    this.assertRequestSafety();
  }

  async rejectsInvalidFiles() {
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    const tokenBaseline = this.requestAudit.tokenRequestCount(this.modPage);
    const uploadBaseline = this.requestAudit.uploadRequests;
    await dropFiles(this.modPage, [
      { name: 'document.pdf', type: 'application/pdf', bytes: fixture('sample.pdf') },
      { name: 'note.txt', type: 'text/plain', bytes: Buffer.from('not an image') },
      { name: 'broken.png', type: 'image/png', bytes: Buffer.from('not an image') },
    ]);
    await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(3);
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
    expect(
      this.requestAudit.tokenRequestCount(this.modPage),
      'PDF, text and corrupt images must not request tokens',
    ).toBe(tokenBaseline);
    expect(this.requestAudit.uploadRequests, 'a corrupt image must not start an upload').toBe(uploadBaseline);

    const maxSize = await this.modPage.page.evaluate(
      () =>
        (window as typeof window & { meetingClientSettings: { public: { fileUpload: { maxFileSizeKb: number } } } })
          .meetingClientSettings.public.fileUpload.maxFileSizeKb * 1024,
    );
    const decodedBeforeLargeFile = await this.modPage.page.evaluate(() => {
      const original = URL.createObjectURL.bind(URL);
      const target = window as typeof window & { imageObjectUrlCount?: number };
      target.imageObjectUrlCount = 0;
      URL.createObjectURL = (object: Blob | MediaSource) => {
        target.imageObjectUrlCount = (target.imageObjectUrlCount ?? 0) + 1;
        return original(object);
      };
      return target.imageObjectUrlCount;
    });
    const padding = Buffer.alloc(Math.max(0, maxSize + 1 - fixture().length));
    await dropFiles(this.modPage, [
      { name: 'too-large.png', type: 'image/png', bytes: Buffer.concat([fixture(), padding]) },
    ]);
    await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(4);
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
    expect(
      await this.modPage.page.evaluate(
        () => (window as typeof window & { imageObjectUrlCount?: number }).imageObjectUrlCount ?? 0,
      ),
      'a file rejected by byte size must not be decoded',
    ).toBe(decodedBeforeLargeFile);

    const token = await requestFileUploadToken(this.modPage, 'whiteboard');
    expect(token.errorCode).toBe('');
    expect(
      await uploadWithToken(
        this.modPage,
        token.token,
        token.userId,
        fixture('sample.pdf'),
        'document.pdf',
        'application/pdf',
      ),
    ).toBe(415);
    this.assertRequestSafety();
  }

  async snapshotContainsImage() {
    const baseline = await exportSlideSnapshot(this.modPage);
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);
    await this.modPage.closeAllToastNotifications();
    const backgroundBefore = await backgroundAssetSource(this.modPage);
    await watchBackgroundAsset(this.modPage);
    const snapshot = await exportSlideSnapshot(this.modPage);
    expect(
      await this.modPage.page.evaluate(
        () => (window as unknown as { snapshotBackgroundChanges: string[] }).snapshotBackgroundChanges,
      ),
    ).toEqual([]);
    expect(
      await differentPixelCount(this.modPage, baseline, snapshot),
      'snapshot must contain the image pixels',
    ).toBeGreaterThan(500);
    expect(snapshot.toString('utf8')).not.toContain(
      await this.modPage.page.evaluate(() => sessionStorage.getItem('sessionToken')),
    );
    expect(await requestTwoSnapshots(this.modPage)).toHaveLength(2);
    expect(await backgroundAssetSource(this.modPage)).toBe(backgroundBefore);
    expect(
      await this.modPage.page.evaluate(
        (source) =>
          new Promise<number>((resolve) => {
            const image = new Image();
            image.onload = () => resolve(image.naturalWidth);
            image.onerror = () => resolve(0);
            image.src = source;
          }),
        backgroundBefore,
      ),
    ).toBeGreaterThan(0);

    const imageSource = (await currentImageShape(this.modPage)).meta.bbbImageSrc;
    const imagePath = new URL(imageSource, this.modPage.page.url()).pathname;
    const isImageRead = (url: URL) => url.pathname === imagePath;
    let failedImageReads = 0;
    const failImageRead = (route: Route) => {
      failedImageReads += 1;
      return route.fulfill({ status: 404, body: '' });
    };
    await this.modPage.page.route(isImageRead, failImageRead);
    const withoutImage = await exportSlideSnapshot(this.modPage);
    await this.modPage.page.unroute(isImageRead, failImageRead);
    expect(failedImageReads, 'the uploaded image read must be intercepted').toBeGreaterThan(0);
    expect(
      await differentPixelCount(this.modPage, baseline, withoutImage),
      'a failed image read must leave the image rectangle blank instead of copying the slide into it',
    ).toBeLessThan(100);
    expect(withoutImage.toString('utf8')).not.toContain(
      await this.modPage.page.evaluate(() => sessionStorage.getItem('sessionToken')),
    );
    this.assertRequestSafety();
  }

  async annotatedPdfContainsImage(testInfo: TestInfo) {
    try {
      execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' });
    } catch {
      testInfo.skip(true, 'pdftoppm (poppler-utils) is not installed');
      return;
    }
    if (!this.modPage.settings?.presentationWithAnnotationsDownloadable) {
      testInfo.skip(true, 'presentation.allowDownloadWithAnnotations is disabled');
      return;
    }

    const beforePdf = await downloadAnnotatedPresentation(this.modPage, testInfo, 'image-paste-before.pdf');
    const before = renderFirstPdfPage(beforePdf, testInfo.outputPath('image-paste-before'));
    const moderatorBaseline = await this.modPage.page.locator(e.wbImageShape).count();
    const viewerBaseline = await this.userPage.page.locator(e.wbImageShape).count();
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, moderatorBaseline + 1);
    await expectLoadedImages(this.userPage, viewerBaseline + 1);
    const afterPdf = await downloadAnnotatedPresentation(this.modPage, testInfo, 'image-paste-after.pdf');
    const after = renderFirstPdfPage(afterPdf, testInfo.outputPath('image-paste-after'));
    expect(
      await differentPixelCount(this.modPage, before, after),
      'the annotated PDF should add the pasted image to the slide',
    ).toBeGreaterThan(500);
    this.assertRequestSafety();
  }

  async breakoutCaptureKeepsImages(testInfo: TestInfo) {
    try {
      execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' });
    } catch {
      testInfo.skip(true, 'pdftoppm (poppler-utils) is not installed');
      return;
    }

    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    const mainRoomSource = (await currentImageShape(this.modPage)).meta.bbbImageSrc;

    await this.modPage.setHeightWidthViewPortSize({ width: 1920, height: 1080 });
    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);
    await this.modPage.waitAndClick(e.moreOptionsToggle);
    await this.modPage.page.check(e.captureBreakoutWhiteboard);
    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitAndClick(e.modalDismissButton);

    const roomTabPromise = this.modPage.page.context().waitForEvent('page');
    await this.modPage.waitAndClick(e.roomOptions1, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.askJoinRoom1, ELEMENT_WAIT_LONGER_TIME);
    const room = new Page(this.browser, await roomTabPromise, testInfo);
    await room.waitForSelector(e.presentationTitle, ELEMENT_WAIT_EXTRA_LONG_TIME);
    try {
      await room.page.locator(e.audioModal).waitFor({ state: 'visible', timeout: ELEMENT_WAIT_LONGER_TIME });
      await room.page.locator(e.closeModal).click();
      await room.page.locator(e.audioModal).waitFor({ state: 'detached', timeout: ELEMENT_WAIT_LONGER_TIME });
    } catch {
      // The room may be configured to skip the audio-choice modal.
    }
    await room.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const roomBaseline = await exportSlideSnapshot(room);
    const inheritedSources = await room.page.evaluate(() => {
      const { editor } = window as unknown as { editor?: { getCurrentPageShapes(): ImageShape[] } };
      return (
        editor
          ?.getCurrentPageShapes()
          .map((shape) => shape.meta?.bbbImageSrc)
          .filter(Boolean) ?? []
      );
    });
    expect(inheritedSources, 'main-room annotations must not be copied into a breakout').not.toContain(mainRoomSource);

    const forgedId = 'shape:breakout-main-room-image';
    const forged: ImageShape = {
      id: forgedId,
      typeName: 'shape',
      type: 'image',
      x: 50,
      y: 50,
      rotation: 0,
      index: 'a9',
      parentId: 'page:replaced-by-helper',
      isLocked: false,
      opacity: 1,
      props: { ...(await currentImageShape(this.modPage)).props, w: 160, h: 120 },
      meta: { bbbImageSrc: mainRoomSource },
    };
    expect(await submitShapesAndReadBack(room, [forged])).not.toHaveProperty(forgedId);

    await pasteImage(room);
    await expectLoadedImages(room, 2);
    await room.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await room.page.close();
    await this.modPage.waitAndClick(e.finishBreakoutButton, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'the captured breakout PDF should reach the main room',
      IMAGE_EXPORT_WAIT_TIME,
    );
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    const capturedPresentation = await this.modPage.getLocatorByIndex(e.presentationNames, 1);
    await expect(capturedPresentation).toHaveText(/Whiteboard/, { timeout: IMAGE_EXPORT_WAIT_TIME });
    const capturedThumbnail = await this.modPage.getLocatorByIndex(e.presentationThumbnails, 1);
    await capturedThumbnail.click();
    await this.modPage.waitAndClick(e.sharePresentationButton);
    await this.modPage.page.keyboard.press('Escape');
    await this.modPage.page.waitForTimeout(ELEMENT_WAIT_LONGER_TIME);
    const captured = await exportSlideSnapshot(this.modPage);
    await fs.promises.writeFile(testInfo.outputPath('breakout-image-capture.png'), captured);
    expect(
      await differentPixelCount(this.modPage, roomBaseline, captured),
      'the breakout capture should add the breakout image to its slide',
    ).toBeGreaterThan(500);
    this.assertRequestSafety();
  }

  async copyCutPasteAndFallback() {
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);
    await restoreClipboardRead(this.modPage);
    await this.modPage.grantClipboardPermissions();
    const sessionToken = await this.modPage.page.evaluate(() => sessionStorage.getItem('sessionToken'));

    const clipboard = async () =>
      this.modPage.page.evaluate(async () => {
        const items = await navigator.clipboard.read();
        return Promise.all(
          items.flatMap((item) =>
            item.types.map(async (type) => ({
              type,
              content: await (await item.getType(type)).text(),
            })),
          ),
        );
      });
    const assertClipboardSafe = async () => {
      const value = JSON.stringify(await clipboard());
      expect(value).not.toContain(sessionToken);
      return value;
    };

    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    await assertClipboardSafe();
    await this.modPage.page.keyboard.press('ControlOrMeta+x');
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(1);
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);
    await this.modPage.waitAndClick(e.wbSelectTool);

    const visibleContextMenus = this.modPage.page.locator('[role="menu"]:visible');
    const contextMenuTrigger = this.modPage.page.locator('#whiteboard-element span:has(> [data-testid="canvas"])');
    const openImageContextMenu = async (item: string) => {
      await expect(visibleContextMenus, 'the previous context menu must be closed').toHaveCount(0);
      await expect(contextMenuTrigger).toHaveAttribute('data-state', 'closed');
      const image = this.modPage.page.locator(e.wbImageShape).last();
      const box = await image.boundingBox();
      expect(box, 'selected image must have a visible context-menu target').not.toBeNull();
      const menuItem = this.modPage.page.locator(`[data-testid="menu-item.${item}"]`);
      await expect
        .poll(
          async () => {
            if (await menuItem.isVisible()) return true;
            if (await visibleContextMenus.count()) {
              await this.modPage.page.keyboard.press('Escape');
              return false;
            }
            if ((await contextMenuTrigger.getAttribute('data-state')) !== 'closed') return false;
            await this.modPage.page.mouse.move(0, 0);
            await image.click({ force: true });
            const selectionVisible = await this.modPage.page
              .locator('[data-testid="selection-foreground"]')
              .isVisible();
            if (!selectionVisible) return false;
            await image.click({ button: 'right', force: true });
            return menuItem.isVisible();
          },
          { message: `the ${item} context-menu item must be rendered` },
        )
        .toBe(true);
      await expect(visibleContextMenus).toHaveCount(1);
      await expect(visibleContextMenus.locator('[data-testid^="menu-item."]').first()).toBeVisible();
      await expect(menuItem).toBeVisible();
      return menuItem;
    };
    const copyMenuItem = await openImageContextMenu('copy');
    const editLinkMenuItem = this.modPage.page.locator('[data-testid="menu-item.edit-link"]');
    await expect(editLinkMenuItem, 'uploaded images must not offer Edit link').toBeHidden();
    await copyMenuItem.click();
    await expect(copyMenuItem).toBeHidden();
    await expect(visibleContextMenus).toHaveCount(0);
    await expect(contextMenuTrigger).toHaveAttribute('data-state', 'closed');
    await assertClipboardSafe();

    await this.modPage.waitAndClick(e.wbRectangleShape);
    const whiteboardBox = await this.modPage.page.locator(e.whiteboard).boundingBox();
    if (!whiteboardBox) throw new Error('whiteboard boundingBox is null');
    await this.modPage.page.mouse.move(
      whiteboardBox.x + 0.1 * whiteboardBox.width,
      whiteboardBox.y + 0.1 * whiteboardBox.height,
    );
    await this.modPage.page.mouse.down();
    await this.modPage.page.mouse.move(
      whiteboardBox.x + 0.2 * whiteboardBox.width,
      whiteboardBox.y + 0.2 * whiteboardBox.height,
    );
    await this.modPage.page.mouse.up();
    const geoShape = this.modPage.page.locator(e.wbDrawnShape).last();
    await expect(geoShape).toBeVisible();
    await this.modPage.waitAndClick(e.wbSelectTool);
    const geoTarget = geoShape.locator('svg path').last();
    const geoBox = await geoTarget.boundingBox();
    if (!geoBox) throw new Error('geo shape must have a visible context-menu target');
    const geoCenter = { x: geoBox.x + geoBox.width / 2, y: geoBox.y + geoBox.height / 2 };
    const geoId = await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: {
          getCurrentPageShapes(): Array<{ id: string; type?: string }>;
          select(id: string): void;
        };
      };
      const geo = editor?.getCurrentPageShapes().find(({ type }) => type === 'geo');
      if (!geo) throw new Error('drawn geo shape was not found');
      editor?.select(geo.id);
      return geo.id;
    });
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as {
            editor?: { getSelectedShapes(): Array<{ type?: string }> };
          };
          return editor?.getSelectedShapes().map(({ type }) => type) ?? [];
        }),
      )
      .toContain('geo');
    await geoTarget.dispatchEvent('contextmenu', {
      button: 2,
      clientX: geoCenter.x,
      clientY: geoCenter.y,
    });
    await expect(editLinkMenuItem, 'geo shapes must keep offering Edit link').toBeVisible();
    await this.modPage.page.keyboard.press('Escape');
    await this.modPage.page.evaluate((id) => {
      const { editor } = window as unknown as {
        editor?: { deleteShapes(ids: string[]): void };
      };
      editor?.deleteShapes([id]);
    }, geoId);
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(0);

    const cutMenuItem = await openImageContextMenu('cut');
    await cutMenuItem.click();
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(1);
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);

    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    await this.modPage.page.evaluate(() => {
      let deniedClipboardReadCount = 0;
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => {
          deniedClipboardReadCount += 1;
          throw new Error('clipboard denied');
        },
      });
      (window as unknown as { deniedClipboardReadCount?: () => number }).deniedClipboardReadCount = () =>
        deniedClipboardReadCount;
    });
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, 3);
    await expectLoadedImages(this.userPage, 3);
    expect(
      await this.modPage.page.evaluate(
        () => (window as unknown as { deniedClipboardReadCount?: () => number }).deniedClipboardReadCount?.() ?? -1,
      ),
      'local whiteboard content must be pasted before reading the browser clipboard',
    ).toBe(0);

    await restoreClipboardRead(this.modPage);
    await this.modPage.closeAllToastNotifications();
    await installClipboardImage(this.modPage, fixture(), 'image/png', true);
    const contextPasteItem = await openImageContextMenu('paste');
    await contextPasteItem.focus();
    await this.modPage.page.keyboard.press('Enter');
    await expectLoadedImages(this.modPage, 4);
    await expectLoadedImages(this.userPage, 4);
    await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(0);
    await expect(visibleContextMenus).toHaveCount(0);
    await expect(contextMenuTrigger).toHaveAttribute('data-state', 'closed');
    await restoreClipboardRead(this.modPage);

    const readCopiedSvg = async () => {
      let copiedSvg = '';
      await expect
        .poll(async () => {
          await assertClipboardSafe();
          copiedSvg = (await clipboard()).map(({ content }) => content).join('\n');
          return copiedSvg;
        })
        .toContain('<svg');
      return copiedSvg;
    };
    const assertUploadedImagesEmbedded = (copiedSvg: string, expectedImageCount: number) => {
      const imageHrefs = [...copiedSvg.matchAll(/<image\b[^>]+(?:\w+:)?href=["']([^"']+)["']/g)].map(
        (match) => match[1],
      );
      expect(imageHrefs).toHaveLength(expectedImageCount);
      imageHrefs.forEach((href) => expect(href).toMatch(/^data:image\//));
      expect(copiedSvg).not.toContain('/fileUpload/');
    };

    await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
    await this.modPage.page.keyboard.press('Control+a');
    const selectionForeground = this.modPage.page.locator('[data-testid="selection-foreground"]');
    await expect(selectionForeground).toBeVisible();
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as {
            editor?: { getSelectedShapeIds(): string[] };
          };
          return editor?.getSelectedShapeIds().length ?? 0;
        }),
      )
      .toBeGreaterThan(1);
    await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: { updateInstanceState(state: { isFocused: boolean }): void };
      };
      editor?.updateInstanceState({ isFocused: true });
    });
    await expect(this.modPage.page.locator('#whiteboard-element .tl-container')).toBeFocused();
    await this.modPage.page.keyboard.press('Control+g');
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as {
            editor?: { getSelectedShapes(): Array<{ type?: string }> };
          };
          return editor
            ?.getSelectedShapes()
            .map(({ type }) => type)
            .join(',');
        }),
      )
      .toBe('group');
    const groupedImageCount = await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: {
          getSelectedShapeIds(): string[];
          getShapeAndDescendantIds(ids: string[]): Set<string>;
          getShape(id: string): { type?: string } | undefined;
        };
      };
      if (!editor) return 0;
      return [...editor.getShapeAndDescendantIds(editor.getSelectedShapeIds())]
        .map((id) => editor.getShape(id))
        .filter((shape) => shape?.type === 'image').length;
    });
    await this.modPage.page.keyboard.press('Control+Shift+C');
    assertUploadedImagesEmbedded(await readCopiedSvg(), groupedImageCount);

    await this.modPage.page.keyboard.press('Escape');
    await expect
      .poll(() =>
        this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as {
            editor?: { getSelectedShapeIds(): string[] };
          };
          return editor?.getSelectedShapeIds().length ?? 0;
        }),
      )
      .toBe(0);
    const pageImageCount = await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor?: { getCurrentPageShapes(): Array<{ type?: string }> };
      };
      return editor?.getCurrentPageShapes().filter((shape) => shape.type === 'image').length ?? 0;
    });
    await this.modPage.page.evaluate(() => navigator.clipboard.writeText('empty-selection-svg-sentinel'));
    await this.modPage.page.keyboard.press('Control+Shift+C');
    assertUploadedImagesEmbedded(await readCopiedSvg(), pageImageCount);

    const imageCount = await this.modPage.page.locator(e.wbImageShape).count();
    await this.modPage.page.evaluate(() => {
      const { editor } = window as unknown as {
        editor: {
          createShapes(shapes: unknown[]): void;
          select(id: string): void;
        };
      };
      editor.createShapes([
        { id: 'shape:paste-order-geo', type: 'geo', x: 100, y: 100, props: { w: 80, h: 60, geo: 'rectangle' } },
      ]);
      editor.select('shape:paste-order-geo');
    });
    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    const geoCount = await this.modPage.page.locator(e.wbDrawnShape).count();
    await this.modPage.page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
      (window as unknown as { editor: { selectNone(): void } }).editor.selectNone();
    }, fixture().toString('base64'));
    await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, imageCount + 1);
    await expectLoadedImages(this.userPage, imageCount + 1);
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(geoCount);
    await this.modPage.page.evaluate(() =>
      (window as unknown as { editor: { select(id: string): void } }).editor.select('shape:paste-order-geo'),
    );
    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(geoCount + 1);

    const deniedClipboardGeoCount = await this.modPage.page.locator(e.wbDrawnShape).count();
    await this.modPage.page.evaluate(async () => {
      await navigator.clipboard.writeText('text copied earlier in another application');
      const denied = () => Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
      Object.defineProperties(navigator.clipboard, {
        write: { configurable: true, value: denied },
        writeText: { configurable: true, value: denied },
        read: { configurable: true, value: denied },
        readText: { configurable: true, value: denied },
      });
      const { editor } = window as unknown as {
        editor: {
          createShapes(shapes: unknown[]): void;
          select(id: string): void;
        };
      };
      editor.createShapes([
        { id: 'shape:write-denied-geo', type: 'geo', x: 220, y: 100, props: { w: 80, h: 60, geo: 'rectangle' } },
      ]);
      editor.select('shape:write-denied-geo');
    });
    const beforeDeniedCopy = deniedClipboardGeoCount + 1;
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy);
    await expect(this.userPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy);
    await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy + 1);
    await expect(this.userPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy + 1);
    await this.modPage.page.evaluate(() =>
      (window as unknown as { editor: { select(id: string): void } }).editor.select('shape:write-denied-geo'),
    );
    await this.modPage.page.keyboard.press('ControlOrMeta+x');
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy);
    await expect(this.userPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy);
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expect(this.modPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy + 1);
    await expect(this.userPage.page.locator(e.wbDrawnShape)).toHaveCount(beforeDeniedCopy + 1);
    await this.modPage.page.evaluate(() => {
      const clipboard = navigator.clipboard as unknown as Record<string, unknown>;
      ['write', 'writeText', 'read', 'readText'].forEach((method) => delete clipboard[method]);
    });

    const submitted = this.requestAudit.presAnnotationSubmitFrames();
    expect(submitted.length, 'copy, cut and paste-back must submit shapes').toBeGreaterThan(0);
    submitted.forEach((frame) => {
      expect(frame).not.toMatch(/["\\]id["\\]\s*:\s*["\\]asset:/);
      expect(frame).not.toMatch(/["\\](src|bbbImageSrc)["\\]\s*:\s*["\\]data:/);
      expect(frame).not.toContain(sessionToken);
    });

    await this.modPage.fill(e.chatBox, 'whiteboard image clipboard regression');
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.waitAndClick(e.chatOptions);
    await this.modPage.waitAndClick(e.chatCopy);
    await expect.poll(() => this.modPage.getCopiedText()).toContain('whiteboard image clipboard regression');
    this.assertRequestSafety();
  }

  async disabled() {
    const assertDisabled = async (label: string) => {
      const baseline = await this.modPage.page.locator(e.wbImageShape).count();
      const tokenBaseline = this.requestAudit.tokenRequestCount(this.modPage);
      await pasteImage(this.modPage);
      await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
      await expect(this.modPage.page.locator(e.wbImageShape), `${label}: paste must create no image`).toHaveCount(
        baseline,
      );
      await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(0, { timeout: 10000 });
      await pasteImageFromEvent(this.modPage);
      await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
      await expect(
        this.modPage.page.locator(e.wbImageShape),
        `${label}: file paste must follow the default path`,
      ).toHaveCount(baseline);
      await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(0);
      await dropFiles(this.modPage, [{ name: IMAGE, type: 'image/png', bytes: fixture() }]);
      await expect(
        this.modPage.page.locator('.Toastify__toast'),
        `${label}: base drop rejection notice must remain`,
      ).toContainText('You are not allowed to make this change');
      await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
      expect(this.requestAudit.tokenRequestCount(this.modPage), `${label}: the UI must not request a token`).toBe(
        tokenBaseline,
      );
      const token = await requestFileUploadToken(this.modPage, 'whiteboard');
      expect(token.errorCode, `${label}: a forged token request must be refused`).toBe('surface_disabled');

      const id = `shape:disabled-${Date.now()}`;
      const forged: ImageShape = {
        id,
        typeName: 'shape',
        type: 'image',
        x: 10,
        y: 10,
        rotation: 0,
        index: 'z1',
        parentId: 'page:replaced-by-helper',
        isLocked: false,
        opacity: 1,
        props: {
          assetId: 'asset:upload-0f8fad5b-d9cb-469f-a165-70867728950e',
          w: 100,
          h: 100,
          url: '',
          crop: null,
        },
        meta: {
          bbbImageSrc: `/bigbluebutton/fileUpload/${this.modPage.meetingId}/0f8fad5b-d9cb-469f-a165-70867728950e.png`,
        },
      };
      expect(await submitShapesWithGraphql(this.modPage, this.userPage, [forged])).not.toHaveProperty(id);
      expect((await annotationRows(this.userPage)).some((row) => row.annotationId === id)).toBe(false);

      if (label === 'defaults') {
        const submittedBeforeIdleTools = this.requestAudit.presAnnotationSubmitFrames().length;
        await this.modPage.page.evaluate(() => {
          const { editor } = window as unknown as {
            editor: {
              setCurrentTool(tool: string): void;
              createShapes(shapes: unknown[]): void;
            };
          };
          editor.setCurrentTool('hand');
          editor.createShapes([
            {
              id: 'shape:default-hand-idle',
              type: 'geo',
              x: 40,
              y: 40,
              props: { w: 40, h: 40, geo: 'rectangle' },
            },
          ]);
        });
        await this.modPage.page.waitForTimeout(500);
        expect(
          this.requestAudit.presAnnotationSubmitFrames(),
          'hand.idle must keep the 4.1 batch timing with the feature disabled',
        ).toHaveLength(submittedBeforeIdleTools);
        await this.modPage.page.evaluate(() =>
          (window as unknown as { editor: { setCurrentTool(tool: string): void } }).editor.setCurrentTool('select'),
        );
        await expect
          .poll(() => this.requestAudit.presAnnotationSubmitFrames().length)
          .toBeGreaterThan(submittedBeforeIdleTools);

        const backgroundBefore = await backgroundAssetSource(this.modPage);
        expect(await requestTwoSnapshots(this.modPage)).toHaveLength(2);
        expect(await backgroundAssetSource(this.modPage)).toBe(backgroundBefore);
        await this.modPage.grantClipboardPermissions();
        await drawStroke(this.modPage);
        await this.modPage.waitAndClick(e.wbSelectTool);
        await this.modPage.page.locator(e.wbDraw).last().click({ force: true });
        await this.modPage.page.evaluate(() => navigator.clipboard.writeText('default-shortcut-sentinel'));
        await this.modPage.page.locator('#whiteboard-element .tl-container').focus();
        await this.modPage.page.keyboard.press('Control+Shift+C');
        await expect
          .poll(() => this.modPage.page.evaluate(() => navigator.clipboard.readText()))
          .toBe('default-shortcut-sentinel');
      }
    };

    await assertDisabled('defaults');
    await this.modPage.page.close();
    await this.userPage.page.close();

    const rawPage = await this.context.newPage();
    this.modPage = new Page(this.browser, rawPage, this.modPage.testInfo);
    await this.modPage.init(true, {
      testInfo: this.modPage.testInfo ?? undefined,
      createClientSettingsOverride: { public: { whiteboard: { insertImagesEnabled: true } } },
      createParameter: 'disabledFeatures=whiteboardInsertImages',
    });
    await this.initUserPage(this.context, { testInfo: this.modPage.testInfo ?? undefined });
    await assertDisabled('disabledFeatures=whiteboardInsertImages');
    this.assertRequestSafety();
  }

  async rejectsForgedImagePayloads() {
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, baseline + 1);
    await expectLoadedImages(this.userPage, baseline + 1);
    const accepted = await currentImageShape(this.modPage);
    const otherMeetingSource = accepted.meta.bbbImageSrc.replace(
      /\/fileUpload\/[^/]+\//,
      '/fileUpload/another-meeting/',
    );
    expect(otherMeetingSource, 'the fixture source should contain the meeting-scoped upload path').not.toBe(
      accepted.meta.bbbImageSrc,
    );

    const variants: ImageShape[] = [
      { ...accepted, id: 'shape:forged-other-meeting', meta: { bbbImageSrc: otherMeetingSource } },
      { ...accepted, id: 'shape:forged-data', meta: { bbbImageSrc: 'data:image/png;base64,iVBORw0KGgo=' } },
      { ...accepted, id: 'shape:forged-host', meta: { bbbImageSrc: 'https://example.com/image.png' } },
      { ...accepted, id: 'shape:forged-url', props: { ...accepted.props, url: 'https://example.com/image.png' } },
      { ...accepted, id: 'shape:forged-zero-width', props: { ...accepted.props, w: 0 } },
      { ...accepted, id: 'shape:forged-crop', props: { ...accepted.props, crop: { topLeft: { x: 0, y: 0 } } } },
    ].map((shape, index) => ({
      ...shape,
      index: `z${index}`,
    }));
    const stored = await submitShapesWithGraphql(this.modPage, this.userPage, variants);
    variants.forEach((shape) => expect(stored).not.toHaveProperty(shape.id));

    const swapped = {
      ...accepted,
      meta: { bbbImageSrc: otherMeetingSource },
    };
    const afterSwap = await submitShapesWithGraphql(this.modPage, this.userPage, [swapped]);
    expect(afterSwap[accepted.id]?.meta.bbbImageSrc).toBe(accepted.meta.bbbImageSrc);

    const pageId = await currentPageId(this.userPage);
    const backgroundAssetId = `asset:${pageId}`;
    const pageIdSource = accepted.meta.bbbImageSrc.replace(/[^/]+$/, `${pageId}.png`);
    const forgedBackgroundCollision = {
      ...accepted,
      id: 'shape:forged-background-asset',
      index: 'zz',
      props: { ...accepted.props, assetId: backgroundAssetId },
      meta: { bbbImageSrc: pageIdSource },
    };
    const afterCollision = await submitShapesWithGraphql(this.modPage, this.userPage, [forgedBackgroundCollision]);
    expect(afterCollision).not.toHaveProperty(forgedBackgroundCollision.id);
    await expect
      .poll(() =>
        this.userPage.page.evaluate((id) => {
          const { editor } = window as unknown as { editor?: { getShape(shapeId: string): unknown } };
          return Boolean(editor?.getShape(id));
        }, forgedBackgroundCollision.id),
      )
      .toBe(false);
    const backgroundAssetLoads = () =>
      this.userPage.page.evaluate(async (assetId) => {
        const { editor } = window as unknown as {
          editor?: {
            store: { get(id: string): { type?: string; props?: { src?: unknown } } | undefined };
          };
        };
        const asset = editor?.store.get(assetId);
        const source = asset?.type === 'image' ? asset.props?.src : undefined;
        if (typeof source !== 'string') return false;
        return new Promise<boolean>((resolve) => {
          const image = new Image();
          image.onload = () => resolve(image.naturalWidth > 0);
          image.onerror = () => resolve(false);
          image.src = source;
        });
      }, backgroundAssetId);
    await expect.poll(backgroundAssetLoads).toBe(true);

    const prefixedPageIdSource = {
      ...forgedBackgroundCollision,
      id: 'shape:prefixed-page-id-source',
      index: 'zzz',
      props: { ...accepted.props, assetId: `asset:upload-${pageId}` },
    };
    await submitShapesWithGraphql(this.modPage, this.userPage, [prefixedPageIdSource]);
    await expect.poll(backgroundAssetLoads).toBe(true);
    this.assertRequestSafety();
  }
}
