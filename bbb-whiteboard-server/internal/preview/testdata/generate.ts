// Generates streams.json: scenarios run against the Node server's PagePreviews (src/preview/streams.ts
// at the M6 tip), every result recorded as the Node code gives it, so element_test.go can check the
// Go port byte for byte. It ran from the Node server's folder (tsx resolved there), which held the
// name bbb-whiteboard-server before this Go server replaced it and is no longer in the tree:
//
//   cd <Node server> && node --import tsx <this file>
//
// Every element and set is recorded as JSON.stringify gives it (the text the gateway hands the Go
// hub after jstext.Stringify), so the Go side feeds exactly these bytes to ParseElement and
// ParseMembers.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { K_HOLD_DRAINS, PagePreviews } from '../../../../bbb-whiteboard-server/src/preview/streams';
import { encodeDeltas, decodeDeltas } from '../../../../bbb-whiteboard-server/src/preview/codec';
import { previewItemsFrame } from '../../../../bbb-whiteboard-server/src/frames';

type Point = [number, number];
type Op = Record<string, unknown>;

const T0 = 1_700_000_000_000;

function freedraw(id: string, points: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> & { id: string } {
  return {
    id, type: 'freedraw', x: 100, y: 200, width: 10, height: 10, angle: 0, strokeColor: '#1e1e1e', opacity: 100,
    version: 1, versionNonce: 1, isDeleted: false, index: 'a1', points, pressures: [], simulatePressure: true, ...extra,
  };
}

/** One scenario: a page with options, a list of ops, each with the result the Node code gave. */
class Scenario {
  readonly ops: Op[] = [];

  readonly page: PagePreviews<string>;

  constructor(readonly name: string, readonly opts: { maxBytesPerStreamPerSecond: number; timeoutMs: number; maxStreamBytes?: number }) {
    this.page = new PagePreviews<string>(opts);
  }

  keyframe(element: Record<string, unknown> & { id: string }, by: string, now: number, tag = `tag-${by}`): { s: number; restarted: boolean } {
    const text = JSON.stringify(element);
    const r = this.page.keyframe(element, by, now, tag, text);
    this.ops.push({ op: 'keyframe', element: text, by, now, tag, result: r });
    return r;
  }

  delta(id: string, from: number, pts: number[], now: number, bytes = JSON.stringify(pts).length): string {
    const r = this.page.delta(id, from, pts, bytes, now);
    this.ops.push({ op: 'delta', id, from, pts, bytes, now, result: r });
    return r;
  }

  /** Sends the points of `next` as one delta from the stream's count. */
  send(id: string, have: Point[], next: Point[], now: number): Point[] {
    const pts = encodeDeltas([...have, ...next], have.length);
    this.delta(id, have.length, pts, now);
    return decodeDeltas(have, pts);
  }

  set(id: string, fields: Record<string, unknown>, now: number): string {
    const text = JSON.stringify(fields);
    const r = this.page.set(id, fields, now);
    this.ops.push({ op: 'set', id, fields: text, now, result: r });
    return r;
  }

  end(id: string, now: number, discard?: boolean, openedBy?: number): number | null {
    const r = this.page.end(id, now, discard, openedBy);
    this.ops.push({ op: 'end', id, now, discard: discard ?? false, openedBy: openedBy ?? 0, result: r });
    return r;
  }

  sweep(now: number): number[] {
    const r = this.page.sweep(now);
    this.ops.push({ op: 'sweep', now, result: r });
    return r;
  }

  tick(): void {
    const r = this.page.tick();
    this.ops.push({ op: 'tick', result: { delta: r.delta.map(itemOf), legacy: r.legacy.map(legacyOf) } });
  }

  keyframeItems(only?: number[], asSent = false): void {
    const r = this.page.keyframeItems(only, asSent);
    this.ops.push({ op: 'keyframeItems', only: only ?? null, asSent, result: r.map(itemOf) });
  }

  tierTick(tier: 'editor' | 'viewer', k: number): void {
    const r = this.page.tierTick(tier, k);
    this.ops.push({
      op: 'tierTick', tier, k, result: {
        delta: r.delta.map(itemOf), legacy: r.legacy.map(legacyOf), entered: r.entered, inK: r.inK, capped: r.capped,
      },
    });
  }

  tierKeyframeItems(tier: 'editor' | 'viewer', only?: number[]): void {
    const r = this.page.tierKeyframeItems(tier, only);
    this.ops.push({ op: 'tierKeyframeItems', tier, only: only ?? null, result: r.map(itemOf) });
  }

  dirtyFor(tier: 'editor' | 'viewer'): void {
    this.ops.push({ op: 'dirtyFor', tier, result: this.page.dirtyFor(tier) });
  }

  state(): void {
    const by = new Map<string, number>();
    this.page.countBy((tag) => tag ?? 'none', by);
    this.ops.push({
      op: 'state', result: { size: this.page.size, handles: [...this.page.handles()].sort((a, b) => a - b), countBy: Object.fromEntries([...by].sort()) },
    });
  }

  get(id: string): void {
    const r = this.page.get(id);
    this.ops.push({ op: 'get', id, result: r ? { s: r.s, by: r.by, tag: r.tag } : null });
  }
}

const itemOf = (i: { s: number; by: string; tag: string | undefined; kind: string; reason?: string; text: string }) => ({
  s: i.s, by: i.by, tag: i.tag ?? '', kind: i.kind, reason: i.reason ?? '', text: i.text,
});
const legacyOf = (i: { s: number; by: string; tag: string | undefined; text: string }) => ({
  s: i.s, by: i.by, tag: i.tag ?? '', text: i.text,
});

const OPTS = { maxBytesPerStreamPerSecond: 4096, timeoutMs: 2000 };
const scenarios: Scenario[] = [];

{
  // M3: open, drain, deltas and sets in one tick, keyframes for one reader, end, a new stream of the same id.
  const s = new Scenario('m3 basic', OPTS);
  const base: Point[] = [[0, 0], [1.26, 2.34], [2.5, 3.5]];
  s.keyframe(freedraw('a', base), 'writer', T0);
  s.keyframe(freedraw('b', [[0, 0]], { strokeWidth: 2, roughness: 0, seed: 12345 }), 'writer2', T0 + 1);
  s.state();
  s.get('a');
  s.get('zzz');
  s.tick();
  s.tick();
  let have = s.send('a', base, [[3.04, 4.96], [4.4, 5.5]], T0 + 10);
  have = s.send('a', have, [[5.55, 6.66]], T0 + 20);
  s.set('a', { strokeColor: '#00ff00', x: 101.5 }, T0 + 30);
  s.set('a', { x: 7, text: 'hé "quoted" \\  ' }, T0 + 31);
  s.keyframeItems();
  s.keyframeItems(undefined, true);
  s.tick();
  s.keyframeItems([1, 2, 99], true);
  s.end('b', T0 + 40);
  s.end('b', T0 + 41);
  s.delta('b', 1, [10, 10], T0 + 42);
  s.keyframe(freedraw('b', [[0, 0], [1, 1]]), 'writer2', T0 + 43);
  s.tick();
  s.state();
  s.tick();
  scenarios.push(s);
}

{
  // A restart: same handle, the keyframe's points replace the old ones; reason fields after a drain.
  const s = new Scenario('restart', OPTS);
  const first: Point[] = [[0, 0], [1, 1], [2, 2]];
  s.keyframe(freedraw('a', first), 'writer', T0);
  s.send('a', first, [[3, 3]], T0 + 10);
  s.tick();
  const again: Point[] = [[0, 0], [5, 5]];
  s.keyframe(freedraw('a', again), 'writer', T0 + 20);
  s.delta('a', 4, [10, 10], T0 + 30, 7);
  s.send('a', again, [[6, 6]], T0 + 40);
  s.tick();
  // A restart before the start was drained stays a start.
  s.keyframe(freedraw('c', [[0, 0]]), 'writer', T0 + 50);
  s.keyframe(freedraw('c', [[0, 0], [9, 9]]), 'writer', T0 + 51);
  s.tick();
  scenarios.push(s);
}

{
  // Delta order: a repeat, a gap, from 0 on a stream with points, an unknown id.
  const s = new Scenario('delta order', OPTS);
  const points: Point[] = [[0, 0], [1, 1], [2, 2]];
  s.delta('a', 0, [0, 0], T0, 5);
  s.keyframe(freedraw('a', points), 'writer', T0);
  s.delta('a', 2, [10, 10], T0 + 1, 7);
  s.delta('a', 4, [10, 10], T0 + 2, 7);
  s.delta('a', 0, [0, 0], T0 + 3, 5);
  s.delta('b', 3, [10, 10], T0 + 4, 7);
  const have = s.send('a', points, [[3, 3], [4, 4]], T0 + 5);
  s.delta('a', 3, [10, 10, 10, 10], T0 + 6, 13);
  s.send('a', have, [[5, 5]], T0 + 7);
  s.tick();
  scenarios.push(s);
}

{
  // Bytes per stream per second: the stream ends (bytes-rate), later deltas are unknown.
  const s = new Scenario('bytes rate', { ...OPTS, maxBytesPerStreamPerSecond: 100 });
  s.keyframe(freedraw('a', [[0, 0]]), 'writer', T0);
  s.keyframe(freedraw('b', [[0, 0]]), 'writer2', T0);
  s.tick();
  s.delta('a', 1, [10, 10], T0 + 10, 60);
  s.delta('b', 1, [10, 10], T0 + 10, 60);
  s.delta('a', 2, [10, 10], T0 + 100, 60);
  s.state();
  s.delta('a', 3, [10, 10], T0 + 110, 5);
  s.end('a', T0 + 120);
  s.tick();
  s.keyframe(freedraw('a', [[0, 0]]), 'writer', T0 + 200);
  s.delta('a', 1, [10, 10], T0 + 210, 60);
  s.delta('b', 2, [10, 10], T0 + 1500, 60);
  s.delta('b', 3, [10, 10], T0 + 3000, 60);
  s.state();
  s.tick();
  scenarios.push(s);
}

{
  // Set: the whitelist, the types, all or nothing; the merged set keeps a known key in place.
  const s = new Scenario('set', OPTS);
  s.set('a', { x: 1 }, T0);
  s.keyframe(freedraw('a', [[0, 0], [1, 1]]), 'writer', T0);
  s.tick();
  s.set('a', {
    x: 5, y: 6, width: 7, height: 8, angle: 0.5, text: 'hi', strokeColor: '#ff0000', opacity: 50,
  }, T0 + 10);
  s.set('a', { points: [[0, 0]] }, T0 + 20);
  s.set('a', { type: 'rectangle' }, T0 + 30);
  s.set('a', { id: 'b' }, T0 + 40);
  s.set('a', { x: 9, isDeleted: true }, T0 + 50);
  s.set('a', { x: 'abc' }, T0 + 51);
  s.set('a', { text: { a: 1 } }, T0 + 52);
  s.set('a', { strokeColor: 5 }, T0 + 53);
  s.set('a', { x: 1, y: 'no' }, T0 + 54);
  s.set('a', {}, T0 + 55);
  s.set('a', { opacity: 1e21, angle: -0 }, T0 + 56);
  s.set('a', { y: 60 }, T0 + 57);
  s.tick();
  s.delta('a', 2, [10, 10], T0 + 60, 7);
  s.tick();
  scenarios.push(s);
}

{
  // Ends: once, nothing after; sweep by timeout; an ended stream's end before a new stream of the same id.
  const s = new Scenario('end and sweep', { ...OPTS, timeoutMs: 2000 });
  s.end('a', T0);
  s.keyframe(freedraw('a', [[0, 0]]), 'writer', T0);
  s.keyframe(freedraw('b', [[0, 0]]), 'writer', T0);
  s.keyframe(freedraw('c', [[0, 0]]), 'writer', T0);
  s.tick();
  s.end('b', T0 + 10);
  s.end('b', T0 + 11);
  s.delta('b', 1, [10, 10], T0 + 12, 7);
  s.tick();
  s.tick();
  s.sweep(T0 + 1999);
  s.delta('a', 1, [10, 10], T0 + 1500, 7);
  s.sweep(T0 + 2001);
  s.state();
  s.end('c', T0 + 2002);
  s.sweep(T0 + 3400);
  s.sweep(T0 + 3501);
  s.state();
  s.tick();
  // An end and a new stream of the same id in one tick: the end first.
  s.keyframe(freedraw('x', [[0, 0]]), 'writer', T0 + 4000);
  s.tick();
  s.end('x', T0 + 4001);
  s.keyframe(freedraw('x', [[0, 0]]), 'writer', T0 + 4002);
  s.tick();
  // End with discard: nothing of the stream's pending items, the end only.
  s.keyframe(freedraw('y', [[0, 0]]), 'writer', T0 + 5000);
  s.tick();
  s.send('y', [[0, 0]], [[1, 1]], T0 + 5001);
  s.end('y', T0 + 5002, true);
  s.tick();
  // openedBy: a stream restarted after the commit arrived goes on.
  s.keyframe(freedraw('z', [[0, 0]]), 'writer', T0 + 6000);
  s.end('z', T0 + 6050, true, T0 + 6020);
  s.keyframe(freedraw('w', [[0, 0]]), 'writer', T0 + 6000);
  s.keyframe(freedraw('w', [[0, 0]]), 'writer', T0 + 6030);
  s.end('w', T0 + 6050, true, T0 + 6020);
  s.state();
  s.end('w', T0 + 6050, true);
  s.tick();
  scenarios.push(s);
}

{
  // A stream whose element grows past maxStreamBytes ends (too-large).
  const s = new Scenario('too large', { ...OPTS, maxBytesPerStreamPerSecond: 1e9, maxStreamBytes: 2000 });
  let have: Point[] = [[0, 0]];
  s.keyframe(freedraw('a', have), 'writer', T0);
  s.tick();
  let result = 'ok';
  let n = 0;
  while (result === 'ok' && n < 1000) {
    const next: Point[] = Array.from({ length: 10 }, (_, i) => [have.length + i + 0.5, have.length + i + 0.5]);
    const pts = encodeDeltas([...have, ...next], have.length);
    result = s.delta('a', have.length, pts, T0 + n);
    if (result === 'ok') have = decodeDeltas(have, pts);
    n += 1;
  }
  s.state();
  s.tick();
  s.tick();
  scenarios.push(s);
}

{
  // Elements that are not freedraws: no points, points that are not pairs of numbers, odd keys.
  const s = new Scenario('non numeric', OPTS);
  s.keyframe({ id: 'r', type: 'rectangle', x: 1, y: 2, width: 3, height: 4 }, 'writer', T0);
  s.keyframe({ id: 'bad', type: 'freedraw', points: [[0, 0], ['x', 1]] }, 'writer', T0);
  s.keyframe({ id: 'bad2', type: 'freedraw', points: 'nope' }, 'writer', T0);
  s.keyframe({ id: 'empty', type: 'freedraw', points: [] }, 'writer', T0);
  s.keyframe({ id: 'odd', '1': 'first', 'b': [1, 2.5, -0, 1e21, 1e-7], 'a': { nested: null, t: true }, 'ü': 'ñ 😀 \u0007' }, 'writer', T0);
  s.tick();
  s.delta('r', 0, [10, 10], T0 + 1, 7);
  s.delta('bad', 2, [10, 10], T0 + 1, 7);
  s.delta('bad2', 0, [10, 10], T0 + 1, 7);
  s.delta('empty', 0, [10, 10, 20, 20], T0 + 1, 13);
  s.set('r', { x: 10 }, T0 + 2);
  s.set('bad', { x: 10 }, T0 + 2);
  s.tick();
  s.keyframeItems();
  s.keyframeItems(undefined, true);
  scenarios.push(s);
}

{
  // keyframeItems asSent: the element as the last drain left it, so the next tick's delta continues it.
  const s = new Scenario('as sent', OPTS);
  const base: Point[] = [[0, 0], [1, 1]];
  s.keyframe(freedraw('a', base), 'writer', T0);
  s.tick();
  let have = s.send('a', base, [[2, 2]], T0 + 10);
  s.tick();
  have = s.send('a', have, [[3, 3]], T0 + 20);
  s.keyframeItems(undefined, true);
  s.keyframeItems(undefined, false);
  s.tick();
  s.keyframe(freedraw('b', [[0, 0]]), 'writer', T0 + 30);
  s.send('b', [[0, 0]], [[1, 1]], T0 + 31);
  s.keyframeItems([2], true);
  s.keyframeItems([2], false);
  s.tick();
  scenarios.push(s);
}

{
  // M4: a cursor per tier, ends per tier, K per tier (sticky), entering keyframes, a viewer drained every fourth tick.
  const s = new Scenario('m4 tiers', OPTS);
  const base: Point[] = [[0, 0], [1, 1]];
  s.keyframe(freedraw('a', base), 'writer', T0);
  s.dirtyFor('editor');
  s.dirtyFor('viewer');
  s.tierTick('editor', 8);
  s.dirtyFor('editor');
  s.dirtyFor('viewer');
  s.tierTick('editor', 8);
  s.tierTick('viewer', 8);
  s.tierTick('viewer', 8);
  let have = s.send('a', base, [[2, 2]], T0 + 10);
  s.tierTick('editor', 8);
  s.tierTick('viewer', 8);
  s.tierTick('editor', 8);
  s.keyframe(freedraw('b', [[0, 0]]), 'writer', T0 + 20);
  s.tierTick('editor', 8);
  s.tierTick('viewer', 8);
  s.end('a', T0 + 30);
  s.tierTick('editor', 8);
  s.tierTick('editor', 8);
  s.tierTick('viewer', 8);
  s.tierTick('viewer', 8);
  s.state();
  // The viewer drained every fourth tick gets the points of the four ticks in one item.
  have = [[0, 0]];
  const chunks: Point[][] = [[[2, 2]], [[3, 3], [4, 4]], [[5, 5]], [[6, 6], [7, 7]]];
  for (const [tick, chunk] of chunks.entries()) {
    have = s.send('b', have, chunk, T0 + 100 + 10 * (tick + 1));
    s.tierTick('editor', 16);
  }
  s.tierTick('viewer', 8);
  s.tierTick('viewer', 8);
  s.tierKeyframeItems('editor');
  s.tierKeyframeItems('viewer');
  s.tierKeyframeItems('viewer', [2, 99]);
  scenarios.push(s);
}

{
  // M4: K per tier, sticky: the members with input keep their slots, the open ones go to the most
  // recent by last input, ties by the smaller handle; the others send nothing (capped).
  const s = new Scenario('m4 sticky k', OPTS);
  for (const id of ['a', 'b', 'c', 'd']) s.keyframe(freedraw(id, [[0, 0]]), 'writer', T0);
  s.tierTick('editor', 2);
  s.tierTick('viewer', 8);
  for (let i = 0; i < K_HOLD_DRAINS - 1; i += 1) s.tierTick('editor', 2);
  s.send('d', [[0, 0]], [[1, 1]], T0 + 10);
  s.send('a', [[0, 0]], [[1, 1]], T0 + 20);
  s.send('c', [[0, 0]], [[1, 1]], T0 + 30);
  s.tierTick('editor', 2);
  s.tierTick('viewer', 8);
  const cd: Point[] = decodeDeltas([[0, 0]], encodeDeltas([[0, 0], [1, 1]], 1));
  s.send('c', cd, [[2, 2]], T0 + 40);
  s.send('d', cd, [[2, 2]], T0 + 50);
  s.tierTick('editor', 2);
  s.tierKeyframeItems('editor');
  s.tierKeyframeItems('viewer');
  // An out-of-order delta or a rejected set does not make a stream the most recent.
  s.tierTick('editor', 1);
  for (let i = 0; i < K_HOLD_DRAINS; i += 1) s.tierTick('editor', 1);
  s.send('b', [[0, 0]], [[1, 1]], T0 + 60);
  s.delta('a', 5, [10, 10], T0 + 70, 4);
  s.set('c', { points: [] }, T0 + 80);
  s.tierTick('editor', 1);
  s.sweep(T0 + 2001 + 80);
  s.state();
  s.tierTick('editor', 1);
  s.tierTick('viewer', 8);
  scenarios.push(s);
}

{
  // M4: the M3 drain happened before the tiers: what the shared cursor held is in the points, the
  // cursors start with a keyframe; ended streams of the M3 time reach each tier.
  const s = new Scenario('m4 after m3', OPTS);
  s.keyframe(freedraw('a', [[0, 0]]), 'writer', T0);
  s.keyframe(freedraw('b', [[0, 0]]), 'writer2', T0);
  s.tick();
  s.send('a', [[0, 0]], [[1, 1]], T0 + 10);
  s.end('b', T0 + 11);
  s.tierTick('editor', 8);
  s.tierTick('viewer', 8);
  s.tierTick('editor', 8);
  scenarios.push(s);
}

const frames = [
  { pageId: 'pres-1/1', items: ['{"s":1,"end":1}', '{"s":2,"from":0,"pts":[0,0]}'] },
  { pageId: 'a"b\\c/  日本 😀', items: [] },
  { pageId: 'p', items: ['{"by":"w","element":{"id":"x"}}'] },
];
const legacy = [
  { by: 'writer', element: '{"id":"x","type":"freedraw","points":[[0,0],[1.3,2.3]]}' },
  { by: 'Zoë "q" \\ 😀', element: '{"id":"é"}' },
];

const out = {
  generated: 'internal/preview/testdata/generate.ts against the Node server\'s src/preview/streams.ts',
  kHoldDrains: K_HOLD_DRAINS,
  scenarios: scenarios.map((s) => ({ name: s.name, opts: s.opts, ops: s.ops })),
  itemsFrames: frames.map((f) => ({ ...f, text: previewItemsFrame(f.pageId, f.items) })),
  legacyTexts: legacy.map((l) => ({ ...l, text: `{"by":${JSON.stringify(l.by)},"element":${l.element}}` })),
};
const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, 'streams.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(`${scenarios.length} scenarios, ${scenarios.reduce((n, s) => n + s.ops.length, 0)} ops`);
