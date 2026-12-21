// bbb-conform's media service: a headless Chromium with a fake microphone
// that joins users to a meeting through the HTML5 client, for the runner's
// media steps (README, "Browser users"). Run it next to the server under
// test:
//
//   npm ci && npx playwright install --with-deps chromium
//   BBB_MEDIA_TOKEN=... node server.mjs --listen 127.0.0.1:8098
//
// and give the runner BBB_MEDIA_URL=http://127.0.0.1:8098 and the same
// BBB_MEDIA_TOKEN. The API (runner/internal/media):
//
//   POST   /sessions             {url, audio, timeoutMs} -> {id, audio}
//   POST   /sessions/{id}/audio  {audio, timeoutMs}      -> {audio}
//   DELETE /sessions/{id}                                -> {}
//   GET    /healthz                                      -> {ok: true}
//
// audio is microphone, listen-only or none. Each session is its own browser
// context, so its cookies are its own. A call that can't get the client
// into the audio asked for within timeoutMs answers 422; the session stays
// open, and the runner closes it at the end of its case. Sessions left
// open longer than --max-age are closed. The selectors are the Playwright
// suite's (bigbluebutton-tests/playwright/core/elements.ts).
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values: opts } = parseArgs({
  options: {
    listen: { type: 'string', default: '127.0.0.1:8098' },
    'max-age': { type: 'string', default: '900' }, // seconds
    log: { type: 'boolean', default: false },
  },
});
const token = process.env.BBB_MEDIA_TOKEN || '';
const maxAgeMs = Number(opts['max-age']) * 1000;

const sel = {
  audioModal: 'div[data-testid="audioModal"]',
  closeModal: 'button[data-test="closeModal"]',
  microphoneButton: 'button[data-test="microphoneBtn"]',
  listenOnlyButton: 'button[data-test="listenOnlyBtn"]',
  joinEchoTestButton: 'button[data-test="joinEchoTestButton"]',
  establishingAudioLabel: 'span[data-test="establishingAudioLabel"]',
  unmuteMicButton: 'button[data-test="unmuteMicButton"]',
  muteMicButton: 'button[data-test="muteMicButton"]',
  joinAudio: 'button[data-test="joinAudio"]',
  audioDropdownMenu: 'button[data-test="audioDropdownMenu"]',
  leaveAudio: 'li[data-test="leaveAudio"]',
  leaveListenOnly: 'button[data-test="leaveListenOnly"]',
};
// In the audio, the client shows its mute toggle, or, for the legacy
// bridge's receive-only listen-only, a button that leaves the audio.
const inAudio = `${sel.unmuteMicButton}, ${sel.muteMicButton}, ${sel.leaveListenOnly}`;
const modes = ['microphone', 'listen-only', 'none'];

const log = (...args) => {
  if (opts.log) console.log(new Date().toISOString(), ...args);
};

// refused is a client that didn't get where it was asked to: the server's
// doing, so the runner fails the step (422) rather than erroring it.
class Refused extends Error {}

// BadRequest is a request the service can't make sense of (400).
class BadRequest extends Error {}

