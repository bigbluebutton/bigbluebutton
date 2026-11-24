// Client of bbb-whiteboard-server (docs/whiteboard-excalidraw/DESIGN.md 6.2 and 6.3).
// It keeps the server copy ("shadow") of every element it has seen, the commits not yet
// acknowledged, and the last sequence number per page, so a reconnect only fetches what was missed
// and re-sends what the server may not have stored.
// The stats accumulator lives here too: the spec exports it from this module (M0M1-SPEC section 8).
// A server with the tick (M2-SPEC section 3) may wrap the frames of one tick in a batch envelope;
// its items go through the same handling as single frames, so old servers keep working unchanged.
// With preview-delta (M3-SPEC section 1) an in-progress element travels as a stream: a keyframe,
// then only its new points and changed fields; without the grant the v1 whole-element preview stays.
// With view (M4-SPEC section 2) the client tells the server which pages are shown; the server answers
// with the socket's tier (layer) and, for a hidden page, only the page's seq.
// With deflate (M5-SPEC section 1) shared texts may arrive as binary frames (sync/frames.ts); every
// frame of a socket goes through one queue so the asynchronous inflation never reorders them.
/* eslint-disable max-classes-per-file */
import type { FrameGeneration, WhiteboardDiagnostics } from './diagnostics';
import { canInflateRaw, FrameQueue } from './frames';
import {
  encodePoints, Point, PreviewReceiver, SET_WHITELIST,
} from './previews';

export type WireElement = Record<string, unknown> & {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
};

export interface Change {
  id: string;
  baseVersion: number | null;
  element?: WireElement;
  patch?: Record<string, unknown>;
}

export interface ChangeResult {
  id: string;
  status: 'accepted' | 'merged' | 'rejected';
  reason?: string;
  element?: WireElement;
}

export interface Permissions {
  canWrite: boolean;
  canEditOthers: boolean;
  hideOthers: boolean;
}

export type ConnectionStatus = 'connecting' | 'open' | 'closed' | 'ended';

export type Tier = 'editor' | 'viewer' | 'passive';

const TIERS: readonly string[] = ['editor', 'viewer', 'passive'];

/** A layer frame (M4): the socket's tier and the server's hints for it; a hint not sent is null. */
export interface LayerInfo {
  tier: Tier;
  tickMs: number | null;
  previewIntervalMs: number | null;
  previewStreams: number | null;
  reason: string;
}

export interface SyncHandlers {
  /**
   * A snapshot (`full`) or catch-up chunk of a page. `first` marks the first chunk of the answer.
   * `previous` holds the server copies these elements replace, so local edits can be rebased.
   * `kept` names the elements of the chunk left out because the client already holds a newer copy
   * (M6): a snapshot must not drop them as gone from the server.
   */
  onPage: (
    pageId: string,
    elements: WireElement[],
    info: {
      full: boolean; first: boolean; complete: boolean; previous: Map<string, WireElement>; kept: string[];
    },
  ) => void;
  /** Writes of other users (or index repairs) on a page. */
  onElements: (pageId: string, elements: WireElement[], by: string, previous: Map<string, WireElement>) => void;
  /** Our own commit answered; merged and rejected results carry the server copy. */
  onAck: (pageId: string, results: ChangeResult[]) => void;
  /** `by`: the author as the server authenticated it, '' when the preview carries none. */
  onPreview: (pageId: string, element: WireElement, by: string) => void;
  /**
   * One previews frame in stream form (preview-delta): the elements it rebuilt (own streams left
   * out) and the ids of elements to take off the board (ended or lost streams). `finished` is the
   * part of `ended` closed by the writer (its commit is on the way), the rest was lost.
   */
  onPreviewFrame: (
    pageId: string,
    elements: WireElement[],
    ended: string[],
    finished: string[],
    /** The author of each element and ended id, from its stream's keyframe (the laser keys on it). */
    authors: Map<string, string>,
  ) => void;
  onPermissions: (permissions: Permissions) => void;
  onStatus: (status: ConnectionStatus, detail?: { code?: number; reason?: string }) => void;
  onError: (code: string, message: string) => void;
  /** The server announced the socket's tier (view capability); optional. */
  onLayer?: (layer: LayerInfo) => void;
}

interface PendingCommit {
  pageId: string;
  message: string;
}

/** A page answer asked for on the current socket and not complete yet. */
interface PageAnswer {
  /** The sinceSeq of the subscribe (undefined: a snapshot was asked for). */
  since: number | undefined;
  /** The highest seq applied for the page by elements and acks since the subscribe. */
  seen: number;
  /** Ids whose shadow was set by those frames: newer than anything the answer was built with. */
  touched: Set<string>;
}

/** Close codes after which reconnecting cannot help (spec-protocolo-saida.md 5.8). */
const FINAL_CLOSE_CODES: ReadonlySet<number> = new Set([4002, 4003, 4004, 4005]);
const CLOSE_UNAUTHORIZED = 4001;
const CLOSE_TOO_MANY = 4008;
const CLOSE_ABNORMAL = 1006;
/** Sent by the client on a frame it cannot decode; not one of the server's codes, so it reconnects. */
const CLOSE_PROTOCOL_ERROR = 4400;
/** 4001 may be a token not yet known to the server: retried this many times in a row. */
const MAX_UNAUTHORIZED_RETRIES = 3;
/** With the hb capability the client sends a heartbeat after this long without sending. */
const HB_SILENCE_MS = 20000;
/** After the browser is back online a closed client reconnects within this window. */
const ONLINE_SPREAD_MS = 1000;
/**
 * Ceiling of every reconnect wait and server hint: a browser fires a setTimeout above 2 ** 31 - 1 ms
 * at once, so a huge retryAfterMs or maxMs would mean no wait at all.
 */
const MAX_RECONNECT_DELAY_MS = 5 * 60 * 1000;
/** A writer's previews are not sent while this much is still queued on the socket. */
const PREVIEW_BACKLOG_BYTES = 256 * 1024;
const PREVIEW_DELTA = 'preview-delta';
const VIEW = 'view';
const DEFLATE = 'deflate';
/** onError code of a frame the client could not decode (the socket is closed with 4400). */
const PROTOCOL_ERROR = 'protocol-error';
/** The cadence of a stream without welcome.previewIntervalMs; the server's tick never goes below it. */
const MIN_PREVIEW_INTERVAL_MS = 50;
/**
 * A stream silent this long restarts with a keyframe: the server ends a stream after
 * preview.timeoutMs (2 s) without input and ignores its later deltas.
 */
const STREAM_REFRESH_MS = 1500;
/**
 * The server may drop a keyframe or a set without a word (its token bucket, the size limit): a stream
 * written this long after its last keyframe gets a new one, so a reader never stays on a frozen stroke.
 */
const KEYFRAME_REFRESH_MS = 5000;
/**
 * Keyframes and sets take a token of the server's per socket bucket (limits.maxPreviewsPerSecond,
 * 30 by default, as many in a burst): this client spends at most this many per second, after a
 * burst of PREVIEW_TOKEN_BURST, so even frames bunched by the network fit and none is dropped.
 * A frame without a token waits for a later cadence, nothing is forgotten.
 */
