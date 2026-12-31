// How many packets we need to have to use BUFFER_TIME_MAX
const MAX_DELAY_QUEUE_SIZE = 60;
const BUFFER_TIME_MIN = 30;
const BUFFER_TIME_MAX = 200;
// Time before sending again if user is offline
const RETRY_DELAY = 1000;

/**
 * Sends changed shapes in batches, one request at a time. It holds whole shapes, the latest
 * version of each; what goes on the wire is worked out by ShapeSync when a batch leaves.
 */
class AnnotationsQueue {
  constructor(shapeSync) {
    this.shapeSync = shapeSync;
    this.annotations = new Map();
    // Removed while a request is under way: if it fails, they must not be sent again.
    this.removedIds = new Set();
    this.isRunning = false;
  }

  add(annotation, submit) {
    this.annotations.set(annotation.id, annotation);
    if (!this.isRunning) {
      this.isRunning = true;
      this.schedule(submit, BUFFER_TIME_MIN);
    }
  }

  remove(id) {
    this.annotations.delete(id);
    this.removedIds.add(id);
  }

  schedule(submit, delay) {
    setTimeout(() => this.process(submit), delay);
  }

  async process(submit) {
    const queueSize = this.annotations.size;
    if (!queueSize) {
      this.isRunning = false;
      return;
    }

    const batch = [...this.annotations.values()];
    this.annotations.clear();
    this.removedIds.clear();
    const updates = batch
      .map((annotation) => ({
        ...annotation, annotationInfo: this.shapeSync.prepare(annotation.annotationInfo),
      }))
      .filter(({ annotationInfo }) => annotationInfo);

    let isSent = false;
    try {
      isSent = updates.length === 0 || await submit(updates);
    } catch (error) {
      isSent = false;
    }

    if (!isSent) {
      // A shape changed in the meantime is already queued in its newer version.
      batch.forEach((annotation) => {
        const { id } = annotation;
        if (!this.annotations.has(id) && !this.removedIds.has(id)) {
          this.annotations.set(id, annotation);
        }
      });
      this.schedule(submit, RETRY_DELAY);
      return;
    }

    const load = Math.min(MAX_DELAY_QUEUE_SIZE, queueSize) / MAX_DELAY_QUEUE_SIZE;
    this.schedule(submit, BUFFER_TIME_MIN + (BUFFER_TIME_MAX - BUFFER_TIME_MIN) * load);
  }
}

export default AnnotationsQueue;
