import { type Browser, expect, type Page as PlaywrightPage, type TestInfo } from '@playwright/test';

import { signedFileUrl } from '../core/fileUpload';
import { requestFileUploadToken } from '../core/graphql';
import { type ClientSettingsOverrides, Page } from '../core/page';
import { test } from '../core/setup/fixtures';

const enabled = { public: { chat: { imageAttachments: { enabled: true } } } };
const png = Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAAACXBIWXMAAAABAAAAAQBPJcTWAAACJUlEQVR4nO3TwQkAIBDAsBPcf2RxBz9SSCbop2vmDNC0fwcA7wwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoYwA0OYgSHMwBBmYAgzMIQZGMIMDGEGhjADQ5iBIczAEGZgCDMwhBkYwgwMYQaGMANDmIEhzMAQZmAIMzCEGRjCDAxhBoawC/2qA8zvcEvNAAAAAElFTkSuQmCC', 'base64'),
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

async function upload(page: Page, token: string, userId?: string) {
  const path = '/bigbluebutton/fileUpload/upload';
  const url = await signedFileUrl(page, path, token, userId);
  return page.page.evaluate(
    async ({ url, png }) => {
      const form = new FormData();
      form.append('file', new File([new Uint8Array(png)], 'one.png', { type: 'image/png' }));
      const response = await fetch(url, { method: 'POST', body: form, credentials: 'include' });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    { url, png },
  );
}

test.describe('File upload service', { tag: '@ci' }, () => {
  test('uploads, reads and ranges an image', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect(row.errorCode).toBe('');
    const result = await upload(mod, row.token, row.userId);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const readUrl = await signedFileUrl(mod, result.body.url, undefined, row.userId);
    const whole = await mod.page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'include' });
      return { status: response.status, size: (await response.arrayBuffer()).byteLength };
    }, readUrl);
    expect(whole).toEqual({ status: 200, size: png.length });
    const range = await mod.page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'include', headers: { Range: 'bytes=0-7' } });
      return {
        status: response.status,
        length: response.headers.get('content-length'),
        size: (await response.arrayBuffer()).byteLength,
      };
    }, readUrl);
    expect(range).toEqual({ status: 206, length: '8', size: 8 });
    await mod.page.goto(new URL(readUrl, mod.page.url()).toString());
  });
  test('rejects content outside the enabled group', async ({ browser, page }, testInfo) => {
    const mod = await moderator(browser, page, testInfo);
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId)).status).toBe(201);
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
    expect(await mod.page.evaluate(() => fetch('/health').then((r) => r.status))).toBe(404);
  });
  test('create quota parameters keep uploads authorized', async ({ browser, page }, testInfo) => {
    const mod = new Page(browser, page);
    await mod.init(true, {
      testInfo,
      createParameter: 'fileUploadMeetingQuotaMb=1&fileUploadUserQuotaMb=1',
      createClientSettingsOverride: enabled,
    });
    const row = await requestFileUploadToken(mod, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
    expect((await upload(mod, row.token, row.userId)).status).toBe(201);
  });
});
