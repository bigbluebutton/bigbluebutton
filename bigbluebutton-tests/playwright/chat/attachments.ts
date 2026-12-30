import { deflateSync } from 'node:zlib';

import { type Browser, expect, type Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { type ClientSettingsOverrides, Page } from '../core/page';

export const enabled: ClientSettingsOverrides = {
  public: { chat: { imageAttachments: { enabled: true } } },
};

export const CHAT_SEND =
  'mutation ChatSendMessage($chatId: String!, $chatMessageInMarkdownFormat: String!, $metadata: json) { chatSendMessage(chatId: $chatId, chatMessageInMarkdownFormat: $chatMessageInMarkdownFormat, metadata: $metadata) }';

export type TestImage = { name: string; mimeType: string; buffer: Buffer };

function crc32(buffer: Buffer): number {
  /* eslint-disable no-bitwise */
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  const result = (crc ^ 0xffffffff) >>> 0;
  /* eslint-enable no-bitwise */
  return result;
}

function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

export function png(name: string, width = 24, height = 18, alpha = 255, padTo = 0): TestImage {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.alloc(width * 4 + 1);
  for (let x = 0; x < width; x += 1) {
    row[x * 4 + 1] = 40;
    row[x * 4 + 2] = 120;
    row[x * 4 + 3] = 220;
    row[x * 4 + 4] = alpha;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  let buffer = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (padTo > buffer.length) buffer = Buffer.concat([buffer, Buffer.alloc(padTo - buffer.length)]);
  return { name, mimeType: 'image/png', buffer };
}

export const svgAsPng: TestImage = {
  name: 'declared-as-png.png',
  mimeType: 'image/png',
  buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'),
};

export type NetworkLog = {
  uploads: { url: string; status?: number }[];
  responses: { url: string; status: number }[];
  frames: string[];
};

export function watchNetwork(raw: PlaywrightPage): NetworkLog {
  const log: NetworkLog = { uploads: [], responses: [], frames: [] };
  raw.on('request', (request) => {
    if (request.url().includes('/fileUpload/upload')) log.uploads.push({ url: request.url() });
  });
  raw.on('response', (response) => {
    log.responses.push({ url: response.url(), status: response.status() });
    const upload = log.uploads.find((item) => item.url === response.url() && item.status === undefined);
    if (upload) upload.status = response.status();
  });
  raw.on('websocket', (socket) => socket.on('framesent', (frame) => log.frames.push(String(frame.payload))));
  return log;
}

export async function assertSafeImageTraffic(log: NetworkLog, ...pages: PlaywrightPage[]): Promise<void> {
  const sessionTokens = await Promise.all(
    pages.map((page) => page.evaluate(() => sessionStorage.getItem('sessionToken'))),
  );
  expect(log.responses.filter(({ url, status }) => url.includes('/fileUpload/') && status === 401)).toEqual([]);
  for (const { url } of log.responses.filter(({ url }) => url.includes('/fileUpload/'))) {
    expect(new URL(url).hostname).toBe(new URL(process.env.BBB_URL!).hostname);
    sessionTokens.filter(Boolean).forEach((token) => expect(url).not.toContain(token));
  }
  log.uploads.forEach(({ url }) => sessionTokens.filter(Boolean).forEach((token) => expect(url).not.toContain(token)));
}

// Keeping settings before the optional create query makes call sites describe the meeting in reading order.
// eslint-disable-next-line default-param-last
export async function join(browser: Browser, raw: PlaywrightPage, settings = enabled, createParameter?: string) {
  const page = new Page(browser, raw);
  const narrowViewport = (raw.viewportSize()?.width ?? 1366) <= 500;
  await page.init(true, {
    createClientSettingsOverride: settings,
    createParameter,
    joinParameter: `userdata-bbb_override_default_locale=${narrowViewport ? 'ar' : 'en'}`,
    shouldCloseAudioModal: !narrowViewport,
  });
  if (narrowViewport && (await raw.locator(e.closeModal).isVisible())) await raw.locator(e.closeModal).click();
  await expect(raw.locator(e.chatBox)).toBeVisible();
  return page;
}

export async function joinViewer(browser: Browser, meetingId: string, name = 'Viewer') {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const raw = await context.newPage();
  const page = new Page(browser, raw);
  const narrowViewport = (raw.viewportSize()?.width ?? 1366) <= 500;
  await page.init(false, {
    meetingId,
    fullName: name,
    joinParameter: `userdata-bbb_override_default_locale=${narrowViewport ? 'ar' : 'en'}`,
    shouldCloseAudioModal: !narrowViewport,
  });
  if (narrowViewport && (await raw.locator(e.closeModal).isVisible())) await raw.locator(e.closeModal).click();
  await expect(raw.locator(e.chatBox)).toBeVisible();
  return { context, page };
}

export async function choose(raw: PlaywrightPage, files: TestImage[]) {
  const chooser = raw.waitForEvent('filechooser');
  await raw.locator(e.chatAttachButton).click();
  await (await chooser).setFiles(files);
}

async function transfer(raw: PlaywrightPage, files: TestImage[]) {
  return raw.evaluateHandle(
    (input) => {
      const data = new DataTransfer();
      input.forEach(({ name, mimeType, bytes }) =>
        data.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType })),
      );
      return data;
    },
    files.map(({ name, mimeType, buffer }) => ({ name, mimeType, bytes: [...buffer] })),
  );
}

export async function paste(raw: PlaywrightPage, files: TestImage[]) {
  const data = await transfer(raw, files);
  await raw.locator(e.chatBox).evaluate((target, clipboardData) => {
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, data);
}

export async function drop(raw: PlaywrightPage, files: TestImage[]) {
  const data = await transfer(raw, files);
  return raw.locator(e.chatMessages).evaluate((target, dataTransfer) => {
    target.dispatchEvent(new DragEvent('dragenter', { dataTransfer, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }));
    return !target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, data);
}

export async function send(raw: PlaywrightPage, text = '') {
  if (text) await raw.locator(e.chatBox).fill(text);
  await expect(raw.locator(e.sendButton)).toBeEnabled({ timeout: 30000 });
  await raw.locator(e.sendButton).click();
  await expect(raw.locator(e.chatStagedFile)).toHaveCount(0, { timeout: 30000 });
}

export async function lastMessage(raw: PlaywrightPage) {
  const item = raw.locator(e.chatMessageItem).last();
  await expect(item).toBeVisible();
  return item;
}
