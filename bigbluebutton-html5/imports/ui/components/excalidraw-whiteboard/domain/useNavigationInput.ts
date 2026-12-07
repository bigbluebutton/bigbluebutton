import React, { useEffect, useRef } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Camera } from '../camera';
import {
  AreaPoint, PinchStart, ZoomLimits, fingerCenter, fingerDistance, pinchCamera, wheelCamera, wheelStep,
} from '../camera-control';
import type { CurrentPage } from '../queries';
import useLatest from './useLatest';

/** Excalidraw's onPointerUpdate payload (scene coordinates). */
export interface PointerUpdate {
  pointer: { x: number; y: number; tool?: 'pointer' | 'laser' };
  button?: 'up' | 'down';
}

export interface NavigationInput {
  /** Capture handler of keydown on the board: arrows on its controls, the presenter's slide change. */
  onKeyDownCapture(event: React.KeyboardEvent): void;
  /** Excalidraw's pointer update: publishes this user's cursor, and feeds the laser while it is the tool. */
  onPointerUpdate(payload: PointerUpdate): void;
}

// The buttons of the board's own controls: the toolbar, its menus and the style panel (Excalidraw's
// properties panel). Excalidraw handles the keys of its container, the style panel included, and
// would nudge the selected elements with an arrow typed on one of its buttons.
const CONTROL_GROUP = '[role="toolbar"], [role="menu"], .App-menu__left fieldset, .App-menu__left .buttonList';
const STYLE_PANEL = '.App-menu__left';
const ARROW_STEP: Record<string, number> = {
  ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1,
};

/**
 * An arrow typed on a button of the board's controls belongs to them (issue 26773): it moves the
 * focus to the next or previous button of the same group, stopping at the ends, and reaches neither
 * Excalidraw nor the presenter's slide change. True when the key was taken.
 */
export function takeControlArrow(event: React.KeyboardEvent, container: HTMLElement | null): boolean {
  const step = ARROW_STEP[event.key];
  const { target } = event;
  if (!step || !(target instanceof HTMLButtonElement) || !container?.contains(target)) return false;
  const group = target.closest(CONTROL_GROUP);
  if (!group && !target.closest(STYLE_PANEL)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!group) return true;
  const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
    .filter((button) => button.closest(CONTROL_GROUP) === group);
  const next = buttons[Math.min(Math.max(buttons.indexOf(target) + step, 0), buttons.length - 1)];
  next?.focus();
  return true;
}

