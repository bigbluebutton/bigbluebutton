import { useEffect, useRef } from 'react';
import type { CurrentPage } from '../queries';

export interface ShownPage {
  /** The page whose scene is swapped in (null before the first swap). */
  shown(): CurrentPage | null;
  setShown(p: CurrentPage): void;
  /** The id of the page subscribed on the socket (null before the first subscribe). */
  subscribed(): string | null;
  setSubscribed(pageId: string): void;
  /** Runs `apply` now if `pageId` is shown, after the swap if it is the subscribed page, else never. */
  whenShown(pageId: string, apply: () => void): void;
  /** The applies queued for the subscribed page; the queue is emptied. */
  takeQueued(): Array<() => void>;
  clearQueue(): void;
}

/** The page shown and the page subscribed of the Excalidraw whiteboard, with what waits for the swap. */
export default function useShownPage(page: CurrentPage): ShownPage {
  // The page shown (scene swapped in) and the page subscribed; they differ during a swap.
  const shownPageRef = useRef<CurrentPage | null>(null);
  const subscribedPageRef = useRef<string | null>(null);
  const swapQueueRef = useRef<Array<() => void>>([]);

  const whenShown = (pageId: string, apply: () => void) => {
    if (shownPageRef.current?.pageId === pageId) apply();
    else if (subscribedPageRef.current === pageId) swapQueueRef.current.push(apply);
  };

  // Slide size or image changes of the shown page (a new presentation keeps page ids unique).
  useEffect(() => {
    const p = shownPageRef.current;
    if (!p || p.pageId !== page.pageId) return;
    shownPageRef.current = page;
  }, [page]);

  return {
    shown: () => shownPageRef.current,
    setShown: (p) => { shownPageRef.current = p; },
    subscribed: () => subscribedPageRef.current,
    setSubscribed: (pageId) => { subscribedPageRef.current = pageId; },
    whenShown,
    takeQueued: () => {
      const queued = swapQueueRef.current;
      swapQueueRef.current = [];
      return queued;
    },
    clearQueue: () => { swapQueueRef.current = []; },
  };
}
