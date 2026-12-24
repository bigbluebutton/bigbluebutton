import fs from 'fs';
import path from 'path';
import * as fc from 'fast-check';
import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import {
  decodeSegments, encodeSegments, findChange, replaceFrom, segmentsFrom,
} from './stroke';
import LiveStrokeSender from './sender';
import StrokePreview from './preview';

// Shared with liveStrokeStream_test.go. To rewrite it: WRITE_STROKE_CASES=1 npm run test:unit
const CASES = path.join(__dirname, '../../../../../../bbb-graphql-middleware/internal/streaming_server/testdata/strokes.json');

const point = fc.record({
  x: fc.integer({ min: -500, max: 500 }).map((n) => n / 100),
  y: fc.integer({ min: -500, max: 500 }).map((n) => n / 100),
  z: fc.constantFrom(0.5, 0.75),
});
const segment = fc.record({
  type: fc.constantFrom('free', 'straight'),
  points: fc.array(point, { minLength: 1, maxLength: 5 }),
});
// What the draw tool does to a stroke: adds points, moves the last one, starts a segment.
const edit = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('add'), points: fc.array(point, { minLength: 1, maxLength: 4 }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('move'), points: fc.tuple(point) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('segment'), segment }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('nothing') }) },
  // a line drawn with shift goes back and forth
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('back') }) },
);
const applyEdit = (segments, { kind, points, segment: added }) => {
  const last = segments[segments.length - 1];
  const others = segments.slice(0, -1);
  if (kind === 'add') return [...others, { ...last, points: [...last.points, ...points] }];
  if (kind === 'move') return [...others, { ...last, points: [...last.points.slice(0, -1), ...points] }];
  return kind === 'segment' ? [...segments, added] : segments;
};
const shapeOf = (segments) => ({
  id: 'shape:a',
  type: 'draw',
  x: 1,
  y: 2,
  rotation: 0,
  index: 'a1',
  opacity: 1,
  props: { color: 'red', size: 'm', segments },
});

describe('stroke updates', () => {
  it('turn any version into any other', async () => {
    const segments = fc.array(segment, { maxLength: 4 }).map(encodeSegments);
    await fc.assert(fc.property(segments, segments, (before, after) => {
      const from = findChange(before, after);
      expect(from ? replaceFrom(before, from, segmentsFrom(after, from)) : before).toEqual(after);
    }), { numRuns: 5000 });
  });

  it('keep the points exactly', async () => {
    await fc.assert(fc.property(fc.array(segment), (segments) => {
      expect(decodeSegments(encodeSegments(segments))).toEqual(segments.map((s) => ({
        ...s, points: s.points.map(({ x, y, z }) => ({ x: x + 0, y: y + 0, z })),
      })));
    }));
  });
});

