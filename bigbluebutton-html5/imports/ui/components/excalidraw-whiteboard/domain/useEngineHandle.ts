import React, { useEffect } from 'react';
import { exportToBlob } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Camera } from '../camera';
import { sendKey } from '../dom/send-key';
import type { CurrentPage } from '../queries';
import type { WhiteboardSyncClient } from '../sync/client';

/** What the presentation area drives (the shell's WhiteboardEngine, structurally). */
interface Engine {
  undo(): void;
  redo(): void;
  clearPage(): void;
  resetCamera(): void;
  exportSnapshotPng(): Promise<string>;
}

/** The engine handle (presentation area) and the test handle (DESIGN.md 10.3) of the Excalidraw whiteboard. */
export default function useEngineHandle(o: {
  api: ExcalidrawImperativeAPI | null;
  container: React.RefObject<HTMLDivElement>;
  client: () => WhiteboardSyncClient | null;
  pages: { shown(): CurrentPage | null };
  camera: { applied(): Camera | null; userCamera(wanted: Camera): void; resetToSlide(): void };
  previews: { isPreview(id: string): boolean };
  laser: { state(): unknown };
  setEngine: (engine: Engine | null) => void;
  onMounted: () => void;
}): void {
  const {
    api, container: containerRef, client, pages, camera: cameraControl, previews, laser, setEngine, onMounted,
  } = o;

  // ---------------------------------------------------------------------------------------------
  // Engine handle (presentation area) and test handle (DESIGN.md 10.3)

  useEffect(() => {
    if (!api) return undefined;
    const clickExcalidraw = (testId: string, key: KeyboardEventInit) => {
      const button = containerRef.current?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
      if (button) button.click();
      else sendKey(containerRef.current?.querySelector('.excalidraw'), key);
    };
    const engine: Engine = {
      undo: () => clickExcalidraw('button-undo', { key: 'z', code: 'KeyZ', ctrlKey: true }),
      redo: () => clickExcalidraw('button-redo', {
        key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true,
      }),
      clearPage: () => {
        const p = pages.shown();
        if (p) client()?.clearPage(p.pageId);
      },
      resetCamera: () => cameraControl.resetToSlide(),
      exportSnapshotPng: async () => {
        const blob = await exportToBlob({
          elements: api.getSceneElements(),
          appState: { ...api.getAppState(), exportBackground: true, viewBackgroundColor: '#ffffff' },
          files: api.getFiles(),
          mimeType: 'image/png',
        });
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      },
    };
    setEngine(engine);
    const element = containerRef.current as HTMLDivElement & { bbbWhiteboardEditor?: unknown };
    element.bbbWhiteboardEditor = {
      getCamera: () => ({ ...(cameraControl.applied() ?? { x: 0, y: 0, z: 1 }) }),
      setCamera: (camera: Camera) => cameraControl.userCamera(camera),
      getCurrentPageId: () => `page:${pages.shown()?.pageId ?? ''}`,
      // The capabilities the whiteboard server granted on the current socket (preview-delta, batch).
      getSyncFeatures: () => [...(client()?.grantedFeatures ?? [])],
      // The laser of this board (sync/laser.ts): collaborators shown, queues, ids, generation, timers.
      getLaserState: () => laser.state(),
      // The freedraw strokes of the scene, the one being drawn included (previews, M3-SPEC section 4).
      getFreedrawElements: () => {
        const inProgress = api.getAppState().newElement?.id;
        return api.getSceneElementsIncludingDeleted()
          .filter((el) => el.type === 'freedraw' && !el.isDeleted)
          .map((el) => ({
            id: el.id,
            x: el.x,
            y: el.y,
            points: (el as unknown as { points: [number, number][] }).points.map(([px, py]) => [px, py]),
            inProgress: el.id === inProgress,
            preview: previews.isPreview(el.id),
          }));
      },
      getViewportScreenBounds: () => {
        const box = containerRef.current!.getBoundingClientRect();
        return {
          x: box.x, y: box.y, w: box.width, h: box.height,
        };
      },
    };
    onMounted();
    return () => {
      setEngine(null);
      delete element.bbbWhiteboardEditor;
    };
  }, [api]);
}