const PREVIEW_TOKEN_RATE = 20;
const PREVIEW_TOKEN_BURST = 10;
/**
 * A delta out of order is held this long before the stroke is hidden and a resync asked: after a
 * skipped tick the server sends the shared message (deltas past this reader's count) and then, in a
 * second message, the keyframes that catch it up.
 */
const RESYNC_HOLD_MS = 20;
/**
 * Fields that change with every edit and that the reader does not need (never a set, never a
 * keyframe). originalText follows text with every letter typed; the reader copies it from text.
 */
const DERIVED_FIELDS: ReadonlySet<string> = new Set(['version', 'versionNonce', 'updated', 'points', 'originalText']);
/** For a freedraw, also these: the reader recomputes the size, the pressures are simulated or follow the commit. */
const FREEDRAW_DERIVED: ReadonlySet<string> = new Set(['width', 'height', 'pressures', 'lastCommittedPoint']);

/** A stream this client is writing: what the server has, and the latest state not sent yet. */
interface OutStream {
  pageId: string;
  /** A copy of the fields as last sent (Excalidraw mutates its elements in place). */
  sent: Record<string, unknown>;
  sentPoints: Point[];
  latest: WireElement | null;
  /** When the next cadence counts from (the last frame, or a cadence skipped while congested). */
  lastFrameAt: number;
  /** When the server last got a frame of the stream. */
  lastWriteAt: number;
  /** When the server last got a keyframe of the stream; 0 before the first one went out. */
  lastKeyframeAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const pointsOf = (element: Record<string, unknown>): Point[] => (Array.isArray(element.points)
  ? element.points as Point[] : []);

const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value)
  && value > 0 ? value : null);

const sameValue = (a: unknown, b: unknown) => a === b
  || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null
    && JSON.stringify(a) === JSON.stringify(b));

export interface Backoff {
  baseMs: number;
  maxMs: number;
}

/** What the client uses of the diagnostics (sync/diagnostics.ts). */
export type SyncDiagnostics = Pick<WhiteboardDiagnostics, 'now' | 'openGeneration' | 'parsed'>;

export interface SyncOptions {
  url: string;
  clientId: string;
  reconnectInitialDelayMs: number;
  reconnectMaxDelayMs: number;
  /** Capabilities asked for in hello (spec-protocolo-saida.md 5.3); not sent when empty. */
  features?: string[];
  /** In [0, 1); Math.random by default. Injectable for tests. */
  random?: () => number;
  /**
   * D1 (public.excalidrawWhiteboard.diagnostics): one frame-queue generation per socket, JSON.parse
   * timed and frame types counted. Absent, the client reads no clock for it.
   */
  diagnostics?: SyncDiagnostics;
}

/** Full jitter: retryAfterMs + random() * min(maxMs, baseMs * 2 ** attempt). */
export function nextReconnectDelay(
  attempt: number,
  retryAfterMs: number,
  backoff: Backoff,
  random: () => number = Math.random,
): number {
  // The exponent is bounded so a zero base never meets an infinite power (NaN).
  const cap = Math.min(backoff.maxMs, backoff.baseMs * 2 ** Math.min(Math.max(attempt, 0), 64));
  return Math.max(retryAfterMs, 0) + random() * cap;
}

/**
 * The close code table of 5.8. `consecutiveUnauthorized` counts the 4001 closes in a row, this one
 * included. The bye announced before the close tells its reason when the close frame has none, and
 * its code when the close frame was lost (1006).
 */
export function closeDecision(
  code: number,
  reason: string,
  bye: { code: number; reason: string } | null,
  consecutiveUnauthorized: number,
): 'final' | 'reconnect' {
  const effective = code === CLOSE_ABNORMAL && bye ? bye.code : code;
  if (FINAL_CLOSE_CODES.has(effective)) return 'final';
  if (effective === CLOSE_TOO_MANY) {
    const byeReason = bye && bye.code === effective ? bye.reason : '';
    return reason === 'superseded' || byeReason === 'superseded' ? 'final' : 'reconnect';
  }
  if (effective === CLOSE_UNAUTHORIZED && consecutiveUnauthorized > MAX_UNAUTHORIZED_RETRIES) return 'final';
  return 'reconnect';
}

/** Upper bounds in seconds of the client histograms; the server's contract (client-stats.ts). */
export const CLIENT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export const CLIENT_PARTS = ['page', 'elements', 'previews', 'ack'] as const;
export type ClientPart = typeof CLIENT_PARTS[number];

interface Histogram {
  counts: number[];
  sum: number;
}

/** A histogram being filled, changed in place (an observation runs once per server frame). */
class LiveHistogram implements Histogram {
  counts: number[] = new Array(CLIENT_BUCKETS.length + 1).fill(0);

  sum = 0;

  observe(seconds: number): void {
    const value = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    // The first bucket whose bound is not below the value; the overflow slot past the last bound.
    let i = CLIENT_BUCKETS.findIndex((bound) => value <= bound);
    if (i < 0) i = CLIENT_BUCKETS.length;
    this.counts[i] += 1;
    this.sum += value;
  }
}

const copyHistogram = (h: Histogram): Histogram => ({ counts: [...h.counts], sum: h.sum });

/** What a sampled client measured since its last stats report. */
export class StatsAccumulator {
  private apply = new Map<ClientPart, LiveHistogram>();

  /** Arrival minus the server time of the envelope (M2), per part. */
  private delivery = new Map<ClientPart, LiveHistogram>();

  private rtt = new LiveHistogram();

  private longtasks = 0;

  private reconnects = 0;

  private previewsApplied = 0;

  private previewsDropped = 0;

  observeApply(part: string, seconds: number): void {
    StatsAccumulator.observePart(this.apply, part, seconds);
  }

  observeDelivery(part: string, seconds: number): void {
    StatsAccumulator.observePart(this.delivery, part, seconds);
  }

  private static observePart(byPart: Map<ClientPart, LiveHistogram>, part: string, seconds: number): void {
    if (!(CLIENT_PARTS as readonly string[]).includes(part)) return;
    const key = part as ClientPart;
    let h = byPart.get(key);
    if (!h) {
      h = new LiveHistogram();
      byPart.set(key, h);
    }
    h.observe(seconds);
  }

  observeRtt(seconds: number): void {
    this.rtt.observe(seconds);
  }

  longtask(): void {
    this.longtasks += 1;
  }

  reconnect(): void {
    this.reconnects += 1;
  }

  preview(applied: boolean): void {
    if (applied) this.previewsApplied += 1;
    else this.previewsDropped += 1;
  }

  reset(): void {
    this.apply = new Map();
    this.delivery = new Map();
    this.rtt = new LiveHistogram();
    this.longtasks = 0;
    this.reconnects = 0;
    this.previewsApplied = 0;
    this.previewsDropped = 0;
  }

