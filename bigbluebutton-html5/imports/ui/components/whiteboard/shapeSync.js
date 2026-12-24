import { ABSENT, diffShape, isSame } from './shapeDiff';

// Updates sent for one shape and not echoed yet. Past this many, the oldest is replaced by
// "anything", which makes the next update carry the whole shape.
const MAX_UNCONFIRMED = 20;

// The server adds meta.synced, so it says nothing about which update an echo belongs to.
const withoutSynced = (record) => {
  if (!record.meta) return record;
  const { synced, ...meta } = record.meta;
  return { ...record, meta };
};

/**
 * Works out what to send for a changed shape: the difference with the version the server last
 * confirmed, and with every version sent since, as any of them may be what the server holds.
 */
class ShapeSync {
  constructor() {
    this.shapes = new Map();
  }

  entry(id) {
    if (!this.shapes.has(id)) {
      this.shapes.set(id, {
        confirmed: null, confirmedAt: 0, unconfirmed: [], deletions: 0,
      });
    }
    return this.shapes.get(id);
  }

  /** The server's version of a shape; a null record means the shape was deleted. */
  confirm(id, record, updatedAt) {
    const entry = this.entry(id);
    const at = new Date(updatedAt).getTime() || 0;
    // The page query can answer with a version older than what the stream already delivered.
    if (at < entry.confirmedAt) return;
    entry.confirmedAt = at;

    if (!record) {
      entry.confirmed = null;
      entry.deletions = Math.max(0, entry.deletions - 1);
      return;
    }

    const confirmed = withoutSynced(record);
    entry.confirmed = confirmed;
    const index = entry.unconfirmed.findIndex((sent) => sent !== ABSENT && isSame(sent, confirmed));
    if (index !== -1) entry.unconfirmed.splice(0, index + 1);
  }

  /**
   * A deletion was requested; confirm(id, null) follows. An undo restores the shape with the
   * same id, possibly before that, and can be undone again: hence a count.
   */
  deleted(id) {
    if (this.shapes.has(id)) this.entry(id).deletions += 1;
  }

  /**
   * The update that brings the server to `record`, or null when there is nothing to send.
   * The record counts as sent from here on: a request that fails may still have arrived.
   */
  prepare(record) {
    const next = withoutSynced(JSON.parse(JSON.stringify(record)));
    const entry = this.entry(next.id);
    const { confirmed, deletions, unconfirmed } = entry;

    // The server drops a partial update of a shape it does not have: without a confirmed
    // version, or with a deletion on its way, everything is sent.
    const bases = [
      ...(confirmed ? [confirmed] : []),
      ...unconfirmed,
      ...(!confirmed || deletions > 0 ? [ABSENT] : []),
    ];
    const update = diffShape(bases, next);
    if (!update) return null;

    unconfirmed.push(next);
    if (unconfirmed.length > MAX_UNCONFIRMED) {
      unconfirmed.splice(0, unconfirmed.length - MAX_UNCONFIRMED, ABSENT);
    }
    return update;
  }

  /** Forgets the shapes of other pages; the page query brings them back. */
  keepOnlyUnconfirmed() {
    this.shapes.forEach((entry, id) => {
      if (entry.unconfirmed.length === 0) this.shapes.delete(id);
    });
  }
}

export default ShapeSync;
