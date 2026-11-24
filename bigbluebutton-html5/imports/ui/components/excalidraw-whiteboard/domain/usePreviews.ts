import { useEffect, useRef } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { CurrentPage } from '../queries';
import { fromWire } from '../scene';
import { isSlideElement } from '../slide';
import type { WhiteboardSyncClient, WireElement } from '../sync/client';
import { waitBefore } from '../sync/commit';
import { acceptPreview as acceptPreviewWith, previewsFrame as previewsFrameWith } from '../sync/preview-frame';
import { SceneOp, restorePreviewsOp, takePreviews } from '../sync/scene-updates';
import { routePreview, routePreviewFrame } from '../sync/laser';
import { forceCopies as forceCopiesWith } from '../sync/server-merge';
import useLatest from './useLatest';

type SceneElement = ExcalidrawElement;

/**
 * The server's preview.timeoutMs (bbb-whiteboard-server2 config, 2000 by default): with preview-delta
 * it ends a stream without input for this long. The welcome does not carry it.
 */
const SERVER_PREVIEW_TIMEOUT_MS = 2000;

export interface Previews {
  /** Whether `id` is another user's in-progress element shown as a preview. */
  isPreview(id: string): boolean;
  /** The previews shown (id -> expiry timer), for the deps of the server merge. */
  map(): Map<string, ReturnType<typeof setTimeout>>;
  dropPreview(id: string): void;
  /** `id` is no longer shown as a preview (this user deleted it): its timer stops, the scene keeps it. */
  forget(id: string): void;
  onPreview(pageId: string, element: WireElement, by: string): void;
  onPreviewFrame(
    pageId: string, elements: WireElement[], ended: string[], finished: string[], authors: Map<string, string>,
  ): void;
  /** Sends this user's in-progress element (throttled). */
  send(): void;
  /** Closes this user's preview streams. */
  end(): void;
  /** Whether this user has a preview stream open. */
  hasOwnOpen(): boolean;
  /** Ends this user's streams and drops the previews shown, as the scene is swapped to another page. */
  resetForSwap(): void;
  /** Takes the previews shown (timers cleared) and gives the durable op restoring their elements; null when none. */
  takeShownRestore(): SceneOp<SceneElement> | null;
}

