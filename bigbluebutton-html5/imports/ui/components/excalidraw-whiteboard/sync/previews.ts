// Incremental previews (docs/whiteboard-excalidraw/scale/M3-SPEC.md sections 1 and 2): the point
// codec of the writer and the stream table of the reader. Pure code, no clock: time is an argument.
// A stream is one in-progress element of a page, known by the integer handle the server gave it.

/** Points travel as integer differences in 1/QUANTUM of a scene unit. */
export const QUANTUM = 10;

/** The fields a `set` may carry; any other change needs a keyframe. */
export const SET_WHITELIST: readonly string[] = ['x', 'y', 'width', 'height', 'angle', 'text', 'strokeColor', 'opacity'];

/** A stream's handle is kept this long after its end, so items still in flight stay silent. */
const RELEASE_AFTER_MS = 2000;
/** At most one resync request per stream in this window. */
const RESYNC_MIN_INTERVAL_MS = 1000;
/**
 * A live stream without any item this long is gone: the server ends a silent stream after 2 s, and
 * its end is lost when this reader was skipped while congested (ends travel in the shared message).
 */
const SILENT_RELEASE_MS = 30000;

export type Point = [number, number];

const q = (v: number) => Math.round(v * QUANTUM);

/**
 * The points `from`, `from + 1`, ... as differences, each against the previous point (point
 * `from - 1`, or [0, 0] when from is 0). Both ends of a difference are quantized, so the
 * reconstruction is round(p * QUANTUM) / QUANTUM for every point and never drifts.
 */
export function encodePoints(points: Point[], from: number): number[] {
  const start = Math.max(0, from);
  const out: number[] = [];
  if (start >= points.length) return out;
  let [px, py] = start > 0 ? points[start - 1] : [0, 0];
  for (let i = start; i < points.length; i += 1) {
    const [x, y] = points[i];
    // + 0 turns -0 into 0: the same integer, and equal under strict comparison.
    out.push(q(x) - q(px) + 0, q(y) - q(py) + 0);
    px = x;
    py = y;
  }
  return out;
}

