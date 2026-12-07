import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedImagesInBlocks, embedImagesInHtml } from '../src/express/handlers/embedSharedNotesImages.ts';

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
const meetingId = 'meeting-1';
const documentName = `bn-document__${meetingId}`;
const imageUrl = `/bigbluebutton/fileUpload/${meetingId}/${uuid}.png`;

const response = (body = Buffer.from('png'), type = 'image/png', status = 200) => new Response(body, {
  status,
  headers: { 'content-type': type },
});

test('HTML embeds same-meeting images once and removes every other resource', async () => {
  const requests: string[] = [];
  const input = `<p data-url="remove">before<img src="${imageUrl}" alt="a > b &quot;c&quot;"><img src="${imageUrl}"></p>`
    + '<img src="https://outside.example/x.png"><img src="data:image/png;base64,AA==">'
    + '<video src="x"></video><audio src="x"></audio><source src="x"><iframe src="x"></iframe>'
    + '<object data="x"></object><embed src="x">';
  const result = await embedImagesInHtml(input, documentName, 'html', {
    endpoint: 'http://files:8094/files',
    fetchImpl: async (url) => {
      requests.push(String(url));
      return response();
    },
  });

  assert.deepEqual(requests, [`http://files:8094/files/${meetingId}/${uuid}.png`]);
  assert.equal(result.stats.embeddedOccurrences, 2);
  assert.equal(result.stats.embeddedBytes, 6);
  assert.equal((result.html.match(/data:image\/png;base64,/g) ?? []).length, 2);
  assert.doesNotMatch(result.html, /data-url|outside\.example|<video|<audio|<source|<iframe|<object|<embed/);
  assert.match(result.html, /alt="a &gt; b &quot;c&quot;"/);
});

test('HTML keeps the playback body on one line with an image, equation, and diagram', async () => {
  const input = `<p>equation: <span data-inline-content-type="math-inline">x + y</span></p>`
    + `<div data-content-type="diagram"><svg><path d="M0 0h1"></path></svg></div>`
    + `<img src="${imageUrl}">`;
  const result = await embedImagesInHtml(input, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });
  const body = `<body>\n${result.html}\n</body>`;

  assert.match(body, /<body>\n.*\n<\/body>/);
  assert.match(result.html, /math-inline/);
  assert.match(result.html, /data-content-type="diagram"/);
  assert.match(result.html, /data:image\/png;base64,/);
});

test('PDF removes alt and failed or invalid image responses remove the image', async () => {
  for (const result of [
    await embedImagesInHtml(`<img src="${imageUrl}" alt="emoji 😀">`, documentName, 'pdf', {
      endpoint: 'http://files/files',
      fetchImpl: async () => response(Buffer.from('svg'), 'image/svg+xml'),
    }),
    await embedImagesInHtml(`<img src="${imageUrl}" alt="x">`, documentName, 'pdf', {
      endpoint: 'http://files/files',
      fetchImpl: async () => response(Buffer.from('missing'), 'image/png', 404),
    }),
  ]) assert.doesNotMatch(result.html, /<img/);

  const ok = await embedImagesInHtml(`<img src="${imageUrl}" alt="emoji 😀">`, documentName, 'pdf', {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });
  assert.match(ok.html, /<img src="data:image\/png;base64,/);
  assert.doesNotMatch(ok.html, /alt=/);
});

test('TXT replaces a valid image with a marker without fetching it', async () => {
  let fetched = false;
  const result = await embedImagesInHtml(`<p>before<img src="${imageUrl}">after</p>`, documentName, 'txt', {
    endpoint: 'http://files/files',
    fetchImpl: async () => {
      fetched = true;
      return response();
    },
  });
  assert.equal(fetched, false);
  assert.equal(result.html, '<p>before[image]after</p>');
});

test('Markdown keeps only same-meeting images and embeds them as data URLs', async () => {
  const result = await embedImagesInBlocks([
    { type: 'paragraph', props: {}, children: [{ type: 'image', props: { url: imageUrl } }] },
    { type: 'image', props: { url: 'https://outside.example/x.png' } },
    { type: 'image', props: { url: 'data:image/png;base64,AA==' } },
    { type: 'video', props: { url: imageUrl } },
  ], documentName, {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });
  assert.equal(result.blocks.length, 1);
  assert.match(String(result.blocks[0].children?.[0].props?.url), /^data:image\/png;base64,/);
});

test('the occurrence cap counts duplicate images while fetching each file once', async () => {
  let fetches = 0;
  const html = Array.from({ length: 51 }, () => `<img src="${imageUrl}">`).join('');
  const result = await embedImagesInHtml(html, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => {
      fetches += 1;
      return response(Buffer.from('x'));
    },
  });
  assert.equal(fetches, 1);
  assert.equal(result.stats.embeddedOccurrences, 50);
  assert.equal((result.html.match(/<img/g) ?? []).length, 50);
});

test('the byte cap counts each occurrence and stops after the first one that does not fit', async () => {
  let fetches = 0;
  const body = Buffer.alloc(11 * 1024 * 1024, 1);
  const result = await embedImagesInHtml(
    `<img src="${imageUrl}"><img src="${imageUrl}"><img src="${imageUrl}">`,
    documentName,
    'html',
    {
      endpoint: 'http://files/files',
      fetchImpl: async () => {
        fetches += 1;
        return response(body);
      },
    },
  );
  assert.equal(fetches, 1);
  assert.equal(result.stats.embeddedOccurrences, 1);
  assert.equal(result.stats.embeddedBytes, body.length);
  assert.equal((result.html.match(/<img/g) ?? []).length, 1);
});

test('a timed-out image request is removed without exposing its bytes', async () => {
  const result = await embedImagesInHtml(`<img src="${imageUrl}">`, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchTimeoutMs: 10,
    fetchImpl: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  assert.equal(result.html, '');
});
