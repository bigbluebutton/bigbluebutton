import { useEffect, useMemo, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';

// Presence of the shared notes rides on the Yjs awareness channel the editor
// already uses for the collaboration cursors, in two fields of each client's
// state, next to the editor's own `user` and `cursor`:
//   bbbViewer: who the client is, and whether the notes are on their screen
//   bbbScroll: where their editor is scrolled to (see useFollowUser)
// Awareness is client-supplied: it is only used to look users up in the
// meeting's user list, never as the source of a name or an avatar.
export const VIEWER_FIELD = 'bbbViewer';
export const SCROLL_FIELD = 'bbbScroll';
export const CURSOR_FIELD = 'cursor';

// Set on the collaboration cursor's element so a followed user's cursor can be
// found in the editor (see renderCollaborationCursor).
export const CURSOR_USER_ID_ATTRIBUTE = 'data-cursor-user-id';

export interface ViewerState {
  userId: string;
  viewing: boolean;
}

// The scroll position is anchored to a block, as the same document wraps
// differently in panels of different widths.
export interface ScrollState {
  /** Block at the top edge of the editor's viewport. */
  blockId: string | null;
  /** How far into that block the top edge is: 0 (its top) to 1 (its bottom). */
  offset: number;
  /** Overall scroll progress, 0 to 1: used when the block is not found. */
  ratio: number;
}

export interface RemoteClientState {
  clientId: number;
  userId: string;
  viewing: boolean;
  hasCursor: boolean;
  scroll: ScrollState | null;
}

const isViewerState = (value: unknown): value is ViewerState => (
  typeof value === 'object' && value !== null
  && typeof (value as ViewerState).userId === 'string'
  && (value as ViewerState).userId !== ''
  && typeof (value as ViewerState).viewing === 'boolean'
);

const parseScrollState = (value: unknown): ScrollState | null => {
  if (typeof value !== 'object' || value === null) return null;
  const { blockId, offset, ratio } = value as Partial<ScrollState>;
  if (typeof offset !== 'number' || typeof ratio !== 'number') return null;
  if (!Number.isFinite(offset) || !Number.isFinite(ratio)) return null;
  return {
    blockId: typeof blockId === 'string' ? blockId : null,
    offset: Math.min(Math.max(offset, 0), 1),
    ratio: Math.min(Math.max(ratio, 0), 1),
  };
};

export const getRemoteClients = (awareness: Awareness): RemoteClientState[] => {
  const clients: RemoteClientState[] = [];
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID) return;
    const viewer = state?.[VIEWER_FIELD];
    if (!isViewerState(viewer)) return;
    clients.push({
      clientId,
      userId: viewer.userId,
      viewing: viewer.viewing,
      hasCursor: state[CURSOR_FIELD] != null,
      scroll: parseScrollState(state[SCROLL_FIELD]),
    });
  });
  return clients;
};

// A user can be connected more than once (the panel and the pinned notes, or a
// second session): follow the connection that is viewing and has a cursor.
export const getFollowTarget = (awareness: Awareness, userId: string): RemoteClientState | null => {
  const candidates = getRemoteClients(awareness).filter((c) => c.userId === userId && c.viewing);
  return candidates.find((c) => c.hasCursor) ?? candidates[0] ?? null;
};

/**
 * The ids of the other users who have the notes on screen, in a stable order.
 * The list only changes identity when the set of viewers does.
 */
export const useNotesViewerIds = (awareness: Awareness | null, ownUserId: string): string[] => {
  const [serializedIds, setSerializedIds] = useState('[]');

  useEffect(() => {
    if (!awareness) {
      setSerializedIds('[]');
      return undefined;
    }
    const update = () => {
      const ids = new Set<string>();
      getRemoteClients(awareness).forEach((client) => {
        if (client.viewing && client.userId !== ownUserId) ids.add(client.userId);
      });
      setSerializedIds(JSON.stringify(Array.from(ids).sort()));
    };
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness, ownUserId]);

  return useMemo(() => JSON.parse(serializedIds) as string[], [serializedIds]);
};

/**
 * The awareness handed to the editor. A read-only user has no cursor to show,
 * but stays in awareness so that others can see them viewing the notes: drop
 * the editor's attempts to publish their selection.
 */
export const createEditorAwareness = (awareness: Awareness, isReadOnly: () => boolean): Awareness => (
  new Proxy(awareness, {
    get(target, property) {
      if (property === 'setLocalStateField') {
        return (field: string, value: unknown) => {
          if (field === CURSOR_FIELD && value != null && isReadOnly()) return;
          target.setLocalStateField(field, value);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  })
);
