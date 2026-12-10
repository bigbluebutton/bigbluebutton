import { expect } from '@playwright/test';

import { signedFileUrl } from '../core/fileUpload';
import { requestFileUploadToken } from '../core/graphql';
import { Page } from '../core/page';
import { TestImage } from './attachments';

const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export const fileAttachments: TestImage[] = [
  { name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n') },
  {
    name: 'video.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
  },
  { name: 'audio.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0xff, 0xfb, 0x90, 0x64]) },
  {
    name: 'document.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: zip,
  },
  {
    name: 'sheet.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: zip,
  },
  { name: 'archive.zip', mimeType: 'application/zip', buffer: zip },
  { name: 'source.tar.gz', mimeType: 'application/gzip', buffer: Buffer.from([0x1f, 0x8b, 0x08, 0x00]) },
  { name: 'config.json', mimeType: 'text/plain', buffer: Buffer.from('{"enabled":true}\n') },
];

export const fileLabels = ['PDF', 'MP4', 'MP3', 'DOCX', 'XLSX', 'ZIP', 'TAR.GZ', 'JSON'];

export const fileAttachmentsEnabled = {
  public: { chat: { fileAttachments: { enabled: true } } },
};

export const allChatAttachmentsEnabled = {
  public: {
    chat: {
      imageAttachments: { enabled: true },
      fileAttachments: { enabled: true },
    },
  },
};

export async function uploadDirect(page: Page, file: TestImage) {
  const row = await requestFileUploadToken(page, 'chat', 'MAIN-PUBLIC-GROUP-CHAT');
  expect(row.errorCode).toBe('');
  const url = await signedFileUrl(page, '/bigbluebutton/fileUpload/upload', row.token, row.userId);
  return page.page.evaluate(
    async ({ url, name, mimeType, bytes }) => {
      const form = new FormData();
      form.append('file', new File([new Uint8Array(bytes)], name, { type: mimeType }));
      const response = await fetch(url, { method: 'POST', body: form, credentials: 'include' });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    { url, name: file.name, mimeType: file.mimeType, bytes: [...file.buffer] },
  );
}
