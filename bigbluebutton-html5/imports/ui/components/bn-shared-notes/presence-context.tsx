import { createContext, useContext } from 'react';
import type { Awareness } from 'y-protocols/awareness';

// Bridges the notes header (which shows who is viewing the notes and owns the
// "follow" toggle) and the BlockNote editor (which owns the collaboration
// provider and the scroll position). As with import-context.tsx, the header
// lives in a separate subtree from the editor, so the state is lifted to the
// shared Notes parent.
export interface SharedNotesPresenceContextValue {
  /** Awareness of the connected notes document; null while (re)connecting. */
  awareness: Awareness | null;
  setAwareness: (awareness: Awareness | null) => void;
  /** The user whose cursor/scroll position this client follows, if any. */
  followedUserId: string | null;
  setFollowedUserId: (userId: string | null) => void;
}

export const SharedNotesPresenceContext = createContext<SharedNotesPresenceContextValue>({
  awareness: null,
  setAwareness: () => {},
  followedUserId: null,
  setFollowedUserId: () => {},
});

export const useSharedNotesPresence = (): SharedNotesPresenceContextValue => (
  useContext(SharedNotesPresenceContext)
);
