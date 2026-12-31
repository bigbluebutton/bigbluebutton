import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import * as fc from 'fast-check';
import {
  ROLES, initialState, reduce, cameraOf, publishedView,
} from './machine';
import CameraController from './controller';

const SLIDE = { w: 1440, h: 810 };
const PORTRAIT = { w: 763, h: 1080 };
const whole = (slide) => ({ x: 0, y: 0, ...slide });
const page = (key, slide = SLIDE, more = {}) => ({
  type: 'page', key, slide, isInfinite: false, view: whole(slide), ...more,
});
// The canvas of a presenter: the slide as large as it fits, or the whole area.
const layout = (area, slide = SLIDE, isFitToWidth = false) => {
  const zoom = isFitToWidth ? area.w / slide.w : Math.min(area.w / slide.w, area.h / slide.h);
  const canvas = { w: slide.w * zoom, h: Math.min(area.h, slide.h * zoom) };
  return {
    type: 'layout', area, canvas, isFitToWidth,
  };
};
const run = (events, state = initialState()) => events.reduce(reduce, state);
const presenter = (...events) => run([
  { type: 'role', role: ROLES.PRESENTER }, page('p/1'), layout({ w: 1000, h: 600 }), ...events,
]);

const upTo = (max, min = 0) => fc.integer({ min, max });
const areas = fc.record({ w: upTo(4000, 200), h: upTo(3000, 200) });
const slides = fc.constantFrom(SLIDE, PORTRAIT, { w: 1000, h: 1000 });
const points = fc.record({ x: upTo(800), y: upTo(500) });
const moves = fc.array(fc.oneof(
  fc.record({ type: fc.constant('step'), direction: fc.constantFrom(1, -1), at: points }),
  fc.record({ type: fc.constant('wheelPan'), deltaY: fc.integer({ min: -500, max: 500 }) }),
  fc.record({ type: fc.constant('toolbarZoom'), percent: fc.integer({ min: 1, max: 900 }) }),
  fc.record({ type: fc.constant('pinchStart'), distance: upTo(600), at: points }),
  fc.record({ type: fc.constant('pinchMove'), distance: upTo(600), at: points }),
  fc.record({ type: fc.constant('pinchEnd') }),
  fc.record({
    type: fc.constant('region'),
    bounds: fc.record({
      x: fc.integer({ min: 0, max: 700 }),
      y: fc.integer({ min: 0, max: 700 }),
      w: fc.integer({ min: 1, max: 900 }),
      h: fc.integer({ min: 1, max: 900 }),
    }),
  }),
  fc.record({
    type: fc.constant('moved'),
    hasZoomed: fc.boolean(),
    camera: fc.record({
      x: fc.integer({ min: -3000, max: 3000 }),
      y: fc.integer({ min: -3000, max: 3000 }),
      z: fc.double({ min: 0.01, max: 20, noNaN: true }),
    }),
  }),
), { maxLength: 20 });

const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b));

