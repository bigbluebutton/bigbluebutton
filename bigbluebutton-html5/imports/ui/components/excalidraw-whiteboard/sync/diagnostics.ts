/**
 * Diagnostics of the Excalidraw whiteboard client (D1), on only with public.excalidrawWhiteboard.diagnostics.
 * They measure where the visible board's main thread goes under load: the frames of the socket (bytes,
 * decode and inflate, queue depth), JSON.parse and the frame types, the coalescer's operations and scene
 * writes, the size of the scene, and, in React's profiling build only, the render durations of the board's
 * subtrees (ReactProfiling.tsx). Every second closes a window; every five seconds a summary of the last
 * five is logged and the performance entries of the timed spans are cleared.
 *
 * Pure: the clock, the interval, the logger, the published snapshot and the performance entries are given,
 * so the rules are tested without a browser (bbb-whiteboard-server/test/diagnostics.test.ts). With the flag
 * off createDiagnostics returns null and none of them is ever called.
 */
/* eslint-disable max-classes-per-file */
import type { ApplyObserver } from './scene-updates';

/** A frame as it arrived: a text frame, a 0x00 or 0x01 binary frame, or a binary frame that is an error. */
export type FrameKind = 'text' | 'json' | 'deflate' | 'invalid';

/**
 * What the diagnostics see of the queue (D1, public.excalidrawWhiteboard.diagnostics). Given only when
 * diagnostics are on; without it the queue reads no clock. At any moment the counts it gets satisfy
 * received = delivered + errored + discardedOnError + pendingFrames.
 */
export interface FrameObserver {
  now(): number;
  /** A frame accepted by push(); bytes are the characters of a text frame; depth counts it. */
  received(kind: FrameKind, bytes: number, depth: number): void;
  /** The UTF-8 decode of a 0x00 frame, or an inflate from its start to its result. */
  decoded(kind: 'json' | 'deflate', ms: number): void;
  /** A frame handed to deliver; depth is what is still queued. */
  delivered(depth: number): void;
  /** The frame whose decode or inflate failed, and the frames behind it that the failure cleared. */
  errored(discarded: number): void;
  /** A push after the failure: never received. */
  rejected(): void;
}

export interface DiagnosticsDeps {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  log(summary: DiagnosticsSummary): void;
  /** The latest snapshot (window.bbbWhiteboardDiagnostics in the browser); undefined removes it. */
  publish(snapshot: DiagnosticsSnapshot | undefined): void;
  measure(name: string, start: number, end: number): void;
  clearMeasures(name: string): void;
}

