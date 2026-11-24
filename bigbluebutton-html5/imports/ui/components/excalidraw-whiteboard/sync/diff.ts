import { Change, WireElement } from './client';

/** Keys that change on every write and say nothing about what the user changed. */
const BOOKKEEPING = new Set(['version', 'versionNonce', 'updated']);

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
};

/** The keys of `local` that differ from the server copy (DESIGN.md 6.3: the patch). */
export function patchFrom(local: Record<string, unknown>, shadow: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(shadow)]);
  keys.forEach((key) => {
    if (key === 'id' || BOOKKEEPING.has(key) || same(local[key], shadow[key])) return;
    patch[key] = local[key] === undefined ? null : local[key];
  });
  return patch;
}

export interface DiffOptions {
  /** Elements never sent (the slide background, previews of other users). */
  skip: (element: WireElement) => boolean;
  /** The server copy in the form the editor holds elements (defaults filled in). */
  normalize?: (shadow: WireElement) => WireElement;
}

/** A change for one element, or null when there is nothing to send. */
function changeFor(
  element: WireElement,
  shadow: WireElement | undefined,
  normalize: (shadow: WireElement) => WireElement,
): Change | null {
  if (!shadow) {
    // A deleted element the server never saw (drawn and erased before its commit) is not sent.
    return element.isDeleted ? null : { id: element.id, baseVersion: null, element };
  }
  if (shadow.version === element.version && shadow.versionNonce === element.versionNonce) return null;
  const patch = patchFrom(element, normalize(shadow));
  const keys = Object.keys(patch);
  // Index-only changes are the server's to repair (DESIGN.md 6.4) and customData.bbb is the
  // server's own, so neither is sent on its own.
  if (keys.length === 0 || (keys.length === 1 && (keys[0] === 'index' || keys[0] === 'customData'))) return null;
  return { id: element.id, baseVersion: shadow.version, patch: { ...patch, version: element.version } };
}

/**
 * Turns the editor's elements into commit changes: new elements as a full element, edited ones
 * as a patch on the version the client last got from the server. A change whose only difference
 * is the fractional `index` is not sent: index repairs are the server's job (DESIGN.md 6.4), and
 * Excalidraw repairs indices locally after reconciling remote elements.
 */
export function changesFrom(
  elements: readonly WireElement[],
  shadows: Map<string, WireElement>,
  options: DiffOptions,
): Change[] {
  return elements
    .filter((element) => !options.skip(element))
    .map((element) => changeFor(element, shadows.get(element.id), options.normalize ?? ((shadow) => shadow)))
    .filter((change): change is Change => change !== null);
}

/**
 * Deletions of other users' previews by this user: an element another user is changing (a text being
 * edited) shows here as their preview, so it is not committed from here; but when this user deletes
 * it (the presenter clears a viewer's text), the deletion is this user's own change and must reach
 * the server, or the author's next preview, or the expiry of the preview, brings it back. Only the
 * deletion goes, on the server copy: what the preview showed is the other user's, still in progress.
 */
export function previewDeletions(
  elements: readonly WireElement[],
  shadows: Map<string, WireElement>,
  isPreview: (id: string) => boolean,
): Change[] {
  return elements
    .filter((element) => element.isDeleted && isPreview(element.id))
    .map((element) => ({ element, shadow: shadows.get(element.id) }))
    .filter(({ shadow }) => shadow && !shadow.isDeleted)
    .map(({ element, shadow }) => ({
      id: element.id,
      baseVersion: shadow!.version,
      patch: { isDeleted: true, version: Math.max(element.version, shadow!.version + 1) },
    }));
}
