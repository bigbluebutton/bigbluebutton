import {
  encodeSegments, findChange, isBefore, segmentsFrom,
} from './stroke';

// Answers waited for before sending more: on a slow connection points gather for one message.
const MAX_UNANSWERED = 3;
// Tells viewers that a pen resting on the slide is still there.
const KEEP_ALIVE = 2000;
// Strokes that ended recently and may not have been saved yet.
const MAX_ENDED = 20;
// A server without this feature answers every message with an error.
const MAX_FAILURES = 5;

const STYLES = ['color', 'size', 'dash', 'fill', 'isPen'];

/** Sends the stroke the user is drawing, as it grows. See stroke.js for the format. */
class LiveStrokeSender {
  /**
   * @param {(message: object) => Promise<boolean>} send
   * @param {number} interval milliseconds between messages
   */
  constructor(send, interval) {
    this.send = send;
    this.interval = interval;
    this.rev = 0;
    this.stroke = null;
    this.ended = [];
    this.failures = 0;
    this.isSupported = true;
    this.isAllowed = true;
  }

  /**
   * Whether strokes may be sent at the moment. When that ends during a stroke, the others keep
   * what they have of it until the finished one is saved.
   */
  setAllowed(isAllowed) {
    this.isAllowed = isAllowed;
    if (!isAllowed) this.finish('ended');
  }

  isDrawing(id) {
    return this.stroke?.shape.id === id;
  }

  /** The shape being drawn changed. */
  update(shape) {
    if (!this.isSupported || !this.isAllowed) return;
    if (this.isDrawing(shape.id)) {
      this.stroke.shape = shape;
      return;
    }
    // tldraw goes on in a new shape when a stroke gets long.
    this.finish('ended');
    this.stroke = {
      shape,
      accepted: null, // the last message known to have reached the server
      sent: [], // messages after it, answered or not
      isBroken: false, // one of those was lost
      unanswered: 0,
      sentAt: 0,
      timer: setInterval(() => this.tick(), this.interval),
    };
    this.tick();
  }

  /** The stroke ended, and is about to be saved; or it was cancelled. */
  finish(state) {
    if (!this.stroke) return;
    const { shape, timer, sentAt } = this.stroke;
    clearInterval(timer);
    this.stroke = null;
    if (!sentAt) return;
    this.sendState(shape.id, state);
    if (state === 'ended') this.ended = [...this.ended, shape.id].slice(-MAX_ENDED);
  }

  /**
   * The shape was deleted. When that happens right after drawing it, it was never saved, and
   * the server has no deletion to tell the others about.
   */
  removed(id) {
    if (this.isDrawing(id)) this.finish('cancelled');
    else if (this.ended.includes(id)) this.sendState(id, 'cancelled');
    this.ended = this.ended.filter((endedId) => endedId !== id);
  }

  sendState(id, state) {
    this.rev += 1;
    this.send({ id, rev: this.rev, state }).catch(() => {});
  }

  tick() {
    const { stroke } = this;
    if (!stroke || stroke.unanswered >= MAX_UNANSWERED) return;

    const segments = encodeSegments(stroke.shape.props.segments);
    const base = stroke.isBroken || !stroke.sent.length
      ? stroke.accepted : stroke.sent[stroke.sent.length - 1];
    const latest = stroke.sent[stroke.sent.length - 1] || stroke.accepted;
    const isResting = latest && !stroke.isBroken && !findChange(latest.segments, segments);
    if (isResting && Date.now() - stroke.sentAt < KEEP_ALIVE) return;

    this.rev += 1;
    const message = { id: stroke.shape.id, rev: this.rev, base: base?.rev || 0 };
    let from = [0, 0];
    if (base) {
      from = findChange(base.segments, segments) || [segments.length, 0];
      // Whoever got a message we count as lost has its points: start before all of them.
      if (stroke.isBroken) {
        stroke.sent.forEach((sent) => { if (isBefore(sent.from, from)) from = sent.from; });
      }
      message.from = from;
    } else {
      const {
        type, x, y, rotation, index, opacity, parentId, props,
      } = stroke.shape;
      const styles = STYLES.filter((key) => key in props).map((key) => [key, props[key]]);
      message.shape = {
        type,
        x,
        y,
        rotation,
        index,
        opacity,
        // a page is implied; a stroke that starts in a frame is placed relative to it
        ...(parentId?.startsWith('shape:') && { parentId }),
        props: Object.fromEntries(styles),
      };
    }
    message.segments = segmentsFrom(segments, from);
    if (stroke.shape.props.isClosed) message.isClosed = true;

    const sent = {
      rev: this.rev, base: message.base, from, segments,
    };
    stroke.sent.push(sent);
    stroke.isBroken = false;
    stroke.sentAt = Date.now();
    stroke.unanswered += 1;
    this.send(message).then(
      (isAccepted) => this.answered(stroke, sent, isAccepted),
      () => this.answered(stroke, sent, false),
    );
  }

  answered(stroke, sent, isAccepted) {
    /* eslint-disable no-param-reassign */
    stroke.unanswered -= 1;
    if (!isAccepted) {
      stroke.isBroken = true;
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        this.isSupported = false;
        if (this.stroke) clearInterval(this.stroke.timer);
        this.stroke = null;
      }
      return;
    }
    this.failures = 0;
    const acceptedRev = stroke.accepted?.rev || 0;
    // Only if what it builds on was accepted too can the server have this version.
    if (sent.rev > acceptedRev && sent.base <= acceptedRev) {
      stroke.accepted = sent;
      stroke.sent = stroke.sent.filter(({ rev }) => rev > sent.rev);
    }
  }
}

export default LiveStrokeSender;
