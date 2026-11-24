// The presentation page shown under the drawings: the authenticated slide SVG of the page,
// added to the scene as a local image element that is locked, never synced and
// never exported to other users (DESIGN.md section 8, "Slides as page backgrounds").

export const SLIDE_ELEMENT_PREFIX = 'bbb-slide-';

export interface LoadedSlide {
  url: string;
  fileId: string;
  dataURL: string;
}

const cache = new Map<string, Promise<LoadedSlide>>();

const toDataURL = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** A stable file id per slide URL, without the session token of the query string. */
export const slideFileId = (url: string) => `slide-${url.split('?')[0].split('/').slice(-4).join('-')}`;

/** Fetches the slide with the session cookie and decodes it once, so painting it is immediate. */
export function loadSlide(url: string): Promise<LoadedSlide> {
  let pending = cache.get(url);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) throw new Error(`slide request failed: HTTP ${response.status}`);
      const dataURL = await toDataURL(await response.blob());
      const image = new Image();
      image.src = dataURL;
      await image.decode();
      return { url, fileId: slideFileId(url), dataURL };
    })();
    pending.catch(() => cache.delete(url));
    cache.set(url, pending);
  }
  return pending;
}

/** Waits for a slide at most `timeoutMs`; resolves to null when it is not ready by then. */
export function loadSlideWithin(url: string, timeoutMs: number): Promise<LoadedSlide | null> {
  return Promise.race([
    loadSlide(url).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), timeoutMs); }),
  ]);
}

export const isSlideElement = (element: { id: string }) => element.id.startsWith(SLIDE_ELEMENT_PREFIX);
