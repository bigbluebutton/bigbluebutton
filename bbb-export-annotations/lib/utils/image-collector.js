import fs from 'node:fs/promises';
import path from 'node:path';
import {fileUploadFilename} from './file-upload-url.js';

const IMAGE_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
const MAX_OCCURRENCES = 50;
const MAX_BYTES = 20 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10000;

const imageAnnotations = (page) => (page.annotations || []).filter(
    (annotation) => annotation?.annotationInfo?.type === 'image');

const removeSource = (annotation) => {
  if (annotation?.annotationInfo?.meta) {
    annotation.annotationInfo.meta.bbbImageSrc = null;
  }
};

/**
 * Downloads one validated image from the internal file service.
 * @param {Object} options download options
 * @return {Promise<Buffer>} image bytes
 */
async function downloadImage({endpoint, meetingId, filename, timeoutMs}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const base = endpoint.replace(/\/$/, '');
    const meeting = encodeURIComponent(meetingId);
    const response = await fetch(`${base}/${meeting}/${filename}`, {
      signal: controller.signal,
    });
    const contentType = response.headers
        .get('content-type')?.split(';', 1)[0].trim();
    if (!response.ok || !IMAGE_CONTENT_TYPES.has(contentType)) {
      const responseType = contentType || 'missing';
      throw new Error(`HTTP ${response.status}, Content-Type ${responseType}`);
    }
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Collects referenced images and removes references that cannot be embedded.
 * @param {Object} options collector options
 * @return {Promise<void>}
 */
export async function collectUploadedImages({
  pages,
  meetingId,
  endpoint,
  directory,
  logger,
  jobId = 'unknown',
  maxOccurrences = MAX_OCCURRENCES,
  maxBytes = MAX_BYTES,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
}) {
  await fs.mkdir(directory, {recursive: true});
  const downloads = new Map();

  for (const page of pages) {
    let occurrences = 0;
    let embeddedBytes = 0;
    let limitReached = false;

    for (const annotation of imageAnnotations(page)) {
      if (limitReached) {
        removeSource(annotation);
        continue;
      }

      const source = annotation.annotationInfo.meta?.bbbImageSrc;
      const filename = fileUploadFilename(source, meetingId);
      if (!filename) {
        removeSource(annotation);
        continue;
      }

      if (occurrences >= maxOccurrences) {
        limitReached = true;
        removeSource(annotation);
        logger?.warn(`Image cap reached for export ${jobId}: ` +
          `${occurrences} occurrences, ${embeddedBytes} bytes`);
        continue;
      }

      if (!downloads.has(filename)) {
        downloads.set(filename, downloadImage({
          endpoint, meetingId, filename, timeoutMs,
        }).then((bytes) => ({bytes})).catch((error) => {
          logger?.warn(`Failed collecting image for export ${jobId}, ` +
            `${filename}: ${error.message}`);
          return null;
        }));
      }
      const download = await downloads.get(filename);
      if (!download) {
        removeSource(annotation);
        continue;
      }
      const imageSize = download.bytes?.length ?? download.size;

      if (embeddedBytes + imageSize > maxBytes) {
        limitReached = true;
        removeSource(annotation);
        logger?.warn(`Image cap reached for export ${jobId}: ` +
          `${occurrences} occurrences, ${embeddedBytes} bytes`);
        continue;
      }

      occurrences += 1;
      embeddedBytes += imageSize;
      if (download.bytes) {
        await fs.writeFile(path.join(directory, filename), download.bytes);
        downloads.set(filename, {size: imageSize});
      }
    }
  }
}

export {
  DOWNLOAD_TIMEOUT_MS,
  MAX_BYTES,
  MAX_OCCURRENCES,
};
