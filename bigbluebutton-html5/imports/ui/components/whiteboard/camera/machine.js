/**
 * Where the whiteboard camera is, as a pure state machine: events in, state out.
 *
 * The state holds what is looked at, not the camera: the offset of the slide (x and y of
 * tldraw's camera, in slide units, 0 or less) and the zoom as a ratio of "the slide fits"
 * (1 is 100%). Neither depends on the size of the window, so a resize changes neither;
 * cameraOf() works the camera out for the size there is now.
 *
 * Presenters choose their view. Viewers are given one by the server (`view`, the part of the
 * slide the presenter sees) and fit it into their window.
 */
const MAX_RATIO = 4;
const MIN_RATIO_INFINITE = 0.25;
const STEP = 0.25;
const WHEEL_PAN_FACTOR = 2.5;

const ROLES = {
  PRESENTER: 'presenter',
  VIEWER: 'viewer',
  // may pan an infinite whiteboard, and so keeps an own position
  FREE_VIEWER: 'freeViewer',
};

const initialState = ({ role = ROLES.VIEWER, remembered = {} } = {}) => ({
  role,
  key: null, // of the page: presentation and page id
  slide: { w: 0, h: 0 },
  isInfinite: false,
  view: null, // what the server has: x, y, w, h
  area: { w: 0, h: 0 }, // the room there is for the slide
  canvas: { w: 0, h: 0 }, // tldraw's
  isFitToWidth: false,
  x: 0,
  y: 0,
  ratio: 1,
  remembered, // page key -> ratio, for the presenter
  pinch: null,
});

const isPositive = (value) => Number.isFinite(value) && value > 0;
const isSize = (size) => Boolean(size) && isPositive(size.w) && isPositive(size.h);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isPresenter = ({ role }) => role === ROLES.PRESENTER;

/** The zoom that is 100%. The canvas of a presenter is as wide as the slide is then. */
const fitZoom = ({
  area, canvas, isFitToWidth, slide, view, ...state
}) => {
  if (isPresenter(state)) return canvas.w / slide.w;
  if (!isSize(view)) return NaN;
  return isFitToWidth ? area.w / view.w : Math.min(area.w / view.w, area.h / view.h);
};

const isKnown = (state) => isSize(state.slide)
  && (!isPresenter(state) || isSize(state.canvas))
  && isPositive(fitZoom(state));

const limitRatio = ({ isInfinite }, ratio) => (
  clamp(ratio, isInfinite ? MIN_RATIO_INFINITE : 1, MAX_RATIO)
);

const zoomOf = (state) => fitZoom(state) * (isPresenter(state) ? state.ratio : 1);

/** Keeps the slide in view: nothing beyond its edges shows, unless the whiteboard is infinite. */
const limitPosition = (state, { x, y }, z = zoomOf(state)) => {
  if (state.isInfinite) return { x, y };
  const visible = isPresenter(state)
    ? { w: state.canvas.w / z, h: state.canvas.h / z }
    : state.view;
  return {
    x: clamp(x, Math.min(0, visible.w - state.slide.w), 0),
    y: clamp(y, Math.min(0, visible.h - state.slide.h), 0),
  };
};

/** @returns {{x, y, z}|null} null while the sizes are not known */
const cameraOf = (state) => (
  isKnown(state) ? { ...limitPosition(state, state), z: zoomOf(state) } : null
);

/** The part of the slide a presenter sees, as the server wants it: percentages and offset. */
const publishedView = (state) => {
  const { x, y, z } = cameraOf(state);
  return {
    w: (state.canvas.w / z / state.slide.w) * 100,
    h: (state.canvas.h / z / state.slide.h) * 100,
    x,
    y,
  };
};

const withRatio = (state, ratio) => {
  const limited = limitRatio(state, ratio);
  return {
    ...state,
    ratio: limited,
    remembered: { ...state.remembered, [state.key]: limited },
  };
};

const moveTo = (state, position) => ({ ...state, ...limitPosition(state, position) });

/** Zooms with the point `at`, in pixels of the canvas, staying where it is. */
const zoomAt = (state, ratio, at) => {
  const before = cameraOf(state);
  const next = withRatio(state, ratio);
  const z = zoomOf(next);
  return moveTo(next, {
    x: before.x + at.x / z - at.x / before.z,
    y: before.y + at.y / z - at.y / before.z,
  });
};

const middle = ({ canvas }) => ({ x: canvas.w / 2, y: canvas.h / 2 });
const home = (state) => ({ ...withRatio(state, 1), x: 0, y: 0 });
const ratioOfView = (slide, view) => (isSize(view) && isSize(slide) ? slide.w / view.w : 1);

