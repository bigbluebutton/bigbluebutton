import React, { useEffect, useRef } from 'react';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  Camera, Size, View, sameCamera, toViewport, viewOf, zoomAt,
} from '../camera';
import {
  ZoomLimits, boxMoved, cameraForView as cameraForViewOf, limitCamera as limitCameraTo, viewOfPage,
  zoomLimits as zoomLimitsOf, zoomPercent as percentOfBase,
} from '../camera-control';
import type { CurrentPage } from '../queries';
import useLatest from './useLatest';

const VIEWER_SNAP_BACK_MS = 200;
/**
 * The presenter's zoom reaches the toolbar through a debounced zoomChanger: a percent reported this
 * long ago may still come back as zoomValue after the camera moved on (a pinch or a wheel that paused
 * longer than the debounce), and is then an echo, not a toolbar zoom.
 */
const ZOOM_ECHO_MS = 1000;

export interface CameraControl {
  /** The camera last applied to Excalidraw (null before the first). */
  applied(): Camera | null;
  showView(view: View): void;
  /** Shows the view of `p` (its offsets and view box). */
  showPage(p: CurrentPage): void;
  userCamera(wanted: Camera): void;
  /**
   * A camera from this user's two-finger gesture: the presenter's is a userCamera; a user who may
   * move their own view (viewerMayPan) moves only it; anyone else's is dropped.
   */
  gestureCamera(wanted: Camera): void;
  /** The whole slide, from its top; published to the viewers (the engine's resetCamera). */
  resetToSlide(): void;
  viewerMayPan(): boolean;
  onScrollChange(scrollX: number, scrollY: number, zoom: { value: number }): void;
  /** The zoom limits of the shown page in the current area (for the wheel). */
  limits(): ZoomLimits;
}

