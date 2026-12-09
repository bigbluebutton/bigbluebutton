// Keyboard guard of the Excalidraw whiteboard. The right-click menu only shows the entries of an
// allowlist (styles.ts), but Excalidraw (0.18.1) runs the hidden entries from the keyboard too:
// lock, flips, copy as PNG, copy and paste styles, links, layers, the canvas toggles (zen mode, view
// mode, snapping, stats), the help and export dialogs, flowchart nodes... A capture listener on the
// whiteboard stops those keys before Excalidraw sees them, so the keyboard reaches no more than the
// menu and the BBB toolbar do. Everything else goes through: undo/redo, the tool keys, the clipboard,
// duplicate, delete, group/ungroup, select all, the grid (Ctrl+'), zoom, the style panel's keys and
// typing in a text being edited. The keys the whiteboard itself sends Excalidraw (dom/send-key.ts,
// the layer actions of the BBB toolbar) are untrusted events and are never stopped.
//
// Pure, apart from installShortcutGuard: the shortcuts are those of the keyTest of each action (and
// of App.onKeyDown) in @excalidraw/excalidraw/dist/dev/index.js, where Cmd replaces Ctrl on Apple
// platforms (KEYS.CTRL_OR_CMD).

export interface ShortcutKey {
  key: string;
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** Excalidraw's isDarwin: Cmd is the shortcut modifier there (KEYS.CTRL_OR_CMD). */
export const isApplePlatform = (platform: string) => /Mac|iPod|iPhone|iPad/.test(platform);

const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/**
 * The Excalidraw action a key would run that a BBB whiteboard does not offer, or null when the key
 * may reach Excalidraw.
 */
export function blockedShortcut(event: ShortcutKey, apple: boolean): string | null {
  const mod = Boolean(apple ? event.metaKey : event.ctrlKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);
  const key = event.key.toLowerCase();
  const { code } = event;

  // These do not look at the modifier: Mod+Shift+H flips too, Mod+? opens the help as well.
  if (shift && code === 'KeyH') return 'flipHorizontal'; // Shift+H
  if (event.key === '?') return 'toggleShortcuts'; // ? opens the help dialog (and App.onKeyDown)
  if (alt && shift && code === 'KeyC' && !mod) return 'copyAsPng'; // Shift+Alt+C
  if (mod) {
    // Layers (sendBackward, bringForward, sendToBack, bringToFront): Mod+[ and Mod+], the extremes
    // with Shift (Alt on Apple). The BBB toolbar's actions menu offers them, for whom the policy allows.
    if (code === 'BracketLeft') return (apple ? alt : shift) ? 'sendToBack' : 'sendBackward';
    if (code === 'BracketRight') return (apple ? alt : shift) ? 'bringToFront' : 'bringForward';
    if (shift && key === 'l') return 'toggleElementLock'; // Mod+Shift+L
    if (alt && code === 'KeyC') return 'copyStyles'; // Mod+Alt+C
    if (alt && code === 'KeyV') return 'pasteStyles'; // Mod+Alt+V
    if (!shift && key === 'k') return 'hyperlink'; // Mod+K
    if (!shift && key === 'f') return 'searchMenu'; // Mod+F
    if (shift && key === 'e') return 'imageExport'; // Mod+Shift+E (App.onKeyDown)
    if (event.key === 'Backspace' || event.key === 'Delete') return 'clearCanvas'; // App.onKeyDown
    if (event.key === 'Enter') return 'toggleLinearEditor'; // Mod+Enter on a line (App.onKeyDown)
    if (!shift && ARROWS.includes(event.key)) return 'flowchart'; // Mod+arrow adds a node (App.onKeyDown)
    return null;
  }
  if (shift && code === 'KeyV') return 'flipVertical'; // Shift+V (Mod+Shift+V is a plain paste)
  if (alt && code === 'KeyZ') return 'zenMode'; // Alt+Z
  if (alt && code === 'KeyR') return 'viewMode'; // Alt+R
  if (alt && code === 'KeyS') return 'objectsSnapMode'; // Alt+S
  if (alt && code === 'Slash') return 'stats'; // Alt+/
  return null;
}

/** A field being typed in (a text on the board, the style panel's inputs): Excalidraw leaves its keys alone. */
const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
};

/**
 * Stops, in capture on `container`, the keys of blockedShortcut. Only the propagation is stopped,
 * so the browser keeps its own use of the key (Ctrl+F finds in the page, Alt+letter accesskeys).
 * Returns the cleanup.
 */
export function installShortcutGuard(container: HTMLElement | null, platform = navigator.platform): () => void {
  if (!container) return () => {};
  const apple = isApplePlatform(platform);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || isTyping(event.target)) return;
    if (blockedShortcut(event, apple)) event.stopPropagation();
  };
  container.addEventListener('keydown', onKeyDown, true);
  return () => container.removeEventListener('keydown', onKeyDown, true);
}
