import { type Browser, expect, type Page as PlaywrightPage, type TestInfo } from '@playwright/test';

import { signedFileUrl } from '../core/fileUpload';
import { requestFileUploadToken } from '../core/graphql';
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
    const whole = await mod.page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'include' });
      return {
        status: response.status,
        size: (await response.arrayBuffer()).byteLength,
        contentType: response.headers.get('content-type'),
        disposition: response.headers.get('content-disposition'),
        nosniff: response.headers.get('x-content-type-options'),
        policy: response.headers.get('content-security-policy'),
        ranges: response.headers.get('accept-ranges'),
      };
    }, readUrl);
    expect(whole).toEqual({
      status: 200,
      size: twoMegabytes.length,
      contentType: 'image/png',
      disposition: 'inline',
      nosniff: 'nosniff',
      policy: "default-src 'none'; sandbox",
      ranges: 'bytes',
    });
    const range = await mod.page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'include', headers: { Range: 'bytes=0-99' } });
      return {
        status: response.status,
        length: response.headers.get('content-length'),
        size: (await response.arrayBuffer()).byteLength,
      };
    }, readUrl);
    expect(range).toEqual({ status: 206, length: '100', size: 100 });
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
    });
    const sixHundredKb = [...png, ...new Array(600 * 1024 - png.length).fill(0)];
    let row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId, sixHundredKb)).status).toBe(201);
    row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    const refused = await upload(mod, row.token, row.userId, sixHundredKb);
    expect(refused.status).toBe(413);
    expect(refused.body).toEqual({ code: 'user_quota_exceeded' });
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
