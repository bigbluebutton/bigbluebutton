/**
 * Holds the rows of the annotation stream until a render has handed them on. Batches can arrive
 * faster than React renders, and a state that keeps only the last one loses the others.
 */
class StreamBuffer {
  constructor() {
    this.rows = [];
  }

  /** Adds a batch; returns every row not handed on yet, oldest first. */
  add(batch) {
    this.rows = [...this.rows, ...batch];
    return this.rows;
  }

  /** Drops the rows a render has handed on; those that arrived since then stay. */
  handedOn(rows) {
    const done = new Set(rows);
    this.rows = this.rows.filter((row) => !done.has(row));
  }
}

export default StreamBuffer;