  /** @internal read by buildStats */
  snapshot() {
    const byPart = (live: Map<ClientPart, LiveHistogram>) => {
      const out: Partial<Record<ClientPart, Histogram>> = {};
      CLIENT_PARTS.forEach((part) => {
        const h = live.get(part);
        if (h) out[part] = copyHistogram(h);
      });
      return out;
    };
    return {
      apply: byPart(this.apply),
      // Left out when nothing came in an envelope, so a report to an M1 server keeps its shape.
      ...(this.delivery.size > 0 ? { delivery: byPart(this.delivery) } : {}),
      rtt: copyHistogram(this.rtt),
      longtasks: this.longtasks,
      reconnects: this.reconnects,
      previews: { applied: this.previewsApplied, dropped: this.previewsDropped },
    };
  }
}

/** The stats message (M0M1-SPEC section 4); parts never observed are left out. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildStats(acc: StatsAccumulator): Record<string, any> {
  return { t: 'stats', ...acc.snapshot() };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isFrame = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null
  && !Array.isArray(value);

/** A server copy with a lower version than the one held; a copy without a numeric version is never older. */
const isOlder = (incoming: WireElement, held: WireElement) => typeof incoming.version === 'number'
  && typeof held.version === 'number' && incoming.version < held.version;

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

interface Telemetry {
  sampled: boolean;
  intervalS: number;
}

export class WhiteboardSyncClient {
  readonly shadows = new Map<string, WireElement>();

  private readonly pending = new Map<string, PendingCommit>();

  private readonly lastSeq = new Map<string, number>();

  private readonly subscribed = new Set<string>();

  /** Pages the component reported as not shown (view); announced again on every socket that grants view. */
  private readonly hidden = new Set<string>();

  /**
   * The highest seq announced by seq items (a passive page). Kept apart from lastSeq on purpose: the
   * elements up to it never arrived, so the catch-up must start from the last seq actually applied.
   */
  private readonly announcedSeq = new Map<string, number>();

  /** The tier of the last layer frame on the current socket. */
  private layerTier: Tier | null = null;

  private readonly firstChunk = new Set<string>();

  private readonly answers = new Map<string, PageAnswer>();

  private readonly random: () => number;

  private readonly stats = new StatsAccumulator();

  private ws: WebSocket | null = null;

  /** The diagnostics generation of the current socket's frame queue (diagnostics on only). */
  private generation: FrameGeneration | null = null;

  private ready = false;

  /** Our user id, from the welcome (to skip our own previews in a shared message). */
  private selfUserId: string | null = null;

  private stopped = false;

  /** Reconnect attempts since the last welcome. */
  private attempt = 0;

  /** 4001 closes in a row; a welcome or any other close ends the run. */
  private unauthorizedRun = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private txCounter = 0;

  /** The bye of the current socket, for the close that follows it. */
  private bye: { code: number; reason: string; retryAfterMs: number } | null = null;

  /** Reconnect hints of the last welcome; the configured backoff until one arrives. */
  private backoff: Backoff;

  private features: string[] = [];

  /** The welcome carried a features array (any, even empty). */
  private welcomeFeatures = false;

  private telemetry: Telemetry | null = null;

  private welcomedBefore = false;

  private lastSentAt = 0;

  /** Silence after which an hb goes out: 20 s, shorter when the server's idle timeout needs it. */
  private hbSilenceMs = HB_SILENCE_MS;

  /** Idle timeout of the last welcome (M0M1-SPEC section 4), when the server sent one. */
  private idleTimeoutMs: number | null = null;

  /** The server's tick of the last welcome (M2-SPEC section 2, a hint sent with the tick on). */
  private serverTickMs: number | null = null;

  /** Date.now() before which the server asked not to reconnect (the last bye's retryAfterMs). */
  private retryAfterUntil = 0;

  /** Reconnects not yet reported: counted whether or not the new socket is sampled. */
  private unreportedReconnects = 0;

  private hbTimer: ReturnType<typeof setTimeout> | null = null;

  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private pingCounter = 0;

  /** The outstanding ping: its id and when it left (performance clock). */
  private pingSent: { id: number; at: number } | null = null;

  private longtaskObserver: PerformanceObserver | null = null;

  private onlineTarget: EventTarget | null = null;

  /** welcome.previewIntervalMs, with preview-delta granted. */
  private previewCadenceMs: number | null = null;

  /** Streams of this writer by element id (preview-delta). */
  private readonly outStreams = new Map<string, OutStream>();

  /** The reader's stream table per page (preview-delta). */
  private readonly receivers = new Map<string, PreviewReceiver>();

  /** Lost streams per page not yet hidden nor resynced (RESYNC_HOLD_MS): element ids and handles. */
  private readonly heldLosses = new Map<string, {
    ids: Set<string>; handles: Set<number>; timer: ReturnType<typeof setTimeout>;
  }>();

  /** The writer's preview tokens (PREVIEW_TOKEN_RATE), refilled lazily; null: a full bucket. */
  private previewTokens: { tokens: number; at: number } | null = null;

  constructor(private readonly options: SyncOptions, private readonly handlers: SyncHandlers) {
    this.random = options.random ?? Math.random;
    this.backoff = { baseMs: options.reconnectInitialDelayMs, maxMs: options.reconnectMaxDelayMs };
  }

  get isOpen(): boolean {
    return this.ready;
  }

  /** The capabilities the server granted on the current socket (welcome.features). */
  get grantedFeatures(): readonly string[] {
    return this.features;
  }

  /** The tick the server announced on the current socket (welcome.tickMs); null without one. */
  get tickMs(): number | null {
    return this.serverTickMs;
  }

  /** The stream cadence the server announced (welcome.previewIntervalMs with preview-delta); null without one. */
  get previewIntervalMs(): number | null {
    return this.previewCadenceMs;
  }

  /** The socket's tier from its last layer frame (M4); null without one. */
  get tier(): Tier | null {
    return this.layerTier;
  }

  /** Whether the server announced, while the page was hidden, changes this client has not fetched. */
  needsCatchUp(pageId: string): boolean {
    return (this.announcedSeq.get(pageId) ?? 0) > (this.lastSeq.get(pageId) ?? 0);
  }

  /** Whether previews go out as streams on the current socket. */
  get previewDelta(): boolean {
    return this.ready && this.features.includes(PREVIEW_DELTA);
  }

