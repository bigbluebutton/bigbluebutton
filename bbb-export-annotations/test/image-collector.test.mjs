import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, {mock} from 'node:test';
import {collectUploadedImages} from '../lib/utils/image-collector.js';

const source = (id = '0f8fad5b-d9cb-469f-a165-70867728950e') =>
  `/bigbluebutton/fileUpload/meeting-123/${id}.png`;
const annotation = (url = source()) => ({
  annotationInfo: {type: 'image', meta: {bbbImageSrc: url}},
});

/**
 * Run a collector test with a temporary HTTP server and directory.
 * @param {Function} handler HTTP request handler.
 * @param {Function} run Test callback.
 */
async function fixture(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'bbb-export-images-'),
  );
  try {
    await run(`http://127.0.0.1:${server.address().port}`, directory);
  } finally {
    server.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
}

test('downloads each referenced image once', async (context) => {
  let requests = 0;
  let writes = 0;
  const writeFile = fs.writeFile;
  mock.method(fs, 'writeFile', async (...args) => {
    writes += 1;
    return writeFile(...args);
  });
  context.after(() => mock.restoreAll());
  await fixture((request, response) => {
    requests += 1;
    response.writeHead(200, {'Content-Type': 'image/png'}).end('png');
  }, async (endpoint, directory) => {
    const pages = [{annotations: [annotation(), annotation()]}];
    await collectUploadedImages({
      pages, meetingId: 'meeting-123', endpoint, directory,
    });
    assert.equal(requests, 1);
    assert.equal(writes, 1);
    const filename = '0f8fad5b-d9cb-469f-a165-70867728950e.png';
    assert.equal(
        await fs.readFile(path.join(directory, filename), 'utf8'),
        'png',
    );
  });
});

test('continues without the image after 404 or timeout', async () => {
  await fixture((request, response) => {
    if (request.url.includes('70867728950e')) response.writeHead(404).end();
  }, async (endpoint, directory) => {
    const pages = [{annotations: [annotation()]}];
    await collectUploadedImages({
      pages, meetingId: 'meeting-123', endpoint, directory, timeoutMs: 25,
    });
    assert.equal(pages[0].annotations[0].annotationInfo.meta.bbbImageSrc, null);
  });
});

test('enforces occurrence and byte caps per page', async () => {
  await fixture((request, response) => {
    response.writeHead(200, {'Content-Type': 'image/png'}).end(
        Buffer.alloc(11),
    );
  }, async (endpoint, directory) => {
    const pages = [{annotations: Array.from({length: 4}, () => annotation())}];
    await collectUploadedImages({
      pages,
      meetingId: 'meeting-123',
      endpoint,
      directory,
      maxOccurrences: 3,
      maxBytes: 30,
    });
    assert.deepEqual(
        pages[0].annotations.map(
            (item) => Boolean(item.annotationInfo.meta.bbbImageSrc),
        ),
        [true, true, false, false],
    );
  });
});

test('rejects a non-image response', async () => {
  await fixture((request, response) => {
    response.writeHead(200, {'Content-Type': 'text/html'}).end('not an image');
  }, async (endpoint, directory) => {
    const pages = [{annotations: [annotation()]}];
    await collectUploadedImages({
      pages, meetingId: 'meeting-123', endpoint, directory,
    });
    assert.equal(pages[0].annotations[0].annotationInfo.meta.bbbImageSrc, null);
  });
});
