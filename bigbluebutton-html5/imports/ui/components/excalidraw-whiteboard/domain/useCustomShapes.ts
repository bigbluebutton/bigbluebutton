import React, { useEffect, useRef } from 'react';
import { CaptureUpdateAction, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { sendKey } from '../dom/send-key';
import { itemStyle, noteElement, triangleElement } from '../scene';
import { BbbToolId, CUSTOM_NOTE } from '../tools';

type SceneElement = ExcalidrawElement;

export interface CustomShapes {
  /** The id of the custom shape being drawn (what the previews send), if any. */
  drawingId(): string | undefined;
}

/** The custom tools (triangle, sticky note) of the Excalidraw whiteboard, drawn from its pointer events. */
export default function useCustomShapes(o: {
  api: ExcalidrawImperativeAPI | null;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  container: React.RefObject<HTMLDivElement>;
  selectTool: (tool: BbbToolId) => void;
  previews: { send(): void; end(): void };
  scheduleFlush: () => void;
  canWrite: boolean;
}): CustomShapes {
  const {
    api, apiRef, container: containerRef, selectTool, previews, scheduleFlush, canWrite,
  } = o;

  // The custom shape being drawn.
  const drawingRef = useRef<{ id: string; origin: { x: number; y: number } } | null>(null);

  // Custom tools (triangle, sticky note) draw from Excalidraw's pointer events.
  useEffect(() => {
    if (!api) return undefined;
    const offDown = api.onPointerDown((tool, state) => {
      if (tool.type !== 'custom') return;
      const origin = { x: state.origin.x, y: state.origin.y };
      const style = itemStyle(api.getAppState() as unknown as Record<string, unknown>);
      if (tool.customType === CUSTOM_NOTE) {
        const note = noteElement(origin, style) as unknown as SceneElement;
        api.updateScene({
          elements: [...api.getSceneElementsIncludingDeleted(), note],
          appState: { selectedElementIds: { [note.id]: true } } as unknown as AppState,
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        selectTool('select');
        // Enter on a selected container starts editing its text, as a double click would.
        requestAnimationFrame(() => sendKey(containerRef.current?.querySelector('.excalidraw'), { key: 'Enter', code: 'Enter' }));
        return;
      }
      const triangle = triangleElement(origin, origin, style) as unknown as SceneElement;
      drawingRef.current = { id: triangle.id, origin };
      window.addEventListener('pointermove', growTriangle);
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted(), triangle],
        captureUpdate: CaptureUpdateAction.EVENTUALLY,
      });
    });
    const offUp = api.onPointerUp(() => {
      const drawing = drawingRef.current;
      if (!drawing) return;
      window.removeEventListener('pointermove', growTriangle);
      drawingRef.current = null;
      previews.end();
      api.updateScene({
        appState: { selectedElementIds: { [drawing.id]: true } } as unknown as AppState,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      selectTool('select');
      scheduleFlush();
    });
    return () => {
      offDown();
      offUp();
      window.removeEventListener('pointermove', growTriangle);
    };
  }, [api]);

  /** The triangle being drawn follows the pointer (Excalidraw leaves custom tools to the host). */
  const growTriangle = (event: PointerEvent) => {
    const drawing = drawingRef.current;
    const excalidraw = apiRef.current;
    if (!drawing || !excalidraw) return;
    const appState = excalidraw.getAppState();
    const corner = viewportCoordsToSceneCoords({ clientX: event.clientX, clientY: event.clientY }, appState);
    const style = itemStyle(appState as unknown as Record<string, unknown>);
    const updated = triangleElement(drawing.origin, corner, style, drawing.id) as unknown as SceneElement;
    excalidraw.updateScene({
      elements: excalidraw.getSceneElementsIncludingDeleted().map((el) => (el.id === drawing.id ? updated : el)),
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    });
    previews.send();
  };

  // Losing write access ends any edit (the custom shape part of the write-access effect).
  useEffect(() => {
    if (!api) return;
    if (!canWrite) drawingRef.current = null;
  }, [canWrite]);

  return { drawingId: () => drawingRef.current?.id };
}
