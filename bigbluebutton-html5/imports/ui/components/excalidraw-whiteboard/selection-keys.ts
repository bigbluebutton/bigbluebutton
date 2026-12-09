// The selection toolbar's actions on the Excalidraw whiteboard: most are keys sent to Excalidraw
// (which listens on its own container), rotate is computed here. Pure: the DOM side (sending the key,
// the platform's modifier) is dom/send-key.ts.

export interface KeyDescriptor {
  key: string;
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export type SelectionActionName =
  | 'delete' | 'duplicate' | 'rotate' | 'bringToFront' | 'bringForward' | 'sendBackward' | 'sendToBack';

export const ROTATE_STEP = Math.PI / 4;

/**
 * The key Excalidraw gets for an action; null for 'rotate' and anything else. `modifier` is
 * { metaKey: true } on Apple platforms, { ctrlKey: true } otherwise.
 */
export function selectionKey(action: string, modifier: { metaKey?: boolean; ctrlKey?: boolean }): KeyDescriptor | null {
  const mod = modifier;
  switch (action) {
    case 'delete': return { key: 'Delete', code: 'Delete' };
    case 'duplicate': return { key: 'd', code: 'KeyD', ...mod };
    case 'bringForward': return { key: ']', code: 'BracketRight', ...mod };
    case 'sendBackward': return { key: '[', code: 'BracketLeft', ...mod };
    case 'bringToFront': return {
      key: ']', code: 'BracketRight', shiftKey: true, ...mod,
    };
    case 'sendToBack': return {
      key: '[', code: 'BracketLeft', shiftKey: true, ...mod,
    };
    default: return null;
  }
}

/** Each selected, non-slide element turned by `step`, angle modulo a full turn; the others as they are. */
export function rotateSelected<E extends { id: string; angle: number }>(
  elements: readonly E[],
  selected: Readonly<Record<string, boolean>>,
  isSlide: (el: E) => boolean,
  withAngle: (el: E, angle: number) => E,
  step = ROTATE_STEP,
): E[] {
  return elements.map((el) => {
    if (!selected[el.id] || isSlide(el)) return el;
    const angle = (el.angle + step) % (2 * Math.PI);
    return withAngle(el, angle);
  });
}
