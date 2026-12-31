import { decodeSegments, replaceFrom } from './stroke';

// Messages kept while the one they build on has not arrived.
const MAX_HELD = 20;

/** One stroke of someone else, put together from the messages received. */
class StrokePreview {
  constructor() {
    this.rev = 0;
    this.segments = null;
    this.shape = null;
    this.isClosed = false;
    this.held = [];
  }

  /** @returns {boolean} whether the preview changed */
  receive(message) {
    if (message.rev <= this.rev) return false;
    this.held.push(message);
    this.held.sort((a, b) => a.rev - b.rev);
    const before = this.rev;
    let next = this.held.findIndex((held) => this.canApply(held));
    while (next !== -1) {
      this.apply(this.held[next]);
      this.held = this.held.filter(({ rev }) => rev > this.rev);
      next = this.held.findIndex((held) => this.canApply(held));
    }
    if (this.held.length > MAX_HELD) this.held.shift();
    return this.rev !== before;
  }

  canApply({ base }) {
    return base === 0 || (this.rev > 0 && base <= this.rev);
  }

  apply({
    rev, base, from, segments, shape, isClosed = false,
  }) {
    this.rev = rev;
    this.isClosed = isClosed;
    if (base === 0) {
      this.shape = shape;
      this.segments = segments;
    } else {
      this.segments = replaceFrom(this.segments, from, segments);
    }
  }

  toRecord(id, pageId, meta) {
    const { props, type, ...position } = this.shape;
    return {
      parentId: pageId,
      ...position,
      id,
      type,
      typeName: 'shape',
      // Nobody can select, change or erase it before it is saved.
      isLocked: true,
      meta: { ...meta, isPreview: true },
      props: {
        ...props,
        segments: decodeSegments(this.segments).filter(({ points }) => points.length > 0),
        isComplete: false,
        ...(type === 'draw' && { isClosed: this.isClosed }),
      },
    };
  }
}

export default StrokePreview;
