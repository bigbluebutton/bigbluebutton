/**
 * The client side three-way merge of one element (DESIGN.md 6.3): a local element moved onto a newer
 * server copy, and the server copy in the form the editor holds elements.
 *
 * Pure: the patch (sync/diff.ts patchFrom) and the wire-to-scene conversion are given, so the rules are
 * tested without a browser (bbb-whiteboard-server/test/rebase.test.ts).
 */

export interface Versioned {
  id: string;
  version: number;
  versionNonce: number;
}

/**
 * The local element moved onto a newer server copy: `incoming` plus what changed locally since
 * `base` (the copy the local edits started from). Unchanged since `base`: the server copy as is.
 */
export function rebaseOne<W extends Versioned>(
  mine: W,
  base: W,
  incoming: W,
  patchFrom: (local: W, shadow: W) => Record<string, unknown>,
): W {
  if (mine.version === base.version && mine.versionNonce === base.versionNonce) return incoming;
  const patch = patchFrom(mine, base);
  delete patch.index;
  if (Object.keys(patch).length === 0) return incoming;
  return {
    ...incoming,
    ...patch,
    version: Math.max(mine.version, incoming.version) + 1,
    versionNonce: mine.versionNonce,
  } as W;
}

/**
 * A server copy with Excalidraw's defaults filled in, cached per copy: the editor holds elements in
 * this form, so local changes are found by comparing against it (keys that only differ by a
 * default, like `boundElements: null`, are not changes).
 */
const normalizedShadows = new WeakMap<object, object>();
export function normalizeShadow<W extends object>(shadow: W, fromWire: (elements: W[]) => readonly unknown[]): W {
  let normalized = normalizedShadows.get(shadow) as W | undefined;
  if (!normalized) {
    normalized = (fromWire([shadow])[0] as unknown as W | undefined) ?? shadow;
    normalizedShadows.set(shadow, normalized);
  }
  return normalized;
}
