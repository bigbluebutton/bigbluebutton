/**
 * The chunks of a page load gathered for the two-phase display (DESIGN.md 6.2): the first chunk is shown
 * at once, all of it when the page is complete. What the component's onPage held in four refs.
 *
 * Pure: tested without a browser (bbb-whiteboard-server/test/page-chunks.test.ts).
 */

/** What the sync client says of one chunk (SyncHandlers.onPage). */
export interface ChunkInfo<W> {
  full: boolean;
  first: boolean;
  complete: boolean;
  previous: Map<string, W>;
  kept: readonly string[];
}

export type ChunkStep<W> =
  /** A first chunk that is not the whole page: the caller applies this chunk's elements with info.previous at once. */
  | { kind: 'first' }
  /** A chunk in the middle: nothing to show yet. */
  | { kind: 'wait' }
  /** The page is complete: every element since the first chunk, the previous copies merged, the kept ids. */
  | { kind: 'complete'; all: W[]; previous: Map<string, W>; full: boolean; keep: Set<string> };

export class PageChunks<W> {
  private elements: W[] = [];

  private previous = new Map<string, W>();

  // Ids of the answer's chunks skipped because a newer copy was already held: a snapshot keeps them.
  private kept = new Set<string>();

  private full = false;

  add(elements: W[], {
    full, first, complete, previous, kept,
  }: ChunkInfo<W>): ChunkStep<W> {
    if (first) {
      this.elements = [];
      this.previous = new Map();
      this.kept = new Set();
      this.full = full;
    }
    this.elements.push(...elements);
    previous.forEach((value, key) => this.previous.set(key, value));
    kept.forEach((id) => this.kept.add(id));
    if (first && !complete) {
      // Two-phase display (DESIGN.md 6.2): the first chunk at once, all of it when complete.
      return { kind: 'first' };
    }
    if (!complete) return { kind: 'wait' };
    const all = this.elements;
    const allPrevious = this.previous;
    const isFull = this.full;
    const keep = this.kept;
    this.elements = [];
    this.previous = new Map();
    this.kept = new Set();
    return {
      kind: 'complete', all, previous: allPrevious, full: isFull, keep,
    };
  }
}
