/**
 * The previews of other users in the scene (DESIGN.md 6.5, C1-SPEC section 6): whether a preview may
 * be shown, with its expiry timer, and the transform of one previews frame.
 *
 * Pure: the previews map, the server copies, the timers, the slide test and the wire-to-scene conversion
 * are given, so the rules are tested without a browser (bbb-whiteboard-server/test/preview-frame.test.ts).
 */

export interface PreviewDeps<W, S, T> {
  /** The previews shown, by element id, each with its expiry timer (previewsRef.current). */
  previews: Map<string, T>;
  /** The server copies (clientRef.current?.shadows). */
  shadows?: Map<string, W>;
  isSlide: (el: { id: string }) => boolean;
  setTimer: (fn: () => void, ms: number) => T;
  clearTimer: (timer: T) => void;
  /** settings.previewTimeoutMs. */
  timeoutMs: number;
  /** dropPreview. */
  drop: (id: string) => void;
  fromWire: (elements: W[]) => S[];
}

/**
 * Whether a preview of another user may be shown: not stale against the server copy, and not of an
 * element the server has deleted (a text its author still edits while someone else deletes it: the
 * author's previews go on until its client ends the edit, and would bring the text back meanwhile).
 */
export function acceptPreview<W extends { id: string; version: number; isDeleted?: boolean }, S, T>(
  element: W,
  deps: PreviewDeps<W, S, T>,
): boolean {
  if (!element?.id || deps.isSlide(element)) return false;
  const shadow = deps.shadows?.get(element.id);
  if (shadow && (shadow.version > element.version || shadow.isDeleted)) return false;
  const old = deps.previews.get(element.id);
  if (old) deps.clearTimer(old);
  deps.previews.set(element.id, deps.setTimer(
    () => deps.drop(element.id),
    deps.timeoutMs,
  ));
  return true;
}

type Versioned = { id: string; version: number; isDeleted?: boolean };

/** The scene with one previews frame applied (the transform of applyPreviews). */
export function previewsFrame<W extends Versioned, S extends { id: string }, T>(
  current: readonly S[],
  elements: W[],
  ended: string[],
  finished: string[],
  deps: PreviewDeps<W, S, T>,
): readonly S[] {
  const { shadows } = deps;
  const replace = new Map<string, S | null>();
  const closed = new Set(finished);
  ended.forEach((id) => {
    if (!deps.previews.has(id)) return;
    if (closed.has(id)) {
      // The writer's commit is on the way, often a tick or a flush behind the end: the stroke
      // stays until it lands (or the preview timeout, as a v1 preview that stops).
      deps.clearTimer(deps.previews.get(id)!);
      deps.previews.set(id, deps.setTimer(() => deps.drop(id), deps.timeoutMs));
      return;
    }
    deps.clearTimer(deps.previews.get(id)!);
    deps.previews.delete(id);
    const shadow = shadows?.get(id);
    const [copy] = shadow ? deps.fromWire([shadow]) : [];
    replace.set(id, copy ?? null);
  });
  const accepted = elements.filter((element) => acceptPreview(element, deps));
  // The receiver sizes a freedraw from its points; restoreElements keeps that size.
  deps.fromWire(accepted).forEach((copy) => replace.set(copy.id, copy));
  if (!replace.size) return current;
  const next: S[] = [];
  current.forEach((el) => {
    if (!replace.has(el.id)) {
      next.push(el);
      return;
    }
    const copy = replace.get(el.id);
    replace.delete(el.id);
    if (copy) next.push(copy);
  });
  replace.forEach((copy) => { if (copy) next.push(copy); });
  return next;
}
