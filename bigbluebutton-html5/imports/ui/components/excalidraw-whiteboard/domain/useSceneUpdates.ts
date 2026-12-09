import { useEffect, useRef } from 'react';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import logger from '/imports/startup/client/logger';
import { SceneOp, SceneUpdates } from '../sync/scene-updates';
import type { WhiteboardDiagnostics } from '../sync/diagnostics';

type SceneElement = ExcalidrawElement;

/** The scene's size is counted at most this often (diagnostics on), on the frame after a write. */
const TOTALS_SAMPLE_MS = 1000;

export interface SceneWriter {
  /** The live scene, deleted elements included (empty before the API is set). */
  read(): readonly SceneElement[];
  /** Writes the scene at once, outside Excalidraw's history. */
  writeNow(elements: readonly SceneElement[]): void;
  enqueueDurable(op: SceneOp<SceneElement>): void;
  enqueuePreview(op: SceneOp<SceneElement>): void;
  flushNow(): number;
  setVisible(visible: boolean): void;
  /** Drops what is queued; the instance stays (nothing is created if there is none). */
  clear(): void;
}

/** The scene reads and writes of the Excalidraw whiteboard, with the per-frame coalescer of remote changes. */
export default function useSceneUpdates(
  apiRef: { readonly current: ExcalidrawImperativeAPI | null },
  diagnostics: WhiteboardDiagnostics | null = null,
): SceneWriter {
  const scene = () => apiRef.current?.getSceneElementsIncludingDeleted() ?? [];

  const replaceScene = (elements: readonly SceneElement[]) => {
    apiRef.current?.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
  };

  // Diagnostics on: live elements and freedraw points, counted on the frame after a write (outside the
  // timed write) and at most once per TOTALS_SAMPLE_MS. A write inside that interval is not dropped:
  // it arms one sample for the interval's end, or the totals would keep the scene of the first write
  // (an empty page) when the next ones (the acks of the first strokes) come less than a second later.
  const totalsRef = useRef<{
    frame: number | null; timer: ReturnType<typeof setTimeout> | null; at: number;
  } | null>(null);
  const sampleTotals = (d: WhiteboardDiagnostics) => {
    if (!totalsRef.current) totalsRef.current = { frame: null, timer: null, at: -Infinity };
    const t = totalsRef.current;
    if (t.frame !== null || t.timer !== null) return;
    const sample = () => {
      t.frame = requestAnimationFrame(() => {
        t.frame = null;
        const started = d.now();
        t.at = started;
        const elements = apiRef.current?.getSceneElements() ?? [];
        let points = 0;
        elements.forEach((el) => { if (el.type === 'freedraw') points += el.points.length; });
        d.sceneTotals(elements.length, points, d.now() - started);
      });
    };
    const wait = t.at + TOTALS_SAMPLE_MS - d.now();
    if (wait > 0) {
      t.timer = setTimeout(() => { t.timer = null; sample(); }, wait);
      return;
    }
    sample();
  };

  // Remote changes: transforms of the live scene, applied in one write per animation frame; previews
  // are dropped while the tab is hidden (C1-SPEC). One instance per mount: the socket effect clears
  // it, the unmount disposes it. Local paths that write at once call flushNow() first.
  const updatesRef = useRef<SceneUpdates<SceneElement> | null>(null);
  const sceneUpdates = () => {
    if (!updatesRef.current) {
      const updates = new SceneUpdates<SceneElement>({
        read: () => apiRef.current?.getSceneElementsIncludingDeleted() ?? null,
        write: (elements) => replaceScene(elements),
        scheduler: {
          request: (cb) => requestAnimationFrame(cb),
          cancel: (handle) => cancelAnimationFrame(handle as number),
        },
        onError: (error) => logger.warn({ logCode: 'excalidraw_whiteboard_scene_update_failed', extraInfo: { error: String(error) } },
          'A whiteboard scene update failed'),
        // After the write's end is taken, so the sampling is not in the timed write.
        observer: diagnostics ? {
          now: () => diagnostics.now(),
          applied: (start, opsEnd, writeEnd, scheduled, threw) => {
            diagnostics.applied(start, opsEnd, writeEnd, scheduled, threw);
            if (writeEnd !== null) sampleTotals(diagnostics);
          },
          flushNowCalled: () => diagnostics.flushNowCalled(),
          noLiveScene: () => diagnostics.noLiveScene(),
        } : undefined,
      });
      diagnostics?.attachScene(() => updates.counters);
      // Read by the load harness's browser probe: frames flushed, operations applied, writes.
      (window as unknown as { bbbWhiteboardScene?: SceneUpdates<SceneElement>['counters'] }).bbbWhiteboardScene = updates.counters;
      updatesRef.current = updates;
    }
    return updatesRef.current;
  };

  useEffect(() => () => {
    // Unmount: no frame runs and nothing touches the scene afterwards.
    updatesRef.current?.dispose();
    const t = totalsRef.current;
    if (t?.frame !== null && t?.frame !== undefined) cancelAnimationFrame(t.frame);
    if (t?.timer !== null && t?.timer !== undefined) clearTimeout(t.timer);
  }, []);

  return {
    read: scene,
    writeNow: replaceScene,
    enqueueDurable: (op) => sceneUpdates().enqueueDurable(op),
    enqueuePreview: (op) => sceneUpdates().enqueuePreview(op),
    flushNow: () => sceneUpdates().flushNow(),
    setVisible: (visible) => sceneUpdates().setVisible(visible),
    clear: () => { updatesRef.current?.clear(); },
  };
}
