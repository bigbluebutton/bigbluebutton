/**
 * One scene update per animation frame (docs/whiteboard-excalidraw/scale/C1-SPEC.md). Remote changes
 * are queued as transforms of the scene and applied, in arrival order, to the scene as Excalidraw holds
 * it when the frame comes, then written once. Durable changes (elements, acks, the end of a preview) are
 * never dropped nor reordered; previews are dropped while the tab is hidden, when nothing is written.
 *
 * Pure: the frame scheduler and the scene reader and writer are given, so the rules are tested without a
 * browser (bbb-whiteboard-server/test/scene-updates.test.ts).
 */

/** A change of the scene: it gets the scene as it is when it runs and reads it only through that. */
export type SceneOp<S> = (scene: readonly S[]) => readonly S[];

/** requestAnimationFrame and cancelAnimationFrame in the browser. */
export interface FrameScheduler {
  request(cb: () => void): unknown;
  cancel(handle: unknown): void;
}

/**
 * What the D1 diagnostics see of the coalescer (given only when they are on; without it the coalescer runs
 * as before and counts only its four counters). Each apply with a live scene: its start, the end of the
 * operations and the end of the write (null when nothing was applied, so nothing was written), whether it
 * ran in a frame or in flushNow, and how many operations threw. Also every flushNow call and every queue
 * dropped for lack of a live scene.
 */
export interface ApplyObserver {
  now(): number;
  applied(start: number, opsEnd: number, writeEnd: number | null, scheduled: boolean, threw: number): void;
  flushNowCalled(): void;
  noLiveScene(scheduled: boolean): void;
}

export interface SceneUpdatesOptions<S> {
  /** The live scene; null while there is no Excalidraw API (the queue is then dropped). */
  read: () => readonly S[] | null;
  write: (scene: readonly S[]) => void;
  scheduler: FrameScheduler;
  /** An operation that threw; it is skipped and the others still apply. */
  onError?: (error: unknown) => void;
  observer?: ApplyObserver;
}

interface Queued<S> {
  op: SceneOp<S>;
  preview: boolean;
}

export class SceneUpdates<S> {
  /** Frames flushed, operations applied, preview operations dropped while hidden, scene writes. */
  readonly counters = {
    frames: 0, ops: 0, previewsDropped: 0, writes: 0,
  };

  private queue: Queued<S>[] = [];

  private frame: unknown = null;

  private visible = true;

  private disposed = false;

  private readonly options: SceneUpdatesOptions<S>;

  constructor(options: SceneUpdatesOptions<S>) {
    this.options = options;
  }

  /** A remote change that must land: elements, acks, server copies, the end of a preview. */
  enqueueDurable(op: SceneOp<S>): void {
    if (this.disposed) return;
    this.queue.push({ op, preview: false });
    this.schedule();
  }

  /** Another user's in-progress element: dropped while the tab is hidden. */
  enqueuePreview(op: SceneOp<S>): void {
    if (this.disposed) return;
    if (!this.visible) {
      this.counters.previewsDropped += 1;
      return;
    }
    this.queue.push({ op, preview: true });
    this.schedule();
  }

  /** Applies everything queued now, visible or not; the number of operations applied. */
  flushNow(): number {
    if (this.disposed) return 0;
    if (this.options.observer) this.options.observer.flushNowCalled();
    this.cancelFrame();
    return this.apply(false);
  }

  /**
   * Hidden: no frame, the queued previews dropped, the durable changes held. Visible again: one flush
   * of what was held, in the next frame.
   */
  setVisible(visible: boolean): void {
    if (this.disposed || visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.cancelFrame();
      const kept = this.queue.filter((q) => !q.preview);
      this.counters.previewsDropped += this.queue.length - kept.length;
      this.queue = kept;
      return;
    }
    this.schedule();
  }

  /** Drops the queue and the pending frame (a new Excalidraw API, a new connection); stays usable. */
  clear(): void {
    this.cancelFrame();
    this.queue = [];
  }

  /** clear(), then inert for good (unmount): no frame runs and the scene is never touched again. */
  dispose(): void {
    this.clear();
    this.disposed = true;
  }

  private schedule(): void {
    if (this.frame !== null || !this.visible || this.disposed || !this.queue.length) return;
    this.frame = this.options.scheduler.request(() => {
      this.frame = null;
      if (this.disposed) return;
      this.counters.frames += 1;
      this.apply(true);
    });
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    this.options.scheduler.cancel(this.frame);
    this.frame = null;
  }

