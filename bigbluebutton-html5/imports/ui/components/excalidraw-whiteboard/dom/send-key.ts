// The DOM side of the selection keys (selection-keys.ts): Excalidraw listens on its own container
// (handleKeyboardGlobally off), so a key reaches it as an event dispatched there.

/** Sends a key to Excalidraw, which listens on its own container (handleKeyboardGlobally off). */
export const sendKey = (target: Element | null | undefined, init: KeyboardEventInit) => {
  target?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
};

/** The shortcut modifier of the platform: Cmd on Apple devices, Ctrl elsewhere. */
export const platformModifier = () => (
  /Mac|iPhone|iPad/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }
);
