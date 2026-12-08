import { type Browser, expect, type Page as PlaywrightPage, type TestInfo } from '@playwright/test';
import axios from 'axios';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { signedFileUrl } from '../core/fileUpload';
import { getOwnUserId, graphql, requestFileUploadToken, sendMutation } from '../core/graphql';
import { buildClientSettingsOverrideModule, createMeeting, endMeetings } from '../core/helpers';
import { type ClientSettingsOverrides, Page } from '../core/page';
import { test } from '../core/setup/fixtures';

const enabled = { public: { chat: { imageAttachments: { enabled: true } } } };
const png = Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAAACXBIWXMAAAABAAAAAQBPJcTWAAACJUlEQVR4nO3TwQkAIBDAsBPcf2RxBz9SSCbop2vmDNC0fwcA7wwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoawC/2qA8zvcEvNAAAAAElFTkSuQmCC',
    'base64',
  ),
);

async function moderator(
  browser: Browser,
  rawPage: PlaywrightPage,
  testInfo: TestInfo,
  settings: ClientSettingsOverrides = enabled,
) {
  const page = new Page(browser, rawPage);
  await page.init(true, { testInfo, createClientSettingsOverride: settings });
  return page;
}

async function upload(page: Page, token: string, userId?: string, bytes = png, name = 'one.png') {
  const path = '/bigbluebutton/fileUpload/upload';
  const url = await signedFileUrl(page, path, token, userId);
  return page.page.evaluate(
    async ({ url, bytes, name }) => {
      const form = new FormData();
      form.append('file', new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
      const response = await fetch(url, { method: 'POST', body: form, credentials: 'include' });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    { url, bytes, name },
  );
}

test.describe('File upload service', { tag: '@ci' }, () => {
  test('uploads, reads and ranges an image', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect(row.errorCode).toBe('');
    const twoMegabytes = [...png, ...new Array(2 * 1024 * 1024 - png.length).fill(0)];
    const result = await upload(mod, row.token, row.userId, twoMegabytes);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const readUrl = await signedFileUrl(mod, result.body.url, undefined, row.userId);
    const readPathParts = result.body.url.split('/');
    const internalMeetingId = readPathParts[readPathParts.length - 2];
    const directReadUrl = `http://127.0.0.1:8094/files${result.body.url.replace('/bigbluebutton/fileUpload', '')}`;
    const rangeResponse = await axios.get<ArrayBuffer>(directReadUrl, {
      proxy: false,
      responseType: 'arraybuffer',
      headers: {
        Range: 'bytes=0-99',
        'Meeting-Id': internalMeetingId,
        'User-Id': row.userId,
        'Upload-Groups': 'image',
        'Meeting-Quota-Mb': '100',
        'User-Quota-Mb': '25',
        'Quota-User-Id': 'a'.repeat(64),
      },
    });
    expect({ status: rangeResponse.status, ...rangeResponse.headers }).toMatchObject({
      status: 206,
      'content-length': '100',
      'content-type': 'image/png',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'accept-ranges': 'bytes',
    });
    expect(rangeResponse.data.byteLength).toBe(100);
    const sessionToken = await mod.page.evaluate(() => sessionStorage.getItem('sessionToken'));
    expect(readUrl).not.toContain(sessionToken);
  });
  test('rejects content outside the enabled group', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    let row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId, Array.from(Buffer.from('plain text')), 'text.png')).status).toBe(
      415,
    );
    row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const tooWide = [...png];
    tooWide.splice(16, 4, 0, 0, 0x10, 0x01);
    const dimensions = await upload(mod, row.token, row.userId, tooWide);
    expect(dimensions.status).toBe(422);
    expect(dimensions.body).toMatchObject({ code: 'image_dimensions_exceed_maximum', maxWidth: 4096 });
    const atLimit = [...png, ...new Array(5 * 1024 * 1024 - png.length).fill(0)];
    row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId, atLimit)).status).toBe(201);
    row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const overLimit = await upload(mod, row.token, row.userId, [...atLimit, 0]);
    expect(overLimit.status).toBe(413);
    expect(overLimit.body).toEqual({ code: 'file_too_large' });
  });
  test('rejects a reused upload token', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId)).status).toBe(201);
    expect((await upload(mod, row.token, row.userId)).status).toBe(403);
  });
  test('rejects unsigned reads', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const response = await mod.page.evaluate(() =>
      fetch(
        '/bigbluebutton/fileUpload/0123456789012345678901234567890123456789-1/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      ).then((r) => r.status),
    );
    expect(response).toBe(401);
  });
  test('default settings refuse a token', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo, {});
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect(row.errorCode).toBe('surface_disabled');
  });
  test('does not expose health through nginx', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const meetingId = await mod.page.evaluate(
      () => sessionStorage.getItem('meetingId') || sessionStorage.getItem('BBB_meetingId'),
    );
    expect(
      await mod.page.evaluate((id) => fetch(`/bigbluebutton/fileUpload/${id}`).then((r) => r.status), meetingId),
    ).toBe(404);
    expect(await mod.page.evaluate(() => fetch('/health').then((r) => r.status))).toBe(404);
  });
  test('create quota parameters keep uploads authorized', async ({ browser, page }, testInfo) => {
    const mod = new Page(browser, page);
    await mod.init(true, {
      testInfo,
      createParameter: 'fileUploadMeetingQuotaMb=10&fileUploadUserQuotaMb=1',
      createClientSettingsOverride: enabled,
      joinParameter: 'userID=quota-user',
    });
    const sixHundredKb = [...png, ...new Array(600 * 1024 - png.length).fill(0)];
    let row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId, sixHundredKb)).status).toBe(201);
    row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const refused = await upload(mod, row.token, row.userId, sixHundredKb);
    expect(refused.status).toBe(413);
    expect(refused.body).toEqual({ code: 'user_quota_exceeded' });

    await sendMutation(mod, 'mutation { userLeaveMeeting }', 'userLeaveMeeting');
    const rejoinContext = await browser.newContext();
    const rejoined = new Page(browser, await rejoinContext.newPage());
    await rejoined.init(true, {
      meetingId: mod.meetingId,
      testInfo,
      joinParameter: 'userID=quota-user',
    });
    row = await requestFileUploadToken(rejoined, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(rejoined, row.token, row.userId, sixHundredKb)).body).toEqual({
      code: 'user_quota_exceeded',
    });

    const otherContext = await browser.newContext();
    const other = new Page(browser, await otherContext.newPage());
    await other.init(false, {
      meetingId: mod.meetingId,
      testInfo,
      joinParameter: 'userID=other-quota-user',
    });
    row = await requestFileUploadToken(other, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(other, row.token, row.userId, sixHundredKb)).status).toBe(201);

    const breakoutMainContext = await browser.newContext();
    const breakoutMain = new Page(browser, await breakoutMainContext.newPage());
    await breakoutMain.init(false, {
      meetingId: mod.meetingId,
      testInfo,
      joinParameter: 'userID=breakout-quota-user',
    });
    const parentUserId = await getOwnUserId(breakoutMain);
    const breakoutMeetingId = `${mod.meetingId}-breakout-1`;
    await createMeeting(
      `isBreakout=true&parentMeetingID=${encodeURIComponent(mod.meetingId)}` +
        '&sequence=1&fileUploadMeetingQuotaMb=10&fileUploadUserQuotaMb=1',
      breakoutMeetingId,
      buildClientSettingsOverrideModule(enabled),
    );
    const breakoutContext = await browser.newContext();
    const breakout = new Page(browser, await breakoutContext.newPage());
    await breakout.init(true, {
      meetingId: breakoutMeetingId,
      testInfo,
      joinParameter: `userID=${encodeURIComponent(`${parentUserId}-1`)}`,
      shouldAvoidLayoutCheck: true,
    });
    await breakout.hasElement(e.presentationTitle, 'should load the breakout room', ELEMENT_WAIT_EXTRA_LONG_TIME);
    await breakout.closeAudioModal();
    row = await requestFileUploadToken(breakout, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(breakout, row.token, row.userId, sixHundredKb)).status).toBe(201);
    row = await requestFileUploadToken(breakout, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(breakout, row.token, row.userId, sixHundredKb)).body).toEqual({
      code: 'user_quota_exceeded',
    });

    await sendMutation(breakout, 'mutation { userLeaveMeeting }', 'userLeaveMeeting');
    const breakoutRejoinContext = await browser.newContext();
    const rejoinedBreakout = new Page(browser, await breakoutRejoinContext.newPage());
    await rejoinedBreakout.init(true, {
      meetingId: breakoutMeetingId,
      testInfo,
      joinParameter: `userID=${encodeURIComponent(`${parentUserId}-1`)}`,
      shouldAvoidLayoutCheck: true,
    });
    await rejoinedBreakout.hasElement(
      e.presentationTitle,
      'should reload the breakout room',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await rejoinedBreakout.closeAudioModal();
    row = await requestFileUploadToken(rejoinedBreakout, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(rejoinedBreakout, row.token, row.userId, sixHundredKb)).body).toEqual({
      code: 'user_quota_exceeded',
    });

    await Promise.all([
      rejoinContext.close(),
      otherContext.close(),
      breakoutMainContext.close(),
      breakoutContext.close(),
      breakoutRejoinContext.close(),
    ]);
  });

  test('enforces token, read, permission, and ended-meeting boundaries', async ({
    browser,
    page,
    request,
  }, testInfo) => {
    const settings = {
      public: {
        chat: { imageAttachments: { enabled: true } },
        whiteboard: { insertImagesEnabled: true },
      },
    };
    const mod = await moderator(browser, page, testInfo, settings);
    const viewerContext = await browser.newContext();
    const viewer = new Page(browser, await viewerContext.newPage());
    await viewer.init(false, { meetingId: mod.meetingId, fullName: 'Viewer', testInfo });
    const modToken = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const uploaded = await upload(mod, modToken.token, modToken.userId);
    expect(uploaded.status).toBe(201);
    const storedPath = uploaded.body.url as string;
    const storedPathParts = storedPath.split('/');
    const storedMeetingId = storedPathParts[storedPathParts.length - 2];
    const signedRead = await signedFileUrl(mod, storedPath, undefined, modToken.userId);
    const sessionToken = await mod.page.evaluate(() => sessionStorage.getItem('sessionToken'));
    expect(sessionToken).toBeTruthy();

    const noToken = await mod.page.evaluate(async () => {
      const response = await fetch('/bigbluebutton/fileUpload/upload', {
        method: 'POST',
        body: new FormData(),
        credentials: 'include',
      });
      return response.status;
    });
    expect(noToken).toBe(403);

    const viewerToken = await requestFileUploadToken(viewer, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, viewerToken.token, modToken.userId)).status).toBe(403);

    const unspent = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const other = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const signatureForOtherToken = await signedFileUrl(
      mod,
      '/bigbluebutton/fileUpload/upload',
      other.token,
      modToken.userId,
    );
    const mismatchedUrl = signatureForOtherToken.replace(`uploadToken=${other.token}`, `uploadToken=${unspent.token}`);
    const mismatchedStatus = await mod.page.evaluate(
      async ({ url, bytes }) => {
        const data = new FormData();
        data.append('file', new File([new Uint8Array(bytes)], 'one.png', { type: 'image/png' }));
        return (await fetch(url, { method: 'POST', body: data, credentials: 'include' })).status;
      },
      { url: mismatchedUrl, bytes: png },
    );
    expect(mismatchedStatus).toBe(401);
    expect((await upload(mod, unspent.token, modToken.userId)).status).toBe(201);

    const whiteboardRefusal = await requestFileUploadToken(viewer, 'whiteboard');
    expect(whiteboardRefusal.errorCode).toBe('not_allowed');
    const viewerId = await getOwnUserId(viewer);
    await sendMutation(
      mod,
      'mutation LockUser($userId: String!, $locked: Boolean!) { userSetLocked(userId: $userId, locked: $locked) }',
      'userSetLocked',
      { userId: viewerId, locked: true },
    );
    await sendMutation(
      mod,
      'mutation LockPublicChat($userId: String!, $disablePubChat: Boolean!) { userSetUserLockSettings(userId: $userId, disablePubChat: $disablePubChat) }',
      'userSetUserLockSettings',
      { userId: viewerId, disablePubChat: true },
    );
    const chatRefusal = await requestFileUploadToken(viewer, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect(chatRefusal.errorCode).toBe('not_allowed');
    expect((await graphql(mod, 'subscription { user_current { userId } }')).errors).toBeUndefined();
    expect((await graphql(viewer, 'subscription { user_current { userId } }')).errors).toBeUndefined();

    const alteredPath = storedPath.replace(/\.[a-z0-9]+$/, '.jpg');
    const alteredSignature = await signedFileUrl(mod, alteredPath, undefined, modToken.userId);
    const wrongFileSignature = `${storedPath}?${alteredSignature.split('?')[1]}`;
    const viewerUserId = await getOwnUserId(viewer);
    const wrongUserSignature = await signedFileUrl(mod, storedPath, undefined, viewerUserId);
    const deniedUrls = [
      ['missing u and sig', storedPath],
      ['session token query', `${storedPath}?sessionToken=${sessionToken}`],
      ['session token as signature', `${storedPath}?u=${modToken.userId}&sig=${sessionToken}`],
      ['signature for another file', wrongFileSignature],
      ['user id from another participant', wrongUserSignature],
      [
        'main-room user reading a breakout path',
        await signedFileUrl(mod, storedPath.replace(storedMeetingId, 'breakout-meeting'), undefined, modToken.userId),
      ],
    ];
    for (const [description, url] of deniedUrls) {
      const status = await mod.page.evaluate(
        (value) => fetch(value, { credentials: 'include' }).then((response) => response.status),
        url,
      );
      expect(status, description).toBe(401);
    }

    const { origin } = new URL(mod.page.url());
    expect((await request.get(`${origin}${signedRead}`)).status()).toBe(401);
    const otherMeetingContext = await browser.newContext();
    const otherMeeting = new Page(browser, await otherMeetingContext.newPage());
    await otherMeeting.init(true, { testInfo });
    const otherMeetingUserId = await getOwnUserId(otherMeeting);
    const otherMeetingSignature = await signedFileUrl(otherMeeting, storedPath, undefined, otherMeetingUserId);
    expect(
      await otherMeeting.page.evaluate(
        (url) => fetch(url, { credentials: 'include' }).then((response) => response.status),
        otherMeetingSignature,
      ),
    ).toBe(401);

    const tokenBeforeEnd = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    await endMeetings(request, [mod.meetingId]);
    await expect
      .poll(async () =>
        mod.page.evaluate(
          (url) => fetch(url, { credentials: 'include' }).then((response) => response.status),
          signedRead,
        ),
      )
      .toBe(401);
    expect((await upload(mod, tokenBeforeEnd.token, modToken.userId)).status).toBe(403);
  });

  test('records real upload authorization evidence', async ({ browser, page }, testInfo) => {
    const mod = new Page(browser, page);
    await mod.init(true, {
      testInfo,
      createClientSettingsOverride: enabled,
      customMeetingId: `file-upload-evidence-${Date.now()}`,
    });
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const uploaded = await upload(mod, row.token, row.userId);
    expect(uploaded.status).toBe(201);
    const readUrl = await signedFileUrl(mod, uploaded.body.url, undefined, row.userId);
    const readStatus = await mod.page.evaluate(
      (url) => fetch(url, { credentials: 'include' }).then((response) => response.status),
      readUrl,
    );
    const unsignedStatus = await mod.page.evaluate(
      (url) => fetch(url.split('?')[0], { credentials: 'include' }).then((response) => response.status),
      readUrl,
    );
    const reused = await upload(mod, row.token, row.userId);
    expect({ readStatus, unsignedStatus, reusedStatus: reused.status }).toEqual({
      readStatus: 200,
      unsignedStatus: 401,
      reusedStatus: 403,
    });
    await mod.page.evaluate(
      ({ imageUrl, statuses }) => {
        const evidence = document.createElement('section');
        evidence.setAttribute('data-test', 'file-upload-evidence');
        evidence.style.cssText =
          'position:fixed;inset:24px;z-index:2147483647;background:white;color:#222;padding:24px;font:20px sans-serif;display:grid;grid-template-columns:320px 1fr;gap:24px';
        const image = document.createElement('img');
        image.src = imageUrl;
        image.alt = 'Image returned by the signed file address';
        image.style.cssText = 'max-width:300px;border:2px solid #333';
        const results = document.createElement('pre');
        results.textContent = [
          `POST upload: ${statuses.upload}`,
          `GET signed address: ${statuses.read}`,
          `GET same address without signature: ${statuses.unsigned}`,
          `POST with completed token: ${statuses.reused}`,
        ].join('\n');
        evidence.append(image, results);
        document.body.append(evidence);
      },
      {
        imageUrl: readUrl,
        statuses: { upload: uploaded.status, read: readStatus, unsigned: unsignedStatus, reused: reused.status },
      },
    );
    await expect(mod.page.locator('[data-test="file-upload-evidence"] img')).toBeVisible();
    await mod.page.waitForTimeout(4000);
  });
});
