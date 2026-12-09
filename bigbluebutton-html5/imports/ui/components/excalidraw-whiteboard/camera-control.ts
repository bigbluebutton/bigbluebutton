// Camera control of the Excalidraw whiteboard: the zoom range of a page, the clamp to it, the view a
// page opens with and the presenter's wheel. Pure: the page, area and wheel event are read by the
// caller; camera.ts does the camera math.
import {
  Camera, Size, View, baseZoom, clampCamera, fromViewport, zoomAt,
  MAX_ZOOM_PERCENT, MIN_INFINITE_ZOOM_PERCENT, MIN_ZOOM_PERCENT,
} from './camera';

// The presenter's wheel: one event every WHEEL_STEP_INTERVAL_MS makes a step (25% of zoom at the
// pointer, or a scroll 2.5 times the wheel distance); the events in between zoom by
// WHEEL_BETWEEN_STEPS_ZOOM or scroll by the wheel distance.
export const WHEEL_STEP_INTERVAL_MS = 175;
export const WHEEL_ZOOM_STEP = 0.25;
export const WHEEL_SCROLL_FACTOR = 2.5;
export const WHEEL_BETWEEN_STEPS_ZOOM = 1.08;

export interface ZoomLimits {
  base: number;
  min: number;
  max: number;
  infinite: boolean;
}

export function zoomLimits(slide: Size, area: Size, fitToWidth: boolean, infinite: boolean): ZoomLimits {
  const base = baseZoom(slide, area, fitToWidth);
  const min = (infinite ? MIN_INFINITE_ZOOM_PERCENT : MIN_ZOOM_PERCENT) / 100;
  return {
    base, min: base * min, max: base * (MAX_ZOOM_PERCENT / 100), infinite,
  };
}

/** Keeps a camera within the zoom range and, unless the board is infinite, on the slide. */
export function limitCamera(camera: Camera, limits: ZoomLimits, slide: Size, area: Size): Camera {
  const { min, max, infinite } = limits;
  let next = camera;
  const z = Math.min(max, Math.max(min, camera.z));
  if (z !== camera.z) next = zoomAt(camera, z, { x: area.width / 2, y: area.height / 2 });
  return infinite ? next : clampCamera(next, slide, area);
}

export function zoomPercent(camera: Camera, base: number): number {
  return Math.round((camera.z / base) * 100);
}

export interface PageView {
  xOffset: unknown;
  yOffset: unknown;
  scaledViewBoxWidth?: number | null;
  scaledViewBoxHeight?: number | null;
  scaledWidth: number;
  scaledHeight: number;
}

/** The view a page opens with: its stored viewport, or the default one for a new page. */
export function viewOfPage(p: PageView): View {
  return {
    xOffset: Number(p.xOffset) || 0,
    yOffset: Number(p.yOffset) || 0,
    viewBoxWidth: p.scaledViewBoxWidth || p.scaledWidth,
    viewBoxHeight: p.scaledViewBoxHeight || p.scaledHeight,
  };
}

export function cameraForView(view: View, slide: Size, area: Size, fitToWidth: boolean, limits: ZoomLimits): Camera {
  return limitCamera(fromViewport(view, slide, area, fitToWidth), limits, slide, area);
}

/** Whether this wheel event is a step, and the new last-step time. */
export function wheelStep(lastStepAt: number, now: number): { isStep: boolean; lastStepAt: number } {
  const isStep = now - lastStepAt >= WHEEL_STEP_INTERVAL_MS;
  return { isStep, lastStepAt: isStep ? now : lastStepAt };
}

export interface WheelInput {
  deltaY: number;
  isStep: boolean;
  /** wheelZoomRequiresCtrl && !ctrl && !meta */
  scrollOnly: boolean;
  /** The pointer, in the area's coordinates. */
  pointer: { x: number; y: number };
}

/** The camera the wheel asks for (the caller passes it to userCamera); `deltaY` is not zero. */
export function wheelCamera(camera: Camera, input: WheelInput, limits: { base: number; infinite: boolean }): Camera {
  const { deltaY, isStep } = input;
  if (input.scrollOnly) {
    const distance = isStep ? deltaY * WHEEL_SCROLL_FACTOR : deltaY;
    return { ...camera, y: camera.y - distance / camera.z };
  }
  const { base, infinite } = limits;
  const level = camera.z / base;
  const minLevel = (infinite ? MIN_INFINITE_ZOOM_PERCENT : MIN_ZOOM_PERCENT) / 100;
  const maxLevel = MAX_ZOOM_PERCENT / 100;
  let next: number;
  if (isStep) {
    next = deltaY < 0 ? Math.min(level + WHEEL_ZOOM_STEP, maxLevel) : Math.max(level - WHEEL_ZOOM_STEP, minLevel);
  } else {
    next = deltaY < 0 ? level * WHEEL_BETWEEN_STEPS_ZOOM : level / WHEEL_BETWEEN_STEPS_ZOOM;
  }
  return zoomAt(camera, base * next, input.pointer);
}

/** A point in the area's coordinates (screen pixels from the board's top left corner). */
export interface AreaPoint {
  x: number;
  y: number;
}

/** Two fingers closer than this (in pixels) give no distance to zoom from. */
export const MIN_PINCH_DISTANCE = 1;

/** Where a two-finger gesture started: the camera then, and the fingers' distance and midpoint. */
export interface PinchStart {
  camera: Camera;
  distance: number;
  center: AreaPoint;
}

export const fingerDistance = (a: AreaPoint, b: AreaPoint) => Math.hypot(a.x - b.x, a.y - b.y);
export const fingerCenter = (a: AreaPoint, b: AreaPoint): AreaPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * The camera of a two-finger gesture (the caller passes it to userCamera): the zoom of the start
 * times the change of the fingers' distance, within [min, max], and the scene point that was between
 * the fingers at the start kept between them, wherever they moved (a pan and a zoom at once). Fingers
 * that started at one point give no zoom and no pan: the start camera.
 */
export function pinchCamera(
  start: PinchStart,
  distance: number,
  center: AreaPoint,
  limits: { min: number; max: number },
): Camera {
  const { camera } = start;
  if (!(start.distance >= MIN_PINCH_DISTANCE) || !Number.isFinite(distance) || !(camera.z > 0)) return camera;
  const z = Math.min(limits.max, Math.max(limits.min, camera.z * (distance / start.distance)));
  const sceneX = start.center.x / camera.z - camera.x;
  const sceneY = start.center.y / camera.z - camera.y;
  return { x: center.x / z - sceneX, y: center.y / z - sceneY, z };
}

/** A box's place on screen (getBoundingClientRect). */
export interface ScreenBox {
  top: number;
  left: number;
}

/**
 * The board moved on screen without changing size (an ancestor grew around it). Excalidraw measures
 * its position only when its own size changes, so pointer coordinates go wrong until it measures again.
 * Sub-pixel differences are layout rounding, not a move.
 */
export function boxMoved(prev: ScreenBox | null, next: ScreenBox): boolean {
  if (!prev) return false;
  return Math.abs(prev.top - next.top) >= 0.5 || Math.abs(prev.left - next.left) >= 0.5;
}
