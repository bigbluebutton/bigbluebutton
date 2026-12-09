import { useEffect, useRef } from 'react';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { CurrentPage } from '../queries';
import type { ConnectionStatus, WhiteboardSyncClient, WireElement } from '../sync/client';
import {
  Button, Collaborator, LaserReceiver, LaserReceiverState, LaserSender,
} from '../sync/laser';

export interface Laser {
  /** A pointer update of this user while the laser tool is active (scene coordinates). */
  onPointer(x: number, y: number, button: Button): void;
  /** A laser element of another user (after the page's guards, usePreviews). */
  receive(pageId: string, element: Record<string, unknown>, by: unknown): void;
  /** The end of another user's laser stream (preview-delta). */
  end(pageId: string, id: string, by: unknown): void;
  /** The tab is hidden: everything shown or queued goes, nothing is received until shown. */
  hide(): void;
  show(): void;
  /** The shown page changed. */
  resetForPage(pageId: string): void;
  /** For the test handle. */
  state(): LaserReceiverState & { ownId: string | null };
}

const randomId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

/** The laser of the Excalidraw whiteboard, shared through preview streams (sync/laser.ts). */
export default function useLaser(o: {
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  client: () => WhiteboardSyncClient | null;
  pages: { shown(): CurrentPage | null };
  status: ConnectionStatus;
}): Laser {
  const {
    apiRef, client: syncClient, pages, status,
  } = o;

  const senderRef = useRef<LaserSender | null>(null);
  if (!senderRef.current) {
    senderRef.current = new LaserSender({
      now: () => Date.now(),
      randomId,
      send: (pageId, element) => syncClient()?.preview(pageId, element as unknown as WireElement),
      end: (pageId, id) => syncClient()?.previewEnd(pageId, id),
      deltaMode: () => !!syncClient()?.previewDelta,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
  }
  const receiverRef = useRef<LaserReceiver | null>(null);
  if (!receiverRef.current) {
    receiverRef.current = new LaserReceiver({
      now: () => Date.now(),
      raf: (fn) => requestAnimationFrame(fn),
      cancelRaf: (handle) => cancelAnimationFrame(handle as number),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      publish: (collaborators: Map<string, Collaborator>) => {
        apiRef.current?.updateScene({
          collaborators: collaborators as never,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      },
    });
  }
  const sender = senderRef.current;
  const receiver = receiverRef.current;

  const resetAll = (pageId?: string | null) => {
    sender.reset();
    receiver.reset(pageId);
  };

  // Socket replaced or not open: what was shown or queued for it goes.
  const client = syncClient();
  useEffect(() => {
    if (status !== 'open') resetAll();
  }, [status]);
  useEffect(() => () => resetAll(), [client]);
  useEffect(() => () => resetAll(), []);

  return {
    onPointer: (x, y, button) => {
      const p = pages.shown();
      if (!p || document.visibilityState === 'hidden') return;
      sender.sample(p.pageId, x, y, button);
    },
    receive: (pageId, element, by) => receiver.receive(pageId, element, by),
    end: (pageId, id, by) => receiver.end(pageId, id, by),
    hide: () => {
      resetAll();
      receiver.suspend();
    },
    show: () => receiver.resume(),
    resetForPage: (pageId) => resetAll(pageId),
    state: () => ({ ...receiver.state(), ownId: sender.laserId }),
  };
}
