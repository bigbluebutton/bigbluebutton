import logger from '/imports/startup/client/logger';
import StrokePreview from './preview';

// The drawer sends something at least every 2 seconds while the pen is down.
const LOST_AFTER = 6000;
// How long a finished stroke may take to be saved.
const UNSAVED_AFTER = 10000;
const CHECK_INTERVAL = 1000;

/**
 * Shows the strokes others are drawing, until the saved stroke replaces them. Previews are
 * put in the store as remote changes, so they are neither sent nor part of the undo history.
 */
class LiveStrokeViewer {
  /**
   * @param {() => object|null} getEditor
   * @param {(shape: object) => object} toRecord makes a store record of a shape of the server
   */
  constructor(getEditor, toRecord) {
    this.getEditor = getEditor;
    this.toRecord = toRecord;
    this.pageId = null;
    this.strokes = new Map(); // shape id -> stroke
    this.finished = new Map(); // shape id -> last rev of a stroke that is over
    this.saved = new Map(); // shape id -> the shape as the server has it
    this.changed = new Set();
    this.frame = null;
    this.timer = null;
  }

  setPage(pageId) {
    if (pageId === this.pageId) return;
    [...this.strokes.keys()].forEach((id) => this.drop(id));
    this.pageId = pageId;
    this.finished.clear();
    this.saved.clear();
  }

  receive({ pageId, userId, stroke: message }) {
    const { id, rev, state } = message;
    if (pageId !== this.pageId || rev <= (this.finished.get(id) || 0)) return;

    const now = Date.now();
    this.strokes.forEach((stroke) => {
      // eslint-disable-next-line no-param-reassign
      if (stroke.userId === userId) stroke.seenAt = now;
    });

    if (state === 'cancelled') {
      this.drop(id, rev);
      return;
    }
    if (state === 'ended') {
      if (this.strokes.has(id)) this.strokes.get(id).isEnded = true;
      return;
    }

    if (!this.strokes.has(id)) {
      this.strokes.set(id, {
        preview: new StrokePreview(),
        userId,
        seenAt: now,
        isEnded: false,
        before: this.saved.get(id),
      });
    }
    if (this.strokes.get(id).preview.receive(message)) this.changed.add(id);
    if (this.changed.size && !this.frame) {
      this.frame = requestAnimationFrame(() => this.draw());
    }
    if (!this.timer) this.timer = setInterval(() => this.removeLost(), CHECK_INTERVAL);
  }

  /**
   * Takes the shapes the server has and returns those to put in the store: not the version of
   * a stroke from before it was extended, while that is still being drawn.
   */
  reconcile(shapes) {
    return shapes.filter((shape) => {
      const stroke = this.strokes.get(shape.id);
      this.saved.set(shape.id, shape);
      if (stroke && stroke.before === shape) return false;
      if (stroke) this.finish(shape.id);
      return true;
    });
  }

  removed(ids) {
    ids.forEach((id) => {
      this.saved.delete(id);
      if (this.strokes.has(id)) this.finish(id);
    });
  }

  stop() {
    cancelAnimationFrame(this.frame);
    clearInterval(this.timer);
    this.frame = null;
    this.timer = null;
    this.strokes.clear();
  }

  finish(id, rev = 0) {
    const stroke = this.strokes.get(id);
    this.finished.set(id, Math.max(rev, stroke?.preview.rev || 0));
    this.strokes.delete(id);
    this.changed.delete(id);
    if (this.strokes.size === 0) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // Back to how the shape was before.
  drop(id, rev) {
    const stroke = this.strokes.get(id);
    this.finish(id, rev);
    if (!stroke?.preview.rev) return; // nothing was shown
    const { before } = stroke;
    this.change((store) => {
      if (before) store.put([this.toRecord(before)]);
      else if (store.get(id)?.meta.isPreview) store.remove([id]);
    });
  }

  removeLost() {
    const now = Date.now();
    [...this.strokes.entries()].forEach(([id, { seenAt, isEnded }]) => {
      if (now - seenAt > (isEnded ? UNSAVED_AFTER : LOST_AFTER)) this.drop(id);
    });
  }

  draw() {
    this.frame = null;
    const ids = [...this.changed];
    this.changed.clear();
    ids.forEach((id) => {
      const { preview, userId } = this.strokes.get(id);
      const record = preview.toRecord(id, `page:${this.pageId}`, { createdBy: userId });
      const isDrawn = this.change((store) => {
        const current = store.get(id);
        const canReplace = !current || current.type === record.type;
        if (canReplace && store.has(record.parentId)) store.put([record]);
      });
      if (!isDrawn) this.finish(id, Infinity);
    });
  }

  change(update) {
    const editor = this.getEditor();
    if (!editor) return true;
    try {
      editor.store.mergeRemoteChanges(() => update(editor.store));
      return true;
    } catch (error) {
      logger.warn({
        logCode: 'live_stroke_not_shown', extraInfo: { errorMessage: error.message },
      }, 'A stroke being drawn could not be shown');
      return false;
    }
  }
}

export default LiveStrokeViewer;