const showPage = (state, {
  key, slide, isInfinite, view,
}) => {
  const next = {
    ...state, key, slide, isInfinite, view,
  };
  const position = { x: view.x, y: view.y };
  if (key !== state.key) {
    const ratio = state.remembered[key] ?? ratioOfView(slide, view);
    return { ...withRatio(next, ratio), ...position, pinch: null };
  }
  if (isPresenter(state)) return state.isInfinite && !isInfinite ? home(next) : next;
  return state.role === ROLES.FREE_VIEWER ? next : { ...next, ...position };
};

const pinchMove = (state, { distance, at }) => {
  const { pinch } = state;
  // Two touches reported at the same point: no distance to zoom from yet.
  if (!(pinch.distance > 0)) return { ...state, pinch: { ...pinch, distance } };

  const wanted = pinch.ratio * (distance / pinch.distance);
  const ratio = limitRatio(state, wanted);
  const before = cameraOf(state);
  const next = withRatio(state, ratio);
  const z = zoomOf(next);
  return {
    ...moveTo(next, {
      x: before.x + at.x / z - pinch.at.x / before.z,
      y: before.y + at.y / z - pinch.at.y / before.z,
    }),
    // At a limit: zoom back as soon as the fingers turn round.
    pinch: ratio === wanted ? { ...pinch, at } : { ratio, distance, at },
  };
};

const handlers = {
  /** What the server says about the current page; a new `key` is another page. */
  page: showPage,
  role: (state, { role }) => {
    if (role === state.role) return state;
    const next = { ...state, role, pinch: null };
    if (role !== ROLES.PRESENTER) return next;
    // Goes on from what the previous presenter showed, not from an older own zoom.
    return withRatio({ ...next, remembered: {} }, ratioOfView(state.slide, state.view));
  },
  layout: (state, { area, canvas, isFitToWidth }) => ({
    ...state, area, canvas, isFitToWidth,
  }),
  home,
  /** The page is left for another one, and will open at 100% next time. */
  forget: (state) => {
    const { [state.key]: forgotten, ...remembered } = state.remembered;
    return { ...state, remembered };
  },
  toolbarZoom: (state, { percent }) => (isKnown(state)
    ? zoomAt(state, percent / 100, middle(state)) : withRatio(state, percent / 100)),
  step: (state, { direction, at }) => (
    zoomAt(state, state.ratio + direction * STEP, at || middle(state))
  ),
  wheelPan: (state, { deltaY }) => moveTo(state, {
    x: state.x, y: state.y - (deltaY * WHEEL_PAN_FACTOR) / zoomOf(state),
  }),
  pinchStart: (state, { distance, at }) => ({
    ...state, pinch: { ratio: state.ratio, distance, at },
  }),
  pinchMove: (state, event) => (state.pinch ? pinchMove(state, event) : state),
  pinchEnd: (state) => ({ ...state, pinch: null }),
  /** Shows a part of the slide as large as possible. */
  region: (state, { bounds }) => {
    const zoom = Math.min(state.canvas.w / bounds.w, state.canvas.h / bounds.h);
    const next = withRatio(state, zoom / fitZoom(state));
    const z = zoomOf(next);
    return moveTo(next, {
      x: (state.canvas.w / z - bounds.w) / 2 - bounds.x,
      y: (state.canvas.h / z - bounds.h) / 2 - bounds.y,
    });
  },
  /** tldraw moved the camera itself: the hand tool, or dragging to an edge. */
  moved: (state, { camera, hasZoomed }) => {
    const next = hasZoomed && isPresenter(state)
      ? withRatio(state, camera.z / fitZoom(state)) : state;
    return moveTo(next, camera);
  },
};

const ALWAYS = ['page', 'role', 'layout', 'forget'];
// The toolbar works before tldraw has a size.
const SIZELESS = ['home', 'toolbarZoom'];

/** @returns {object} the next state; the same object when the event changes nothing */
const reduce = (state, event) => {
  const { type } = event;
  // Everything else is the user moving the camera. Viewers have the hand tool at most.
  if (!ALWAYS.includes(type)) {
    if (!isKnown(state) && !(state.key && SIZELESS.includes(type))) return state;
    if (!isPresenter(state) && type !== 'moved') return state;
  }
  return handlers[type](state, event);
};

export {
  ROLES, initialState, reduce, cameraOf, publishedView, limitPosition, isPresenter,
};