/** `base` extended with the decoded points, cumulative from the last base point. */
export function decodePoints(base: Point[], pts: number[]): Point[] {
  const out = base.slice();
  const last = base[base.length - 1];
  let qx = last ? q(last[0]) : 0;
  let qy = last ? q(last[1]) : 0;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    qx += pts[i];
    qy += pts[i + 1];
    out.push([qx / QUANTUM, qy / QUANTUM]);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length >= 2
  && typeof p[0] === 'number' && typeof p[1] === 'number';

const isDeltaList = (pts: unknown): pts is number[] => Array.isArray(pts) && pts.length % 2 === 0
  && pts.every((v) => typeof v === 'number' && Number.isFinite(v));

interface Stream {
  id: string;
  /** The author of the keyframe, as the server authenticated it (undefined without a string `by`). */
  by: string | undefined;
  /** The keyframe's element without its points, with the sets applied. */
  base: Record<string, unknown>;
  points: Point[];
  /** A delta did not continue at the local count: hidden until the next keyframe. */
  lost: boolean;
  endedAt: number | null;
  lastResyncAt: number;
  /** lastResyncAt before the latest request, to give the budget back when it is withdrawn. */
  resyncBefore: number;
  lastItemAt: number;
}

export interface ReceiverFrame {
  /** The rebuilt elements of the streams this frame touched, by element id. */
  elements: Map<string, unknown>;
  /** Element ids to take off the board (ended or lost streams), not drawn again in this frame. */
  ended: string[];
  /** The ids of `ended` whose stream ended with `end` (the commit follows), not lost. */
  finished: string[];
  /** Handles to ask a keyframe for (previewResync). */
  resync: number[];
  /** The author of each element of `elements` and each id of `ended`, from its stream's keyframe. */
  authors: Map<string, string>;
}

/** The reader's table of streams: handle -> element id, author, base and points. */
export class PreviewReceiver {
  private readonly streams = new Map<number, Stream>();

  get size(): number {
    return this.streams.size;
  }

  /** Whether the live stream of handle s still waits for a keyframe (a resync request is due). */
  isLost(s: number): boolean {
    const st = this.streams.get(s);
    return !!st && st.endedAt === null && st.lost;
  }

  /** The author of the stream of element `id` (its keyframe's `by`), if the stream is still known. */
  authorOf(id: string): string | undefined {
    let by: string | undefined;
    this.streams.forEach((st) => { if (st.id === id && st.by !== undefined) by = st.by; });
    return by;
  }

  /** The resync request of handle s was not sent (a keyframe came first): its budget is back. */
  cancelResync(s: number): void {
    const st = this.streams.get(s);
    if (st) st.lastResyncAt = st.resyncBefore;
  }

  apply(items: unknown[], now: number): ReceiverFrame {
    this.streams.forEach((st, s) => {
      if (st.endedAt !== null ? now - st.endedAt >= RELEASE_AFTER_MS : now - st.lastItemAt >= SILENT_RELEASE_MS) {
        this.streams.delete(s);
      }
    });
    const elements = new Map<string, unknown>();
    const hidden = new Set<string>();
    const finished = new Set<string>();
    const resync: number[] = [];
    const authors = new Map<string, string>();
    const author = (st: Stream) => {
      if (st.by !== undefined) authors.set(st.id, st.by);
      else authors.delete(st.id);
    };
    const show = (st: Stream) => {
      elements.set(st.id, PreviewReceiver.build(st));
      hidden.delete(st.id);
      finished.delete(st.id);
      author(st);
    };
    const hide = (st: Stream) => {
      elements.delete(st.id);
      hidden.add(st.id);
      author(st);
    };
    items.forEach((item) => {
      if (!isObject(item) || typeof item.s !== 'number') return;
      const { s } = item;
      if (item.k === 1) {
        if (!isObject(item.element) || typeof item.element.id !== 'string') return;
        const { points, ...base } = item.element;
        const previous = this.streams.get(s);
        // One element has one live stream on the server: an older live handle of the same id lost its end.
        this.streams.forEach((other, h) => {
          if (h !== s && other.endedAt === null && other.id === base.id) this.streams.delete(h);
        });
        const st: Stream = {
          id: base.id as string,
          by: typeof item.by === 'string' ? item.by : undefined,
          base,
          points: Array.isArray(points) ? points.filter(isPoint).map(([x, y]) => [x, y] as Point) : [],
          lost: false,
          endedAt: null,
          // The resync budget belongs to the handle, across restarts.
          lastResyncAt: previous?.lastResyncAt ?? Number.NEGATIVE_INFINITY,
          resyncBefore: previous?.resyncBefore ?? Number.NEGATIVE_INFINITY,
          lastItemAt: now,
        };
        this.streams.set(s, st);
        show(st);
        return;
      }
      const st = this.streams.get(s);
      // Unknown: its keyframe comes later in the tick. Ended: a late item of a finished stroke.
      if (!st || st.endedAt !== null) return;
      st.lastItemAt = now;
      if (item.end === 1 || item.end === true) {
        st.endedAt = now;
        hide(st);
        finished.add(st.id);
        return;
      }
      if (typeof item.from === 'number' && isDeltaList(item.pts)) {
        if (st.lost || item.from !== st.points.length) {
          st.lost = true;
          hide(st);
          finished.delete(st.id);
          if (now - st.lastResyncAt >= RESYNC_MIN_INTERVAL_MS) {
            st.resyncBefore = st.lastResyncAt;
            st.lastResyncAt = now;
            resync.push(s);
          }
          return;
        }
        st.points = decodePoints(st.points, item.pts);
        show(st);
        return;
      }
      if (isObject(item.set)) {
        const fields = item.set;
        SET_WHITELIST.forEach((k) => {
          if (k in fields) st.base[k] = fields[k];
        });
        // The writer leaves originalText out of its sets (it follows text); the closest copy is text.
        if (typeof fields.text === 'string' && typeof st.base.originalText === 'string') st.base.originalText = fields.text;
        if (!st.lost) show(st);
      }
    });
    return {
      elements, ended: [...hidden], finished: [...finished], resync, authors,
    };
  }

  private static build(st: Stream): Record<string, unknown> {
    const el: Record<string, unknown> = { ...st.base, points: st.points.slice() };
    // restoreElements does not recompute the size of a freedraw from its points.
    if (el.type === 'freedraw' && st.points.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      st.points.forEach(([x, y]) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      });
      el.width = maxX - minX;
      el.height = maxY - minY;
      // Pen input draws with the real pressures, which only the keyframe carries: the points after it
      // repeat its last pressure, not the default of the stroke outline (until the commit).
      const { pressures } = st.base;
      if (st.base.simulatePressure === false && Array.isArray(pressures) && pressures.length < st.points.length) {
        const last = typeof pressures[pressures.length - 1] === 'number' ? pressures[pressures.length - 1] : 0.5;
        el.pressures = [...pressures, ...new Array(st.points.length - pressures.length).fill(last)];
      }
    }
    return el;
  }
}
