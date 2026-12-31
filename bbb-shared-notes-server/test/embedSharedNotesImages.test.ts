import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedImagesInBlocks, embedImagesInHtml } from '../src/express/handlers/embedSharedNotesImages.ts';
import { createServerEditor } from '../src/blocknote/editor.ts';
import { Logger } from '../src/common/logger.ts';
import config from '../src/config/index.ts';

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
const meetingId = 'meeting-1';
const documentName = `bn-document__${meetingId}`;
const imageUrl = `/bigbluebutton/fileUpload/${meetingId}/${uuid}.png`;
const otherMeetingImageUrl = `/bigbluebutton/fileUpload/meeting-2/${uuid}.png`;

const response = (body = Buffer.from('png'), type = 'image/png', status = 200) => new Response(body, {
  status,
  headers: { 'content-type': type },
});

test('HTML embeds same-meeting images once and removes every other resource', async () => {
  const requests: string[] = [];
  const input = `<p data-url="remove">before<img src="${imageUrl}" alt="a > b &quot;c&quot;"><img src="${imageUrl}"></p>`
    + `<img src="${otherMeetingImageUrl}">`
    + '<img src="https://outside.example/x.png"><img src="data:image/png;base64,AA==">'
    + '<img src="data:image/svg+xml;base64,AA=="><img src="data:text/html;base64,AA==">'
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
  assert.equal((result.html.match(/style="max-width: 100%; height: auto;"/g) ?? []).length, 2);
  assert.doesNotMatch(result.html, /data-url|outside\.example|<video|<audio|<source|<iframe|<object|<embed/);
  assert.match(result.html, /alt="a &gt; b &quot;c&quot;"/);
});

test('real BlockNote HTML preserves a quoted caption, equation, and diagram while embedding its image', async () => {
  const editor = createServerEditor();
  const caption = 'a > "quoted caption"';
  const input = await editor.blocksToHTMLLossy([
    { type: 'image', props: { url: imageUrl, caption } },
    { type: 'mathBlock', content: [{ type: 'text', text: 'x + y', styles: {} }] },
    { type: 'diagram', content: [{ type: 'text', text: 'graph TD; A-->B', styles: {} }] },
  ] as never);
  const result = await embedImagesInHtml(input, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });
  const body = `<body>\n${result.html}\n</body>`;

  assert.match(body, /<body>\n.*\n<\/body>/);
  assert.match(result.html, /x \+ y/);
  assert.match(result.html, /graph TD; A--&gt;B/);
  assert.match(result.html, /data:image\/png;base64,/);
  assert.doesNotMatch(result.html, /data-caption=/);
  assert.match(result.html, /<figcaption>a &gt; "quoted caption"<\/figcaption>/);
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
  assert.doesNotMatch(ok.html, /\b(?:alt|style)=/);
});

