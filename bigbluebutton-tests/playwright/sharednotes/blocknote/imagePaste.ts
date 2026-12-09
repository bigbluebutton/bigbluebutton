import { expect, Locator, Request, Response } from '@playwright/test';
import fs from 'fs';
import path from 'path';

import { Join } from '../../breakout/join';
import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../../core/constants';
import { elements as e } from '../../core/elements';
import { graphql, waitForServerToCatchUp } from '../../core/graphql';
import { Page } from '../../core/page';
import {
  getCurrentSlideDarkPixelRatio,
  getCurrentSlideSrc,
  waitForSlideChange,
  waitForSlideToSettle,
} from '../../presentation/util';
import { getBlockNoteEditorLocator, startSharedNotesBlockNote } from './util';

const IMAGE_FIXTURE = path.join(__dirname, '../../core/media/uploadTest.png');
const FILE_UPLOAD_TOKEN_MUTATION =
  'mutation FileUploadToken($surface: String!, $requestId: String!, $chatId: String!) ' +
  '{ fileUploadRequestToken(surface: $surface, requestId: $requestId, chatId: $chatId) }';
const FILE_UPLOAD_TOKEN_ROW =
  'subscription FileUploadTokenRow($requestId: uuid!) ' +
  '{ user_fileUploadToken(where: { requestId: { _eq: $requestId } }) { token errorCode } }';
const PRESENTATION_FILES = 'subscription PresentationFiles { pres_presentation { name uploadCompleted } }';

export const SHARED_NOTES_IMAGES_SETTINGS = {
  public: { sharedNotes: { insertImagesEnabled: true } },
};

interface SyntheticFile {
  name: string;
  mimeType: string;
  buffer?: Buffer;
  size?: number;
}

interface UploadTokenRow {
  token: string;
  errorCode: string;
}

interface PresentationFile {
  name: string;
  uploadCompleted: boolean;
}

const fixture = (name = 'notes-image.png'): SyntheticFile => ({
  name,
  mimeType: 'image/png',
  buffer: fs.readFileSync(IMAGE_FIXTURE),
});

const isFileRequest = (url: string) => url.includes('/bigbluebutton/fileUpload/');
const isUploadRequest = (request: Request) => request.url().includes('/bigbluebutton/fileUpload/upload?');

async function dispatchFiles(
  testPage: Page,
  eventType: 'paste' | 'drop',
  files: SyntheticFile[],
  htmlOrDropPoint: string | { dropPoint: 'below-blocks' | 'left-padding' } = '',
): Promise<void> {
  const html = typeof htmlOrDropPoint === 'string' ? htmlOrDropPoint : '';
  const dropPoint = typeof htmlOrDropPoint === 'string' ? undefined : htmlOrDropPoint.dropPoint;
  const serialized = files.map(({ name, mimeType, buffer, size }) => ({
    name,
    mimeType,
    bytes: buffer?.toString('base64'),
    size,
  }));
  await testPage.page.locator(e.blockNoteEditor).click();
  await testPage.page.evaluate(
    ({ selector, type, transferredFiles, htmlContent, point }) => {
      const transfer = new DataTransfer();
      transferredFiles.forEach(({ name, mimeType, bytes, size }) => {
        const content = bytes
          ? Uint8Array.from(atob(bytes), (character) => character.charCodeAt(0))
          : new Uint8Array(size ?? 0);
        transfer.items.add(new File([content], name, { type: mimeType }));
      });
      if (htmlContent) transfer.setData('text/html', htmlContent);
      const editor = document.querySelector(selector);
      if (!editor) throw new Error(`element not found: ${selector}`);
      if (type === 'paste') {
        editor.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: transfer,
          }),
        );
      } else {
        const bounds = editor.getBoundingClientRect();
        const blockGroup = editor.querySelector('.bn-block-group');
        if (!blockGroup) throw new Error('BlockNote block group not found');
        const blockBounds = blockGroup.getBoundingClientRect();
        const clientX =
          point === 'left-padding' ? (bounds.left + blockBounds.left) / 2 : blockBounds.left + blockBounds.width / 2;
        const clientY =
          point === 'below-blocks'
            ? (blockBounds.bottom + bounds.bottom) / 2
            : blockBounds.top + Math.min(blockBounds.height / 2, 20);
        const target = point ? document.elementFromPoint(clientX, clientY) : editor;
        if (!target || !editor.contains(target)) {
          throw new Error(`drop point ${point ?? 'editor'} is outside the BlockNote editor`);
        }
        target.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
            clientX,
            clientY,
          }),
        );
      }
    },
    {
      selector: e.blockNoteEditor,
      type: eventType,
      transferredFiles: serialized,
      htmlContent: html,
      point: dropPoint,
    },
  );
}

