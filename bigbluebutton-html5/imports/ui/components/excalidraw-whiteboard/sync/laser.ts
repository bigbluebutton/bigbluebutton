/**
 * The laser pointer of the Excalidraw whiteboard, shared with the other users (L1-RESULTS.md).
 *
 * The writer's laser travels as a preview stream, so neither whiteboard server needs to know about it:
 * one stable element id per writer and page, 'bbb-slide-laser-<8 base36>'. The slide prefix keeps it out
 * of every scene: a client without the laser refuses any preview whose id starts with 'bbb-slide-'
 * before converting it (sync/preview-frame.ts acceptPreview), and this client hands it to the laser
 * receiver instead. A laser id never contains '/', a slide element id always does (its page id).
 *
 * Readers draw it with Excalidraw's own collaborator laser trail (updateScene({ collaborators })),
 * one collaborator per author as the server authenticated it (`by`), never per element id or field.
 *
 * Pure: clock, timers, animation frames and the outputs are given, so the rules are tested without a
 * browser (bbb-whiteboard-server/test/laser.test.ts).
 */
/* eslint-disable max-classes-per-file */

export const LASER_ID_PREFIX = 'bbb-slide-laser-';
/** A pointer sample is kept at most every LASER_SAMPLE_MS and only when it moved at least LASER_MIN_MOVE. */
export const LASER_SAMPLE_MS = 25;
export const LASER_MIN_MOVE = 0.5;
/**
 * preview-delta: the writer hands the client its laser at most every LASER_DELTA_INTERVAL_MS (5 a second,
 * the cadence a viewer gets anyway), and a stream is trimmed to its last LASER_HANDOFF_POINTS points past
 * LASER_MAX_POINTS (a keyframe of the same id restarts it). Small streams keep every keyframe small,
 * the trims and the client's own refresh keyframes alike: about 1.4 KB/s, 1.9 KB/s at worst, with a real
 * page id. The hand-off covers more than one viewer interval (8 points), so a viewer misses nothing
 * across a trim.
 */
export const LASER_DELTA_INTERVAL_MS = 200;
export const LASER_MAX_POINTS = 40;
export const LASER_HANDOFF_POINTS = 12;
/**
 * v1 previews: the whole element every LASER_LEGACY_INTERVAL_MS (at most 8 a second, about 2.8 KB/s with
 * a real page id), with its newest LASER_LEGACY_WINDOW points (5 new at 40 a second plus the overlap).
 */
export const LASER_LEGACY_INTERVAL_MS = 125;
export const LASER_LEGACY_WINDOW = 6;
/** A reader lets an author go after this long without a laser item (the server's stream timeout). */
export const LASER_IDLE_MS = 2000;
/** Points waiting to be drawn per author; the oldest go first. */
export const LASER_MAX_QUEUE = 60;
/** An author that comes back after a reset or an idle gap starts from its newest point only. */
export const LASER_RESUME_POINTS = 1;
/**
 * A collaborator leaves with its button up for this long before it is removed: Excalidraw ends a trail only
 * on a button up it sees in one of its frames, and stops drawing the trails of collaborators removed
 * altogether only while another one is left (LaserTrails.updateCollabTrails).
 */
export const LASER_RELEASE_MS = 100;
/** Excalidraw's own laser color (DEFAULT_LASER_COLOR), as the writer sees its trail. */
export const LASER_COLOR = 'red';

export type Point = [number, number];
export type Button = 'up' | 'down';

const q = (v: number) => Math.round(v * 10) / 10;

export const isLaserId = (id: unknown): boolean => typeof id === 'string' && id.startsWith(LASER_ID_PREFIX);

/**
 * The laser element a writer sends: a freedraw shape only for the servers' preview streams (numeric
 * points), with nothing a reader does not use (its color is the readers' LASER_COLOR): every byte counts
 * against the writer's budget, ten times a second on v1.
 */
export interface LaserWire {
  [key: string]: unknown;
  id: string;
  type: 'freedraw';
  version: number;
  x: number;
  y: number;
  points: Point[];
  customData: { laserSeq: number; laserPress: number; laserUp: boolean };
}

// ---------------------------------------------------------------------------------------------------
// Writer