describe('camera state machine', () => {
  it('stays on the slide and between 100% and 400%, whatever happens', async () => {
    const windows = fc.tuple(areas, slides, fc.boolean());
    await fc.assert(fc.property(windows, moves, ([area, slide, isWide], events) => {
      const state = run([
        { type: 'role', role: ROLES.PRESENTER },
        page('p/1', slide),
        layout(area, slide, isWide),
        ...events,
      ]);
      const { x, y, z } = cameraOf(state);
      const fit = state.canvas.w / slide.w;
      expect(z).toBeGreaterThanOrEqual(fit * 0.999999);
      expect(z).toBeLessThanOrEqual(fit * 4.000001);
      expect(x).toBeLessThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(0);
      expect(state.canvas.w / z - x).toBeLessThanOrEqual(slide.w + 1e-6);
      expect(state.canvas.h / z - y).toBeLessThanOrEqual(slide.h + 1e-6);
    }), { numRuns: 1000 });
  });

  it('reaches 25% on an infinite whiteboard, and goes home when that is turned off', () => {
    const infinite = page('p/1', SLIDE, { isInfinite: true });
    const out = Array.from({ length: 9 }, () => ({ type: 'step', direction: -1 }));
    const state = presenter(infinite, ...out, { type: 'wheelPan', deltaY: -90 });
    expect(state.ratio).toBe(0.25);
    expect(state.y).toBeGreaterThan(0);
    expect(reduce(state, page('p/1'))).toMatchObject({ x: 0, y: 0, ratio: 1 });
  });

  it('keeps the point under the pointer when that is possible', async () => {
    await fc.assert(fc.property(points, (at) => {
      const before = presenter({ type: 'toolbarZoom', percent: 200 });
      const after = reduce(before, { type: 'step', direction: 1, at });
      const slideAt = (state) => {
        const { x, y, z } = cameraOf(state);
        return [at.x / z - x, at.y / z - y];
      };
      // zooming in never has to move the slide back inside
      slideAt(before).forEach((value, i) => expect(near(slideAt(after)[i], value)).toBe(true));
    }));
  });

  it('restores the view of a slide after visiting another one', async () => {
    await fc.assert(fc.property(moves, moves, (first, second) => {
      const before = presenter(...first, { type: 'pinchEnd' });
      // the server has what was published
      const { x, y } = cameraOf(before);
      const back = page('p/1', SLIDE, { view: { ...whole(SLIDE), x, y } });
      const other = [page('p/2', PORTRAIT), layout({ w: 1000, h: 600 }, PORTRAIT), ...second];
      const after = run([...other, back, layout({ w: 1000, h: 600 })], before);
      const [a, b] = [cameraOf(after), cameraOf(before)];
      ['x', 'y', 'z'].forEach((key) => expect(near(a[key], b[key])).toBe(true));
    }), { numRuns: 500 });
  });

  it('keeps the view when the window changes size', async () => {
    await fc.assert(fc.property(moves, areas, (events, area) => {
      const before = presenter(...events);
      const resized = reduce(before, layout(area));
      const [a, b] = [publishedView(resized), publishedView(before)];
      ['x', 'y', 'w', 'h'].forEach((key) => expect(near(a[key], b[key], 1e-5)).toBe(true));
    }), { numRuns: 500 });
  });

  it('shows viewers what the presenter sees, at any two window sizes', async () => {
    await fc.assert(fc.property(moves, areas, areas, slides, (events, own, theirs, slide) => {
      const state = run([
        { type: 'role', role: ROLES.PRESENTER }, page('p/1', slide), layout(own, slide), ...events,
      ]);
      const published = publishedView(state);
      const view = {
        x: published.x,
        y: published.y,
        w: (published.w / 100) * slide.w,
        h: (published.h / 100) * slide.h,
      };
      const viewer = run([page('p/1', slide), layout(theirs, slide), page('p/1', slide, { view })]);
      const camera = cameraOf(viewer);
      // the viewer's canvas is as large as the visible part fits in the window
      const canvas = { w: view.w * camera.z, h: view.h * camera.z };
      expect(canvas.w).toBeLessThanOrEqual(theirs.w * 1.000001);
      expect(canvas.h).toBeLessThanOrEqual(theirs.h * 1.000001);
      expect(near(camera.x, published.x, 1e-5)).toBe(true);
      expect(near(camera.y, published.y, 1e-5)).toBe(true);
      expect(near(canvas.w, theirs.w, 1e-5) || near(canvas.h, theirs.h, 1e-5)).toBe(true);
    }), { numRuns: 1000 });
  });

  it('opens a presentation at 100% whatever the zoom of the previous one', () => {
    const state = presenter({ type: 'toolbarZoom', percent: 200 }, page('q/1', PORTRAIT));
    expect(state).toMatchObject({ ratio: 1, x: 0, y: 0 });
  });

  it('forgets a slide left with the arrow keys', () => {
    const state = presenter({ type: 'toolbarZoom', percent: 200 }, { type: 'forget' }, page('p/2'), page('p/1'));
    expect(state.ratio).toBe(1);
  });

  it('goes on from the view of the previous presenter', () => {
    const view = {
      x: -100, y: -50, w: 720, h: 405,
    };
    const viewer = run([page('p/1', SLIDE, { view }), layout({ w: 1000, h: 600 })]);
    const next = reduce(viewer, { type: 'role', role: ROLES.PRESENTER });
    expect(next).toMatchObject({ x: -100, y: -50, ratio: 2 });
  });

  it('does not bring back a zoom from before someone else presented', () => {
    const state = presenter(
      { type: 'toolbarZoom', percent: 200 },
      { type: 'role', role: ROLES.VIEWER },
      page('p/2'),
      { type: 'role', role: ROLES.PRESENTER },
      page('p/1'),
    );
    expect(state.ratio).toBe(1);
  });

  it('leaves a viewer who may pan where they are', () => {
    const start = run([
      { type: 'role', role: ROLES.FREE_VIEWER },
      page('p/1', SLIDE, { isInfinite: true }),
      layout({ w: 1000, h: 600 }),
    ]);
    const panned = reduce(start, { type: 'moved', camera: { x: 300, y: 200, z: 1 }, hasZoomed: false });
    const view = {
      x: -100, y: -50, w: 720, h: 405,
    };
    expect(reduce(panned, page('p/1', SLIDE, { isInfinite: true, view }))).toMatchObject({ x: 300, y: 200 });
  });

  it('lets viewers do nothing but move the slide with the hand tool', async () => {
    const view = {
      x: -100, y: -50, w: 720, h: 405,
    };
    const viewer = run([page('p/1', SLIDE, { view }), layout({ w: 1000, h: 600 })]);
    await fc.assert(fc.property(moves, (events) => {
      expect(run(events.filter(({ type }) => type !== 'moved'), viewer)).toBe(viewer);
    }));
    const { z } = cameraOf(viewer);
    const moved = reduce(viewer, { type: 'moved', camera: { x: -900, y: -70, z: 9 }, hasZoomed: true });
    expect(cameraOf(moved)).toEqual({ x: -720, y: -70, z });
    expect(reduce(moved, page('p/1', SLIDE, { view }))).toMatchObject({ x: -100, y: -50 });
  });
});