export interface Stat {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

/** Durations of React renders (ms): count, sum, p95 and max. */
export interface ReactDurations {
  n: number;
  sum: number;
  p95: number;
  max: number;
}

/** The phase React's <Profiler onRender> reports. */
export type ReactRenderPhase = 'mount' | 'update' | 'nested-update';

/**
 * One profiler id (a subtree of the board): its mount and update renders (actualDuration), how many of
 * them were mounts, the largest baseDuration (the subtree rendered without memoization), and the
 * nested updates (a render forced by a layout effect's setState) apart.
 */
export interface ReactRenderStat extends ReactDurations {
  mounts: number;
  baseMax: number;
  nested: ReactDurations;
}

export interface ReactRenders {
  /** Distinct commits (commitTime) in which any profiled subtree rendered. */
  commits: number;
  ids: Record<string, ReactRenderStat>;
}

/** The SceneUpdates counters (sync/scene-updates.ts, always on), read as running totals. */
export interface SceneCounters {
  frames: number;
  ops: number;
  previewsDropped: number;
  writes: number;
}

/** What the observer of the coalescer reports, counted here (the coalescer itself does not count it). */
interface ApplyCounts {
  scheduledWrites: number;
  flushNowCalls: number;
  flushNowWrites: number;
  opsThrew: number;
  noLiveScene: number;
}

export interface SceneDelta {
  scheduledFlushes: number;
  scheduledWrites: number;
  flushNowCalls: number;
  flushNowWrites: number;
  writes: number;
  ops: number;
  opsThrew: number;
  noLiveScene: number;
  previewsDropped: number;
}

export interface SceneTotals {
  elements: number;
  freedrawPoints: number;
  /** How long counting them took (outside the timed write). */
  sampleMs: number;
}

/** One window (a second) or the merge of several (a summary). */
export interface DiagnosticsWindow {
  frames: {
    received: number;
    bytes: number;
    delivered: number;
    depthMax: number;
    kinds: Record<FrameKind, number>;
  };
  decodeMs: Stat;
  inflateMs: Stat;
  parseMs: Stat;
  opsMs: Stat;
  writeMs: Stat;
  types: Record<string, number>;
  batchItems: Record<string, number>;
  scene: SceneDelta | null;
  totals: SceneTotals | null;
  /** Empty unless the client is React's profiling build (REACT_PROFILING=1). */
  react: ReactRenders;
}

export interface DiagnosticsSecond extends DiagnosticsWindow {
  at: number;
}

export interface GenerationCounts {
  id: number;
  closed: boolean;
  received: number;
  delivered: number;
  errored: number;
  discardedOnError: number;
  rejectedAfterError: number;
  /** Frames still in the queue (open generation); 0 once closed. */
  pending: number;
  /** Frames still in the queue when the socket was let go (closed generation). */
  abandoned: number;
  /** Deliveries or failures of this generation's frames after it was closed. */
  lateAfterClose: number;
}

export interface DiagnosticsSummary {
  at: number;
  seconds: number;
  window: DiagnosticsWindow;
  generation: GenerationCounts | null;
  closed: GenerationCounts[];
}

export interface DiagnosticsSnapshot {
  second: DiagnosticsSecond;
  summary: DiagnosticsSummary | null;
  generation: GenerationCounts | null;
  closed: GenerationCounts[];
}

export const SUMMARY_SECONDS = 5;
const WINDOW_MS = 1000;
const CLOSED_KEPT = 4;
const MEASURE_APPLY = 'excalidraw-whiteboard:diag:apply';
const MEASURE_WRITE = 'excalidraw-whiteboard:diag:write';

const round = (ms: number) => Math.round(ms * 1000) / 1000;

/** n, p50, p95 and max (nearest rank) of the samples. */
export function stat(samples: readonly number[]): Stat {
  if (!samples.length) {
    return {
      n: 0, p50: 0, p95: 0, max: 0,
    };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (q: number) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  return {
    n: sorted.length, p50: round(rank(0.5)), p95: round(rank(0.95)), max: round(sorted[sorted.length - 1]),
  };
}

/** n, sum, p95 (nearest rank) and max of React render durations. */
export function reactStat(samples: readonly number[]): ReactDurations {
  const { n, p95, max } = stat(samples);
  return {
    n, sum: round(samples.reduce((a, b) => a + b, 0)), p95, max,
  };
}

interface ReactSamples {
  renders: number[];
  nested: number[];
  mounts: number;
  baseMax: number;
}

interface Bucket {
  received: number;
  bytes: number;
  delivered: number;
  depthMax: number;
  kinds: Record<FrameKind, number>;
  decode: number[];
  inflate: number[];
  parse: number[];
  ops: number[];
  write: number[];
  types: Record<string, number>;
  batchItems: Record<string, number>;
  scene: SceneDelta | null;
  apply: ApplyCounts;
  react: Map<string, ReactSamples>;
  commits: Set<number>;
}

const emptyBucket = (): Bucket => ({
  received: 0,
  bytes: 0,
  delivered: 0,
  depthMax: 0,
  kinds: {
    text: 0, json: 0, deflate: 0, invalid: 0,
  },
  decode: [],
  inflate: [],
  parse: [],
  ops: [],
  write: [],
  types: {},
  batchItems: {},
  scene: null,
  apply: {
    scheduledWrites: 0, flushNowCalls: 0, flushNowWrites: 0, opsThrew: 0, noLiveScene: 0,
  },
  react: new Map(),
  commits: new Set(),
});

const reactSamplesOf = (b: Bucket, id: string): ReactSamples => {
  let r = b.react.get(id);
  if (!r) {
    r = {
      renders: [], nested: [], mounts: 0, baseMax: 0,
    };
    b.react.set(id, r);
  }
  return r;
};

function reactView(b: Bucket): ReactRenders {
  const ids: Record<string, ReactRenderStat> = {};
  b.react.forEach((r, id) => {
    ids[id] = {
      ...reactStat(r.renders), mounts: r.mounts, baseMax: round(r.baseMax), nested: reactStat(r.nested),
    };
  });
  return { commits: b.commits.size, ids };
}

const bump = (counts: Record<string, number>, key: string, by = 1) => {
  // eslint-disable-next-line no-param-reassign
  counts[key] = (counts[key] ?? 0) + by;
};

function sceneDelta(now: SceneCounters, before: SceneCounters, own: ApplyCounts): SceneDelta {
  return {
    scheduledFlushes: now.frames - before.frames,
    writes: now.writes - before.writes,
    ops: now.ops - before.ops,
    previewsDropped: now.previewsDropped - before.previewsDropped,
    ...own,
  };
}

function addScene(a: SceneDelta | null, b: SceneDelta | null): SceneDelta | null {
  if (!a) return b;
  if (!b) return a;
  const sum = { ...a };
  (Object.keys(sum) as (keyof SceneDelta)[]).forEach((k) => { sum[k] += b[k]; });
  return sum;
}

function view(b: Bucket, totals: SceneTotals | null): DiagnosticsWindow {
  return {
    frames: {
      received: b.received, bytes: b.bytes, delivered: b.delivered, depthMax: b.depthMax, kinds: { ...b.kinds },
    },
    decodeMs: stat(b.decode),
    inflateMs: stat(b.inflate),
    parseMs: stat(b.parse),
    opsMs: stat(b.ops),
    writeMs: stat(b.write),
    types: { ...b.types },
    batchItems: { ...b.batchItems },
    scene: b.scene,
    totals,
    react: reactView(b),
  };
}

function merge(buckets: readonly Bucket[]): Bucket {
  const m = emptyBucket();
  buckets.forEach((b) => {
    m.received += b.received;
    m.bytes += b.bytes;
    m.delivered += b.delivered;
    m.depthMax = Math.max(m.depthMax, b.depthMax);
    (Object.keys(b.kinds) as FrameKind[]).forEach((k) => { m.kinds[k] += b.kinds[k]; });
    m.decode.push(...b.decode);
    m.inflate.push(...b.inflate);
    m.parse.push(...b.parse);
    m.ops.push(...b.ops);
    m.write.push(...b.write);
    Object.entries(b.types).forEach(([k, v]) => bump(m.types, k, v));
    Object.entries(b.batchItems).forEach(([k, v]) => bump(m.batchItems, k, v));
    m.scene = addScene(m.scene, b.scene);
    b.react.forEach((r, id) => {
      const into = reactSamplesOf(m, id);
      into.renders.push(...r.renders);
      into.nested.push(...r.nested);
      into.mounts += r.mounts;
      into.baseMax = Math.max(into.baseMax, r.baseMax);
    });
    b.commits.forEach((t) => m.commits.add(t));
  });
  return m;
}

/**
 * The frame queue of one socket as the diagnostics see it. The client opens one per socket and closes it
 * when it lets that socket go: what the queue still held is then abandoned, and anything the old queue
 * finishes afterwards counts only as late here, never in the window of the socket that replaced it.
 */
export class FrameGeneration implements FrameObserver {
  private readonly c = {
    received: 0, delivered: 0, errored: 0, discardedOnError: 0, rejectedAfterError: 0, abandoned: 0, lateAfterClose: 0,
  };

  private closed = false;

  private pendingOf: () => number = () => 0;

  readonly id: number;

  private readonly owner: WhiteboardDiagnostics;

  constructor(id: number, owner: WhiteboardDiagnostics) {
    this.id = id;
    this.owner = owner;
  }

  /** The queue's pendingFrames, read for the counts. */
  attach(pending: () => number): void {
    this.pendingOf = pending;
  }

  now(): number {
    return this.owner.now();
  }

  received(kind: FrameKind, bytes: number, depth: number): void {
    if (this.closed) return;
    this.c.received += 1;
    this.owner.frameReceived(kind, bytes, depth);
  }

  decoded(kind: 'json' | 'deflate', ms: number): void {
    if (this.closed) return;
    this.owner.frameDecoded(kind, ms);
  }

  delivered(depth: number): void {
    if (this.closed) {
      this.c.lateAfterClose += 1;
      return;
    }
    this.c.delivered += 1;
    this.owner.frameDelivered(depth);
  }

  errored(discarded: number): void {
    if (this.closed) {
      this.c.lateAfterClose += 1;
      return;
    }
    this.c.errored += 1;
    this.c.discardedOnError += discarded;
  }

  rejected(): void {
    if (!this.closed) this.c.rejectedAfterError += 1;
  }

  close(): void {
    if (this.closed) return;
    this.c.abandoned = this.pendingOf();
    this.closed = true;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  counts(): GenerationCounts {
    return {
      id: this.id,
      closed: this.closed,
      ...this.c,
      pending: this.closed ? 0 : this.pendingOf(),
    };
  }
}

export class WhiteboardDiagnostics implements ApplyObserver {
  private running = false;

  private handle: unknown = null;

  private bucket = emptyBucket();

  private ring: Bucket[] = [];

  private ticks = 0;

  private lastSummary: DiagnosticsSummary | null = null;

  private totals: SceneTotals | null = null;

  private sceneOf: (() => SceneCounters) | null = null;

  private sceneBefore: SceneCounters | null = null;

  private nextGeneration = 1;

  private gens: FrameGeneration[] = [];

  private readonly deps: DiagnosticsDeps;

  constructor(deps: DiagnosticsDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    // The coalescer's counters from now on, so they cover the same applies as the observer's counts.
    if (this.sceneOf) this.sceneBefore = { ...this.sceneOf() };
    this.handle = this.deps.setInterval(() => this.tick(), WINDOW_MS);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.deps.clearInterval(this.handle);
    this.handle = null;
    this.clearEntries();
    this.deps.publish(undefined);
    this.bucket = emptyBucket();
    this.ring = [];
  }

  now(): number {
    return this.deps.now();
  }

  /** The SceneUpdates counters; each window gets what changed in it. */
  attachScene(counters: () => SceneCounters): void {
    this.sceneOf = counters;
    this.sceneBefore = { ...counters() };
  }

  /** A new socket: its frame queue gets this observer. */
  openGeneration(): FrameGeneration {
    const g = new FrameGeneration(this.nextGeneration, this);
    this.nextGeneration += 1;
    this.gens.push(g);
    const closed = this.gens.filter((x) => x.isClosed);
    if (closed.length > CLOSED_KEPT) {
      const drop = new Set(closed.slice(0, closed.length - CLOSED_KEPT));
      this.gens = this.gens.filter((x) => !drop.has(x));
    }
    return g;
  }

  /** Every generation kept (the last closed ones and the open one), oldest first. */
  generations(): GenerationCounts[] {
    return this.gens.map((g) => g.counts());
  }

  /** One JSON.parse of a delivered text; the frame's type and, for an envelope, its items' types. */
  parsed(ms: number, type: string, items?: readonly string[]): void {
    if (!this.running) return;
    this.bucket.parse.push(ms);
    bump(this.bucket.types, type);
    items?.forEach((t) => bump(this.bucket.batchItems, t));
  }

  /** ApplyObserver of the coalescer: the operations and the write of one apply, frame or flushNow. */
  applied(start: number, opsEnd: number, writeEnd: number | null, scheduled: boolean, threw: number): void {
    if (!this.running) return;
    const b = this.bucket;
    b.ops.push(opsEnd - start);
    b.apply.opsThrew += threw;
    this.deps.measure(MEASURE_APPLY, start, opsEnd);
    if (writeEnd === null) return;
    if (scheduled) b.apply.scheduledWrites += 1;
    else b.apply.flushNowWrites += 1;
    b.write.push(writeEnd - opsEnd);
    this.deps.measure(MEASURE_WRITE, opsEnd, writeEnd);
  }

  flushNowCalled(): void {
    if (this.running) this.bucket.apply.flushNowCalls += 1;
  }

  noLiveScene(): void {
    if (this.running) this.bucket.apply.noLiveScene += 1;
  }

  /** The sampled size of the scene: live elements and the points of the live freedraw strokes. */
  sceneTotals(elements: number, freedrawPoints: number, sampleMs: number): void {
    if (!this.running) return;
    this.totals = { elements, freedrawPoints, sampleMs };
  }

  /**
   * One <Profiler onRender> of a board subtree (only React's profiling build calls it). The durations and
   * the commit time are React's: no clock is read and no performance entry is made.
   */
  reactRendered(id: string, phase: ReactRenderPhase, actualMs: number, baseMs: number, commitTime: number): void {
    if (!this.running) return;
    const r = reactSamplesOf(this.bucket, id);
    if (phase === 'nested-update') r.nested.push(actualMs);
    else r.renders.push(actualMs);
    if (phase === 'mount') r.mounts += 1;
    r.baseMax = Math.max(r.baseMax, baseMs);
    this.bucket.commits.add(commitTime);
  }

  frameReceived(kind: FrameKind, bytes: number, depth: number): void {
    if (!this.running) return;
    const b = this.bucket;
    b.received += 1;
    b.bytes += bytes;
    b.kinds[kind] += 1;
    b.depthMax = Math.max(b.depthMax, depth);
  }

  frameDecoded(kind: 'json' | 'deflate', ms: number): void {
    if (!this.running) return;
    (kind === 'json' ? this.bucket.decode : this.bucket.inflate).push(ms);
  }

  frameDelivered(depth: number): void {
    if (!this.running) return;
    this.bucket.delivered += 1;
    this.bucket.depthMax = Math.max(this.bucket.depthMax, depth);
  }

  /** The end of a window (the interval); every SUMMARY_SECONDS windows, the summary. */
  tick(): void {
    if (!this.running) return;
    const at = this.deps.now();
    const b = this.bucket;
    if (this.sceneOf && this.sceneBefore) {
      const counters = { ...this.sceneOf() };
      b.scene = sceneDelta(counters, this.sceneBefore, b.apply);
      this.sceneBefore = counters;
    }
    this.bucket = emptyBucket();
    this.ring.push(b);
    this.ticks += 1;
    const open = this.gens.find((g) => !g.isClosed) ?? null;
    const generation = open ? open.counts() : null;
    const closed = this.gens.filter((g) => g.isClosed).map((g) => g.counts());
    if (this.ticks % SUMMARY_SECONDS === 0) {
      this.lastSummary = {
        at, seconds: this.ring.length, window: view(merge(this.ring), this.totals), generation, closed,
      };
      this.ring = [];
      this.deps.log(this.lastSummary);
      this.clearEntries();
    }
    this.deps.publish({
      second: { at, ...view(b, this.totals) }, summary: this.lastSummary, generation, closed,
    });
  }

  private clearEntries(): void {
    this.deps.clearMeasures(MEASURE_APPLY);
    this.deps.clearMeasures(MEASURE_WRITE);
  }
}

/** The diagnostics when the flag is on; with it off, null and nothing else. */
export function createDiagnostics(enabled: boolean, deps: DiagnosticsDeps): WhiteboardDiagnostics | null {
  return enabled ? new WhiteboardDiagnostics(deps) : null;
}
