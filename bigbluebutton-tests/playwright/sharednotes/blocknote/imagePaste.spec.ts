import { BrowserContext, Page as PlaywrightPage, TestInfo } from '@playwright/test';

import { test } from '../../core/setup/fixtures';
import { BlockNoteImages, SHARED_NOTES_IMAGES_SETTINGS } from './imagePaste';

const initializeEnabledMeeting = async (
  sharedNotes: BlockNoteImages,
  page: PlaywrightPage,
  context: BrowserContext,
  testInfo: TestInfo,
) => {
  await sharedNotes.initModPage(page, { createClientSettingsOverride: SHARED_NOTES_IMAGES_SETTINGS, testInfo });
  await sharedNotes.initUserPage(context, { testInfo });
};

test.describe.parallel('Shared Notes - BlockNote Image paste', { tag: '@ci' }, () => {
  test('1. Insert images from every control and sync them to current and late participants', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.insertThroughEveryControl();
  });

  test('2. Store query-free URLs and read images only through signed URLs', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.storedAndReadUrlsAreSigned();
  });

  test('3. Block external, cross-meeting, and malformed image sources without requests', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.externalAndCrossMeetingImagesAreBlocked();
  });

  test('4. Reject unsupported, oversized, and forged uploads without leaving blocks', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.refusedFilesLeaveNoBlock();
  });

  test('5. Keep concurrent uploads isolated and create one block per dropped image', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.concurrentUploadsRemoveOnlyTheFailedNestedBlock();
  });

  test('6. Embed images in HTML, Markdown, and PDF exports', async ({ browser, context, page }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.exportsEmbedImages();
  });

  test('7. Capture breakout shared notes with their image in the parent meeting', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.breakoutCaptureContainsImage();
  });

  test('8. Keep insertion disabled by defaults and disabledFeatures', async ({ browser, context, page }, testInfo) => {
    const defaults = new BlockNoteImages(browser, context);
    await defaults.initModPage(page, { testInfo });
    await defaults.disabledSurfacesRefuseTokens('surface_disabled');

    const disabled = new BlockNoteImages(browser, context);
    const disabledPage = await context.newPage();
    await disabled.initModPage(disabledPage, {
      createClientSettingsOverride: SHARED_NOTES_IMAGES_SETTINGS,
      createParameter: 'disabledFeatures=sharedNotesInsertImages',
      testInfo,
    });
    await disabled.disabledSurfacesRefuseTokens('surface_disabled');
  });

  test('9. Prevent a locked attendee from inserting images while the moderator still can', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.lockedEditorHasNoImageInsertion();
  });

  test('10. Prefer files from copied or dragged web images but preserve mixed HTML behavior', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const sharedNotes = new BlockNoteImages(browser, context);
    await initializeEnabledMeeting(sharedNotes, page, context, testInfo);
    await sharedNotes.copiedWebImagesPreferFiles();
  });
});