describe('CameraController', () => {
  let camera;
  let canvas; // on the page
  let known; // what tldraw thinks it is: it looks once a second
  let resized;
  let editor;
  let publish;
  let setToolbarZoom;
  let controller;

  const settle = () => vi.advanceTimersByTime(400);
  const show = (area) => {
    const event = layout(area);
    canvas = event.canvas;
    controller.dispatch(event);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback) => setTimeout(() => callback(performance.now()), 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.stubGlobal('ResizeObserver', vi.fn(function ResizeObserver(callback) {
      resized = callback;
      this.observe = vi.fn();
      this.disconnect = vi.fn();
    }));
    camera = { x: 0, y: 0, z: 1 };
    known = { w: 720, h: 1 };
    editor = {
      getCamera: () => camera,
      setCamera: vi.fn((next) => { camera = { ...controller.limit(next) }; }),
      getContainer: () => null,
      getViewportScreenBounds: () => known,
      updateViewportScreenBounds: () => { known = canvas; },
      user: { getAnimationSpeed: () => 1 },
    };
    publish = vi.fn();
    setToolbarZoom = vi.fn();
    controller = new CameraController({ publish, setToolbarZoom, role: ROLES.PRESENTER });
    controller.toolbarZoom(100);
    controller.dispatch(page('p/1'));
    controller.attach(editor);
    show({ w: 720, h: 600 });
    expect(editor.setCamera).not.toHaveBeenCalled();
    controller.ready();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('publishes nothing when it restores a page', () => {
    expect(camera).toEqual({ x: 0, y: 0, z: 0.5 });
    controller.dispatch(page('p/2', PORTRAIT, { view: { ...whole(PORTRAIT), y: -100 } }));
    settle();
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not rely on the size tldraw measured last', () => {
    known = { w: 720, h: 1 };
    controller.dispatch({ type: 'step', direction: 1 });
    expect(publish.mock.calls[0][0].h).toBeCloseTo(80, 6);
    canvas = { w: 360, h: 202.5 };
    resized();
    expect(camera.z).toBeCloseTo(0.3125, 9);
  });

  it('keeps the view while the whiteboard is hidden', () => {
    controller.dispatch({ type: 'toolbarZoom', percent: 200 });
    settle();
    const before = camera;
    canvas = { w: 1, h: 1 };
    resized();
    expect(camera).toEqual(before);
  });

  it('publishes the end of a movement once, and not the way there', () => {
    controller.dispatch({ type: 'step', direction: 1 });
    for (let i = 0; i < 25; i += 1) {
      vi.advanceTimersByTime(16);
      controller.cameraChanged(); // tldraw reports every write
    }
    expect(camera.z).toBeCloseTo(0.625, 9);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0].w).toBeCloseTo(80, 6);
    expect(setToolbarZoom.mock.calls).toEqual([[125]]);
  });

  it('does not take the echo of the toolbar for an order', () => {
    controller.dispatch({ type: 'step', direction: 1 });
    controller.toolbarZoom(125);
    controller.dispatch({ type: 'step', direction: 1 });
    controller.dispatch({ type: 'step', direction: 1 });
    controller.toolbarZoom(150); // late
    settle();
    expect(camera.z).toBeCloseTo(0.875, 9);
    controller.toolbarZoom(175);
    controller.toolbarZoom(150); // a click
    settle();
    expect(camera.z).toBeCloseTo(0.75, 9);
  });

  it('ends on the right zoom when the window changes size on the way', () => {
    controller.dispatch({ type: 'step', direction: 1 });
    vi.advanceTimersByTime(60);
    show({ w: 1440, h: 1200 });
    settle();
    expect(camera.z).toBeCloseTo(1.25, 9);
  });

  it('follows the hand tool, also in the middle of an animation', () => {
    controller.dispatch({ type: 'toolbarZoom', percent: 200 });
    settle();
    controller.dispatch({ type: 'wheelPan', deltaY: 100 });
    vi.advanceTimersByTime(60);
    camera = { x: -200, y: -30, z: 1 };
    controller.cameraChanged();
    settle();
    expect(camera).toEqual({ x: -200, y: -30, z: 1 });
    expect(publish.mock.calls.pop()[0]).toMatchObject({ x: -200, y: -30, w: 50 });
  });

  it('publishes a resize at fit to width, where it changes what is visible', () => {
    show({ w: 700, h: 600 });
    expect(publish).not.toHaveBeenCalled();
    const area = { w: 1440, h: 405 };
    const event = layout(area, SLIDE, true);
    canvas = event.canvas;
    controller.dispatch(event);
    expect(publish.mock.calls).toEqual([[{
      w: 100, h: 50, x: 0, y: 0,
    }]]);
  });

  describe('before tldraw has a size', () => {
    beforeEach(() => {
      controller = new CameraController({ publish, setToolbarZoom, role: ROLES.PRESENTER });
      controller.dispatch(page('p/1'));
      controller.toolbarZoom(100);
      controller.attach(editor);
      canvas = { w: 1, h: 1 };
      editor.setCamera.mockClear();
    });
    const layOut = () => {
      canvas = { w: 720, h: 405 };
      controller.layout({ area: { w: 720, h: 600 }, isFitToWidth: false });
    };

    it('remembers the zoom chosen in the toolbar', () => {
      setToolbarZoom.mockClear();
      controller.toolbarZoom(125);
      layOut();
      controller.ready();
      controller.toolbarZoom(150);
      settle();
      expect(setToolbarZoom).not.toHaveBeenCalled();
      expect(camera.z).toBeCloseTo(0.75, 9);
      expect(publish.mock.calls.pop()[0].w).toBeCloseTo(66.6667, 3);
    });

    it('zooms with the wheel as soon as there is one', () => {
      controller.dispatch({ type: 'step', direction: 1 });
      expect(editor.setCamera).not.toHaveBeenCalled();
      layOut();
      controller.dispatch({ type: 'step', direction: 1 });
      settle();
      expect(camera.z).toBeCloseTo(0.625, 9);
    });
  });

  it('publishes a change made while tldraw is mounted anew, once it is ready', () => {
    controller.dispatch({ type: 'toolbarZoom', percent: 200 });
    settle();
    publish.mockClear();
    controller.layout({ area: { w: 1440, h: 405 }, isFitToWidth: true });
    controller.dispatch({ type: 'home' });
    expect(publish).not.toHaveBeenCalled();
    controller.attach(editor);
    canvas = { w: 1440, h: 405 };
    controller.ready();
    expect(publish.mock.calls).toEqual([[{
      w: 100, h: 50, x: 0, y: 0,
    }]]);
  });

  it('writes at once for someone who asked for less motion', () => {
    editor.user.getAnimationSpeed = () => 0;
    controller.dispatch({ type: 'step', direction: 1 });
    expect(camera.z).toBeCloseTo(0.625, 9);
  });
});
