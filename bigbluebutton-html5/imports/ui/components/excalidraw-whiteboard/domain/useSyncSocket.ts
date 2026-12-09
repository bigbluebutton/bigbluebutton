import { useEffect, useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import logger from '/imports/startup/client/logger';
import {
  ChangeResult, ConnectionStatus, Permissions, WhiteboardSyncClient, WireElement, whiteboardSocketUrl,
} from '../sync/client';
import type { ChunkInfo } from '../sync/page-chunks';
import type { SceneOp } from '../sync/scene-updates';
import type { WhiteboardDiagnostics } from '../sync/diagnostics';
import useLatest from './useLatest';

type SceneElement = ExcalidrawElement;

const RECONNECTING_NOTICE_DELAY_MS = 2000;

const randomId = () => Math.random().toString(36).slice(2, 12);

/** What the shell binds after every hook ran: the socket's callbacks reach the latest of these. */
export interface SyncHandlers {
  onPage(pageId: string, elements: WireElement[], info: ChunkInfo<WireElement>): void;
  onElements(pageId: string, elements: WireElement[], previous: Map<string, WireElement>): void;
  onAck(pageId: string, results: ChangeResult[]): void;
  /** `by`: the author as the server authenticated it (the laser keys on it). */
  onPreview(pageId: string, element: WireElement, by: string): void;
  onPreviewFrame(
    pageId: string, elements: WireElement[], ended: string[], finished: string[], authors: Map<string, string>,
  ): void;
  /** The tab was hidden: the durable change that ends the previews shown (null when none). */
  onHidden(): SceneOp<SceneElement> | null;
  /** The tab is shown again. */
  onShown(): void;
}

export interface SyncSocket {
  /** The connected client (null before the API is set and after the cleanup). */
  client(): WhiteboardSyncClient | null;
  permissions: Permissions;
  status: ConnectionStatus;
  showReconnecting: boolean;
  /** Stores the handlers for the socket's callbacks; called during render, after every hook ran. */
  bindHandlers(h: SyncHandlers): void;
}

/** The socket of the Excalidraw whiteboard: its lifecycle, permissions, status and the reconnecting notice. */
export default function useSyncSocket(o: {
  api: ExcalidrawImperativeAPI | null;
  userId: string;
  meetingId: string;
  sessionToken: string;
  settings: {
    socketPath: string;
    reconnectInitialDelayMs: number;
    reconnectMaxDelayMs: number;
    features?: string[];
  };
  pages: { subscribed(): string | null };
  scene: {
    setVisible(visible: boolean): void;
    enqueueDurable(op: SceneOp<SceneElement>): void;
    clear(): void;
  };
  /** The visible board's diagnostics (null with public.excalidrawWhiteboard.diagnostics off). */
  diagnostics: WhiteboardDiagnostics | null;
}): SyncSocket {
  const {
    api, userId, meetingId, sessionToken, settings, pages, scene, diagnostics,
  } = o;
  const [permissions, setPermissions] = useState<Permissions>({
    canWrite: false, canEditOthers: false, hideOthers: false,
  });
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [showReconnecting, setShowReconnecting] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const clientRef = useRef<WhiteboardSyncClient | null>(null);
  const latest = useLatest({ settings });
  // Bound by the shell on every render before any effect runs (never read by a callback before that).
  const handlersRef = useRef({} as SyncHandlers);

  // ---------------------------------------------------------------------------------------------
  // Socket

  useEffect(() => {
    if (!api) return undefined;
    const { settings: s } = latest.current;
    const client = new WhiteboardSyncClient({
      url: whiteboardSocketUrl(s.socketPath, sessionToken, meetingId),
      clientId: `${userId}-${randomId()}`,
      reconnectInitialDelayMs: s.reconnectInitialDelayMs,
      reconnectMaxDelayMs: s.reconnectMaxDelayMs,
      // A settings.yml without the key (or with a scalar) asks for nothing.
      features: Array.isArray(s.features) ? s.features.filter((f) => typeof f === 'string') : [],
      diagnostics: diagnostics ?? undefined,
    }, {
      onPage: (pageId, elements, info) => handlersRef.current.onPage(pageId, elements, info),
      onElements: (pageId, elements, _by, previous) => handlersRef.current.onElements(pageId, elements, previous),
      onAck: (pageId, results) => {
        // An ack means the server stored the change again: a storage outage is over.
        setStorageUnavailable(false);
        handlersRef.current.onAck(pageId, results);
      },
      onPreview: (pageId, element, by) => handlersRef.current.onPreview(pageId, element, by),
      onPreviewFrame: (pageId, elements, ended, finished, authors) => {
        handlersRef.current.onPreviewFrame(pageId, elements, ended, finished, authors);
      },
      onPermissions: (next) => setPermissions(next),
      onStatus: (next) => {
        setStatus(next);
        if (next === 'open') setStorageUnavailable(false);
      },
      onError: (code, message) => {
        if (code === 'storage-unavailable') setStorageUnavailable(true);
        logger.warn({ logCode: 'excalidraw_whiteboard_server_error', extraInfo: { code, message } },
          `Whiteboard server error ${code}: ${message}`);
      },
    });
    clientRef.current = client;
    client.connect();
    const onVisible = () => {
      const visible = document.visibilityState === 'visible';
      if (!visible) {
        // The previews shown end now: their timers go, each element back to its server copy or gone,
        // in one durable change; then nothing is written until the tab is shown again (C1-SPEC).
        const op = handlersRef.current.onHidden();
        if (op) scene.enqueueDurable(op);
      } else handlersRef.current.onShown();
      scene.setVisible(visible);
      const pageId = pages.subscribed();
      if (!pageId) return;
      // A hidden tab gets only the page's seq (M4 view, when granted); back in the foreground it
      // checks for missed changes with a cheap catch-up, which old servers need as well.
      client.view(pageId, visible);
      if (visible) client.subscribe(pageId);
    };
    document.addEventListener('visibilitychange', onVisible);
    scene.setVisible(document.visibilityState === 'visible');
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      client.close();
      clientRef.current = null;
      // A new API or connection follows: what was queued for this one goes, the instance stays.
      scene.clear();
    };
  }, [api]);

  // Keyed on being synced, not on the status itself: each reconnect attempt goes through
  // `connecting` and `closed`, and must not restart the delay.
  const synced = status === 'open' && !storageUnavailable;
  useEffect(() => {
    if (synced) {
      setShowReconnecting(false);
      return undefined;
    }
    const timer = setTimeout(() => setShowReconnecting(true), RECONNECTING_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [synced]);

  return {
    client: () => clientRef.current,
    permissions,
    status,
    showReconnecting,
    bindHandlers: (h) => { handlersRef.current = h; },
  };
}