  connect(): void {
    if (this.stopped) return;
    this.listenOnline();
    this.handlers.onStatus('connecting');
    const ws = new WebSocket(this.options.url);
    // Binary frames (deflate) are read as bytes; a text-only server never sends one.
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.bye = null;
    ws.onopen = () => {
      const hello: Record<string, unknown> = { t: 'hello', protocol: 1, clientId: this.options.clientId };
      // Old servers never see the field: it is only sent when something is asked for. deflate only
      // where the runtime can inflate; without it the server sends that socket plain text.
      const features = (this.options.features ?? []).filter((f) => f !== DEFLATE || canInflateRaw());
      if (features.length) hello.features = features;
      this.sendOn(ws, JSON.stringify(hello));
    };
    // One queue per socket: a frame still inflating when the socket is replaced is dropped.
    this.closeGeneration();
    const generation = this.options.diagnostics?.openGeneration();
    const queue = new FrameQueue((text) => {
      if (this.ws === ws) this.onMessage(text);
    }, (error) => {
      if (this.ws !== ws) return;
      // Told apart in the logs: an unknown prefix or a broken inflate, before the reconnect.
      this.handlers.onError(PROTOCOL_ERROR, error.message);
      ws.close(CLOSE_PROTOCOL_ERROR, 'protocol error');
    }, undefined, generation);
    if (generation) {
      generation.attach(() => queue.pendingFrames);
      this.generation = generation;
    }
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      const { data } = event;
      queue.push(typeof data === 'string' || data instanceof ArrayBuffer ? data : String(data));
    };
    // The close waits for the frames before it (a bye behind an inflating frame); a close() by the
    // user in between still wins.
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      queue.after(() => {
        if (this.ws === ws) this.handleClose(event);
      });
    };
  }

  /** The socket is let go: what its queue still holds is abandoned (diagnostics). */
  private closeGeneration(): void {
    this.generation?.close();
    this.generation = null;
  }

  private handleClose(event: { code: number; reason: string }): void {
    this.ready = false;
    this.ws = null;
    this.closeGeneration();
    this.stopSession();
    const { bye } = this;
    this.bye = null;
    const code = event.code === CLOSE_ABNORMAL && bye ? bye.code : event.code;
    this.unauthorizedRun = code === CLOSE_UNAUTHORIZED ? this.unauthorizedRun + 1 : 0;
    const detail = { code: event.code, reason: event.reason };
    if (closeDecision(event.code, event.reason, bye, this.unauthorizedRun) === 'final') {
      this.stopped = true;
      this.unlistenOnline();
      this.handlers.onStatus('ended', detail);
      return;
    }
    this.handlers.onStatus('closed', detail);
    const retryAfterMs = Math.min(bye?.retryAfterMs ?? 0, MAX_RECONNECT_DELAY_MS);
    this.retryAfterUntil = Date.now() + retryAfterMs;
    this.scheduleReconnect(retryAfterMs);
  }

  close(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopSession();
    this.unlistenOnline();
    const { ws } = this;
    this.ws = null;
    this.closeGeneration();
    this.ready = false;
    ws?.close();
  }

  private scheduleReconnect(retryAfterMs: number): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = nextReconnectDelay(this.attempt, retryAfterMs, this.backoff, this.random);
    this.attempt += 1;
    this.reconnectAfter(delay);
  }

  private reconnectAfter(delay: number): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, Math.min(delay, MAX_RECONNECT_DELAY_MS));
  }

  /**
   * Back online: a closed client does not wait out its backoff; the spread avoids a herd. The
   * retryAfterMs of the last bye still holds (a restart drain or an admission refusal).
   */
  private readonly onOnline = () => {
    if (this.stopped || this.ws) return;
    const floor = Math.min(Math.max(this.retryAfterUntil - Date.now(), 0), MAX_RECONNECT_DELAY_MS);
    this.reconnectAfter(Math.max(floor, this.random() * ONLINE_SPREAD_MS));
  };

  private listenOnline(): void {
    if (this.onlineTarget || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    this.onlineTarget = window;
    window.addEventListener('online', this.onOnline);
  }

  private unlistenOnline(): void {
    this.onlineTarget?.removeEventListener('online', this.onOnline);
    this.onlineTarget = null;
  }

  /** Starts receiving a page: a snapshot the first time, a catch-up after a reconnect. */
  subscribe(pageId: string, forceFull = false): void {
    this.subscribed.add(pageId);
    if (forceFull) this.lastSeq.delete(pageId);
    if (!this.ready) return;
    this.sendSubscribe(pageId);
    // A page subscribed while hidden: the view needs the subscription, so it follows it.
    if (this.hidden.has(pageId)) this.sendView(pageId, false);
  }

  /**
   * Stops following a page. On the network only when the server granted view (the server takes
   * unsubscribe only with its tiers on, which is when it offers view; older ones answer
   * unknown-message); locally in every case.
   */
  unsubscribe(pageId: string): void {
    const followed = this.subscribed.delete(pageId);
    this.hidden.delete(pageId);
    this.announcedSeq.delete(pageId);
    if (followed && this.ready && this.features.includes(VIEW)) this.send({ t: 'unsubscribe', pageId });
    // The answer that would have released the page's pending commits will not be read: they go now,
    // as after a welcome for a page not subscribed.
    const answering = this.answers.delete(pageId);
    this.firstChunk.delete(pageId);
    if (answering && this.ready && this.ws) {
      const { ws } = this;
      this.pending.forEach((p) => { if (p.pageId === pageId) this.sendOn(ws, p.message); });
    }
    // A page followed again starts with keyframes (the server sends them on subscribe).
    this.receivers.delete(pageId);
    this.clearLosses(pageId);
  }

  /**
   * Whether the page is shown (M4 view). Remembered, so every new socket that grants view learns the
   * hidden pages again (a socket starts with every page visible); sent only when granted.
   */
  view(pageId: string, visible: boolean): void {
    if (visible) this.hidden.delete(pageId);
    else this.hidden.add(pageId);
    if (this.ready && this.subscribed.has(pageId)) this.sendView(pageId, visible);
  }

  private sendView(pageId: string, visible: boolean): void {
    if (this.features.includes(VIEW)) this.send({ t: 'view', pageId, visible });
  }

  private sendSubscribe(pageId: string): void {
    const sinceSeq = this.lastSeq.get(pageId);
    this.firstChunk.add(pageId);
    this.answers.set(pageId, { since: sinceSeq, seen: 0, touched: new Set() });
    this.send({ t: 'subscribe', pageId, sinceSeq });
  }

  commit(pageId: string, changes: Change[]): string {
    this.txCounter += 1;
    const txId = `${this.options.clientId}-${this.txCounter}`;
    const message = JSON.stringify({
      t: 'commit', txId, pageId, changes,
    });
    this.pending.set(txId, { pageId, message });
    if (this.ready) this.sendOn(this.ws!, message);
    return txId;
  }

  clearPage(pageId: string): void {
    this.txCounter += 1;
    const txId = `${this.options.clientId}-${this.txCounter}`;
    const message = JSON.stringify({ t: 'clearPage', txId, pageId });
    this.pending.set(txId, { pageId, message });
    if (this.ready) this.sendOn(this.ws!, message);
  }

  /**
   * In-progress element (a stroke being drawn, text being typed); never stored, may be dropped.
   * v1: sent at once, the caller throttles. With preview-delta: call it on every change; the first
   * call of an id sends a keyframe, later ones are coalesced and sent at the server's cadence.
   */
  preview(pageId: string, element: WireElement): void {
    if (!this.ready || !this.ws) return;
    if (!this.features.includes(PREVIEW_DELTA)) {
      if (this.ws.bufferedAmount > PREVIEW_BACKLOG_BYTES) return;
      this.sendOn(this.ws, JSON.stringify({ t: 'preview', pageId, element }));
      return;
    }
    const st = this.outStreams.get(element.id);
    if (st && st.pageId === pageId) {
      st.latest = element;
      this.scheduleStream(element.id);
      return;
    }
    if (st?.timer) clearTimeout(st.timer);
    this.outStreams.set(element.id, {
      pageId, sent: {}, sentPoints: [], latest: element, lastFrameAt: 0, lastWriteAt: 0, lastKeyframeAt: 0, timer: null,
    });
    // The keyframe goes out now unless the socket is congested or out of tokens (then at a later cadence).
    this.cadence(element.id);
  }

  /**
   * The element is still in progress but has not changed (a text being edited while its author
   * pauses): it is sent again whole, so readers and the server keep it although nothing changed
   * (both drop a preview without input after their preview timeout). v1: the whole element now.
   * With preview-delta: a keyframe of its stream at the next cadence (a new stream when it has none).
   */
  previewRefresh(pageId: string, element: WireElement): void {
    if (!this.ready || !this.ws) return;
    const st = this.outStreams.get(element.id);
    if (!this.features.includes(PREVIEW_DELTA) || !st || st.pageId !== pageId) {
      this.preview(pageId, element);
      return;
    }
    st.latest = element;
    // flushStream restarts a stream silent for STREAM_REFRESH_MS with a keyframe: this one is due now.
    st.lastWriteAt = Number.NEGATIVE_INFINITY;
    this.scheduleStream(element.id);
  }

  /** The element's preview is over (pointer up, cancel, or the commit follows): what is pending, then end. */
  previewEnd(pageId: string, id: string): void {
    const st = this.outStreams.get(id);
    if (!st || st.pageId !== pageId) return;
    if (st.timer) clearTimeout(st.timer);
    st.timer = null;
    if (this.ready && this.ws) {
      if (this.ws.bufferedAmount <= PREVIEW_BACKLOG_BYTES) this.flushStream(id);
      this.sendOn(this.ws, JSON.stringify({
        t: 'preview', pageId, id, end: true,
      }));
    }
    this.outStreams.delete(id);
  }

  /** A layer frame: the tier, and new hints for the tick and the writer's stream cadence. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onLayer(msg: Record<string, any>): void {
    if (typeof msg.layer !== 'string' || !TIERS.includes(msg.layer)) return;
    const tier = msg.layer as Tier;
    this.layerTier = tier;
    const tickMs = positive(msg.tickMs);
    const previewIntervalMs = positive(msg.previewIntervalMs);
    const streams = msg.previewStreams;
    if (tickMs !== null) this.serverTickMs = tickMs;
    // The v1 preview has no stream cadence: the caller throttles it.
    if (previewIntervalMs !== null && this.features.includes(PREVIEW_DELTA)
      && previewIntervalMs !== this.previewCadenceMs) {
      this.previewCadenceMs = previewIntervalMs;
      // Waits armed with the old cadence are measured again with the new one.
      [...this.outStreams.keys()].forEach((id) => {
        const st = this.outStreams.get(id)!;
        if (!st.timer) return;
        clearTimeout(st.timer);
        st.timer = null;
        this.scheduleStream(id);
      });
    }
    this.handlers.onLayer?.({
      tier,
      tickMs,
      previewIntervalMs,
      previewStreams: typeof streams === 'number' && Number.isFinite(streams) && streams >= 0 ? streams : null,
      reason: typeof msg.reason === 'string' ? msg.reason : '',
    });
  }

  private get streamIntervalMs(): number {
    return Math.max(this.previewCadenceMs ?? MIN_PREVIEW_INTERVAL_MS, MIN_PREVIEW_INTERVAL_MS);
  }

  /** Sends the stream's pending state now when a cadence has passed since its last frame, else later. */
  private scheduleStream(id: string): void {
    const st = this.outStreams.get(id);
    if (!st || st.timer) return;
    const wait = st.lastFrameAt + this.streamIntervalMs - Date.now();
    if (wait <= 0) {
      this.cadence(id);
      return;
    }
    // Bounded: a clock set back must not hold the stroke for long.
    st.timer = setTimeout(() => {
      st.timer = null;
      // A stream ended (and maybe restarted under the same id) meanwhile owns no timer of this one.
      if (this.outStreams.get(id) === st) this.cadence(id);
    }, Math.min(wait, this.streamIntervalMs));
  }

  private cadence(id: string): void {
    const st = this.outStreams.get(id);
    if (!st || !this.ready || !this.ws) return;
    if (this.ws.bufferedAmount > PREVIEW_BACKLOG_BYTES) {
      // Congested: nothing is sent and nothing is forgotten; the next cadence sends it all.
      st.lastFrameAt = Date.now();
      if (st.latest) this.scheduleStream(id);
      return;
    }
    this.flushStream(id);
  }

  /** A token of the server's preview bucket, as PREVIEW_TOKEN_RATE allows. */
  private takePreviewToken(): boolean {
    const now = Date.now();
    const b = this.previewTokens ?? { tokens: PREVIEW_TOKEN_BURST, at: now };
    b.tokens = Math.min(PREVIEW_TOKEN_BURST, b.tokens + (Math.max(0, now - b.at) / 1000) * PREVIEW_TOKEN_RATE);
    b.at = now;
    this.previewTokens = b;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** The stream's pending state waits for the next cadence (no token now). */
  private deferStream(id: string): void {
    const st = this.outStreams.get(id);
    if (!st) return;
    st.lastFrameAt = Date.now();
    this.scheduleStream(id);
  }

  private sendKeyframe(id: string): void {
    const st = this.outStreams.get(id);
    const element = st?.latest;
    if (!st || !element || !this.ws) return;
    if (!this.takePreviewToken()) {
      this.deferStream(id);
      return;
    }
    st.latest = null;
    st.sent = { ...element };
    st.sentPoints = pointsOf(element).slice();
    st.lastFrameAt = Date.now();
    st.lastWriteAt = st.lastFrameAt;
    st.lastKeyframeAt = st.lastFrameAt;
    this.sendOn(this.ws, JSON.stringify({ t: 'preview', pageId: st.pageId, element }));
  }

  /** What changed since the last frame of the stream: new points, a set, or a keyframe. */
  private flushStream(id: string): void {
    const st = this.outStreams.get(id);
    const element = st?.latest;
    if (!st || !element || !this.ws) return;
    const points = pointsOf(element);
    const { sentPoints, sent, pageId } = st;
    // Only appended points can be deltas: a moved or removed point (a line's end) restarts the stream.
    const now = Date.now();
    let keyframe = now - st.lastWriteAt >= STREAM_REFRESH_MS
      || now - st.lastKeyframeAt >= KEYFRAME_REFRESH_MS
      || points.length < sentPoints.length
      || sentPoints.some((p, i) => p[0] !== points[i][0] || p[1] !== points[i][1]);
    const set: Record<string, unknown> = {};
    if (!keyframe) {
      const derived = element.type === 'freedraw' ? FREEDRAW_DERIVED : null;
      const keys = new Set([...Object.keys(element), ...Object.keys(sent)]);
      keys.forEach((k) => {
        if (keyframe || DERIVED_FIELDS.has(k) || derived?.has(k) || sameValue(element[k], sent[k])) return;
        if (SET_WHITELIST.includes(k)) set[k] = element[k];
        else keyframe = true;
      });
    }
    if (keyframe) {
      this.sendKeyframe(id);
      return;
    }
    const setKeys = Object.keys(set);
    const setNow = setKeys.length > 0 && this.takePreviewToken();
    st.latest = null;
    st.sent = { ...element };
    st.sentPoints = points.slice();
    if (setKeys.length > 0 && !setNow) {
      // No token: the changed fields stay pending (as last sent) for a later cadence.
      setKeys.forEach((k) => { st.sent[k] = sent[k]; });
      st.latest = element;
    }
    let wrote = false;
    if (points.length > sentPoints.length) {
      this.sendOn(this.ws, JSON.stringify({
        t: 'preview', pageId, id, from: sentPoints.length, pts: encodePoints(points, sentPoints.length),
      }));
      wrote = true;
    }
    if (setNow) {
      this.sendOn(this.ws, JSON.stringify({
        t: 'preview', pageId, id, set,
      }));
      wrote = true;
    }
    if (wrote) {
      st.lastFrameAt = Date.now();
      st.lastWriteAt = st.lastFrameAt;
    }
    if (st.latest) this.deferStream(id);
  }

  private send(message: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.sendOn(this.ws, JSON.stringify(message));
  }

  /** Every frame goes out here, so the hb capability knows when the client last sent. */
  private sendOn(ws: WebSocket, frame: string): void {
    ws.send(frame);
    this.lastSentAt = Date.now();
  }

  // -----------------------------------------------------------------------------------------------
  // Capabilities of the session (M0M1-SPEC section 4)

  private startSession(msg: Record<string, unknown>): void {
    this.stopSession();
    this.welcomeFeatures = Array.isArray(msg.features);
    this.features = this.welcomeFeatures
      ? (msg.features as unknown[]).filter((f): f is string => typeof f === 'string') : [];
    const hints = msg.reconnect as Partial<Backoff> | undefined;
    // A zero base would let a server that welcomes and closes keep the client in a tight loop.
    if (hints && Number.isFinite(hints.baseMs) && Number.isFinite(hints.maxMs)
      && hints.baseMs! > 0 && hints.maxMs! > 0) {
      this.backoff = {
        baseMs: Math.min(hints.baseMs!, MAX_RECONNECT_DELAY_MS),
        maxMs: Math.min(hints.maxMs!, MAX_RECONNECT_DELAY_MS),
      };
    }
    const idle = msg.idleTimeoutMs;
    this.idleTimeoutMs = typeof idle === 'number' && Number.isFinite(idle) && idle > 0 ? idle : null;
    const tick = msg.tickMs;
    this.serverTickMs = typeof tick === 'number' && Number.isFinite(tick) && tick > 0 ? tick : null;
    const cadence = msg.previewIntervalMs;
    this.previewCadenceMs = this.features.includes(PREVIEW_DELTA) && typeof cadence === 'number'
      && Number.isFinite(cadence) && cadence > 0 ? cadence : null;
    // Three hbs per idle timeout: one may sit behind a backlog and the server still sees life in time.
    this.hbSilenceMs = this.idleTimeoutMs ? Math.min(HB_SILENCE_MS, this.idleTimeoutMs / 3) : HB_SILENCE_MS;
    if (this.features.includes('hb')) this.armHeartbeat();
    if (this.welcomedBefore) this.unreportedReconnects += 1;
    this.welcomedBefore = true;
    const t = msg.telemetry as Partial<Telemetry> | undefined;
    if (this.features.includes('telemetry') && t && t.sampled === true
      && typeof t.intervalS === 'number' && t.intervalS > 0) {
      this.telemetry = { sampled: true, intervalS: t.intervalS };
      // What an earlier sampled socket measured but never reported is old by now: dropped. The
      // reconnects are kept apart, so the ones through unsampled sockets are reported too.
      this.stats.reset();
      for (; this.unreportedReconnects > 0; this.unreportedReconnects -= 1) this.stats.reconnect();
      this.startTelemetry(t.intervalS);
    }
  }

  /** Timers of the socket; the accumulated stats survive a reconnect. */
  private stopSession(): void {
    this.features = [];
    this.welcomeFeatures = false;
    this.serverTickMs = null;
    this.layerTier = null;
    this.previewCadenceMs = null;
    // Streams live on one socket: a new one starts every stroke with a keyframe, and its server
    // sends keyframes for every stream on subscribe.
    this.outStreams.forEach((st) => { if (st.timer) clearTimeout(st.timer); });
    this.outStreams.clear();
    this.receivers.clear();
    this.clearLosses();
    // The server's bucket is per connection: a new socket starts with a full one.
    this.previewTokens = null;
    this.telemetry = null;
    this.pingSent = null;
    if (this.hbTimer) clearTimeout(this.hbTimer);
    this.hbTimer = null;
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    // The browser keeps an observing observer (and this client through its callback) alive.
    this.longtaskObserver?.disconnect();
    this.longtaskObserver = null;
  }

  private armHeartbeat(): void {
    const silence = this.hbSilenceMs;
    // Wall clock (the tests mock Date): a clock set back leaves lastSentAt in the future, so the
    // wait is bounded and the silence restarts from now; the hb then goes out within 2 * silence.
    const wait = Math.min(Math.max(0, this.lastSentAt + silence - Date.now()), silence);
    this.hbTimer = setTimeout(() => {
      this.hbTimer = null;
      if (!this.ready) return;
      const now = Date.now();
      if (now < this.lastSentAt) this.lastSentAt = now;
      else if (now - this.lastSentAt >= silence) this.send({ t: 'hb' });
      this.armHeartbeat();
    }, wait);
  }

  private startTelemetry(intervalS: number): void {
    this.observeLongtasks();
    this.statsTimer = setInterval(() => {
      if (!this.ready) return;
      this.pingCounter += 1;
      this.pingSent = { id: this.pingCounter, at: nowMs() };
      this.send({ t: 'ping', id: this.pingCounter, ts: Date.now() });
      this.send(buildStats(this.stats));
      this.stats.reset();
    }, intervalS * 1000);
  }

  private observeLongtasks(): void {
    if (this.longtaskObserver || typeof PerformanceObserver === 'undefined'
      || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
    try {
      this.longtaskObserver = new PerformanceObserver((list) => {
        if (!this.telemetry) return;
        list.getEntries().forEach(() => this.stats.longtask());
      });
      this.longtaskObserver.observe({ type: 'longtask' });
    } catch {
      this.longtaskObserver = null;
    }
  }

  private onPong(msg: Record<string, unknown>): void {
    const sent = this.pingSent;
    if (!sent || msg.id !== sent.id) return;
    this.pingSent = null;
    this.stats.observeRtt((nowMs() - sent.at) / 1000);
  }

  // -----------------------------------------------------------------------------------------------

  /**
   * Stores new server copies and returns the ones they replace, with the copies actually stored. A
   * copy older than the shadow (a chunk built before an elements frame that slipped between two
   * chunks, or a duplicate) is skipped: a shadow never goes back to a lower version (spec 5.9 item 6).
   * `behind` is a full answer of a server whose seq is below ours (it lost writes): its copies win,
   * except over the ids in that set, set by frames that came after the answer was built.
   */
  private replaceShadows(elements: WireElement[], behind?: Set<string>): {
    applied: WireElement[]; previous: Map<string, WireElement>; kept: string[];
  } {
    const previous = new Map<string, WireElement>();
    const applied: WireElement[] = [];
    const kept: string[] = [];
    (Array.isArray(elements) ? elements : []).forEach((el) => {
      const old = this.shadows.get(el.id);
      if (old && isOlder(el, old) && (!behind || behind.has(el.id))) {
        kept.push(el.id);
        return;
      }
      if (old) previous.set(el.id, old);
      this.shadows.set(el.id, el);
      applied.push(el);
    });
    return { applied, previous, kept };
  }

  private bumpSeq(pageId: string, seq: unknown): void {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return;
    this.lastSeq.set(pageId, Math.max(this.lastSeq.get(pageId) ?? 0, seq));
    const answer = this.answers.get(pageId);
    if (answer) answer.seen = Math.max(answer.seen, seq);
  }

  private onMessage(text: string): void {
    const { diagnostics } = this.options;
    if (diagnostics) {
      this.onMessageObserved(text, diagnostics);
      return;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    this.onFrame(msg);
  }

  /** onMessage with JSON.parse timed and the frame and item types counted (diagnostics on). */
  private onMessageObserved(text: string, diagnostics: SyncDiagnostics): void {
    let msg: unknown;
    const started = diagnostics.now();
    try {
      msg = JSON.parse(text);
    } catch {
      diagnostics.parsed(diagnostics.now() - started, 'unparsed');
      return;
    }
    const ms = diagnostics.now() - started;
    if (!isFrame(msg)) {
      diagnostics.parsed(ms, 'other');
      return;
    }
    const items = msg.t === 'batch' && Array.isArray(msg.items)
      ? msg.items.map((item: unknown) => (isFrame(item) && typeof item.t === 'string' ? item.t : 'other'))
      : undefined;
    diagnostics.parsed(ms, typeof msg.t === 'string' ? msg.t : 'other', items);
    this.onFrame(msg);
  }

  private onFrame(msg: unknown): void {
    if (!isFrame(msg)) return;
    if (msg.t !== 'batch') {
      this.dispatch(msg, null);
      return;
    }
    // One envelope per tick (M2-SPEC section 3): its items are v1 frames, handled in order. Delivery
    // is read from the wall clock because ts is the server's Date.now(); without a numeric ts it is
    // not measured. Accepted with or without the grant: the frames inside are the same either way.
    if (!Array.isArray(msg.items)) return;
    const arrival = Date.now();
    const sent = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : null;
    const { ws } = this;
    for (let i = 0; i < msg.items.length; i += 1) {
      // A handler may have closed or replaced the socket: the rest belonged to the old one.
      if (this.ws !== ws) return;
      const item = msg.items[i];
      // Envelopes do not nest; anything else that is not a frame is skipped.
      if (isFrame(item) && item.t !== 'batch') this.dispatch(item, sent === null ? null : arrival - sent);
    }
  }

  /** One v1 frame; deliveryMs is set for the items of an envelope with a server time. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private dispatch(msg: Record<string, any>, deliveryMs: number | null): void {
    // Only a sampled client pays for the clock around the handlers.
    const part = this.telemetry && (CLIENT_PARTS as readonly string[]).includes(msg.t) ? msg.t as ClientPart : null;
    if (part && deliveryMs !== null) this.stats.observeDelivery(part, deliveryMs / 1000);
    const started = part ? nowMs() : 0;
    this.handle(msg);
    if (part && this.telemetry) this.stats.observeApply(part, (nowMs() - started) / 1000);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handle(msg: Record<string, any>): void {
    switch (msg.t) {
      case 'welcome':
        this.selfUserId = typeof msg.userId === 'string' ? msg.userId : null;
        this.ready = true;
        this.attempt = 0;
        this.unauthorizedRun = 0;
        this.handlers.onPermissions(msg.permissions);
        this.startSession(msg);
        this.handlers.onStatus('open');
        this.subscribed.forEach((pageId) => this.sendSubscribe(pageId));
        // The view needs the subscription: the hidden pages follow every subscribe.
        this.hidden.forEach((pageId) => { if (this.subscribed.has(pageId)) this.sendView(pageId, false); });
        // No page answer will release the pending commits of a page not subscribed: they go now, with
        // their original txId (the server takes a commit without a subscription and acks its author).
        // Those of subscribed pages wait for the answer's complete (spec 5.9 item 8).
        this.pending.forEach((p) => {
          if (!this.subscribed.has(p.pageId) && this.ws) this.sendOn(this.ws, p.message);
        });
        break;
      case 'bye':
        // Announces the close that follows; unknown or missing fields count as nothing.
        this.bye = {
          code: Number(msg.code) || 0,
          reason: typeof msg.reason === 'string' ? msg.reason : '',
          retryAfterMs: Number.isFinite(msg.retryAfterMs) && msg.retryAfterMs > 0
            ? Math.min(msg.retryAfterMs, MAX_RECONNECT_DELAY_MS) : 0,
        };
        break;
      case 'pong':
        this.onPong(msg);
        break;
      case 'page': {
        const pageId = String(msg.pageId);
        if (!this.subscribed.has(pageId)) return;
        const answer = this.answers.get(pageId);
        const seq = typeof msg.seq === 'number' && Number.isFinite(msg.seq) ? msg.seq : null;
        // A full answer below the seq we asked from: the server is behind us, its state is the truth.
        const behind = !!msg.full && seq !== null && answer?.since !== undefined && seq < answer.since;
        const { applied, previous, kept } = this.replaceShadows(
          msg.elements as WireElement[],
          behind ? answer!.touched : undefined,
        );
        const first = this.firstChunk.has(pageId);
        this.firstChunk.delete(pageId);
        // A chunk whose copies were all stale still counts: it may be the one that completes.
        this.handlers.onPage(pageId, applied, {
          full: !!msg.full, first, complete: !!msg.complete, previous, kept,
        });
        if (msg.complete) {
          this.answers.delete(pageId);
          // The one case where the seq goes down (I6: by full:true); what was applied since the subscribe stays.
          if (behind) this.lastSeq.set(pageId, Math.max(seq!, answer!.seen));
          else this.bumpSeq(pageId, msg.seq);
          // What the server may not have stored is re-sent with its original txId; the server
          // answers a commit it already applied with the same ack (de-duplication).
          this.pending.forEach((p) => { if (p.pageId === pageId && this.ws) this.sendOn(this.ws, p.message); });
        }
        break;
      }
      case 'ack': {
        const pending = this.pending.get(msg.txId);
        this.pending.delete(msg.txId);
        const pageId = pending?.pageId ?? '';
        const answer = this.answers.get(pageId);
        // The same rule as replaceShadows: an elements frame of a later seq may have come first. The
        // component then gets the newer copy held, or it would show (and later patch) the stale one.
        const results = (msg.results as ChangeResult[]).map((r) => {
          if (!r.element) return r;
          const old = this.shadows.get(r.element.id);
          if (old && isOlder(r.element, old)) return { ...r, element: old };
          this.shadows.set(r.element.id, r.element);
          answer?.touched.add(r.element.id);
          return r;
        });
        if (pageId && this.features.includes(VIEW) && this.hidden.has(pageId)) {
          // A hidden page gets acks but not the elements of others (M4 passive): the ack's seq is
          // only announced, or the catch-up on show would start past elements that never arrived.
          const { seq } = msg;
          if (typeof seq === 'number' && Number.isFinite(seq)) {
            this.announcedSeq.set(pageId, Math.max(this.announcedSeq.get(pageId) ?? 0, seq));
          }
        } else if (pageId) this.bumpSeq(pageId, msg.seq);
        this.handlers.onAck(pageId, results);
        break;
      }
      case 'elements': {
        const pageId = String(msg.pageId);
        const { applied, previous } = this.replaceShadows(msg.elements as WireElement[]);
        const answer = this.answers.get(pageId);
        applied.forEach((el) => answer?.touched.add(el.id));
        this.bumpSeq(pageId, msg.seq);
        // A frame whose every copy was stale changes nothing to show.
        if (this.subscribed.has(pageId) && applied.length) {
          this.handlers.onElements(pageId, applied, String(msg.by), previous);
        }
        break;
      }
      case 'preview':
        this.applyPreview(String(msg.pageId), msg.element, msg.by);
        break;
      case 'previews': {
        // The server's batch of a page's in-progress elements (the latest state of each).
        if (!Array.isArray(msg.previews)) break;
        const pageId = String(msg.pageId);
        // Stream items (preview-delta) carry a handle; the v1 items an element and its author.
        const streamItems: unknown[] = [];
        // The shared message of a tick carries this user's own previews too (spec 5.4): skip them.
        msg.previews.forEach((p: Record<string, unknown>) => {
          if (!isFrame(p)) return;
          if (typeof p.s === 'number') streamItems.push(p);
          else if (this.selfUserId === null || p.by !== this.selfUserId) {
            this.applyPreview(pageId, p.element as WireElement, p.by);
          }
        });
        if (streamItems.length) this.applyStreamItems(pageId, streamItems);
        break;
      }
      case 'layer':
        this.onLayer(msg);
        break;
      case 'seq': {
        // A hidden page changed (M4): nothing to apply, the next show catches up from lastSeq.
        const { seq } = msg;
        if (typeof msg.pageId !== 'string' || typeof seq !== 'number' || !Number.isFinite(seq)) break;
        if (!this.subscribed.has(msg.pageId)) break;
        this.announcedSeq.set(msg.pageId, Math.max(this.announcedSeq.get(msg.pageId) ?? 0, seq));
        break;
      }
      case 'permissions':
        this.handlers.onPermissions({
          canWrite: !!msg.canWrite, canEditOthers: !!msg.canEditOthers, hideOthers: !!msg.hideOthers,
        });
        break;
      case 'error':
        this.handlers.onError(String(msg.code), String(msg.message));
        break;
      default:
    }
  }

  /**
   * The stream items of one previews frame, rebuilt and handed over at once. An own keyframe is
   * left out, so the receiver never learns the handle and the stream's later items stay silent.
   */
  private applyStreamItems(pageId: string, items: unknown[]): void {
    if (!this.subscribed.has(pageId)) {
      if (this.telemetry) this.stats.preview(false);
      return;
    }
    const others = this.selfUserId === null ? items
      : items.filter((p) => !(isFrame(p) && p.k === 1 && p.by === this.selfUserId));
    let receiver = this.receivers.get(pageId);
    if (!receiver) {
      receiver = new PreviewReceiver();
      this.receivers.set(pageId, receiver);
    }
    const frame = receiver.apply(others, Date.now());
    const finished = new Set(frame.finished);
    const held = this.heldLosses.get(pageId);
    // Shown again (a keyframe caught it up) or closed by its writer: no longer a loss to hide.
    if (held) [...frame.elements.keys(), ...frame.finished].forEach((id) => held.ids.delete(id));
    const lost = frame.ended.filter((id) => !finished.has(id));
    if (lost.length || frame.resync.length) this.holdLosses(pageId, lost, frame.resync);
    const ended = frame.ended.filter((id) => finished.has(id));
    if (frame.elements.size || ended.length) {
      this.handlers.onPreviewFrame(
        pageId, [...frame.elements.values()] as WireElement[], ended, frame.finished, frame.authors,
      );
      if (this.telemetry) frame.elements.forEach(() => this.stats.preview(true));
    }
  }

  /**
   * Lost streams are hidden and resynced only after RESYNC_HOLD_MS: the keyframes of the same tick
   * may be in the next message. A stream caught up meanwhile asks nothing and keeps its budget.
   */
  private holdLosses(pageId: string, ids: string[], handles: number[]): void {
    let held = this.heldLosses.get(pageId);
    if (!held) {
      const entry = {
        ids: new Set<string>(),
        handles: new Set<number>(),
        timer: setTimeout(() => this.releaseLosses(pageId, entry), RESYNC_HOLD_MS),
      };
      held = entry;
      this.heldLosses.set(pageId, entry);
    }
    ids.forEach((id) => held!.ids.add(id));
    handles.forEach((s) => held!.handles.add(s));
  }

  private releaseLosses(pageId: string, held: { ids: Set<string>; handles: Set<number> }): void {
    if (this.heldLosses.get(pageId) !== held) return;
    this.heldLosses.delete(pageId);
    const receiver = this.receivers.get(pageId);
    if (!receiver || !this.subscribed.has(pageId)) return;
    held.handles.forEach((s) => {
      if (receiver.isLost(s)) this.send({ t: 'previewResync', pageId, s });
      else receiver.cancelResync(s);
    });
    if (held.ids.size) {
      const authors = new Map<string, string>();
      held.ids.forEach((id) => {
        const by = receiver.authorOf(id);
        if (by !== undefined) authors.set(id, by);
      });
      this.handlers.onPreviewFrame(pageId, [], [...held.ids], [], authors);
    }
  }

  private clearLosses(pageId?: string): void {
    this.heldLosses.forEach((held, page) => {
      if (pageId !== undefined && page !== pageId) return;
      clearTimeout(held.timer);
      this.heldLosses.delete(page);
    });
  }

  /** A preview of a page no longer followed is dropped (it arrived after the unsubscribe). */
  private applyPreview(pageId: string, element: WireElement, by: unknown): void {
    const applied = this.subscribed.has(pageId);
    // A missing or non-string author stays invalid (''), never the text 'undefined': the laser keys its
    // collaborators on it and drops an item without one; other previews do not read it.
    if (applied) this.handlers.onPreview(pageId, element, typeof by === 'string' ? by : '');
    if (this.telemetry) this.stats.preview(applied);
  }
}

/** The whiteboard socket of this BBB server, authenticated by the session token. */
export const whiteboardSocketUrl = (path: string, sessionToken: string, meetingId: string) => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const query = `sessionToken=${encodeURIComponent(sessionToken)}&meetingId=${encodeURIComponent(meetingId)}`;
  return `${protocol}//${window.location.host}${path}?${query}`;
};
