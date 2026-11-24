import { useEffect, useRef } from 'react';
import Auth from '/imports/ui/services/auth';
import { WhiteboardSyncClient, whiteboardSocketUrl } from './sync/client';

/**
 * Calls `onActivity` when someone draws on `pageId` while the board itself is not mounted (the
 * presentation area is hidden). It is how the Excalidraw whiteboard brings a hidden presentation back
 * on new drawings (presentation.restoreOnUpdate). The socket is open only while `enabled`.
 */
export default function useBoardActivity(enabled: boolean, pageId: string | undefined, onActivity: () => void) {
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;

  useEffect(() => {
    if (!enabled || !pageId) return undefined;
    const settings = window.meetingClientSettings.public.excalidrawWhiteboard;
    const client = new WhiteboardSyncClient({
      url: whiteboardSocketUrl(settings.socketPath, String(Auth.sessionToken), String(Auth.meetingID)),
      clientId: `watch-${Math.random().toString(36).slice(2, 12)}`,
      reconnectInitialDelayMs: settings.reconnectInitialDelayMs,
      reconnectMaxDelayMs: settings.reconnectMaxDelayMs,
    }, {
      // The page as it is now is not news; only writes after it are.
      onPage: () => {},
      onElements: (_page, elements) => {
        if (elements.some((el) => !el.isDeleted)) onActivityRef.current();
      },
      onAck: () => {},
      onPreview: () => {},
      onPreviewFrame: () => {},
      onPermissions: () => {},
      onStatus: () => {},
      onError: () => {},
    });
    client.subscribe(pageId);
    client.connect();
    return () => client.close();
  }, [enabled, pageId]);
}