  /** The queue as it is now, applied to the live scene and written once; later ones wait for a frame. */
  private apply(scheduled: boolean): number {
    const { observer } = this.options;
    if (observer) return this.applyObserved(scheduled, observer);
    if (!this.queue.length) return 0;
    const ops = this.queue;
    this.queue = [];
    const live = this.options.read();
    if (!live) return 0;
    let scene = live;
    let applied = 0;
    ops.forEach(({ op }) => {
      try {
        scene = op(scene);
        applied += 1;
      } catch (error) {
        this.options.onError?.(error);
      }
    });
    this.counters.ops += applied;
    if (applied) {
      this.options.write(scene);
      this.counters.writes += 1;
    }
    // An operation that queued another one: it waits for its own frame.
    this.schedule();
    return applied;
  }

  /** apply with the D1 observer: the same steps, timed and reported. */
  private applyObserved(scheduled: boolean, observer: ApplyObserver): number {
    if (!this.queue.length) return 0;
    const ops = this.queue;
    this.queue = [];
    const live = this.options.read();
    if (!live) {
      observer.noLiveScene(scheduled);
      return 0;
    }
    const start = observer.now();
    let scene = live;
    let applied = 0;
    ops.forEach(({ op }) => {
      try {
        scene = op(scene);
        applied += 1;
      } catch (error) {
        this.options.onError?.(error);
      }
    });
    this.counters.ops += applied;
    const opsEnd = observer.now();
    if (applied) {
      this.options.write(scene);
      this.counters.writes += 1;
    }
    observer.applied(start, opsEnd, applied ? observer.now() : null, scheduled, ops.length - applied);
    // An operation that queued another one: it waits for its own frame.
    this.schedule();
    return applied;
  }
}

/** One accepted result of an ack with the server's copy, and the copy this client sent, if any. */
export interface AckResult<W> {
  id: string;
  element: W;
  sent?: W;
}

/** How an ack transform reads and changes the scene (the component's merge rules). */
export interface AckHelpers<S, W> {
  /** The local copy of `id` in wire form, from the scene the transform got. */
  local(scene: readonly S[], id: string): W | undefined;
  /** The server copy with what this user changed since `base` (the copy sent) put back on top. */
  rebase(mine: W, base: W, incoming: W): W;
  /** The server copies in place of the local ones whatever their versions, and the removals. */
  force(scene: readonly S[], copies: W[], removeIds: string[]): readonly S[];
  /** Server copies merged as any remote change. */
  apply(scene: readonly S[], copies: W[]): readonly S[];
}

/**
 * The transform of one ack (C1-SPEC section 4): for each accepted result, the local copy from the live
 * scene; without one (a clear, or gone locally) or without a snapshot of what was sent, the server copy
 * as any remote one; otherwise the server copy with this user's changes since the send on top. The forced
 * copies (with `forced`) and the removals go first, then the remote ones.
 */
export function ackOp<S, W>(
  results: AckResult<W>[],
  forced: W[],
  removeIds: string[],
  h: AckHelpers<S, W>,
): SceneOp<S> {
  return (scene) => {
    const toForce = [...forced];
    const toApply: W[] = [];
    results.forEach((r) => {
      const local = h.local(scene, r.id);
      if (!local || !r.sent) toApply.push(r.element);
      else toForce.push(h.rebase(local, r.sent, r.element));
    });
    let next = scene;
    if (toForce.length || removeIds.length) next = h.force(next, toForce, removeIds);
    if (toApply.length) next = h.apply(next, toApply);
    return next;
  };
}

/** Clears every preview expiry timer and empties the map; the ids of the previews that were shown. */
export function takePreviews<T>(previews: Map<string, T>, clearTimer: (timer: T) => void): string[] {
  const ids = [...previews.keys()];
  previews.forEach((timer) => clearTimer(timer));
  previews.clear();
  return ids;
}

/**
 * One durable transform that ends the given previews: each element back to its server copy when
 * `restore` has one, removed when it has none (a preview never committed). Other elements are untouched.
 */
export function restorePreviewsOp<S extends { id: string }>(
  ids: string[],
  restore: (id: string) => S | undefined,
): SceneOp<S> {
  const ending = new Set(ids);
  return (scene) => {
    const next: S[] = [];
    scene.forEach((el) => {
      if (!ending.has(el.id)) {
        next.push(el);
        return;
      }
      const copy = restore(el.id);
      if (copy) next.push(copy);
    });
    return next;
  };
}
