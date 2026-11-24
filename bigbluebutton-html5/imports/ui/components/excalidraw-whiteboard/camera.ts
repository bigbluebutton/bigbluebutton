// Camera math of the Excalidraw whiteboard. Excalidraw maps a scene point to the screen as
// (point + scroll) * zoom, so a camera here is
// { x: scrollX, y: scrollY, z: zoom } and the presentation viewport contract (presentationSetZoom with
// x/y offsets and width/height ratios in percent of the slide) carries over unchanged.

export interface Camera {
  x: number;
  y: number;
  z: number;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_ZOOM_PERCENT = 100;
export const MIN_INFINITE_ZOOM_PERCENT = 25;
export const MAX_ZOOM_PERCENT = 400;

const finite = (v: number, fallback: number) => (Number.isFinite(v) && v > 0 ? v : fallback);

/** Zoom at which the slide fits the area (fit to width: the width only). */
export function baseZoom(slide: Size, area: Size, fitToWidth: boolean): number {
  if (!(slide.width > 0) || !(slide.height > 0) || !(area.width > 0) || !(area.height > 0)) return 1;
  const byWidth = area.width / slide.width;
  return finite(fitToWidth ? byWidth : Math.min(byWidth, area.height / slide.height), 1);
}

/** A dimension of the slide either fits (then it is centered) or it is scrolled within its bounds. */
function clampAxis(offset: number, slideLength: number, viewLength: number): number {
  if (slideLength <= viewLength) return (viewLength - slideLength) / 2;
  return Math.min(0, Math.max(viewLength - slideLength, offset));
}

/** Keeps the slide in view when the whiteboard is not infinite. */
export function clampCamera(camera: Camera, slide: Size, area: Size): Camera {
  const viewW = area.width / camera.z;
  const viewH = area.height / camera.z;
  return {
    x: clampAxis(camera.x, slide.width, viewW),
    y: clampAxis(camera.y, slide.height, viewH),
    z: camera.z,
  };
}

/** Camera a page opens with: base zoom, top-left aligned and centered on the axes that fit. */
export function initialCamera(slide: Size, area: Size, fitToWidth: boolean, zoomPercent = 100): Camera {
  const z = baseZoom(slide, area, fitToWidth) * (zoomPercent / 100);
  return clampCamera({ x: 0, y: 0, z }, slide, area);
}

/** Zoom to a new level keeping the scene point under `anchor` (screen coordinates in the area) fixed. */
export function zoomAt(camera: Camera, z: number, anchor: { x: number; y: number }): Camera {
  const sceneX = anchor.x / camera.z - camera.x;
  const sceneY = anchor.y / camera.z - camera.y;
  return { x: anchor.x / z - sceneX, y: anchor.y / z - sceneY, z };
}

/** Share of the slide in view, in percent, with the rounding and floor of `SlideCalcUtil`. */
const viewedRatio = (viewLength: number, slideLength: number) => {
  const ratio = (viewLength / slideLength) * 100;
  return Math.max(MIN_INFINITE_ZOOM_PERCENT, Math.abs(ratio - 100) < 0.2 ? 100 : ratio);
};

/** The presenter's camera as published to viewers (presentationSetZoom variables). */
export function toViewport(camera: Camera, slide: Size, area: Size) {
  return {
    xOffset: camera.x,
    yOffset: camera.y,
    widthRatio: viewedRatio(area.width / camera.z, slide.width),
    heightRatio: viewedRatio(area.height / camera.z, slide.height),
  };
}

/**
 * A camera from a published viewport: the view box fitted into this user's area, at the
 * published offsets.
 */
export function fromViewport(
  view: { xOffset: number; yOffset: number; viewBoxWidth: number; viewBoxHeight: number },
  slide: Size,
  area: Size,
  fitToWidth: boolean,
): Camera {
  let z = baseZoom(slide, area, fitToWidth);
  if (view.viewBoxWidth > 0 && view.viewBoxHeight > 0) {
    // Fit to width shows the presenter's width; otherwise all of the presenter's view box.
    z = fitToWidth
      ? area.width / view.viewBoxWidth
      : Math.min(area.width / view.viewBoxWidth, area.height / view.viewBoxHeight);
  }
  return { x: Number(view.xOffset) || 0, y: Number(view.yOffset) || 0, z: finite(z, 1) };
}

export const sameCamera = (a: Camera, b: Camera, eps = 1e-3) => (
  Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.z - b.z) < 1e-6
);

export interface View {
  xOffset: number;
  yOffset: number;
  viewBoxWidth: number;
  viewBoxHeight: number;
}

/** The part of the scene a camera shows, in scene units. */
export const viewOf = (camera: Camera, area: Size): View => ({
  xOffset: camera.x,
  yOffset: camera.y,
  viewBoxWidth: area.width / camera.z,
  viewBoxHeight: area.height / camera.z,
});