test('PDF removes image text attributes while keeping the caption text', async () => {
  const editor = createServerEditor();
  const input = await editor.blocksToHTMLLossy([
    { type: 'image', props: { url: imageUrl, name: 'a😀.png', caption: 'cap 😀' } },
  ] as never);
  const result = await embedImagesInHtml(input, documentName, 'pdf', {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });

  const attributes = [...result.html.matchAll(/<[^>]+>/g)].map(([tag]) => tag).join('\n');
  assert.doesNotMatch(attributes, /😀/);
  assert.doesNotMatch(result.html, /\b(?:alt|data-name|data-caption)=/);
  assert.match(result.html, /<figcaption>[\s\S]*<\/figcaption>/);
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

test('Markdown keeps text nested under an image that cannot be embedded', async () => {
  const editor = createServerEditor();
  const embedded = await embedImagesInBlocks([
    {
      type: 'image',
      props: { url: '' },
      children: [{
        type: 'paragraph',
        content: [{ type: 'text', text: 'nested text', styles: {} }],
      }],
    },
  ], documentName, {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });
  const markdown = await editor.blocksToMarkdownLossy(embedded.blocks as never);

  assert.match(markdown, /nested text/);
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

test('image fetch failures and export limits are logged at the default log level', async (t) => {
  assert.equal(config.log.level, 'info');
  const logs = t.mock.method(console, 'log', () => {});
  const options = { endpoint: 'http://files/files', logger: new Logger('export') };
  const image = `<img src="${imageUrl}">`;

  const failed = await embedImagesInHtml(`<p>before${image}after</p>`, documentName, 'html', {
    ...options,
    fetchImpl: async () => response(Buffer.from('missing'), 'image/png', 404),
  });
  assert.equal(failed.html, '<p>beforeafter</p>');

  const capped = await embedImagesInHtml(image.repeat(51), documentName, 'html', {
    ...options,
    fetchImpl: async () => response(Buffer.from('x')),
  });
  assert.equal(capped.html, '<img src="data:image/png;base64,eA==" style="max-width: 100%; height: auto;">'.repeat(50));

  assert.deepEqual(logs.mock.calls.map(({ arguments: args }) => args.slice(1)), [
    ['ERROR\t', '[export]', 'Failed to embed a shared notes image', JSON.stringify({
      documentName,
      fileName: `${uuid}.png`,
      error: 'HTTP 404, content-type image/png',
    })],
    ['INFO\t', '[export]', 'Shared notes image export limit reached', JSON.stringify({
      documentName,
      embeddedOccurrences: 50,
      embeddedBytes: 50,
    })],
  ]);
});

test('failed image attempts stop at the occurrence cap and fetch at most four files concurrently', async () => {
  let active = 0;
  let maxActive = 0;
  let fetches = 0;
  const html = Array.from({ length: 60 }, (_, index) => {
    const fileName = `${String(index).padStart(8, '0')}-d9cb-469f-a165-70867728950e.png`;
    return `<img src="/bigbluebutton/fileUpload/${meetingId}/${fileName}">`;
  }).join('');
  const result = await embedImagesInHtml(html, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => {
      active += 1;
      fetches += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return response(Buffer.from('missing'), 'image/png', 404);
    },
  });

  assert.equal(fetches, 50);
  assert.equal(maxActive, 4);
  assert.equal(result.html, '');
});

test('an image block without a preview cannot leave a live file link in HTML', async () => {
  const editor = createServerEditor();
  const input = await editor.blocksToHTMLLossy([
    { type: 'image', props: { url: imageUrl, name: 'sample.png', showPreview: false } },
  ] as never);
  assert.match(input, /<a\b/);

  const result = await embedImagesInHtml(input, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => response(),
  });

  assert.doesNotMatch(result.html, /<a\b|\/bigbluebutton\/fileUpload\//);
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

test('distinct images stop fetching once the byte cap is settled in document order', async () => {
  let fetches = 0;
  const messages: string[] = [];
  const body = Buffer.alloc(5 * 1024 * 1024, 1);
  const html = Array.from({ length: 20 }, (_, index) => {
    const fileName = `${String(index).padStart(8, '0')}-d9cb-469f-a165-70867728950e.png`;
    return `<img src="/bigbluebutton/fileUpload/${meetingId}/${fileName}">`;
  }).join('');
  const result = await embedImagesInHtml(html, documentName, 'html', {
    endpoint: 'http://files/files',
    fetchImpl: async () => {
      fetches += 1;
      return response(body);
    },
    logger: {
      info: (message) => messages.push(message),
      error: (message) => assert.fail(String(message)),
    },
  });

  assert.equal(result.stats.embeddedOccurrences, 4);
  assert.equal((result.html.match(/<img/g) ?? []).length, 4);
  assert.ok(fetches <= 8, `expected at most 8 fetches, received ${fetches}`);
  assert.deepEqual(messages, ['Shared notes image export limit reached']);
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
