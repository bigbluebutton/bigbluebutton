// Frame queue of the sync client (docs/whiteboard-excalidraw/scale/M5-SPEC.md section 1). With the
// deflate capability the server sends shared texts as binary frames with a 1 byte prefix: 0x00 is the
// JSON as UTF-8, 0x01 the JSON deflated raw (RFC 1951). Inflating is asynchronous, so every frame of
// a socket, text or binary, goes through this queue: a frame is delivered only after every earlier one.

import type { FrameObserver } from './diagnostics';

export type { FrameKind, FrameObserver } from './diagnostics';

export const PREFIX_JSON = 0x00;
export const PREFIX_DEFLATE = 0x01;

/** Inflates raw deflate bytes with the platform's DecompressionStream (browsers, Node 18+). */
export async function inflateRaw(bytes: Uint8Array): Promise<string> {
  // Blob copies the bytes, so a view into a larger buffer is safe here.
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

/**
 * Whether this runtime can inflate a 0x01 frame. Without it the client must not ask for deflate:
 * every compressed frame would be a protocol error and the client would reconnect forever. Safari
 * shipped the class before the deflate-raw format, hence the construction.
 */
export function canInflateRaw(): boolean {
  if (typeof DecompressionStream !== 'function') return false;
  try {
    // eslint-disable-next-line no-new
    new DecompressionStream('deflate-raw');
    return true;
  } catch {
    return false;
  }
}

/** Inflations running at once; the frames behind them stay compressed until a slot frees. */
export const MAX_INFLATING = 4;

interface Slot {
  done: boolean;
  text?: string;
  error?: Error;
  /** A 0x01 payload not handed to inflate yet. */
  bytes?: Uint8Array;
  /** A callback queued by after(): runs in its turn, delivers nothing. */
  run?: () => void;
}

export class FrameQueue {
  private readonly slots: Slot[] = [];

  private failed = false;

  private draining = false;

  private inflating = 0;

  private readonly decoder = new TextDecoder();

  private readonly deliver: (text: string) => void;

  private readonly onError: (error: Error) => void;

  private readonly inflate: (bytes: Uint8Array) => Promise<string>;

  /** D1 diagnostics only (null otherwise): the queue then reads no clock and counts nothing. */
  private readonly observer: FrameObserver | null;

  constructor(
    deliver: (text: string) => void,
    onError: (error: Error) => void,
    inflate: (bytes: Uint8Array) => Promise<string> = inflateRaw,
    observer?: FrameObserver,
  ) {
    this.deliver = deliver;
    this.onError = onError;
    this.inflate = inflate;
    this.observer = observer ?? null;
  }

  /** Frames received and not yet delivered nor dropped (waiting or inflating); counted when read. */
  get pendingFrames(): number {
    return this.slots.filter((s) => !s.run).length;
  }

  /** In arrival order; deliver keeps that order. After an error nothing more is delivered. */
  push(data: string | ArrayBuffer): void {
    if (this.failed) {
      if (this.observer) this.observer.rejected();
      return;
    }
    this.slots.push(this.observer ? this.slotObserved(data, this.observer) : this.slotOf(data));
    this.startInflations();
    this.drain();
  }

  /**
   * Runs fn once every frame pushed before it was delivered, at once when nothing is pending or
   * the queue has failed. The socket's close goes through here, so a bye that arrived behind an
   * inflating frame is read before the close is handled.
   */
  after(fn: () => void): void {
    if (this.failed || this.slots.length === 0) {
      fn();
      return;
    }
    this.slots.push({ done: true, run: fn });
  }

  private slotOf(data: string | ArrayBuffer): Slot {
    if (typeof data === 'string') return { done: true, text: data };
    const bytes = new Uint8Array(data);
    if (bytes.length === 0) return { done: true, error: new Error('binary frame without a prefix') };
    const prefix = bytes[0];
    if (prefix === PREFIX_JSON) return { done: true, text: this.decoder.decode(bytes.subarray(1)) };
    if (prefix !== PREFIX_DEFLATE) {
      return { done: true, error: new Error(`unknown frame prefix 0x${prefix.toString(16).padStart(2, '0')}`) };
    }
    // Inflated ahead of the head (up to MAX_INFLATING at once): only the delivery waits its turn.
    return { done: false, bytes: bytes.subarray(1) };
  }

  /** slotOf with the observer told the frame's kind, bytes and the queue depth, and the UTF-8 decode timed. */
  private slotObserved(data: string | ArrayBuffer, observer: FrameObserver): Slot {
    const depth = this.pendingFrames + 1;
    if (typeof data === 'string') {
      observer.received('text', data.length, depth);
      return { done: true, text: data };
    }
    const bytes = new Uint8Array(data);
    const prefix = bytes.length ? bytes[0] : -1;
    if (prefix === PREFIX_JSON) {
      observer.received('json', bytes.length, depth);
      const started = observer.now();
      const text = this.decoder.decode(bytes.subarray(1));
      observer.decoded('json', observer.now() - started);
      return { done: true, text };
    }
    observer.received(prefix === PREFIX_DEFLATE ? 'deflate' : 'invalid', bytes.length, depth);
    return this.slotOf(data);
  }

  /** Hands pending payloads to inflate in queue order while a slot is free. */
  private startInflations(): void {
    for (let i = 0; i < this.slots.length && this.inflating < MAX_INFLATING; i += 1) {
      const slot = this.slots[i];
      if (slot.bytes) {
        const { bytes } = slot;
        slot.bytes = undefined;
        this.inflating += 1;
        const { observer } = this;
        const started = observer ? observer.now() : 0;
        let pending: Promise<string>;
        try {
          pending = this.inflate(bytes);
        } catch (error) {
          pending = Promise.reject(error);
        }
        pending.then((text) => {
          slot.done = true;
          slot.text = text;
          if (observer) observer.decoded('deflate', observer.now() - started);
        }, (error: unknown) => {
          slot.done = true;
          slot.error = error instanceof Error ? error : new Error(String(error));
        }).finally(() => {
          this.inflating -= 1;
          if (this.failed) return;
          this.startInflations();
          this.drain();
        });
      }
    }
  }

  /** Reported like a throwing event handler, without stalling the frames behind it. */
  private static guarded(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      queueMicrotask(() => { throw error; });
    }
  }

  private drain(): void {
    // A deliver that pushes again (or a nested resolution) only appends; the outer loop delivers it.
    if (this.draining) return;
    this.draining = true;
    try {
      while (!this.failed && this.slots.length > 0 && this.slots[0].done) {
        const slot = this.slots.shift()!;
        if (slot.error) {
          this.failed = true;
          // Callbacks queued by after() still run (the close of the socket must be handled).
          const later = this.slots.filter((s) => s.run).map((s) => s.run!);
          if (this.observer) this.observer.errored(this.pendingFrames);
          this.slots.length = 0;
          this.onError(slot.error);
          later.forEach((fn) => FrameQueue.guarded(fn));
        } else if (slot.run) {
          FrameQueue.guarded(slot.run);
        } else {
          const { text } = slot;
          if (this.observer) this.observer.delivered(this.pendingFrames);
          FrameQueue.guarded(() => this.deliver(text ?? ''));
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