/** Navigation input of the Excalidraw whiteboard: wheel, pointer and Space of the camera, arrow keys, cursor. */
export default function useNavigationInput(o: {
  container: React.RefObject<HTMLDivElement>;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  camera: {
    applied(): Camera | null;
    userCamera(wanted: Camera): void;
    gestureCamera(wanted: Camera): void;
    viewerMayPan(): boolean;
    limits(): ZoomLimits;
  };
  pages: { shown(): CurrentPage | null };
  isPresenter: boolean;
  hasWBAccess: boolean;
  wheelZoomRequiresCtrl: boolean;
  canWrite: boolean;
  skipToSlide: (num: number, seenTotalPages: number) => void;
  publishCursor: (whiteboardId: string, x: number, y: number) => void;
  laser: { onPointer(x: number, y: number, button: 'up' | 'down'): void };
}): NavigationInput {
  const {
    container: containerRef, apiRef, camera: cameraControl, pages, isPresenter, hasWBAccess, wheelZoomRequiresCtrl,
    canWrite, skipToSlide, publishCursor, laser,
  } = o;
  const latest = useLatest({
    isPresenter, hasWBAccess, wheelZoomRequiresCtrl, canWrite, skipToSlide, publishCursor,
  });

  const lastWheelStepAtRef = useRef(0);
  const spaceHeldRef = useRef(false);

  const onPointerUpdate = (payload: PointerUpdate) => {
    const { x, y, tool } = payload.pointer;
    const p = pages.shown();
    if (p && (latest.current.isPresenter || latest.current.hasWBAccess)) {
      latest.current.publishCursor(p.pageId, x, y);
    }
    if (tool === 'laser' && latest.current.canWrite) laser.onPointer(x, y, payload.button === 'down' ? 'down' : 'up');
  };

  // ---------------------------------------------------------------------------------------------
  // Arrows typed on the board's controls move between their buttons. Presenter arrow keys change
  // slides when nothing is selected or edited;
  // a wheel without Ctrl zooms when the server prefers wheel zoom.
  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    if (takeControlArrow(event, containerRef.current)) return;
    if (!latest.current.isPresenter || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    const appState = apiRef.current?.getAppState();
    if (!appState || appState.editingTextElement || Object.keys(appState.selectedElementIds).length) return;
    const p = pages.shown();
    if (!p) return;
    const next = p.num + (event.key === 'ArrowRight' ? 1 : -1);
    if (next < 1 || next > p.totalPages) return;
    event.stopPropagation();
    latest.current.skipToSlide(next, p.totalPages);
  };

  // Navigation input. The presenter's wheel (a touchpad's two-finger move and pinch arrive as wheel
  // events) moves the BBB camera, which keeps the view on the slide, instead of reaching Excalidraw.
  // Users who follow the presenter do not move their view: their wheel is dropped, and so is their
  // pointer on the board when they cannot draw (Excalidraw's view mode would pan with it) or when
  // it would pan (hand tool, Space held).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!latest.current.isPresenter) {
        if (cameraControl.viewerMayPan()) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const camera = cameraControl.applied();
      if (!camera) return;
      event.preventDefault();
      event.stopPropagation();
      const { deltaY } = event;
      if (!deltaY) return;
      const { isStep, lastStepAt } = wheelStep(lastWheelStepAtRef.current, performance.now());
      lastWheelStepAtRef.current = lastStepAt;
      const scrollOnly = latest.current.wheelZoomRequiresCtrl && !event.ctrlKey && !event.metaKey;
      let pointer = { x: 0, y: 0 };
      if (!scrollOnly) {
        const box = container.getBoundingClientRect();
        pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
      }
      cameraControl.userCamera(wheelCamera(camera, {
        deltaY, isStep, scrollOnly, pointer,
      }, cameraControl.limits()));
    };
    const pans = (event: PointerEvent) => spaceHeldRef.current
      || (event.button === 0 && apiRef.current?.getAppState().activeTool.type === 'hand');

    // Two-finger touch gestures (pinch and two-finger pan) are the board's, not Excalidraw's: its own
    // handler loses one finger's move when both move in the same frame, so the zoom drifts away from
    // the point between the fingers. Excalidraw still gets the pointer downs and ups (the second finger
    // drops the stroke the first one started), but none of the moves from the second finger down until
    // every finger is up; the camera follows the fingers (pinchCamera) for whoever may move it.
    const touches = new Map<number, AreaPoint>();
    let pinch: PinchStart | null = null;
    let gesture = false;
    const areaPoint = (event: PointerEvent): AreaPoint => {
      const box = container.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const fingers = () => [...touches.values()].slice(0, 2);
    const onTouchPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      touches.set(event.pointerId, areaPoint(event));
      if (touches.size !== 2) return;
      gesture = true;
      const camera = cameraControl.applied();
      const [a, b] = fingers();
      pinch = camera ? { camera, distance: fingerDistance(a, b), center: fingerCenter(a, b) } : null;
    };
    // Each finger's move is its own pointermove: the camera follows once per frame, with both moves.
    let frame: number | null = null;
    const followFingers = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (!pinch || touches.size !== 2) return;
      const [a, b] = fingers();
      const center = fingerCenter(a, b);
      cameraControl.gestureCamera(pinchCamera(pinch, fingerDistance(a, b), center, cameraControl.limits()));
      // Others see this user's cursor where the gesture is, between the fingers.
      const camera = cameraControl.applied();
      const p = pages.shown();
      if (camera && p && (latest.current.isPresenter || latest.current.hasWBAccess)) {
        latest.current.publishCursor(p.pageId, center.x / camera.z - camera.x, center.y / camera.z - camera.y);
      }
    };
    const onTouchPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return;
      touches.set(event.pointerId, areaPoint(event));
      if (!gesture) return;
      event.stopPropagation();
      if (pinch && frame === null) frame = requestAnimationFrame(followFingers);
    };
    const onTouchPointerUp = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return;
      // The moves still waiting for their frame count, from before the finger left.
      if (frame !== null) followFingers();
      touches.delete(event.pointerId);
      // A finger lifted ends the pinch; the one left does not draw or pan until it is lifted too.
      if (touches.size < 2) pinch = null;
      if (touches.size === 0) gesture = false;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      onTouchPointerDown(event);
      if (latest.current.isPresenter || cameraControl.viewerMayPan()) return;
      if (latest.current.canWrite && !pans(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeldRef.current = event.type === 'keydown';
    };
    const onBlur = () => { spaceHeldRef.current = false; };
    container.addEventListener('wheel', onWheel, { capture: true, passive: false });
    container.addEventListener('pointerdown', onPointerDown, { capture: true });
    container.addEventListener('pointermove', onTouchPointerMove, { capture: true });
    // On window: a finger lifted off the board must still count.
    window.addEventListener('pointerup', onTouchPointerUp, true);
    window.addEventListener('pointercancel', onTouchPointerUp, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      container.removeEventListener('wheel', onWheel, { capture: true });
      container.removeEventListener('pointerdown', onPointerDown, { capture: true });
      container.removeEventListener('pointermove', onTouchPointerMove, { capture: true });
      window.removeEventListener('pointerup', onTouchPointerUp, true);
      window.removeEventListener('pointercancel', onTouchPointerUp, true);
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return { onKeyDownCapture, onPointerUpdate };
}