export async function pasteSharedNotesImage(testPage: Page, name = 'notes-image.png'): Promise<void> {
  await dispatchFiles(testPage, 'paste', [fixture(name)]);
}

async function expectImageRendered(testPage: Page, count: number, description: string): Promise<void> {
  const images = testPage.page.locator(e.blockNoteImage);
  await expect(images, description).toHaveCount(count, { timeout: ELEMENT_WAIT_LONGER_TIME });
  await expect
    .poll(
      () => images.evaluateAll((elements: HTMLImageElement[]) => elements.every((image) => image.naturalWidth > 0)),
      { message: `${description}: every image should decode`, timeout: ELEMENT_WAIT_LONGER_TIME },
    )
    .toBe(true);
}

async function expectUploadOnlyPanel(testPage: Page): Promise<void> {
  const panel = testPage.page.locator(e.blockNoteFilePanel);
  await expect(panel, 'the image file panel should open').toBeVisible({ timeout: ELEMENT_WAIT_TIME });
  const insertImageTab = panel.getByRole('tab', { name: /insert image/i });
  await expect(insertImageTab, 'the panel should expose its image tab').toBeVisible();
  await expect(panel.getByRole('tab', { name: /url|embed/i }), 'the panel should not expose a URL tab').toHaveCount(0);

  const notes = testPage.page.locator('#bn-notes-scroll-container');
  const [panelBox, notesBox, tabBox] = await Promise.all([
    panel.boundingBox(),
    notes.boundingBox(),
    insertImageTab.boundingBox(),
  ]);
  expect(panelBox, 'the file panel should have a bounding box').toBeTruthy();
  expect(notesBox, 'the notes scroll container should have a bounding box').toBeTruthy();
  expect(panelBox!.x, 'the file panel should not overflow the notes on the left').toBeGreaterThanOrEqual(notesBox!.x);
  expect(
    panelBox!.x + panelBox!.width,
    'the file panel should not overflow the notes on the right',
  ).toBeLessThanOrEqual(notesBox!.x + notesBox!.width);
  const viewport = testPage.page.viewportSize();
  expect(tabBox, 'the Insert image tab should have a bounding box').toBeTruthy();
  expect(tabBox!.x, 'the Insert image tab should be in the viewport').toBeGreaterThanOrEqual(0);
  expect(tabBox!.x + tabBox!.width, 'the Insert image tab should be in the viewport').toBeLessThanOrEqual(
    viewport!.width,
  );
}

async function expectNoGlobalUploadError(testPage: Page, pageErrors: string[], context: string): Promise<void> {
  await testPage.page.waitForTimeout(100);
  expect(pageErrors, `${context}: no rejected upload should reach pageerror`).toEqual([]);
  await expect(
    testPage.page.getByText(/Something went wrong\. Attempting to recover/),
    `${context}: the presentation area should not enter recovery`,
  ).toHaveCount(0);
}

async function uploadFromOpenPanel(testPage: Page, name = 'notes-image.png'): Promise<void> {
  await testPage.page.locator(e.blockNoteFileInput).setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: fs.readFileSync(IMAGE_FIXTURE),
  });
}

async function exportPdf(testPage: Page): Promise<Response> {
  await testPage.waitAndClick(e.notesOptions);
  const [response] = await Promise.all([
    testPage.page.context().waitForEvent('response', {
      predicate: (candidate) => candidate.url().includes('/export/pdf'),
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    }),
    testPage.waitAndClick(e.exportNotesAsPDF),
  ]);
  return response;
}

async function requestUploadToken(testPage: Page): Promise<UploadTokenRow> {
  const requestId = crypto.randomUUID();
  const result = await graphql(testPage, FILE_UPLOAD_TOKEN_MUTATION, {
    surface: 'sharedNotes',
    requestId,
    chatId: '',
  });
  expect(result.errors, 'the forged token request should reach the action').toBeUndefined();
  await waitForServerToCatchUp(testPage);
  const tokenResult = await graphql(testPage, FILE_UPLOAD_TOKEN_ROW, { requestId });
  expect(tokenResult.errors, 'the token result should be readable by request id').toBeUndefined();
  const rows = (tokenResult.data?.user_fileUploadToken ?? []) as UploadTokenRow[];
  const row = rows.find((candidate) => candidate.errorCode || candidate.token);
  expect(row, 'the token request should produce a result row').toBeTruthy();
  return row!;
}