export interface SenderDeps {
  now(): number;
  /** A new id suffix: 8 base36 characters. */
  randomId(): string;
  /** client.preview: in delta mode coalesced at the server's cadence by the client itself. */
  send(pageId: string, element: LaserWire): void;
  /** client.previewEnd (delta mode only: a v1 client has no stream to end). */
  end(pageId: string, id: string): void;
  /** Whether the socket was granted preview-delta. */
  deltaMode(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export class LaserSender {
  private id: string | null = null;

  private pageId: string | null = null;

  private press = 0;

  private pressed = false;

  private origin: Point = [0, 0];

  /** Absolute points of the press kept for the next message (delta: since the last trim; v1: the window). */
  private points: Point[] = [];

  /** Index in the press of points[0]. */
  private seq = 0;

  private lastKept: { at: number; p: Point } | null = null;

  private timer: unknown = null;

  private dirty = false;

  private streamOpen = false;

  private readonly deps: SenderDeps;

  constructor(deps: SenderDeps) {
    this.deps = deps;
  }

  /** The writer's laser id on the current page (null before the first press). */
  get laserId(): string | null {
    return this.id;
  }

  /** One pointer update while the laser tool is active (scene coordinates). */
  sample(pageId: string, x: number, y: number, button: Button): void {
    const now = this.deps.now();
    if (this.pageId !== null && this.pageId !== pageId) this.reset();
    if (button === 'down') {
      if (!this.pressed) {
        this.startPress(pageId, x, y, now);
        return;
      }
      const last = this.lastKept;
      const tooSoon = !!last && now - last.at < LASER_SAMPLE_MS;
      if (last && (tooSoon || Math.hypot(x - last.p[0], y - last.p[1]) < LASER_MIN_MOVE)) return;
      this.keep([x, y], now);
      this.changed(false);
      return;
    }
    if (!this.pressed) return;
    // The release: its sample is always kept, then the up state goes out at once.
    const last = this.lastKept;
    if (!last || last.p[0] !== x || last.p[1] !== y) this.keep([x, y], now);
    this.pressed = false;
    this.changed(true);
  }

  /** Ends the writer's stream (delta) and forgets its id: page swap, hidden tab, socket change, unmount. */
  reset(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
    if (this.streamOpen && this.id && this.pageId) this.deps.end(this.pageId, this.id);
    this.streamOpen = false;
    this.id = null;
    this.pageId = null;
    this.pressed = false;
    this.points = [];
    this.seq = 0;
    this.lastKept = null;
    this.dirty = false;
  }

  private startPress(pageId: string, x: number, y: number, now: number): void {
    if (this.id === null) this.id = `${LASER_ID_PREFIX}${this.deps.randomId()}`;
    this.pageId = pageId;
    this.press += 1;
    this.pressed = true;
    this.origin = [x, y];
    this.points = [];
    this.seq = 0;
    this.lastKept = null;
    this.keep([x, y], now);
    this.changed(false);
  }

  private keep(p: Point, now: number): void {
    this.points.push(p);
    this.lastKept = { at: now, p };
    if (this.deps.deltaMode()) {
      if (this.points.length > LASER_MAX_POINTS) {
        const drop = this.points.length - LASER_HANDOFF_POINTS;
        this.points = this.points.slice(drop);
        this.seq += drop;
      }
    } else if (this.points.length > LASER_LEGACY_WINDOW) {
      const drop = this.points.length - LASER_LEGACY_WINDOW;
      this.points = this.points.slice(drop);
      this.seq += drop;
    }
  }

  private element(up: boolean): LaserWire {
    const [ox, oy] = this.origin;
    return {
      id: this.id!,
      type: 'freedraw',
      version: 1,
      x: q(ox),
      y: q(oy),
      // In 1/10 of a scene unit, as preview-delta quantizes them: shorter v1 messages, same trail.
      points: this.points.map(([px, py]) => [q(px - ox), q(py - oy)] as Point),
      customData: { laserSeq: this.seq, laserPress: this.press, laserUp: up },
    };
  }

  private interval(): number {
    return this.deps.deltaMode() ? LASER_DELTA_INTERVAL_MS : LASER_LEGACY_INTERVAL_MS;
  }

  /** What changed goes out at once when nothing went for an interval, else at the next interval. */
  private changed(up: boolean): void {
    this.dirty = true;
    if (up) {
      if (this.timer !== null) this.deps.clearTimer(this.timer);
      this.timer = null;
      this.flush(true);
      if (this.streamOpen && this.deps.deltaMode()) this.deps.end(this.pageId!, this.id!);
      this.streamOpen = false;
      return;
    }
    if (this.timer === null) {
      this.flush(false);
      this.timer = this.deps.setTimer(() => this.tick(), this.interval());
    }
  }

  private tick(): void {
    this.timer = null;
    if (!this.dirty) return;
    this.flush(false);
    this.timer = this.deps.setTimer(() => this.tick(), this.interval());
  }

  private flush(up: boolean): void {
    if (!this.dirty || !this.id || !this.pageId) return;
    this.dirty = false;
    // preview-delta ends the stream for the release (the readers see its end): a changed field would cost
    // a keyframe of the whole stream, so laserUp is set only on v1, where nothing else tells the release.
    const delta = this.deps.deltaMode();
    this.deps.send(this.pageId, this.element(up && !delta));
    this.streamOpen = delta;
  }
}

// ---------------------------------------------------------------------------------------------------
// Readers

export interface Collaborator {
  pointer: { x: number; y: number; tool: 'laser'; renderCursor: false; laserColor: string };
  button: Button;
  id: string;
}

export interface ReceiverDeps {
  now(): number;
  raf(fn: () => void): unknown;
  cancelRaf(handle: unknown): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
  /** updateScene({ collaborators }) of Excalidraw. */
  publish(collaborators: Map<string, Collaborator>): void;
}

type QueueItem = { p: Point } | { brk: true };

interface Author {
  press: number;
  /** Next point index of the press not yet queued. */
  nextSeq: number;
  queue: QueueItem[];
  current: Point | null;
  button: Button;
  upPending: boolean;
  lastItemAt: number;
  idle: unknown;
  ids: Set<string>;
  /** Items whose first point came after the next one expected (points the writer or a tier skipped). */
  gaps: number;
}

export interface LaserReceiverState {
  generation: number;
  suspended: boolean;
  pageId: string | null;
  collaborators: { by: string; button: Button }[];
  queued: Record<string, number>;
  ids: Record<string, string[]>;
  gaps: Record<string, number>;
  pendingRaf: number;
  pendingTimers: number;
}

const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length >= 2
  && Number.isFinite(p[0]) && Number.isFinite(p[1]);

export class LaserReceiver {
  private generation = 0;

  private suspended = false;

  private pageId: string | null = null;

  private readonly authors = new Map<string, Author>();

  private rafHandle: unknown = null;

  private releaseTimer: unknown = null;

  private published = false;

  private readonly deps: ReceiverDeps;

  constructor(deps: ReceiverDeps) {
    this.deps = deps;
  }

  /** A laser element of another user, `by` as the server authenticated it. */
  receive(pageId: string, element: Record<string, unknown>, by: unknown): void {
    if (this.suspended || typeof by !== 'string' || by === '') return;
    if (this.pageId !== null && pageId !== this.pageId) return;
    if (!isLaserId(element?.id)) return;
    const custom = (element.customData ?? {}) as Record<string, unknown>;
    const seq = Number.isSafeInteger(custom.laserSeq) ? custom.laserSeq as number : 0;
    const press = Number.isSafeInteger(custom.laserPress) ? custom.laserPress as number : 0;
    const x = Number(element.x);
    const y = Number(element.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(element.points)) return;
    const points = (element.points as unknown[]).filter(isPoint).map(([px, py]) => [x + px, y + py] as Point);
    const now = this.deps.now();
    let st = this.authors.get(by);
    if (st && now - st.lastItemAt > LASER_IDLE_MS) {
      this.dropAuthor(by);
      st = undefined;
    }
    if (!st) {
      // New, or back after a reset or an idle gap: no backlog, only the newest point.
      st = {
        press,
        nextSeq: seq + points.length,
        queue: [],
        current: null,
        button: 'up',
        upPending: false,
        lastItemAt: now,
        idle: null,
        ids: new Set(),
        gaps: 0,
      };
      points.slice(-LASER_RESUME_POINTS).forEach((p) => st!.queue.push({ p }));
      this.authors.set(by, st);
    } else if (press !== st.press) {
      // A new press: the previous path ends, the new one starts with all its points.
      st.press = press;
      st.queue.push({ brk: true });
      points.forEach((p) => st!.queue.push({ p }));
      st.nextSeq = seq + points.length;
      st.upPending = false;
    } else {
      if (seq > st.nextSeq) st.gaps += 1;
      const from = Math.max(0, st.nextSeq - seq);
      points.slice(from).forEach((p) => st!.queue.push({ p }));
      st.nextSeq = Math.max(st.nextSeq, seq + points.length);
    }
    st.ids.add(element.id as string);
    while (st.queue.length > LASER_MAX_QUEUE) st.queue.shift();
    if (custom.laserUp === true) st.upPending = true;
    this.touch(by, now);
    this.schedule();
  }

  /** The end of a laser stream (preview-delta): the author's path ends once its points are drawn. */
  end(pageId: string, id: string, by: unknown): void {
    if (this.suspended || typeof by !== 'string' || by === '') return;
    if (this.pageId !== null && pageId !== this.pageId) return;
    if (!isLaserId(id)) return;
    const st = this.authors.get(by);
    if (!st) return;
    st.upPending = true;
    this.touch(by, this.deps.now());
    this.schedule();
  }

  /** Drops everything: animation frame, timers, queues and the collaborators shown. */
  reset(pageId?: string | null): void {
    this.generation += 1;
    if (pageId !== undefined) this.pageId = pageId;
    if (this.rafHandle !== null) this.deps.cancelRaf(this.rafHandle);
    this.rafHandle = null;
    if (this.releaseTimer !== null) this.deps.clearTimer(this.releaseTimer);
    this.releaseTimer = null;
    // The trails shown end (button up), then the collaborators go.
    const leaving = this.collaborators('up');
    this.authors.forEach((st) => { if (st.idle !== null) this.deps.clearTimer(st.idle); });
    this.authors.clear();
    this.published = false;
    if (!leaving.size) {
      this.deps.publish(new Map());
      return;
    }
    this.deps.publish(leaving);
    const { generation } = this;
    this.releaseTimer = this.deps.setTimer(() => {
      this.releaseTimer = null;
      if (generation !== this.generation) return;
      this.deps.publish(new Map());
    }, LASER_RELEASE_MS);
  }

  /** The tab is hidden: nothing is received until resume (which replays nothing). */
  suspend(): void {
    this.suspended = true;
  }

  resume(): void {
    this.suspended = false;
  }

  state(): LaserReceiverState {
    const queued: Record<string, number> = {};
    const ids: Record<string, string[]> = {};
    const gaps: Record<string, number> = {};
    let pendingTimers = 0;
    this.authors.forEach((st, by) => {
      queued[by] = st.queue.length;
      ids[by] = [...st.ids];
      gaps[by] = st.gaps;
      if (st.idle !== null) pendingTimers += 1;
    });
    return {
      generation: this.generation,
      suspended: this.suspended,
      pageId: this.pageId,
      collaborators: [...this.authors].filter(([, st]) => st.current).map(([by, st]) => ({ by, button: st.button })),
      queued,
      ids,
      gaps,
      pendingRaf: this.rafHandle === null ? 0 : 1,
      pendingTimers: pendingTimers + (this.releaseTimer === null ? 0 : 1),
    };
  }

  private touch(by: string, now: number): void {
    const st = this.authors.get(by);
    if (!st) return;
    st.lastItemAt = now;
    if (st.idle !== null) this.deps.clearTimer(st.idle);
    const { generation } = this;
    st.idle = this.deps.setTimer(() => {
      if (generation !== this.generation) return;
      st.idle = null;
      if (st.button === 'down') {
        // Silent while down (its end lost): the trail ends first, then the author goes.
        st.button = 'up';
        st.queue = [];
        st.upPending = false;
        this.publish();
        st.idle = this.deps.setTimer(() => {
          if (generation !== this.generation) return;
          st.idle = null;
          this.dropAuthor(by);
          this.publish();
        }, LASER_RELEASE_MS);
        return;
      }
      this.dropAuthor(by);
      this.publish();
    }, LASER_IDLE_MS);
  }

  private dropAuthor(by: string): void {
    const st = this.authors.get(by);
    if (st?.idle) this.deps.clearTimer(st.idle);
    this.authors.delete(by);
  }

  private schedule(): void {
    if (this.rafHandle !== null) return;
    const { generation } = this;
    this.rafHandle = this.deps.raf(() => {
      this.rafHandle = null;
      if (generation !== this.generation) return;
      this.frame();
    });
  }

  /** One animation frame: one queued point (or path break) per author, then the collaborators. */
  private frame(): void {
    let changed = false;
    let more = false;
    [...this.authors.keys()].forEach((by) => {
      const st = this.authors.get(by)!;
      const item = st.queue.shift();
      if (item) {
        if ('brk' in item) {
          if (st.button !== 'up') { st.button = 'up'; changed = true; }
        } else {
          st.current = item.p;
          st.button = 'down';
          changed = true;
        }
      } else if (st.upPending) {
        st.upPending = false;
        if (st.button !== 'up') { st.button = 'up'; changed = true; }
      }
      if (st.queue.length || st.upPending) more = true;
    });
    if (changed) this.publish();
    if (more) this.schedule();
  }

  /** The collaborators of the authors with a point shown; `button` overrides theirs. */
  private collaborators(button?: Button): Map<string, Collaborator> {
    const out = new Map<string, Collaborator>();
    this.authors.forEach((st, by) => {
      if (!st.current) return;
      out.set(by, {
        id: by,
        button: button ?? st.button,
        pointer: {
          x: st.current[0], y: st.current[1], tool: 'laser', renderCursor: false, laserColor: LASER_COLOR,
        },
      });
    });
    return out;
  }

  private publish(): void {
    const out = this.collaborators();
    if (!out.size && !this.published) return;
    this.published = out.size > 0;
    this.deps.publish(out);
  }
}

// ---------------------------------------------------------------------------------------------------
// Receive order (usePreviews): the page's guards first, then the laser marker, then everything else.

export interface RouteDeps {
  hidden(): boolean;
  shownPageId(): string | undefined;
  laser: {
    receive(pageId: string, element: Record<string, unknown>, by: unknown): void;
    end(pageId: string, id: string, by: unknown): void;
  };
}

/** A v1 preview: laser ones go to the laser receiver, the others to `other` (the scene path). */
export function routePreview<E extends { id: string }>(
  pageId: string,
  element: E,
  by: unknown,
  deps: RouteDeps,
  other: (element: E) => void,
): void {
  if (deps.hidden()) return;
  if (deps.shownPageId() !== pageId) return;
  if (isLaserId(element?.id)) {
    deps.laser.receive(pageId, element as unknown as Record<string, unknown>, by);
    return;
  }
  other(element);
}

/** A previews frame (preview-delta): its laser elements and ends to the laser receiver, the rest to `other`. */
export function routePreviewFrame<E extends { id: string }>(
  pageId: string,
  elements: E[],
  ended: string[],
  finished: string[],
  authors: Map<string, string> | undefined,
  deps: RouteDeps,
  other: (elements: E[], ended: string[], finished: string[]) => void,
): void {
  if (deps.hidden()) return;
  if (deps.shownPageId() !== pageId) return;
  const plain = elements.filter((el) => !isLaserId(el?.id));
  const laserEls = elements.filter((el) => isLaserId(el?.id));
  const laserEnded = ended.filter(isLaserId);
  laserEls.forEach((el) => deps.laser.receive(pageId, el as unknown as Record<string, unknown>, authors?.get(el.id)));
  laserEnded.forEach((id) => deps.laser.end(pageId, id, authors?.get(id)));
  const plainEnded = laserEnded.length ? ended.filter((id) => !isLaserId(id)) : ended;
  const plainFinished = laserEnded.length ? finished.filter((id) => !isLaserId(id)) : finished;
  if (plain.length || plainEnded.length) other(plain, plainEnded, plainFinished);
}