describe('sender and preview', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const step = fc.record({
    edit,
    // what happens to a message sent during this step
    fate: fc.constantFrom(
      'ok', 'ok', 'ok', 'lost', 'arrives but reported lost', 'accepted but dropped on the way',
    ),
    latency: fc.constantFrom(0, 30, 200, 700),
    delay: fc.constantFrom(0, 0, 0, 40, 400),
    isRepeated: fc.boolean(),
  });

  it('never show a wrong stroke, and show the whole one once messages get through', async () => {
    const anyStart = fc.array(segment, { minLength: 1, maxLength: 2 });
    const anySteps = fc.array(step, { maxLength: 25 });
    await fc.assert(fc.property(anyStart, anySteps, async (start, steps) => {
      const versions = new Map(); // rev -> the stroke as it was when sent
      const preview = new StrokePreview();
      let segments = start;
      let previous = start;
      let network = { fate: 'ok', latency: 0, delay: 0 };
      const receive = (message) => {
        preview.receive(message);
        if (preview.rev) expect(preview.segments).toEqual(versions.get(preview.rev));
      };
      const sender = new LiveStrokeSender((message) => {
        const {
          fate, latency, delay, isRepeated,
        } = network;
        versions.set(message.rev, encodeSegments(segments));
        if (fate === 'ok' || fate.startsWith('arrives')) {
          setTimeout(() => receive(message), delay);
          if (isRepeated) setTimeout(() => receive(message), delay + 50);
        }
        return new Promise((resolve) => {
          setTimeout(() => resolve(fate === 'ok' || fate.startsWith('accepted')), latency);
        });
      }, 100);
      sender.isSupported = true;

      sender.update(shapeOf(segments));
      for (let i = 0; i < steps.length; i += 1) {
        network = steps[i];
        sender.failures = 0;
        const isBack = steps[i].edit.kind === 'back';
        const changed = isBack ? previous : applyEdit(segments, steps[i].edit);
        previous = segments;
        segments = changed;
        sender.update(shapeOf(segments));
        // eslint-disable-next-line no-await-in-loop
        await vi.advanceTimersByTimeAsync(100);
      }
      // A message dropped after the server took it leaves a gap that only the saved stroke fills.
      const hasGap = steps.some(({ fate }) => fate.startsWith('accepted'));
      network = { fate: 'ok', latency: 0, delay: 0 };
      sender.failures = 0;
      await vi.advanceTimersByTimeAsync(5000);
      if (!hasGap) expect(preview.segments).toEqual(encodeSegments(segments));
      sender.finish('ended');
    }), { numRuns: 1500 });
  });

  it('sends each point once on a good connection', async () => {
    const sent = [];
    const send = async (message) => { sent.push(message); return true; };
    const sender = new LiveStrokeSender(send, 100);
    const points = [];
    for (let i = 0; i < 300; i += 1) {
      points.push({ x: i, y: 0, z: 0.5 });
      sender.update(shapeOf([{ type: 'free', points: [...points] }]));
      // eslint-disable-next-line no-await-in-loop
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(100);
    const count = sent
      .flatMap(({ segments }) => segments)
      .reduce((n, { points: values }) => n + values.length / 3, 0);
    expect(count).toBe(300);
    expect(sent.length).toBeLessThan(35);
  });

  it('gives up on a server that does not know live strokes', async () => {
    const send = vi.fn(async () => { throw new Error('unknown'); });
    const sender = new LiveStrokeSender(send, 100);
    sender.update(shapeOf([{ type: 'free', points: [{ x: 0, y: 0, z: 0.5 }] }]));
    await vi.advanceTimersByTimeAsync(20000);
    expect(send).toHaveBeenCalledTimes(5);
    sender.update({ ...shapeOf([]), id: 'shape:b' });
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('matches the cases the middleware is tested with', async () => {
    if (process.env.WRITE_STROKE_CASES) {
      const strokes = await fc.sample(
        fc.tuple(segment, fc.array(edit, { minLength: 3, maxLength: 8 })), { seed: 3, numRuns: 40 },
      );
      const cases = [];
      for (let i = 0; i < strokes.length; i += 1) {
        const messages = [];
        const sender = new LiveStrokeSender(async (message) => {
          messages.push(message);
          return true;
        }, 100);
        let segments = [strokes[i][0]];
        sender.update(shapeOf(segments));
        for (let j = 0; j < strokes[i][1].length; j += 1) {
          segments = applyEdit(segments, strokes[i][1][j]);
          sender.update(shapeOf(segments));
          // eslint-disable-next-line no-await-in-loop
          await vi.advanceTimersByTimeAsync(100);
        }
        cases.push({ messages, segments: encodeSegments(segments) });
      }
      fs.mkdirSync(path.dirname(CASES), { recursive: true });
      fs.writeFileSync(CASES, `${JSON.stringify(cases)}\n`);
    }
    const cases = JSON.parse(fs.readFileSync(CASES, 'utf8'));
    expect(cases.length).toBeGreaterThan(30);
    cases.forEach(({ messages, segments }) => {
      const preview = new StrokePreview();
      messages.forEach((message) => preview.receive(message));
      expect(preview.segments).toEqual(segments);
    });
  });

  it('withdraws a stroke that is deleted before it was saved', () => {
    const sent = [];
    const send = async (message) => { sent.push(message); return true; };
    const sender = new LiveStrokeSender(send, 100);
    const segments = [{ type: 'free', points: [{ x: 1, y: 1 }] }];
    const shape = (id) => ({ id, type: 'draw', props: { segments } });
    sender.update(shape('shape:a'));
    sender.finish('ended');
    sender.removed('shape:other');
    sender.removed('shape:a');
    sender.removed('shape:a');
    sender.update(shape('shape:b'));
    sender.removed('shape:b');
    expect(sent.map(({ id, state }) => [id, state])).toEqual([
      ['shape:a', undefined], ['shape:a', 'ended'], ['shape:a', 'cancelled'],
      ['shape:b', undefined], ['shape:b', 'cancelled'],
    ]);
    expect(sent.map(({ rev }) => rev)).toEqual([1, 2, 3, 4, 5]);
  });

  it('stops during a stroke when it is no longer allowed, and starts again', async () => {
    const sent = [];
    const send = async (message) => { sent.push(message); return true; };
    const sender = new LiveStrokeSender(send, 100);
    const preview = new StrokePreview();
    const long = (n) => shapeOf([{
      type: 'free', points: Array.from({ length: n }, (_, x) => ({ x, y: 0, z: 0.5 })),
    }]);
    sender.update(long(2));
    sender.setAllowed(false);
    expect(sender.isDrawing(long(2).id)).toBe(false); // so it is saved as without live strokes
    sender.update(long(5));
    await vi.advanceTimersByTimeAsync(5000);
    sender.finish('ended');
    expect(sent.map(({ state }) => state)).toEqual([undefined, 'ended']);

    sender.setAllowed(true);
    sender.update(long(8));
    expect(sent[2].base).toBe(0); // complete: nobody has the points in between
    preview.receive(sent[0]);
    preview.receive(sent[2]);
    expect(preview.segments).toEqual(encodeSegments(long(8).props.segments));
    sender.finish('ended');
  });
});
