import { expect, type TestInfo } from '@playwright/test';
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
import { Page } from '../core/page';
import { MultiUsers } from '../user/multiusers';

const IMAGE = 'uploadTest.png';
const IMAGE_EXPORT_WAIT_TIME = 4 * UPLOAD_PDF_WAIT_TIME;
const fixture = (name = IMAGE) => fs.readFileSync(path.join(__dirname, `../core/media/${name}`));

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

async function installClipboardImage(testPage: Page, bytes: Buffer, mime = 'image/png') {
  await testPage.page.evaluate(
    ({ data, type }) => {
      const blob = new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type });
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => [{ types: [type], getType: async () => blob }],
      });
    },
    { data: bytes.toString('base64'), type: mime },
  );
}

async function pasteImage(testPage: Page, bytes = fixture()) {
  await installClipboardImage(testPage, bytes);
  await testPage.page.locator('#whiteboard-element .tl-container').focus();
  await testPage.page.keyboard.press('ControlOrMeta+v');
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

async function exportSlideSnapshot(testPage: Page): Promise<Buffer> {
  await testPage.waitAndClick(e.whiteboardOptionsButton);
  const { download } = await testPage.handleDownload(testPage.page.locator(e.presentationSnapshot));
  return fs.promises.readFile((await download.path())!);
}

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
  async pasteDropAndSync() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, baseline + 1);
    await dropFiles(this.modPage, [{ name: IMAGE, type: 'image/png', bytes: fixture() }]);
    await expectLoadedImages(this.modPage, baseline + 2);
    await expectLoadedImages(this.userPage, baseline + 2);

    await dropFiles(
      this.modPage,
      Array.from({ length: 3 }, (_, index) => ({
        name: `image-${index}.png`,
        type: 'image/png',
        bytes: fixture(),
      })),
    );
    await expectLoadedImages(this.userPage, baseline + 5);
    await this.userPage.page.reload();
    await expectLoadedImages(this.userPage, baseline + 5);
  }

  async viewerAccess() {
    const baseline = await this.userPage.page.locator(e.wbImageShape).count();
    await pasteImage(this.userPage);
    await this.userPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await expect(this.userPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await pasteImage(this.userPage);
    await expectLoadedImages(this.modPage, baseline + 1);
  }

  async transformationsKeepSource() {
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);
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
    await shape.dblclick();
    await expect(shape).toBeVisible();
    expect((await currentImageShape(this.modPage)).props.crop).toBeNull();
    await this.modPage.page.keyboard.press('Shift+H');
    await this.modPage.page.keyboard.press('Shift+V');
    await expect
      .poll(async () => (await currentImageShape(this.userPage)).meta.bbbImageSrc)
      .toBe(original.meta.bbbImageSrc);
  }

  async rejectsInvalidFiles() {
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    await dropFiles(this.modPage, [
      { name: 'document.pdf', type: 'application/pdf', bytes: fixture('sample.pdf') },
      { name: 'note.txt', type: 'text/plain', bytes: Buffer.from('not an image') },
      { name: 'broken.png', type: 'image/png', bytes: Buffer.from('not an image') },
    ]);
    await expect(this.modPage.page.locator('.Toastify__toast')).toHaveCount(3);
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
  }

  async snapshotContainsImage() {
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.whiteboardOptionsButton);
    const { download } = await this.modPage.handleDownload(this.modPage.page.locator(e.presentationSnapshot));
    expect((await fs.promises.stat((await download.path())!)).size).toBeGreaterThan(1000);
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
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await expectLoadedImages(this.userPage, 2);
    const afterPdf = await downloadAnnotatedPresentation(this.modPage, testInfo, 'image-paste-after.pdf');
    const after = renderFirstPdfPage(afterPdf, testInfo.outputPath('image-paste-after'));
    expect(
      await differentPixelCount(this.modPage, before, after),
      'the annotated PDF should add the pasted image to the slide',
    ).toBeGreaterThan(500);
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
      props: { assetId: 'asset:breakout-main-room-image', w: 160, h: 120, url: '', crop: null },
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
  }

  async copyCutPasteAndFallback() {
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
    await this.modPage.page.keyboard.press('ControlOrMeta+c');
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, 3);
    await this.modPage.page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => {
          throw new Error('clipboard denied');
        },
      });
    });
    await this.modPage.page.keyboard.press('ControlOrMeta+v');
    await expectLoadedImages(this.modPage, 4);
  }

  async disabled() {
    const baseline = await this.modPage.page.locator(e.wbImageShape).count();
    await pasteImage(this.modPage);
    await this.modPage.page.waitForTimeout(ELEMENT_WAIT_TIME);
    await expect(this.modPage.page.locator(e.wbImageShape)).toHaveCount(baseline);
  }

  async rejectsForgedImagePayloads() {
    await pasteImage(this.modPage);
    await expectLoadedImages(this.modPage, 2);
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
      props: { ...shape.props, assetId: `asset:forged-${index}` },
    }));
    const stored = await submitShapesAndReadBack(this.modPage, variants);
    variants.forEach((shape) => expect(stored).not.toHaveProperty(shape.id));

    const swapped = {
      ...accepted,
      meta: { bbbImageSrc: otherMeetingSource },
    };
    const afterSwap = await submitShapesAndReadBack(this.modPage, [swapped]);
    expect(afterSwap[accepted.id]?.meta.bbbImageSrc).toBe(accepted.meta.bbbImageSrc);
  }
}
