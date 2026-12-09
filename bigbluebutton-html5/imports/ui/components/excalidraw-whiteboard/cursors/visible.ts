// Which of the other users' cursors the Excalidraw whiteboard shows, from the existing cursor path
// (DESIGN.md 6.2), with the BBB cursor visibility rules. Pure: no DOM, no Excalidraw.

export const PRESENTER_CURSOR = '#FF0000';
export const WRITER_CURSOR = '#70DB70';

export interface CursorInput {
  userId: string;
  name: string;
  x: number;
  y: number;
  presenter: boolean;
  isModerator: boolean;
}

export interface VisibleCursor {
  userId: string;
  name: string;
  x: number;
  y: number;
  color: string;
}

export interface CursorRules {
  /** The watching user. */
  userId: string;
  writerIds: readonly string[];
  hideViewersCursor: boolean;
  isPresenter: boolean;
  isMultiUserActive: boolean;
}

/** The cursors to show, in the order given, with the presenter red and the writers green. */
export function visibleCursors(cursors: readonly CursorInput[], rules: CursorRules): VisibleCursor[] {
  const {
    userId, hideViewersCursor, isPresenter, isMultiUserActive,
  } = rules;
  const writerIds = new Set(rules.writerIds);
  return cursors
    .filter((c) => c.userId !== userId && c.x !== -1 && c.y !== -1)
    .filter((c) => !(hideViewersCursor && !c.isModerator && !isPresenter))
    .filter((c) => c.presenter || (isMultiUserActive && writerIds.has(c.userId)))
    .map((c) => ({
      userId: c.userId,
      name: c.name,
      x: c.x,
      y: c.y,
      color: c.presenter ? PRESENTER_CURSOR : WRITER_CURSOR,
    }));
}