let browser;
async function getBrowser() {
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({
      headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
  }
  return browser;
}

const sessions = new Map(); // id -> {context, page, audio, opened}

async function waitFor(page, selector, deadline, what) {
  const timeout = Math.max(deadline - Date.now(), 1);
  try {
    return await page.waitForSelector(selector, { timeout });
  } catch {
    throw new Refused(`${what} within the step's time`);
  }
}

// The client is loaded once it shows the audio modal it opens on join, or
// its join-audio button. Without audio, the modal is closed.
async function loaded(page, deadline) {
  await waitFor(page, `${sel.audioModal}, ${sel.joinAudio}`, deadline, 'the client did not load');
}

async function leaveAudio(page, deadline) {
  if (await page.$(sel.leaveListenOnly)) {
    await page.click(sel.leaveListenOnly, { timeout: Math.max(deadline - Date.now(), 1) });
    await waitFor(page, sel.joinAudio, deadline, 'the client did not leave the audio');
  } else if (await page.$(inAudio)) {
    await page.click(sel.audioDropdownMenu, { timeout: Math.max(deadline - Date.now(), 1) });
    await page.click(sel.leaveAudio, { timeout: Math.max(deadline - Date.now(), 1) });
    await waitFor(page, sel.joinAudio, deadline, 'the client did not leave the audio');
  } else if (await page.$(sel.audioModal)) {
    const close = await page.$(sel.closeModal);
    if (close) await close.click();
    else await page.keyboard.press('Escape');
    await waitFor(page, sel.joinAudio, deadline, 'the audio modal did not close');
  }
}

async function joinAudio(page, audio, deadline) {
  if (!(await page.$(sel.audioModal))) {
    await page.click(sel.joinAudio, { timeout: Math.max(deadline - Date.now(), 1) });
    await waitFor(page, sel.audioModal, deadline, 'the audio modal did not open');
  }
  // The modal's first phase, microphone or listen only, is the legacy
  // bridge's: LiveKit's modal starts at the device check.
  await waitFor(
    page,
    `${sel.microphoneButton}, ${sel.listenOnlyButton}, ${sel.joinEchoTestButton}`,
    deadline,
    'the audio modal offered no way in',
  );
  const mic = await page.$(sel.microphoneButton);
  if (audio === 'listen-only') {
    const listen = await page.$(sel.listenOnlyButton);
    if (!listen) throw new Refused('the client offers no listen-only audio (LiveKit has none)');
    await listen.click();
  } else {
    if (mic) await mic.click();
    const join = await waitFor(page, sel.joinEchoTestButton, deadline, 'the audio check did not offer to join');
    await join.click();
  }
  await waitFor(page, inAudio, deadline, `the client did not join ${audio} audio`);
}

async function setAudio(s, audio, deadline) {
  if (s.audio === audio) return;
  if (s.audio !== 'none' || audio === 'none') await leaveAudio(s.page, deadline);
  s.audio = 'none';
  if (audio !== 'none') {
    await joinAudio(s.page, audio, deadline);
    s.audio = audio;
  }
}

async function open(url, audio, deadline) {
  const context = await (await getBrowser()).newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'] });
  const page = await context.newPage();
  const s = { context, page, audio: 'none', opened: Date.now() };
  const id = randomUUID();
  sessions.set(id, s);
  try {
    await page.goto(url, { timeout: Math.max(deadline - Date.now(), 1) }).catch((e) => {
      throw new Refused(`the join URL did not load: ${e.message.split('\n')[0]}`);
    });
    await loaded(page, deadline);
    if (audio === 'none') await leaveAudio(page, deadline);
    else await joinAudio(page, audio, deadline);
  } catch (e) {
    // The runner gets no id for a join that failed, so it can't close it.
    await close(id);
    throw e;
  }
  s.audio = audio;
  return { id, audio };
}

async function close(id) {
  const s = sessions.get(id);
  sessions.delete(id);
  if (s) await s.context.close().catch(() => {});
}

setInterval(() => {
  for (const [id, s] of sessions) {
    if (Date.now() - s.opened > maxAgeMs) {
      log('closing idle session', id);
      close(id);
    }
  }
}, 30_000).unref();

function authorized(req) {
  if (!token) return true;
  const got = Buffer.from(req.headers.authorization || '');
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function readJSON(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new BadRequest('the body is not JSON');
  }
}

function deadlineOf(body) {
  const ms = Number(body.timeoutMs) > 0 ? Number(body.timeoutMs) : 90_000;
  return Date.now() + ms;
}

const server = createServer(async (req, res) => {
  const answer = (status, v) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(v));
  };
  try {
    if (!authorized(req)) return answer(401, { error: 'a bearer token is required' });
    const path = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET' && path === '/healthz') return answer(200, { ok: true, sessions: sessions.size });
    const body = req.method === 'POST' ? await readJSON(req) : {};
    if (req.method === 'POST' && path === '/sessions') {
      if (typeof body.url !== 'string' || !/^https?:\/\//.test(body.url)) return answer(400, { error: 'url must be an http(s) URL' });
      if (!modes.includes(body.audio)) return answer(400, { error: `audio must be one of ${modes.join(', ')}` });
      log('open', body.audio);
      return answer(200, await open(body.url, body.audio, deadlineOf(body)));
    }
    const m = path.match(/^\/sessions\/([^/]+)(\/audio)?$/);
    const s = m && sessions.get(decodeURIComponent(m[1]));
    if (!s) return answer(404, { error: 'no such session' });
    if (req.method === 'POST' && m[2]) {
      if (!modes.includes(body.audio)) return answer(400, { error: `audio must be one of ${modes.join(', ')}` });
      log('audio', m[1], body.audio);
      await setAudio(s, body.audio, deadlineOf(body));
      return answer(200, { audio: s.audio });
    }
    if (req.method === 'DELETE' && !m[2]) {
      log('close', m[1]);
      await close(decodeURIComponent(m[1]));
      return answer(200, {});
    }
    return answer(405, { error: 'method not allowed' });
  } catch (e) {
    if (e instanceof Refused) return answer(422, { error: e.message });
    if (e instanceof BadRequest) return answer(400, { error: e.message });
    console.error(e);
    return answer(500, { error: e.message.split('\n')[0] });
  }
});

const [host, port] = opts.listen.split(/:(?=\d+$)/);
server.listen(Number(port), host, () => {
  console.log(`bbb-conform media: serving http://${opts.listen}; test servers only`);
});

const shutdown = async () => {
  server.close();
  await Promise.all([...sessions.keys()].map(close));
  if (browser) await browser.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
