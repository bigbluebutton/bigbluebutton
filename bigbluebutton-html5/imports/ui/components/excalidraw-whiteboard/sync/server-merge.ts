/**
 * The server copies merged into the scene (DESIGN.md 6.2, 6.3): the transform of applyServerElements,
 * the local edits carried onto the newer copies first, and the copies put in place whatever the versions.
 *
 * Pure: the previews map, the timers, the server copies, the slide test, the wire-to-scene conversion,
 * Excalidraw's reconcile and the rebase are given, so the rules are tested without a browser
 * (bbb-whiteboard-server/test/server-merge.test.ts).
 */

export interface MergeOptions<W> {
  full?: boolean;
  previous?: Map<string, W>;
  keep?: Set<string>;
}

export interface MergeDeps<W, S, T> {
  /** The previews shown, by element id, each with its expiry timer (previewsRef.current). */
  previews: Map<string, T>;
  clearTimer: (timer: T) => void;
  /** The server copies (clientRef.current?.shadows). */
  shadows?: Map<string, W>;
  isSlide: (el: { id: string }) => boolean;
  fromWire: (elements: W[]) => S[];
  /** reconcileElements with the app state. */
  reconcile: (local: readonly S[], incoming: readonly S[]) => readonly S[];
  /** rebaseOne bound to patchFrom. */
  rebase: (mine: W, base: W, incoming: W) => W;
  /** normalizeShadow bound to fromWire. */
  normalize: (shadow: W) => W;
}

/**
 * Local changes made on top of an older server copy are carried over to the new one (a client
 * side three-way merge), so the next patch holds only what this user changed. Without it, a
 * remote recolor arriving in the middle of a local drag would be reverted by the drag's commit.
 */
export function rebaseLocalEdits<W extends { id: string }, S extends { id: string }, T>(
  current: readonly S[],
  elements: W[],
  previous: Map<string, W> | undefined,
  deps: MergeDeps<W, S, T>,
): W[] {
  if (!previous?.size) return elements;
  const local = new Map(current.map((el) => [el.id, el as unknown as W]));
  return elements.map((incoming) => {
    const mine = local.get(incoming.id);
    const base = previous.get(incoming.id);
    if (!mine || !base || deps.previews.has(incoming.id)) return incoming;
    return deps.rebase(mine, deps.normalize(base), incoming);
  });
}

/** The scene with the server copies merged in (the transform of applyServerElements). */
export function mergeServerElements<W extends { id: string }, S extends { id: string; isDeleted?: boolean }, T>(
  current: readonly S[],
  elements: W[],
  options: MergeOptions<W>,
  deps: MergeDeps<W, S, T>,
): readonly S[] {
  // One copy per id (the last): Excalidraw gives a repeated id a new one, a duplicate element.
  const unique = Array.from(new Map(elements.map((el) => [el.id, el])).values());
  const incoming = deps.fromWire(rebaseLocalEdits(current, unique, options.previous, deps));
  const incomingIds = new Set(incoming.map((el) => el.id));
  const { shadows } = deps;
  let local = current.filter((el) => {
    if (deps.previews.has(el.id) && incomingIds.has(el.id)) {
      deps.clearTimer(deps.previews.get(el.id)!);
      deps.previews.delete(el.id);
      return false;
    }
    return true;
  });
  if (options.full) {
    // A snapshot: what the server no longer shows this user goes, except the slide and what
    // this user drew and the server has not seen yet.
    local = local.filter((el) => deps.isSlide(el) || incomingIds.has(el.id) || !!options.keep?.has(el.id)
      || deps.previews.has(el.id) || (!shadows?.has(el.id) && !el.isDeleted));
  }
  return deps.reconcile(local, incoming);
}

/** The scene with the server copies in place of the local ones, whatever their versions. */
export function forceCopies<W, S extends { id: string }>(
  current: readonly S[],
  elements: W[],
  removeIds: string[],
  fromWire: (elements: W[]) => S[],
): S[] {
  const incoming = new Map(fromWire(elements).map((el) => [el.id, el]));
  const remove = new Set(removeIds);
  return current
    .filter((el) => !remove.has(el.id))
    .map((el) => incoming.get(el.id) ?? el);
}