export class BlockNoteImages extends Join {
  async insertThroughEveryControl(): Promise<void> {
    await startSharedNotesBlockNote(this.modPage);
    await startSharedNotesBlockNote(this.userPage);

    let uploadStartedResolve!: () => void;
    let uploadRelease!: () => void;
    const uploadStarted = new Promise<void>((resolve) => {
      uploadStartedResolve = resolve;
    });
    const uploadReleased = new Promise<void>((resolve) => {
      uploadRelease = resolve;
    });
    await this.modPage.page.route(
      '**/bigbluebutton/fileUpload/upload?**',
      async (route) => {
        uploadStartedResolve();
        await uploadReleased;
        await route.continue();
      },
      { times: 1 },
    );
    const editor = getBlockNoteEditorLocator(this.modPage);
    await editor.click();
    await editor.pressSequentially('keep this text while the image uploads');
    await this.modPage.waitAndClick(e.blockNoteInsertImage);
    await expectUploadOnlyPanel(this.modPage);
    await uploadFromOpenPanel(this.modPage, 'toolbar.png');
    await uploadStarted;
    await editor.getByText('keep this text while the image uploads', { exact: true }).click();
    uploadRelease();
    await expectImageRendered(
      this.modPage,
      1,
      'the toolbar upload should survive closing its panel while the request is pending',
    );
    await expectImageRendered(this.userPage, 1, 'the toolbar upload should sync to the attendee');

    await pasteSharedNotesImage(this.modPage, 'pasted.png');
    await expectImageRendered(this.modPage, 2, 'the pasted image should render');
    await dispatchFiles(this.modPage, 'drop', [fixture('dropped.png')]);
    await expectImageRendered(this.modPage, 3, 'the dropped image should render');

    await editor.click();
    await editor.press('End');
    await editor.press('Enter');
    await editor.pressSequentially('/image');
    await this.modPage.page
      .locator(e.blockNoteSlashMenuItem)
      .filter({ has: this.modPage.page.getByText('Image', { exact: true }) })
      .click();
    await expectUploadOnlyPanel(this.modPage);
    await this.modPage.page.keyboard.press('Escape');

    await expect(
      this.modPage.page.locator(e.blockNoteImageBlock).filter({ hasText: 'Add image' }),
      'closing the file panel without a file should remove its empty image block',
    ).toHaveCount(0);

    await editor.click();
    await editor.press('End');
    await editor.press('Enter');
    await editor.pressSequentially('/image');
    await this.modPage.page
      .locator(e.blockNoteSlashMenuItem)
      .filter({ has: this.modPage.page.getByText('Image', { exact: true }) })
      .click();
    const emptyImage = this.modPage.page.locator(e.blockNoteImageBlock).filter({ hasText: 'Add image' }).last();
    await emptyImage.getByText('Add image', { exact: true }).click();
    await expectUploadOnlyPanel(this.modPage);
    await uploadFromOpenPanel(this.modPage, 'slash-menu.png');
    await expectImageRendered(this.modPage, 4, 'the slash-menu upload should render');

    const slashMenuImage = this.modPage.page.getByRole('img', { name: 'slash-menu.png' });
    const textParagraph = editor.locator('p').filter({ hasText: 'keep this text' });
    const toolbarGeometry = () =>
      this.modPage.page.evaluate(() => {
        const row = document.querySelector('.bn-toolbar-row');
        const image = document.querySelector('#bn-notes-scroll-container img[alt="slash-menu.png"]');
        return {
          rowHeight: row?.getBoundingClientRect().height,
          imageTop: image?.getBoundingClientRect().top,
        };
      });
    const replaceImage = this.modPage.page.getByRole('button', { name: /replace/i });
    const expectReplaceToFollowLiveSelection = async (
      image: Locator,
      replace: Locator,
      testPage: Page,
      context: string,
    ) => {
      if (!(await replace.isVisible())) {
        await expect(replace, `${context}: Replace should disappear with the image selection`).toHaveCount(0);
        await testPage.page.waitForTimeout(700);
        await testPage.page.mouse.move(0, 0);
        await image.hover();
        await image.click();
      }
      await expect(replace, `${context}: the live image selection should offer Replace`).toBeVisible();
    };

    await textParagraph.click();
    const textGeometry = await toolbarGeometry();
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting the image for the toolbar geometry check',
    );
    const imageGeometry = await toolbarGeometry();
    expect(imageGeometry.rowHeight, 'selecting an image should not change the toolbar row height').toBe(
      textGeometry.rowHeight,
    );
    expect(imageGeometry.imageTop, 'selecting an image should move the editor content by 0 pixels').toBe(
      textGeometry.imageTop,
    );
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(slashMenuImage, replaceImage, this.modPage, 'after a second click');
    await textParagraph.click();
    await slashMenuImage.dblclick();
    await expectReplaceToFollowLiveSelection(slashMenuImage, replaceImage, this.modPage, 'after a double click');
    await textParagraph.click();
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting the image before a modifier key',
    );
    await this.modPage.page.keyboard.press('Shift');
    await expectReplaceToFollowLiveSelection(slashMenuImage, replaceImage, this.modPage, 'after a modifier key');
    await textParagraph.click();
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting the image before copying',
    );
    await this.modPage.page.keyboard.press('Control+c');
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after copying the selected image',
    );
    await textParagraph.click();
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting the image before keyboard navigation',
    );
    await this.modPage.page.keyboard.press('Shift+Tab');
    await this.modPage.page.keyboard.press('Shift+Tab');
    await expect(replaceImage, 'Replace should be the previous keyboard stop from the editor').toBeFocused();
    await this.modPage.page.keyboard.press('Enter');
    await expectUploadOnlyPanel(this.modPage);
    await this.modPage.page.keyboard.press('Escape');

    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting the image following keyboard navigation',
    );
    await replaceImage.click();
    await expectUploadOnlyPanel(this.modPage);
    await this.modPage.page.keyboard.press('Escape');
    await textParagraph.click();
    await expect(replaceImage, 'Replace should disappear after selecting text').toHaveCount(0);

    await expectImageRendered(this.userPage, 4, 'all insertion methods should sync to the attendee');

    await this.initUserPage2(this.context);
    await startSharedNotesBlockNote(this.userPage2);
    await expectImageRendered(this.userPage2, 4, 'a participant joining later should receive every image');

    const pastedImage = this.modPage.page.getByRole('img', { name: 'pasted.png' });
    await pastedImage.click();
    await expectReplaceToFollowLiveSelection(pastedImage, replaceImage, this.modPage, 'after selecting pasted.png');
    await slashMenuImage.click();
    await expectReplaceToFollowLiveSelection(
      slashMenuImage,
      replaceImage,
      this.modPage,
      'after selecting slash-menu.png last',
    );
    await replaceImage.click();
    await expectUploadOnlyPanel(this.modPage);
    await uploadFromOpenPanel(this.modPage, 'selected-last.png');
    await expect(this.modPage.page.getByRole('img', { name: 'selected-last.png' })).toBeVisible();
    await expect(pastedImage, 'Replace should act on the image selected last').toBeVisible();

    const toolbarImage = this.modPage.page.getByRole('img', { name: 'toolbar.png' });
    await toolbarImage.click();
    await this.userPage.page.getByRole('img', { name: 'toolbar.png' }).click();
    await this.userPage.page.keyboard.press('Control+Shift+ArrowUp');
    await expect
      .poll(
        () =>
          this.modPage.page
            .locator(e.blockNoteImage)
            .evaluateAll((images: HTMLImageElement[]) => images.map((image) => image.alt)),
        { message: 'the attendee should move toolbar.png before pasted.png' },
      )
      .toEqual(['selected-last.png', 'dropped.png', 'toolbar.png', 'pasted.png']);
    await expect(replaceImage, 'a remote move must not retarget Replace to the neighboring image').toHaveCount(0);
    await expect(toolbarImage).toBeVisible();
    await expect(pastedImage).toBeVisible();

    const droppedImage = this.modPage.page.getByRole('img', { name: 'dropped.png' });
    await droppedImage.click();
    await this.userPage.page.getByRole('img', { name: 'dropped.png' }).click();
    await this.userPage.page.keyboard.press('Backspace');
    await expect(droppedImage, 'the remotely deleted image should disappear for the moderator').toHaveCount(0);
    await expect(
      replaceImage,
      'Replace should disappear when the locally selected block is deleted remotely',
    ).toHaveCount(0);

    const selectedLastImage = this.modPage.page.getByRole('img', { name: 'selected-last.png' });
    await selectedLastImage.click();
    await selectedLastImage.hover();
    await this.modPage.page.locator(`${e.blockNoteSideMenu} button`).last().click();
    await this.modPage.page.getByRole('menuitem', { name: /^delete$/i }).click();
    await expect(selectedLastImage, 'the drag handle should delete the selected image').toHaveCount(0);
    await expect(replaceImage, 'Replace should not retain a block deleted through the drag handle').toHaveCount(0);

    await toolbarImage.click();
    await this.modPage.page.keyboard.press('Backspace');
    await expect(toolbarImage, 'Backspace should delete the selected image').toHaveCount(0);
    await expect(
      replaceImage,
      'Replace should follow the valid image selected after a local keyboard deletion',
    ).toBeVisible();

    const attendeeImage = this.userPage.page.getByRole('img', { name: 'pasted.png' });
    const attendeeReplace = this.userPage.page.getByRole('button', { name: /replace/i });
    await attendeeImage.click();
    await expectReplaceToFollowLiveSelection(
      attendeeImage,
      attendeeReplace,
      this.userPage,
      'after the attendee selects pasted.png',
    );
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.lockViewersButton);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockEditSharedNotes);
    await this.modPage.waitAndClick(e.applyLockSettings);
    await expect(
      this.userPage.page.locator(e.blockNoteReadOnly),
      'the attendee editor should become read-only',
    ).toBeVisible();
    await expect(attendeeReplace, 'a read-only editor should not offer Replace').toHaveCount(0);
  }

  async storedAndReadUrlsAreSigned(): Promise<void> {
    const uploads: Response[] = [];
    const reads: Request[] = [];
    this.modPage.page.on('response', (response) => {
      if (response.url().includes('/bigbluebutton/fileUpload/upload?')) uploads.push(response);
    });
    this.modPage.page.on('request', (request) => {
      if (isFileRequest(request.url()) && !isUploadRequest(request)) reads.push(request);
    });
    await startSharedNotesBlockNote(this.modPage);
    await pasteSharedNotesImage(this.modPage);
    await expectImageRendered(this.modPage, 1, 'the uploaded image should render through a signed read');

    await expect.poll(() => uploads.length, { message: 'the client should upload the image' }).toBe(1);
    const storedUrl = (await uploads[0].json()) as { url: string };
    expect(storedUrl.url, 'the document URL should be a query-free file URL').toMatch(
      /^\/bigbluebutton\/fileUpload\/[A-Za-z0-9-]+\/[a-f0-9-]{36}\.png$/,
    );
    await expect.poll(() => reads.length, { message: 'the image should be read after upload' }).toBeGreaterThan(0);
    const readUrl = new URL(reads[0].url());
    expect(readUrl.searchParams.get('u'), 'the read should identify the participant').toBeTruthy();
    expect(readUrl.searchParams.get('sig'), 'the read should carry a lowercase HMAC').toMatch(/^[a-f0-9]{64}$/);
    expect(readUrl.searchParams.has('sessionToken'), 'the read must not expose the session token').toBe(false);
  }

  async externalAndCrossMeetingImagesAreBlocked(): Promise<void> {
    const forbidden = ['outside.invalid', '/other-meeting/', '/fileUpload/evil.com/'];
    const requests: string[] = [];
    this.modPage.page.on('request', (request) => {
      if (forbidden.some((part) => request.url().includes(part))) requests.push(request.url());
    });
    await startSharedNotesBlockNote(this.modPage);
    const html = [
      '<p>before marker</p>',
      '<img src="https://outside.invalid/pixel.png">',
      '<img src="/bigbluebutton/fileUpload/other-meeting/00000000-0000-0000-0000-000000000000.png">',
      '<img src="/bigbluebutton/fileUpload/evil.com/x.png">',
      '<p>after marker</p>',
    ].join('');
    await dispatchFiles(this.modPage, 'paste', [], html);
    await expect(getBlockNoteEditorLocator(this.modPage), 'the surrounding HTML should still be pasted').toContainText(
      'after marker',
    );
    await expect
      .poll(
        () =>
          this.modPage.page
            .locator(e.blockNoteImage)
            .evaluateAll((images: HTMLImageElement[]) => images.every((image) => image.naturalWidth === 0)),
        { message: 'no forbidden image should load' },
      )
      .toBe(true);
    expect(requests, 'forbidden image sources must not cause a browser request').toHaveLength(0);
  }

  async refusedFilesLeaveNoBlock(): Promise<void> {
    const tokenRequests: Request[] = [];
    const pageErrors: string[] = [];
    this.modPage.page.on('pageerror', (error) => pageErrors.push(error.message));
    this.modPage.page.on('request', (request) => {
      if (request.postData()?.includes('fileUploadRequestToken')) tokenRequests.push(request);
    });
    await startSharedNotesBlockNote(this.modPage);

    await dispatchFiles(this.modPage, 'paste', [
      { name: 'vector.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') },
    ]);
    await expect(
      this.modPage.page.locator(e.sharedNotesUploadError),
      'SVG should show an unsupported-type warning',
    ).toBeVisible();
    await expect(this.modPage.page.locator(e.blockNoteImageBlock), 'SVG should leave no image block').toHaveCount(0);

    await dispatchFiles(this.modPage, 'paste', [{ name: 'large.png', mimeType: 'image/png', size: 6 * 1024 * 1024 }]);
    await expect(
      this.modPage.page.locator(e.sharedNotesUploadError),
      'an oversized image should show a warning',
    ).toBeVisible();
    await expect(
      this.modPage.page.locator(e.blockNoteImageBlock),
      'an oversized image should leave no block',
    ).toHaveCount(0);
    await expectNoGlobalUploadError(this.modPage, pageErrors, 'oversized paste');

    await dispatchFiles(this.modPage, 'drop', [
      { name: 'document.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-') },
    ]);
    await expect(
      this.modPage.page.locator(e.sharedNotesUploadError),
      'a dropped PDF should show a type warning',
    ).toBeVisible();
    expect(tokenRequests, 'client-side refusals should not request an upload token').toHaveLength(0);

    let uploadUrl = '';
    await this.modPage.page.route(
      '**/bigbluebutton/fileUpload/upload?**',
      async (route) => {
        uploadUrl = route.request().url();
        await route.abort();
      },
      { times: 1 },
    );
    await pasteSharedNotesImage(this.modPage, 'capture-token.png');
    await expect.poll(() => uploadUrl, { message: 'a valid image should reach the upload request' }).not.toBe('');
    await expect(
      this.modPage.page.locator(e.blockNoteImageBlock),
      'an aborted upload should remove its empty block',
    ).toHaveCount(0);
    await expectNoGlobalUploadError(this.modPage, pageErrors, 'aborted upload');
    const response = await this.modPage.page.request.post(uploadUrl, {
      multipart: {
        file: { name: 'forged.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-forged') },
      },
    });
    expect(response.status(), 'the file service should reject a PDF with a valid shared-notes token').toBe(415);
  }

  async concurrentUploadsRemoveOnlyTheFailedNestedBlock(): Promise<void> {
    const pageErrors: string[] = [];
    this.modPage.page.on('pageerror', (error) => pageErrors.push(error.message));
    await startSharedNotesBlockNote(this.modPage);
    const editor = getBlockNoteEditorLocator(this.modPage);
    await editor.click();
    await editor.pressSequentially('- nested upload');
    await editor.press('Enter');
    await editor.press('Tab');

    await this.modPage.page.route('**/bigbluebutton/fileUpload/upload?**', async (route) => {
      if (route.request().postData()?.includes('failed.png')) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"upload_failed"}' });
      } else {
        await route.continue();
      }
    });
    await Promise.all([
      dispatchFiles(this.modPage, 'paste', [fixture('success.png')]),
      dispatchFiles(this.modPage, 'paste', [fixture('failed.png')]),
    ]);
    await expectImageRendered(this.modPage, 1, 'only the successful concurrent upload should remain');
    await expect(
      this.modPage.page.locator(e.sharedNotesUploadError),
      'the failed upload should show a warning',
    ).toBeVisible();
    await expectNoGlobalUploadError(this.modPage, pageErrors, '500 response');

    await dispatchFiles(this.modPage, 'drop', [fixture('one.png'), fixture('failed.png'), fixture('three.png')]);
    await expectImageRendered(this.modPage, 3, 'the two successful files in a three-file drop should remain');
    await expect(this.modPage.page.getByRole('img', { name: 'one.png' })).toBeVisible();
    await expect(this.modPage.page.getByRole('img', { name: 'three.png' })).toBeVisible();
    await expect(this.modPage.page.getByRole('img', { name: 'failed.png' })).toHaveCount(0);
    await expect(
      this.modPage.page.locator(e.sharedNotesUploadError),
      'the failed middle file should show a warning without stopping the last file',
    ).toBeVisible();
    await expectNoGlobalUploadError(this.modPage, pageErrors, 'three-file drop');

    const uploadRequests: Request[] = [];
    this.modPage.page.on('request', (request) => {
      if (isUploadRequest(request)) uploadRequests.push(request);
    });
    const imagesBeforeEdgeDrops = await this.modPage.page.locator(e.blockNoteImageBlock).count();
    await dispatchFiles(this.modPage, 'drop', [fixture('below-blocks.png')], { dropPoint: 'below-blocks' });
    await expectImageRendered(
      this.modPage,
      imagesBeforeEdgeDrops + 1,
      'one image dropped below the last block should create one block',
    );
    await expect
      .poll(() => uploadRequests.length, { message: 'one image dropped below the last block should upload once' })
      .toBe(1);

    await dispatchFiles(this.modPage, 'drop', [fixture('left-padding.png')], { dropPoint: 'left-padding' });
    await expectImageRendered(
      this.modPage,
      imagesBeforeEdgeDrops + 2,
      'one image dropped on the left padding should create one block',
    );
    await expect
      .poll(() => uploadRequests.length, { message: 'one image dropped on the left padding should upload once' })
      .toBe(2);
    await expectNoGlobalUploadError(this.modPage, pageErrors, 'editor edge drops');
  }

  async exportsEmbedImages(): Promise<void> {
    await startSharedNotesBlockNote(this.modPage);
    await pasteSharedNotesImage(this.modPage);
    await expectImageRendered(this.modPage, 1, 'the image should render before export');

    const pdf = await exportPdf(this.modPage);
    expect(pdf.status(), 'the PDF export should succeed').toBe(200);
    const pdfDownload = await this.modPage.page.request.get(pdf.url());
    expect(pdfDownload.status(), 'the exported PDF should remain downloadable').toBe(200);
    expect((await pdfDownload.body()).toString('latin1'), 'the PDF should contain a raster image object').toMatch(
      /\/Subtype\s*\/Image/,
    );
    const html = await (await this.modPage.page.request.get(pdf.url().replace('/export/pdf', '/export/html'))).text();
    const markdown = await (await this.modPage.page.request.get(pdf.url().replace('/export/pdf', '/export/md'))).text();
    for (const [name, body] of [
      ['HTML', html],
      ['Markdown', markdown],
    ]) {
      expect(body, `${name} should embed the uploaded image`).toContain('data:image/png;base64,');
      expect(body, `${name} should not retain a live file URL`).not.toContain('/bigbluebutton/fileUpload/');
      expect(body, `${name} should not retain BlockNote's data-url attribute`).not.toContain('data-url');
    }

    const exportError = 'Export failed: converter limit reached.';
    await this.modPage.page.route(
      '**/export/pdf?**',
      async (route) => {
        await route.fulfill({ status: 500, contentType: 'text/plain', body: exportError });
      },
      { times: 1 },
    );
    await this.modPage.waitAndClick(e.notesOptions);
    await this.modPage.waitAndClick(e.sendNotesToWhiteboard);
    await expect(
      this.modPage.page.locator(e.smallToastMsg).filter({ hasText: exportError }),
      'a failed PDF export should show its error instead of uploading the response as a presentation',
    ).toBeVisible();
  }

  async breakoutCaptureContainsImage(): Promise<void> {
    await this.create(true);
    const breakout = await this.joinRoom();
    await startSharedNotesBlockNote(breakout);
    await pasteSharedNotesImage(breakout, 'breakout.png');
    await expectImageRendered(breakout, 1, 'the breakout notes should render the image before capture');
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.finishBreakoutButton);
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'the parent meeting should receive the captured notes PDF',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.managePresentations);
    const capturedNotes = this.modPage.page.locator(e.presentationNames).filter({ hasText: /Notes/ });
    await expect(capturedNotes, 'the parent should list the captured notes presentation').toBeVisible({
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
    const presentationResult = await graphql(this.modPage, PRESENTATION_FILES);
    expect(presentationResult.errors, 'the captured presentation should be readable').toBeUndefined();
    const capturedFile = ((presentationResult.data?.pres_presentation ?? []) as PresentationFile[]).find(
      ({ name, uploadCompleted }) => uploadCompleted && /Notes/.test(name),
    );
    expect(capturedFile, 'the capture should finish converting the notes presentation').toBeTruthy();
    const thumbnail = this.modPage.page.locator(e.presentationThumbnails).nth(1);
    const previousSlide = await getCurrentSlideSrc(this.modPage);
    await thumbnail.click();
    await this.modPage.waitAndClick(e.sharePresentationButton);
    await waitForSlideChange(this.modPage, previousSlide);
    await waitForSlideToSettle(this.modPage);
    const currentSlide = await getCurrentSlideSrc(this.modPage);
    expect(currentSlide, 'the captured notes should convert to a presentation slide').toBeTruthy();
    const slideResponse = await this.modPage.page.request.get(currentSlide!.replace(/^url\(["']?|["']?\)$/g, ''));
    expect(await slideResponse.body(), 'the captured notes slide should not be empty').not.toHaveLength(0);
    expect(
      await getCurrentSlideDarkPixelRatio(this.modPage),
      'the captured notes slide should render the pasted image rather than a blank page',
    ).toBeGreaterThan(0.001);
  }

  async disabledSurfacesRefuseTokens(expectedError: 'surface_disabled' | 'not_allowed'): Promise<void> {
    const requests: Request[] = [];
    this.modPage.page.on('request', (request) => {
      if (request.postData()?.includes('fileUploadRequestToken')) requests.push(request);
    });
    await startSharedNotesBlockNote(this.modPage);
    await expect(this.modPage.page.locator(e.blockNoteInsertImage), 'the image button should be absent').toHaveCount(0);
    await dispatchFiles(this.modPage, 'paste', [fixture()]);
    await expect(this.modPage.page.locator(e.blockNoteImageBlock), 'the client should not insert an image').toHaveCount(
      0,
    );
    expect(requests, 'the disabled client should not request a token').toHaveLength(0);

    const row = await requestUploadToken(this.modPage);
    expect(row.token, 'a refused request must not receive a token').toBe('');
    expect(row.errorCode, 'the server should enforce the disabled surface or permission').toBe(expectedError);
  }

  async lockedEditorHasNoImageInsertion(): Promise<void> {
    await startSharedNotesBlockNote(this.modPage);
    await startSharedNotesBlockNote(this.userPage);
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.lockViewersButton);
    await this.modPage.waitAndClick(e.participantPermissionsTab);
    await this.modPage.waitAndClickElement(e.lockEditSharedNotes);
    await this.modPage.waitAndClick(e.applyLockSettings);

    await expect(
      this.userPage.page.locator(e.blockNoteReadOnly),
      'the attendee editor should become read-only',
    ).toBeVisible();
    await expect(
      this.userPage.page.locator(e.blockNoteInsertImage),
      'the locked attendee should have no image button',
    ).toHaveCount(0);
    await dispatchFiles(this.userPage, 'paste', [fixture()]);
    await expect(
      this.userPage.page.locator(e.blockNoteImageBlock),
      'the locked attendee should not insert an image',
    ).toHaveCount(0);
    await this.modPage.waitAndClick(e.sharedNotesSidebarButton);
    await expect(
      this.modPage.page.locator(e.blockNoteInsertImage),
      'the moderator should keep image insertion',
    ).toBeVisible();
    const row = await requestUploadToken(this.userPage);
    expect(row.token, 'the locked attendee must not receive an upload token').toBe('');
    expect(row.errorCode, 'the server should enforce the notes lock').toBe('not_allowed');
  }

  async copiedWebImagesPreferFiles(): Promise<void> {
    const externalHost = 'copied-image.invalid';
    const externalRequests: string[] = [];
    const uploadRequests: Request[] = [];
    this.modPage.page.on('request', (request) => {
      if (request.url().includes(externalHost)) externalRequests.push(request.url());
      if (isUploadRequest(request)) uploadRequests.push(request);
    });
    await startSharedNotesBlockNote(this.modPage);
    await startSharedNotesBlockNote(this.userPage);
    const imageHtml = `<img src="https://${externalHost}/source.png">`;

    await dispatchFiles(this.modPage, 'paste', [fixture('copied.png')], imageHtml);
    await expectImageRendered(this.modPage, 1, 'copying an image should upload its file');
    await dispatchFiles(this.modPage, 'drop', [fixture('dragged.png')], imageHtml);
    await expectImageRendered(this.modPage, 2, 'dragging a web image should upload its file');
    await expectImageRendered(this.userPage, 2, 'both uploaded images should sync to the attendee');
    expect(externalRequests, 'the original web host must not receive a request').toHaveLength(0);

    const uploadsBeforeMixedHtml = uploadRequests.length;
    await dispatchFiles(
      this.modPage,
      'paste',
      [fixture('mixed.png')],
      `<p>regular text <img src="https://${externalHost}/mixed.png"></p>`,
    );
    await expect(getBlockNoteEditorLocator(this.modPage), 'mixed HTML should follow the 4.1 text path').toContainText(
      'regular text',
    );
    expect(uploadRequests, 'mixed HTML should not upload its accompanying file').toHaveLength(uploadsBeforeMixedHtml);
    expect(externalRequests, 'mixed HTML must still not contact the external host').toHaveLength(0);

    await dispatchFiles(
      this.modPage,
      'paste',
      [{ name: 'mixed.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') }],
      '<p>rich text with an unsupported accompanying file</p>',
    );
    await expect(
      getBlockNoteEditorLocator(this.modPage),
      'mixed HTML should keep the normal rich-text paste even when its accompanying file is unsupported',
    ).toContainText('rich text with an unsupported accompanying file');

    const maxPasteLengthKb = await this.modPage.page.evaluate(
      () =>
        (
          globalThis as unknown as {
            meetingClientSettings: { public: { sharedNotes: { maxLengthForContentUpdate: number } } };
          }
        ).meetingClientSettings.public.sharedNotes.maxLengthForContentUpdate,
    );
    const oversizedMarker = 'oversized mixed HTML must not be pasted';
    const styleFiller = 'mso-style-name:oversized;'.repeat(60);
    const chunkCount = Math.ceil((maxPasteLengthKb * 1024 + 200000) / (styleFiller.length + 60));
    const oversizedHtml = Array.from(
      { length: chunkCount },
      (_, index) => `<p><span style="${styleFiller}">${index === 0 ? oversizedMarker : `w${index}`}</span></p>`,
    ).join('');
    await dispatchFiles(this.modPage, 'paste', [fixture('oversized-mixed.png')], oversizedHtml);
    await expect(
      this.modPage.page.locator('[data-test="noteSizeError"]'),
      'oversized mixed HTML with an accompanying image should show the paste-size warning',
    ).toBeVisible();
    await expect(
      getBlockNoteEditorLocator(this.modPage),
      'oversized mixed HTML with an accompanying image should paste nothing',
    ).not.toContainText(oversizedMarker);
  }
}
