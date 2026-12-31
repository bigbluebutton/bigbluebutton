import {
  initialState, reduce, cameraOf, publishedView, limitPosition, isPresenter,
} from './machine';

const ANIMATION_MS = 175;
// How long the toolbar may take to show a zoom it was told about.
const TOOLBAR_DELAY = 1000;

const ANIMATED = ['toolbarZoom', 'step', 'wheelPan', 'region'];
const PUBLISHED = [
  'home', 'toolbarZoom', 'step', 'wheelPan', 'region', 'pinchMove', 'moved',
];
const NEEDS_CANVAS = ['step', 'wheelPan', 'region', 'pinchStart', 'pinchMove', 'moved'];

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - ((-2 * t + 2) ** 3) / 2);
const controllers = new WeakMap(); // editor -> controller
const isSame = (a, b) => Boolean(a && b) && ['x', 'y', 'z'].every((key) => (
  Math.abs(a[key] - b[key]) <= 1e-9 * Math.max(1, Math.abs(a[key]))
));

/**
 * The only code that writes tldraw's camera. It gives events to the state machine, puts the
 * camera that follows from the state in the editor, tells the viewers (`publish`) what the
 * presenter sees, and the toolbar (`setToolbarZoom`) the zoom.
 */
class CameraController {
  /**
   * @param {object} options
   * @param {(view: {w, h, x, y}) => void} options.publish
   * @param {(percent: number) => void} options.setToolbarZoom
   * @param {string} options.role
   * @param {object} [options.remembered] zoom per page, from an earlier controller
   */
  constructor({
    publish, setToolbarZoom, role, remembered,
  }) {
    this.publish = publish;
    this.setToolbarZoom = setToolbarZoom;
    this.state = initialState({ role, remembered });
    this.editor = null;
    this.isReady = false;
    this.written = null; // the camera as last written
    this.animation = null;
    this.published = null;
    this.isUnpublished = false; // the view changed while there was no editor to measure
    this.toolbar = { percent: null, expected: null, expectedAt: 0 };
  }

  /** The controller of an editor, for code that has only the editor. */
  static of(editor) {
    return controllers.get(editor);
  }

  /** A new editor. Its camera is not touched before ready(). */
  attach(editor) {
    this.stopAnimation();
    controllers.set(editor, this);
    this.editor = editor;
    this.isReady = false;
    this.written = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(editor.getContainer());
  }

  /** The editor has its final size. */
  ready() {
    this.isReady = true;
    this.measure();
    this.write();
    if (!isPresenter(this.state) || !cameraOf(this.state)) return;
    if (this.isUnpublished || this.state.isFitToWidth) this.publishView();
  }

  detach() {
    this.stopAnimation();
    this.resizeObserver?.disconnect();
    this.editor = null;
    this.isReady = false;
  }

  /** The room there is, or tldraw's canvas in it, changed. */
  layout({ area, isFitToWidth } = this.state) {
    // tldraw is mounted anew when this changes
    if (isFitToWidth !== this.state.isFitToWidth) this.isReady = false;
    if (this.isReady) this.measure();
    const { canvas } = this.state;
    this.dispatch({
      type: 'layout', area, canvas, isFitToWidth,
    });
  }

  /** Gives a page that is not shown yet the camera record tldraw expects it to have. */
  addPage(pageId) {
    const id = `camera:${pageId}`;
    if (this.editor.store.has(id)) return;
    this.editor.store.put([{
      id, typeName: 'camera', meta: {}, x: 0, y: 0, z: this.editor.getCamera().z,
    }]);
  }

  dispatch(event) {
    if (NEEDS_CANVAS.includes(event.type)) {
      if (!this.editor) return;
      if (this.isReady) this.measure();
      else this.ready();
    }
    const previous = this.state;
    this.state = reduce(previous, event);
    const { state } = this;
    if (state === previous) return;

    // Viewers glide to what the presenter shows.
    const isFollowing = event.type === 'page' && state.key === previous.key;
    if (ANIMATED.includes(event.type) || isFollowing) this.animate();
    else this.write();

    if (!isPresenter(state)) return;
    if (event.type !== 'toolbarZoom') this.showZoom();
    // At fit to width the height of the visible part depends on the window.
    const isPublished = PUBLISHED.includes(event.type)
      || (event.type === 'layout' && state.isFitToWidth)
      || (isFollowing && previous.isInfinite && !state.isInfinite);
    if (!isPublished) return;
    if (this.isReady && cameraOf(state)) this.publishView();
    else this.isUnpublished = true;
  }

