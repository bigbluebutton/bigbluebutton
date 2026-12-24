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
import { chromium, errors } from 'playwright';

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

// launch is the browser's launch, which requests that come at once share.
// A launch that fails, or a browser that goes, is dropped, for the next
// request to launch another.
let launch;
function getBrowser() {
  if (!launch) {
    const l = chromium.launch({
      headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
    const drop = () => {
      if (launch === l) launch = undefined;
    };
    l.then((b) => b.on('disconnected', drop), drop);
    launch = l;
  }
  return launch;
}

const sessions = new Map(); // id -> {context, page, audio, joining, opened}

// remaining is the step's time that's left, as a Playwright timeout.
const remaining = (deadline) => Math.max(deadline - Date.now(), 1);

// timedOut makes an action that ran out of the step's time a refusal; any
// other failure, a browser that crashed say, stays the service's.
function timedOut(what) {
  return (e) => {
    if (e instanceof errors.TimeoutError) throw new Refused(`${what} within the step's time`);
    throw e;
  };
}

// inTime settles as promise does, or fails once the step's time is up:
// the service's own failure (500), since the server has no part in it.
function inTime(promise, deadline, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} within the step's time`)), remaining(deadline));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function waitFor(page, selector, deadline, what, state = 'visible') {
  return page.waitForSelector(selector, { state, timeout: remaining(deadline) }).catch(timedOut(what));
}

// click clicks selector once the client lets it, within the step's time.
async function click(page, selector, deadline, what) {
  await page.click(selector, { timeout: remaining(deadline) }).catch(timedOut(what));
}

// The client is loaded once it shows the audio modal it opens on join, its
// join-audio button, or, if it joined the audio by itself, the in-audio
// controls. Without audio, the modal is closed.
async function loaded(page, deadline) {
  await waitFor(page, `${sel.audioModal}, ${sel.joinAudio}, ${inAudio}`, deadline, 'the client did not load');
}

// leaveAudio takes the client out of the audio. A join it sets off, by
// closing LiveKit's modal, is marked in s.joining as joinAudio's are.
async function leaveAudio(s, deadline) {
  const { page } = s;
  if (await page.$(sel.leaveListenOnly)) {
    await click(page, sel.leaveListenOnly, deadline, 'the client did not let the user leave the audio');
    await waitFor(page, sel.joinAudio, deadline, 'the client did not leave the audio');
  } else if (await page.$(inAudio)) {
    await click(page, sel.audioDropdownMenu, deadline, 'the client did not open its audio menu');
    await click(page, sel.leaveAudio, deadline, 'the client did not offer to leave the audio');
    await waitFor(page, sel.joinAudio, deadline, 'the client did not leave the audio');
  } else if (await page.$(sel.audioModal)) {
    if (await page.$(sel.closeModal)) await click(page, sel.closeModal, deadline, 'the audio modal did not let itself be closed');
    else await page.keyboard.press('Escape');
    // LiveKit's client joins the audio, muted, in the handler that closes
    // its modal, so the render that takes the modal away disables its join
    // button, until the connection is up; a join that's done shows the
    // in-audio controls instead. Once connected, the join button is back
    // until the server reports the voice user, so the page itself reads the
    // join's state in the first frame without the modal: a selector wait
    // polls from here, and can see the modal go half a second late. If a
    // join started, wait for the in-audio controls, and leave.
    const closed = await page
      .waitForFunction(
        ([modal, started]) => !document.querySelector(modal) && (document.querySelector(started) ? 'joining' : 'out'),
        [sel.audioModal, `${sel.joinAudio}[aria-disabled="true"], ${inAudio}`],
        { timeout: remaining(deadline) },
      )
      .then((h) => h.jsonValue())
      .catch(timedOut('the audio modal did not close'));
    if (closed === 'joining') {
      s.joining = true;
      await waitFor(page, inAudio, deadline, 'the client did not end the join it starts as its modal closes');
      s.joining = false;
      await leaveAudio(s, deadline);
    }
  }
}

// reach waits for the client to show an element of one of offers' selectors,
// and answers with its name, or, once it's in the audio without them, with
// 'joined'. The page decides in one look, as a modal can close between two.
// The controls alone don't tell that it's in the audio: they can show behind
// a modal that's still checking it.
async function reach(page, offers, deadline, what) {
  return page
    .waitForFunction(
      ([named, modal, controls]) => {
        const offer = named.find(([, selector]) => document.querySelector(selector));
        if (offer) return offer[0];
        return !document.querySelector(modal) && document.querySelector(controls) && 'joined';
      },
      [Object.entries(offers), sel.audioModal, inAudio],
      { timeout: remaining(deadline) },
    )
    .then((h) => h.jsonValue())
    .catch(timedOut(what));
}

// joinAudio marks s.joining from what starts the join until the client is
// in the audio: in between, it can get there after the step has its answer.
async function joinAudio(s, audio, deadline) {
  const { page } = s;
  let at = await reach(
    page,
    { modal: sel.audioModal, button: `${sel.joinAudio}:not([aria-disabled="true"])` },
    deadline,
    'the client did not let the user join the audio',
  );
  if (at === 'button') {
    await click(page, sel.joinAudio, deadline, 'the client did not let the user join the audio');
    // A client that's still connected, whose voice user the server hasn't
    // reported yet say, joins again as it was, without its modal.
    s.joining = true;
    at = await reach(page, { modal: sel.audioModal }, deadline, 'the client neither opened its audio modal nor joined');
  }
  if (at === 'modal') {
    // The modal's first phase, microphone or listen only, is the legacy
    // bridge's: LiveKit's modal starts at the device check, or, with the
    // check skipped, joins by itself.
    s.joining = true;
    at = await reach(
      page,
      { choice: `${sel.microphoneButton}, ${sel.listenOnlyButton}`, check: sel.joinEchoTestButton },
      deadline,
      'the audio modal offered no way in',
    );
  }
  s.joining = false;
  if (at === 'joined') {
    // The client chose the audio. Only a microphone has the mute toggle; the
    // button that leaves listen-only can show next to it. The legacy
    // bridge's muted-microphone listen-only has the toggle too, so it passes
    // for a microphone here: a known limit.
    const got = (await page.$(`${sel.unmuteMicButton}, ${sel.muteMicButton}`)) ? 'microphone' : 'listen-only';
    if (got !== audio) throw new Refused(`the client joined with ${got} audio by itself, not ${audio}`);
    return;
  }
  if (audio === 'listen-only') {
    if (!(await page.$(sel.listenOnlyButton))) throw new Refused('the client offers no listen-only audio (LiveKit has none)');
    await click(page, sel.listenOnlyButton, deadline, 'the client did not let the user listen only');
  } else {
    if (await page.$(sel.microphoneButton)) {
      await click(page, sel.microphoneButton, deadline, 'the client did not let the user join with a microphone');
      // With the check skipped, that joined.
      s.joining = true;
      at = await reach(page, { check: sel.joinEchoTestButton }, deadline, 'the client neither offered its audio check nor joined');
      s.joining = false;
    }
    if (at !== 'joined') await click(page, sel.joinEchoTestButton, deadline, 'the audio check did not offer to join');
  }
  s.joining = true;
  await waitFor(page, inAudio, deadline, `the client did not join ${audio} audio`);
  s.joining = false;
}

async function setAudio(s, audio, deadline) {
  if (s.audio === audio) return;
  // Unknown until the client gets there: a move that fails can leave it
  // anywhere, even after its answer. leaveAudio looks before it acts.
  const was = s.audio;
  const joinLeft = was === 'unknown' && s.joining;
  s.audio = 'unknown';
  s.joining = false;
  // A join that ran out of time once the client took its modal away can
  // still be on its way: until the server reports the voice user, the
  // client looks as if it weren't in the audio. Leaving waits for it,
  // within the step's time; after a refusal, the next step doesn't, or a
  // join that failed outright would refuse every one. So a join that lands
  // later still, after two steps have failed, goes unseen: a known limit.
  if (joinLeft && audio === 'none' && !(await s.page.$(`${inAudio}, ${sel.audioModal}`))) {
    await waitFor(s.page, inAudio, deadline, 'the client did not end the join an earlier step left unfinished');
  }
  if (was !== 'none' || audio === 'none') await leaveAudio(s, deadline);
  if (audio !== 'none') await joinAudio(s, audio, deadline);
  s.audio = audio;
}

// open makes a session. gone aborts when the caller goes away: it never gets
// the session's id then, so the session is closed.
async function open(url, audio, deadline, gone) {
  // The browser has the step's time to start and to make the context and
  // its page; a context that comes too late, or whose page fails, is closed
  // without holding the answer up.
  const browser = await inTime(getBrowser(), deadline, 'the browser did not start');
  const making = browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'] });
  const context = await inTime(making, deadline, 'the browser did not make a context').catch((e) => {
    making.then((c) => c.close()).catch(() => {});
    throw e;
  });
  const page = await inTime(context.newPage(), deadline, 'the browser did not open a page').catch((e) => {
    context.close().catch(() => {});
    throw e;
  });
  const s = { context, page, audio: 'none', joining: false, opened: Date.now() };
  const id = randomUUID();
  sessions.set(id, s);
  // Closing the context ends the wait that's under way.
  gone.addEventListener('abort', () => close(id));
  try {
    if (gone.aborted) throw new Error('the caller went away');
    await page.goto(url, { timeout: remaining(deadline) }).catch((e) => {
      // A server that doesn't answer, or not with a page, refuses; a
      // browser that crashed is the service's.
      if (e instanceof errors.TimeoutError || /net::ERR_/.test(e.message)) {
        throw new Refused(`the join URL did not load: ${e.message.split('\n')[0]}`);
      }
      throw e;
    });
    await loaded(page, deadline);
    if (audio === 'none') await leaveAudio(s, deadline);
    else await joinAudio(s, audio, deadline);
  } catch (e) {
    // The runner gets no id for a join that failed, so it can't close it.
    await close(id);
    if (gone.aborted) throw new Refused('the caller went away');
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
  let v;
  try {
    v = text ? JSON.parse(text) : {};
  } catch {
    throw new BadRequest('the body is not JSON');
  }
  if (v === null || typeof v !== 'object') throw new BadRequest('the body is not a JSON object');
  return v;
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
      // A response that closes before it's all sent has lost its caller.
      const gone = new AbortController();
      res.once('close', () => {
        if (res.writableFinished) return;
        log('the caller went away');
        gone.abort();
      });
      return answer(200, await open(body.url, body.audio, deadlineOf(body), gone.signal));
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
  const b = await launch?.catch(() => undefined);
  await b?.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
