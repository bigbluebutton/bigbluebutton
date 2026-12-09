// Commit preparation of the Excalidraw whiteboard client: when the board is idle enough to commit,
// the wait for the commit interval, what is done to the changed elements before they go to the
// server, the batches and the version a change is sent with. Pure: the scene, the shadows and the
// freedraw functions are the caller's.

/** Shortest time between two commits of one client; the server allows 20 per second. */
export const COMMIT_INTERVAL_MS = 75;
export const CHANGES_PER_COMMIT = 200;

export interface IdleState {
  cursorButton: string;
  newElement: unknown;
  resizingElement: unknown;
  selectedElementsAreBeingDragged: boolean;
  multiElement: unknown;
  isResizing: boolean;
  isRotating: boolean;
}

/**
 * No pointer gesture in progress. Text being edited does not count: the rest of the board is
 * committed meanwhile, and the text itself when its editing ends (others see it as a preview).
 */
export function isIdle(appState: IdleState): boolean {
  return appState.cursorButton !== 'down'
    && !appState.newElement
    && !appState.resizingElement
    && !appState.selectedElementsAreBeingDragged
    && !appState.multiElement
    && !appState.isResizing
    && !appState.isRotating;
}

/** What is left of `interval` since `lastAt` (a commit or a preview); positive: wait that long. */
export function waitBefore(lastAt: number, interval: number, now: number): number {
  return lastAt + interval - now;
}

type Wire = Record<string, unknown>;

/**
 * Prepares the changed elements for the server, replacing each change's element: the highlighter's
 * freedraw marked as a highlight, freedraw points simplified when `tolerance` is set and rounded.
 * Returns the marked elements, in order, for the caller to put in the scene.
 */
export function prepareChanges<C extends { id: string; element?: Wire }>(changes: C[], o: {
  highlightIds: ReadonlySet<string>;
  tolerance: number;
  simplify: (el: Wire, tolerance: number) => Wire;
  round: (el: Wire) => Wire;
}): Wire[] {
  const { tolerance } = o;
  const marked: Wire[] = [];
  changes.forEach((change) => {
    if (!change.element) return;
    let el = change.element;
    if (el.type === 'freedraw' && o.highlightIds.has(change.id)) {
      el = { ...el, customData: { ...(el.customData as object || {}), bbbShape: 'highlight' } };
      marked.push(el);
    }
    if (el.type === 'freedraw') {
      if (tolerance > 0) el = o.simplify(el, tolerance);
      el = o.round(el);
    }
    // eslint-disable-next-line no-param-reassign
    change.element = el;
  });
  return marked;
}

/** The changes in slices of `size`, in order: one commit each. */
export function commitBatches<T>(changes: readonly T[], size = CHANGES_PER_COMMIT): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < changes.length; i += size) {
    batches.push(changes.slice(i, i + size));
  }
  return batches;
}

/** The version a change was sent with. */
export function sentVersion(change: { element?: { version?: unknown }; patch?: { version?: unknown } }): number {
  return (change.element?.version ?? change.patch?.version) as number;
}
