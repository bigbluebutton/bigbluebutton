// Excalidraw 0.18.1 (npm build) names its fonts by relative path and loads them from
// `window.EXCALIDRAW_ASSET_PATH`; without it every font comes from esm.sh. webpack copies the
// fonts next to the client (`excalidraw/fonts/`), and this points Excalidraw at them, so the
// board sends no request outside the BBB host. Excalidraw still lists esm.sh as a second source
// of each font, used only when the same-origin file fails to load; a `font-src` Content Security
// Policy on the client page closes that too (DESIGN.md 10.2).

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

/** Must run before the first Excalidraw render: the font sources are fixed when it registers them. */
const selfHostFonts = (): void => {
  if (window.EXCALIDRAW_ASSET_PATH) return;
  const { basename } = window.meetingClientSettings.public.app;
  window.EXCALIDRAW_ASSET_PATH = `${window.location.origin}${basename}/excalidraw/`;
};

export default selfHostFonts;