  /** The zoom of the toolbar: an order to zoom, unless it only repeats what it was told. */
  toolbarZoom(percent) {
    const { toolbar } = this;
    toolbar.percent = percent;
    if (toolbar.expected !== null) {
      const isLate = Date.now() - toolbar.expectedAt > TOOLBAR_DELAY;
      if (percent === toolbar.expected || isLate) toolbar.expected = null;
      if (!isLate) return;
    }
    if (percent !== Math.round(this.state.ratio * 100)) {
      this.dispatch({ type: 'toolbarZoom', percent });
    }
  }

  showZoom() {
    const { toolbar } = this;
    const percent = Math.round(this.state.ratio * 100);
    if (percent === (toolbar.expected ?? toolbar.percent)) return;
    toolbar.expected = percent === toolbar.percent ? null : percent;
    toolbar.expectedAt = Date.now();
    this.setToolbarZoom(percent);
  }

  publishView() {
    this.isUnpublished = false;
    const view = publishedView(this.state);
    const key = [this.state.key, ...Object.values(view).map((value) => value.toFixed(4))].join();
    if (key === this.published) return;
    this.published = key;
    this.publish(view);
  }

  measure() {
    // tldraw itself looks only once a second
    this.editor.updateViewportScreenBounds();
    const { w, h } = this.editor.getViewportScreenBounds();
    // 1 is what tldraw makes of 0: hidden, or not laid out yet
    if (w > 1 && h > 1) this.state = { ...this.state, canvas: { w, h } };
  }

  /** A camera record is about to change, by this class or by tldraw: keeps the slide in view. */
  limit(camera) {
    return cameraOf(this.state)
      ? { ...camera, ...limitPosition(this.state, camera, camera.z) } : camera;
  }

  /** The camera of the current page changed. What this class wrote itself is not news. */
  cameraChanged() {
    if (!this.isReady || !this.written) return;
    const camera = this.editor.getCamera();
    if (isSame(camera, this.written)) return;
    const hasZoomed = Math.abs(camera.z - this.written.z) > 1e-9;
    this.stopAnimation();
    this.written = camera;
    this.dispatch({ type: 'moved', camera, hasZoomed });
  }

  write(camera = cameraOf(this.state)) {
    if (!this.isReady || !camera) return;
    if (!this.animation?.isWriting) this.stopAnimation();
    this.editor.setCamera(camera);
    this.written = this.editor.getCamera();
  }

  animate() {
    const target = cameraOf(this.state);
    if (!this.isReady || !target) return;
    this.stopAnimation();
    const from = this.editor.getCamera();
    if (isSame(from, target)) return;
    if (this.editor.user.getAnimationSpeed() === 0) {
      this.write();
      return;
    }
    const startedAt = performance.now();
    const animation = { isWriting: false };
    const step = (now) => {
      // tldraw moved the camera since: that wins
      if (!isSame(this.editor.getCamera(), this.written || from)) {
        this.cameraChanged();
        return;
      }
      const progress = easeInOutCubic(Math.min(1, Math.max(0, now - startedAt) / ANIMATION_MS));
      // what grows evenly is the visible part, not the zoom
      const z = 1 / (1 / from.z + (1 / target.z - 1 / from.z) * progress);
      animation.isWriting = true;
      this.write(progress === 1 ? target : {
        x: from.x + (target.x - from.x) * progress,
        y: from.y + (target.y - from.y) * progress,
        z,
      });
      animation.isWriting = false;
      if (progress < 1) animation.frame = requestAnimationFrame(step);
      else this.animation = null;
    };
    this.animation = animation;
    animation.frame = requestAnimationFrame(step);
  }

  stopAnimation() {
    if (this.animation) cancelAnimationFrame(this.animation.frame);
    this.animation = null;
  }
}

export default CameraController;