/** Previews of the Excalidraw whiteboard: other users' in-progress elements, and this user's. */
export default function usePreviews(o: {
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  client: () => WhiteboardSyncClient | null;
  pages: { shown(): CurrentPage | null };
  scene: {
    enqueueDurable(op: SceneOp<SceneElement>): void;
    enqueuePreview(op: SceneOp<SceneElement>): void;
    read(): readonly SceneElement[];
  };
  settings: { previewIntervalMs: number; previewTimeoutMs: number };
  /** The id of the custom shape being drawn, if any (read when a preview goes out). */
  drawingId: () => string | undefined;
  /** Where laser previews go, after the page's guards (sync/laser.ts). */
  laser: {
    receive(pageId: string, element: Record<string, unknown>, by: unknown): void;
    end(pageId: string, id: string, by: unknown): void;
  };
}): Previews {
  const {
    apiRef, client: syncClient, pages, scene, settings, drawingId, laser,
  } = o;
  const latest = useLatest({ settings });

  // Other users' in-progress elements shown as previews (id -> expiry timer).
  const previewsRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const lastPreviewAtRef = useRef(0);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // This user's elements with a preview stream open (preview-delta): page and element id.
  const ownPreviewsRef = useRef(new Map<string, string>());
  // Resends the text being edited while its author pauses (keepAlive).
  const keepAliveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---------------------------------------------------------------------------------------------
  // Previews: other users' in-progress elements, and this user's

  const dropPreview = (id: string) => {
    previewsRef.current.delete(id);
    const shadow = syncClient()?.shadows.get(id);
    if (shadow) {
      scene.enqueueDurable((current) => forceCopiesWith(
        current,
        [shadow],
        [],
        (wire) => fromWire(wire) as unknown as SceneElement[],
      ));
    } else scene.enqueueDurable((current) => current.filter((el) => el.id !== id));
  };

  /** Whether a preview of another user may be shown: not stale against the server copy. */
  const previewDeps = () => ({
    previews: previewsRef.current,
    shadows: syncClient()?.shadows,
    isSlide: isSlideElement,
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    timeoutMs: latest.current.settings.previewTimeoutMs,
    drop: dropPreview,
    fromWire: (elements: WireElement[]) => fromWire(elements) as unknown as SceneElement[],
  });

  const acceptPreview = (element: WireElement) => acceptPreviewWith(element, previewDeps());

  // The receive order of every preview: a hidden tab shows no preview (C1-SPEC: the ones shown were
  // ended when it was hidden) and only the shown page's previews count; then laser previews go to the
  // laser (never to the scene), the others on as before.
  const routeDeps = () => ({
    hidden: () => document.visibilityState === 'hidden',
    shownPageId: () => pages.shown()?.pageId,
    laser,
  });

  /** Another user's preview on the scene path (not a laser one): shown unless stale. */
  const showPreview = (element: WireElement) => {
    if (!acceptPreview(element)) return;
    // Excalidraw drops elements it cannot show yet (a shape still without a size).
    const [copy] = fromWire([element]) as unknown as SceneElement[];
    if (!copy) return;
    scene.enqueuePreview((current) => {
      const exists = current.some((el) => el.id === copy.id);
      return exists ? current.map((el) => (el.id === copy.id ? copy : el)) : [...current, copy];
    });
  };

  const onPreview = (pageId: string, element: WireElement, by: string) => {
    routePreview(pageId, element, by, routeDeps(), showPreview);
  };

  /**
   * One previews frame in stream form (preview-delta): every element it rebuilt and every stroke
   * it ended, in one scene update, however many writers are drawing.
   */
  const applyPreviews = (
    pageId: string, elements: WireElement[], ended: string[], finished: string[], authors: Map<string, string>,
  ) => routePreviewFrame(pageId, elements, ended, finished, authors, routeDeps(), (els, end, fin) => {
    scene.enqueuePreview((current) => previewsFrame(current, els, end, fin));
  });

  /** The scene with one previews frame applied (the transform of applyPreviews). */
  const previewsFrame = (
    current: readonly SceneElement[],
    elements: WireElement[],
    ended: string[],
    finished: string[],
  ): readonly SceneElement[] => previewsFrameWith(current, elements, ended, finished, previewDeps());

  /**
   * What goes out for this user's in-progress element `id`: the element, with its shape when it is
   * a text typed in a shape (a sticky note) that is not committed yet either; null when it is gone.
   */
  const inProgress = (id: string): SceneElement[] | null => {
    const elements = scene.read();
    const element = elements.find((el) => el.id === id);
    if (!element) return null;
    const containerId = element.type === 'text' ? element.containerId : null;
    const container = containerId ? elements.find((el) => el.id === containerId) : undefined;
    return container && !syncClient()?.shadows.has(container.id) ? [container, element] : [element];
  };

  const stopKeepAlive = () => {
    if (keepAliveTimerRef.current) clearTimeout(keepAliveTimerRef.current);
    keepAliveTimerRef.current = null;
  };

  /**
   * A text being edited is not committed until the edit ends, so others see it only as a preview,
   * and a preview without input expires (previewTimeoutMs on the readers, preview.timeoutMs on the
   * server with preview-delta, 2 s both). While its author pauses, the text is sent again at least
   * every half of that, unchanged, so it stays on the other boards.
   */
  const armKeepAlive = (id: string) => {
    stopKeepAlive();
    const every = Math.max(250, Math.min(latest.current.settings.previewTimeoutMs, SERVER_PREVIEW_TIMEOUT_MS) / 2);
    keepAliveTimerRef.current = setTimeout(() => {
      keepAliveTimerRef.current = null;
      const client = syncClient();
      const p = pages.shown();
      const editing = apiRef.current?.getAppState().editingTextElement;
      if (!client || !p || editing?.id !== id) return;
      const sending = inProgress(id);
      if (!sending) return;
      lastPreviewAtRef.current = Date.now();
      sending.forEach((el) => {
        ownPreviewsRef.current.set(el.id, p.pageId);
        client.previewRefresh(p.pageId, el as unknown as WireElement);
      });
      armKeepAlive(id);
    }, every);
  };

  /** Closes this user's preview streams (the stroke is done or cancelled); the commit follows. */
  const endPreviews = () => {
    stopKeepAlive();
    const client = syncClient();
    if (client?.previewDelta && previewTimerRef.current && ownPreviewsRef.current.size) {
      // The last changes are still behind the throttle: they go with the end (a cancelled element
      // is no longer in the scene and sends nothing).
      clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
      const elements = scene.read();
      ownPreviewsRef.current.forEach((pageId, id) => {
        const element = elements.find((el) => el.id === id);
        if (element && !element.isDeleted) client.preview(pageId, element as unknown as WireElement);
      });
    }
    ownPreviewsRef.current.forEach((pageId, id) => client?.previewEnd(pageId, id));
    ownPreviewsRef.current.clear();
  };

  const previewOne = (client: WhiteboardSyncClient, pageId: string, element: SceneElement) => {
    ownPreviewsRef.current.set(element.id, pageId);
    client.preview(pageId, element as unknown as WireElement);
  };

  /**
   * Sends this user's in-progress element at most every previewIntervalMs; the last state of a
   * burst (the last letter typed) always goes out, after the interval.
   */
  const sendPreview = () => {
    const client = syncClient();
    const p = pages.shown();
    const excalidraw = apiRef.current;
    if (!client || !p || !excalidraw) return;
    // With streams the client sends only what changed, at the server's cadence; reading the scene
    // at that cadence too keeps pointer events (60 to 120 per second) from scanning the board.
    const interval = client.previewDelta
      ? client.previewIntervalMs ?? latest.current.settings.previewIntervalMs
      : latest.current.settings.previewIntervalMs;
    const wait = waitBefore(lastPreviewAtRef.current, interval, Date.now());
    if (wait > 0) {
      if (!previewTimerRef.current) {
        previewTimerRef.current = setTimeout(() => {
          previewTimerRef.current = null;
          sendPreview();
        }, wait);
      }
      return;
    }
    const appState = excalidraw.getAppState();
    const id = appState.newElement?.id ?? appState.editingTextElement?.id ?? drawingId();
    if (!id) return;
    // Text typed in a shape (a sticky note) shows with its shape, which is not committed yet either.
    const sending = inProgress(id);
    if (!sending) return;
    lastPreviewAtRef.current = Date.now();
    // Another element is in progress now: the streams of the earlier one are over.
    if ([...ownPreviewsRef.current.keys()].some((open) => !sending.some((el) => el.id === open))) endPreviews();
    sending.forEach((el) => previewOne(client, p.pageId, el));
    if (appState.editingTextElement?.id === id) armKeepAlive(id);
    else stopKeepAlive();
  };

  useEffect(() => () => {
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    stopKeepAlive();
    previewsRef.current.forEach((timer) => clearTimeout(timer));
  }, []);

  return {
    isPreview: (id) => previewsRef.current.has(id),
    map: () => previewsRef.current,
    dropPreview,
    forget: (id) => {
      const timer = previewsRef.current.get(id);
      if (timer) clearTimeout(timer);
      previewsRef.current.delete(id);
    },
    onPreview,
    onPreviewFrame: applyPreviews,
    send: () => sendPreview(),
    end: () => endPreviews(),
    hasOwnOpen: () => ownPreviewsRef.current.size > 0,
    resetForSwap: () => {
      endPreviews();
      previewsRef.current.forEach((timer) => clearTimeout(timer));
      previewsRef.current.clear();
    },
    takeShownRestore: () => {
      const ids = takePreviews(previewsRef.current, clearTimeout);
      return ids.length ? restorePreviewsOp<SceneElement>(ids, (id) => {
        const shadow = syncClient()?.shadows.get(id);
        return shadow ? (fromWire([shadow]) as unknown as SceneElement[])[0] : undefined;
      }) : null;
    },
  };
}