/** The camera of the Excalidraw whiteboard: the view kept, its limits, the follow of the presenter. */
export default function useCamera(o: {
  api: ExcalidrawImperativeAPI | null;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  container: React.RefObject<HTMLDivElement>;
  pages: { shown(): CurrentPage | null };
  /** The DOM layers (mirror, cursors) follow every camera Excalidraw shows. */
  onLayerCamera: (camera: Camera) => void;
  page: CurrentPage;
  isPresenter: boolean;
  fitToWidth: boolean;
  zoomValue: number;
  viewerCanPan: boolean;
  zoomChanger: (percent: number) => void;
  zoomChangerNow: (percent: number) => void;
  publishViewport: (page: CurrentPage, viewport: ReturnType<typeof toViewport>) => void;
}): CameraControl {
  const {
    api, apiRef, container: containerRef, pages, onLayerCamera, page, isPresenter, fitToWidth, zoomValue,
    viewerCanPan, zoomChanger, zoomChangerNow, publishViewport,
  } = o;
  const latest = useLatest({
    page, isPresenter, fitToWidth, zoomValue, viewerCanPan, zoomChanger, zoomChangerNow, publishViewport,
  });

  // Camera state: the view this user keeps (presenter: its own; viewer: the presenter's).
  const viewRef = useRef<View | null>(null);
  const appliedCameraRef = useRef<Camera | null>(null);
  const areaRef = useRef<Size>({ width: 0, height: 0 });
  const reportedZoomRef = useRef<number | null>(null);
  // Percents handed to the debounced zoomChanger, with when (ZOOM_ECHO_MS).
  const askedZoomsRef = useRef(new Map<number, number>());
  const snapBackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const slideSize = (): Size => {
    const p = pages.shown() ?? latest.current.page;
    return { width: p.scaledWidth, height: p.scaledHeight };
  };

  const zoomLimits = () => zoomLimitsOf(
    slideSize(),
    areaRef.current,
    latest.current.fitToWidth,
    !!(pages.shown() ?? latest.current.page).infiniteWhiteboard,
  );

  /** Keeps a camera within the zoom range and, unless the board is infinite, on the slide. */
  const limitCamera = (camera: Camera): Camera => limitCameraTo(camera, zoomLimits(), slideSize(), areaRef.current);

  const applyCamera = (camera: Camera) => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    appliedCameraRef.current = camera;
    onLayerCamera(camera);
    excalidraw.updateScene({
      appState: { scrollX: camera.x, scrollY: camera.y, zoom: { value: camera.z as AppState['zoom']['value'] } },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const zoomPercent = (camera: Camera) => percentOfBase(camera, zoomLimits().base);

  const reportZoom = (camera: Camera, immediate = false) => {
    if (!latest.current.isPresenter) return;
    const percent = zoomPercent(camera);
    reportedZoomRef.current = percent;
    if (percent === latest.current.zoomValue) return;
    if (immediate) {
      latest.current.zoomChangerNow(percent);
      return;
    }
    const now = Date.now();
    askedZoomsRef.current.forEach((at, asked) => {
      if (now - at >= ZOOM_ECHO_MS) askedZoomsRef.current.delete(asked);
    });
    askedZoomsRef.current.set(percent, now);
    latest.current.zoomChanger(percent);
  };

  /** Presenter: shares its camera with the viewers through the presentation viewport. */
  const publishCamera = (camera: Camera) => {
    const p = pages.shown();
    if (!p || !latest.current.isPresenter) return;
    latest.current.publishViewport(p, toViewport(camera, slideSize(), areaRef.current));
  };

  const cameraForView = (view: View) => cameraForViewOf(
    view,
    slideSize(),
    areaRef.current,
    latest.current.fitToWidth,
    zoomLimits(),
  );

  /** Shows the kept view in the current area (after a page change, a resize, a viewer update). */
  const showView = (view: View) => {
    viewRef.current = view;
    if (!areaRef.current.width || !areaRef.current.height) return;
    const camera = cameraForView(view);
    applyCamera(camera);
    reportZoom(camera, true);
  };

  /**
   * A camera chosen by this user (wheel, pan, toolbar zoom, test helper). Excalidraw may already
   * show `wanted` (a touch pan past the slide's edge, the hand tool), so the limited camera is put
   * back whenever it differs from it, even when it equals the camera applied before.
   */
  const userCamera = (wanted: Camera) => {
    if (!latest.current.isPresenter) return;
    const camera = limitCamera(wanted);
    const applied = appliedCameraRef.current;
    if (!applied || !sameCamera(camera, applied) || !sameCamera(camera, wanted)) applyCamera(camera);
    viewRef.current = viewOf(camera, areaRef.current);
    reportZoom(camera);
    publishCamera(camera);
  };

  /** A user who is not the presenter moves their own view only on an infinite board that allows it. */
  const viewerMayPan = () => !!(latest.current.viewerCanPan && pages.shown()?.infiniteWhiteboard);

  const gestureCamera = (wanted: Camera) => {
    if (latest.current.isPresenter) {
      userCamera(wanted);
      return;
    }
    if (viewerMayPan()) applyCamera(limitCamera(wanted));
  };

  const onScrollChange = (scrollX: number, scrollY: number, zoom: { value: number }) => {
    const camera = { x: scrollX, y: scrollY, z: zoom.value };
    onLayerCamera(camera);
    if (appliedCameraRef.current && sameCamera(camera, appliedCameraRef.current)) return;
    if (latest.current.isPresenter) {
      userCamera(camera);
      return;
    }
    if (viewerMayPan()) {
      appliedCameraRef.current = camera;
      return;
    }
    // A viewer follows the presenter. Their pointer and wheel input does not reach Excalidraw (see
    // the input effect below); anything else that scrolls their view (a keyboard shortcut) is undone.
    if (snapBackTimerRef.current) clearTimeout(snapBackTimerRef.current);
    snapBackTimerRef.current = setTimeout(() => {
      snapBackTimerRef.current = null;
      if (viewRef.current) showView(viewRef.current);
    }, VIEWER_SNAP_BACK_MS);
  };

  const resetToSlide = () => {
    const s = slideSize();
    showView({
      xOffset: 0, yOffset: 0, viewBoxWidth: s.width, viewBoxHeight: s.height,
    });
    if (appliedCameraRef.current) publishCamera(appliedCameraRef.current);
  };

  // Viewers follow the presenter's viewport; the presenter keeps its own.
  useEffect(() => {
    const p = pages.shown();
    if (!api || !p || p.pageId !== page.pageId || isPresenter) return;
    showView(viewOfPage(page));
  }, [api, page.pageId, page.xOffset, page.yOffset, page.scaledViewBoxWidth, page.scaledViewBoxHeight, isPresenter]);

  // Toolbar zoom (presenter): zoom around the centre of the area.
  useEffect(() => {
    const camera = appliedCameraRef.current;
    if (!api || !isPresenter || !camera || !pages.shown()) return;
    if (zoomValue === reportedZoomRef.current) return;
    // An earlier report of this camera landing late: the newer one follows it.
    const askedAt = askedZoomsRef.current.get(zoomValue);
    if (askedAt !== undefined && Date.now() - askedAt < ZOOM_ECHO_MS) return;
    const { base } = zoomLimits();
    const area = areaRef.current;
    reportedZoomRef.current = zoomValue;
    userCamera(zoomAt(camera, (base * zoomValue) / 100, { x: area.width / 2, y: area.height / 2 }));
  }, [zoomValue]);

  // Fit to width (presenter): the page starts over at its top, full width. The flag is stored per
  // page, so a change that comes with a page change is that page's own state, not a toggle.
  const fitToWidthRef = useRef({ pageId: page.pageId, value: fitToWidth });
  useEffect(() => {
    const previous = fitToWidthRef.current;
    fitToWidthRef.current = { pageId: page.pageId, value: fitToWidth };
    if (previous.value === fitToWidth || previous.pageId !== page.pageId) return;
    if (!isPresenter || pages.shown()?.pageId !== page.pageId) return;
    const s = slideSize();
    reportedZoomRef.current = null;
    const view = {
      xOffset: 0, yOffset: 0, viewBoxWidth: s.width, viewBoxHeight: s.height,
    };
    showView(view);
    if (appliedCameraRef.current) publishCamera(appliedCameraRef.current);
  }, [fitToWidth, page.pageId]);

  // The area changes with the layout: keep showing the same view. The board can also move on screen
  // without changing size, when an ancestor changes size around it (the presentation gives its
  // SvgContainer the toolbar height once the toolbar is rendered, and centers it). Excalidraw measures
  // its position only when its own size changes, so pointer coordinates would land off the pointer:
  // the ancestors up to the presentation container are observed too, and Excalidraw is told to measure
  // again when its editor is no longer where it last measured it.
  useEffect(() => {
    const container = containerRef.current;
    if (!api || !container) return undefined;
    const observer = new ResizeObserver(() => {
      const box = container.getBoundingClientRect();
      if (!box.width || !box.height) return;
      if (box.width === areaRef.current.width && box.height === areaRef.current.height) {
        const editor = container.querySelector('.excalidraw') ?? container;
        const { offsetTop, offsetLeft } = api.getAppState();
        if (boxMoved({ top: offsetTop, left: offsetLeft }, editor.getBoundingClientRect())) api.refresh();
        return;
      }
      areaRef.current = { width: box.width, height: box.height };
      api.refresh();
      if (viewRef.current) showView(viewRef.current);
      // In fit to width the presenter's view depends on the area: the kept view is the slide's width,
      // and how much of its height shows is the area's. Turning fit to width on reaches this board
      // and the presentation layout through two subscriptions, in either order: when the layout widens
      // the board after the toggle was applied (and published) here, the zoomed-in view that results
      // is the one viewers must get, or they stay on the whole page until the presenter moves.
      if (latest.current.isPresenter && latest.current.fitToWidth && appliedCameraRef.current) {
        publishCamera(appliedCameraRef.current);
      }
    });
    observer.observe(container);
    for (let el = container.parentElement; el; el = el.parentElement) {
      observer.observe(el);
      if (el.matches('[data-test="presentationContainer"]')) break;
    }
    return () => observer.disconnect();
  }, [api]);

  useEffect(() => () => {
    if (snapBackTimerRef.current) clearTimeout(snapBackTimerRef.current);
  }, []);

  return {
    applied: () => appliedCameraRef.current,
    showView,
    showPage: (p) => showView(viewOfPage(p)),
    userCamera,
    gestureCamera,
    resetToSlide,
    viewerMayPan,
    onScrollChange,
    limits: zoomLimits,
  };
}
