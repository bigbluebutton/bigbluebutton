import { useEffect, useRef, useState } from 'react';
import type { BinaryFileData, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import logger from '/imports/startup/client/logger';
import type { CurrentPage } from '../queries';
import { slideElement, slideWasTouched } from '../scene';
import { LoadedSlide, loadSlide, loadSlideWithin } from '../slide';
import type { WhiteboardSyncClient } from '../sync/client';

type SceneElement = ExcalidrawElement;

export interface PageFollow {
  /** The slide URL of the shown page (also when it could not be loaded: then nothing is painted). */
  slideUrl: string | null;
  /** A page is shown, with its slide and camera: what users (and tests) can draw on. */
  ready: boolean;
  /** Puts the slide back under the drawings when it was touched; true when the scene was rewritten. */
  guardSlide(elements: readonly SceneElement[]): boolean;
}

/** The current page of the Excalidraw whiteboard: subscribed at once, shown when its slide is decoded or times out. */
export default function usePageFollow(o: {
  api: ExcalidrawImperativeAPI | null;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  page: CurrentPage;
  client: () => WhiteboardSyncClient | null;
  pages: {
    shown(): CurrentPage | null;
    setShown(p: CurrentPage): void;
    subscribed(): string | null;
    setSubscribed(pageId: string): void;
    takeQueued(): Array<() => void>;
    clearQueue(): void;
  };
  scene: {
    read(): readonly SceneElement[];
    writeNow(elements: readonly SceneElement[]): void;
    flushNow(): number;
  };
  camera: { showPage(p: CurrentPage): void };
  previews: { resetForSwap(): void };
  /** The laser of the page being left goes (sync/laser.ts). */
  laser: { resetForPage(pageId: string): void };
  mirror: { schedule(): void };
  /** Commits the local changes of the page being left. */
  flush: () => void;
  decodeTimeoutMs: number;
}): PageFollow {
  const {
    api, apiRef, page, client: syncClient, pages, scene, camera: cameraControl, previews, laser, mirror, flush,
    decodeTimeoutMs: slideSwapDecodeTimeoutMs,
  } = o;
  // The slide URL of the shown page (also when it could not be loaded: then nothing is painted).
  const [slideUrl, setSlideUrl] = useState<string | null>(null);
  // A page is shown, with its slide and camera: what users (and tests) can draw on.
  const [ready, setReady] = useState(false);
  const slideElementRef = useRef<SceneElement | null>(null);

  // ---------------------------------------------------------------------------------------------
  // Pages: subscribe at once, swap the scene when the slide is decoded (or the wait times out)

  const swapToPage = (p: CurrentPage, loaded: LoadedSlide | null) => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    // What was queued for the page being left lands before the scene is replaced at once.
    scene.flushNow();
    previews.resetForSwap();
    laser.resetForPage(p.pageId);
    const elements: SceneElement[] = [];
    if (loaded) {
      excalidraw.addFiles([{
        id: loaded.fileId, dataURL: loaded.dataURL, mimeType: 'image/svg+xml', created: Date.now(),
      } as unknown as BinaryFileData]);
      const bg = slideElement(p.pageId, loaded.fileId, p.scaledWidth, p.scaledHeight) as unknown as SceneElement;
      slideElementRef.current = bg;
      elements.push(bg);
    } else {
      slideElementRef.current = null;
    }
    pages.setShown(p);
    scene.writeNow(elements);
    excalidraw.history.clear();
    setSlideUrl(p.svgUrl || null);
    cameraControl.showPage(p);
    const queued = pages.takeQueued();
    queued.forEach((apply) => apply());
    mirror.schedule();
    setReady(true);
  };

  /** The slide arrived after the swap timed out: put it under the drawings. */
  const addLateSlide = (p: CurrentPage, loaded: LoadedSlide) => {
    const excalidraw = apiRef.current;
    if (!excalidraw || pages.shown()?.pageId !== p.pageId || slideElementRef.current) return;
    excalidraw.addFiles([{
      id: loaded.fileId, dataURL: loaded.dataURL, mimeType: 'image/svg+xml', created: Date.now(),
    } as unknown as BinaryFileData]);
    const bg = slideElement(p.pageId, loaded.fileId, p.scaledWidth, p.scaledHeight) as unknown as SceneElement;
    slideElementRef.current = bg;
    scene.flushNow();
    scene.writeNow([bg, ...scene.read()]);
  };

  const guardSlide = (elements: readonly SceneElement[]) => {
    const expected = slideElementRef.current;
    if (!expected) return false;
    const current = elements.find((el) => el.id === expected.id);
    if (current && !slideWasTouched(current as never, expected as never)) return false;
    scene.writeNow([expected, ...elements.filter((el) => el.id !== expected.id)]);
    return true;
  };

  // ---------------------------------------------------------------------------------------------
  // Following the current page

  useEffect(() => {
    if (!api || !page?.pageId) return undefined;
    const client = syncClient();
    const previous = pages.subscribed();
    if (previous === page.pageId) return undefined;
    flush();
    // No view{visible:false} for the old page: the unsubscribe drops it (and its hidden state) on the
    // server, and a view first would flip the socket's layer to passive and back for nothing.
    if (previous) client?.unsubscribe(previous);
    pages.setSubscribed(page.pageId);
    pages.clearQueue();
    performance.mark(`excalidraw-whiteboard:subscribe:${page.pageId}`);
    // Before the subscribe: a fresh subscription is visible on the server, so only a page switched to
    // while the tab is in the background costs a view frame (subscribe sends it after itself).
    client?.view(page.pageId, document.visibilityState === 'visible');
    client?.subscribe(page.pageId, true);
    let cancelled = false;
    const url = page.svgUrl;
    const target = page;
    (async () => {
      const loaded = url ? await loadSlideWithin(url, slideSwapDecodeTimeoutMs) : null;
      if (cancelled) return;
      swapToPage(target, loaded);
      if (!loaded && url) {
        loadSlide(url).then((late) => { if (!cancelled) addLateSlide(target, late); }).catch((error) => {
          logger.warn({ logCode: 'excalidraw_whiteboard_slide_error', extraInfo: { error: String(error) } },
            'Could not load the slide of the whiteboard page');
        });
      }
    })();
    return () => { cancelled = true; };
  }, [api, page?.pageId]);

  return { slideUrl, ready, guardSlide };
}
