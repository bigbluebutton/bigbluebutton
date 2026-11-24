import React, { useEffect, useState } from 'react';

// Placement of the whiteboard toolbar, following the rules of the tldraw whiteboard so that both
// engines put their tools in the same place:
// - whiteboard/styles.js: the toolbar is a column on the right of the board, unless the board is
//   405px high or less, where it becomes a row at the bottom center;
// - @bigbluebutton/tldraw Toolbar (forceMobile, so breakpoints 0..3 of PORTRAIT_BREAKPOINTS): the
//   board width decides how many tools stay in the bar, the rest goes to a "more" menu, and the
//   last tool used from that menu takes the bar's last tool slot.
export const VERTICAL_MIN_HEIGHT = 406;
const WIDTH_BREAKPOINTS = [390, 428, 468];

// Button 32px + 2px gap, the bar's padding, and the room kept above a vertical bar for the undo,
// redo and extra-tools buttons of the presentation area (top right corner of the board).
export const BUTTON_STEP = 34;
const BAR_PADDING = 8 + 6;
const BOARD_MARGIN = 8;
export const VERTICAL_TOP_RESERVED = 48;

export interface ToolbarLayout {
  vertical: boolean;
  /** Tools shown in the bar, the "more" slot included when there is an overflow. */
  toolsInBar: number;
}

export function toolbarLayout(
  boardWidth: number,
  boardHeight: number,
  toolCount: number,
  fixedButtons: number,
): ToolbarLayout {
  // Not measured yet: the whole bar, as before.
  if (!boardWidth || !boardHeight) return { vertical: false, toolsInBar: toolCount };
  const vertical = boardHeight >= VERTICAL_MIN_HEIGHT;
  const breakpoint = WIDTH_BREAKPOINTS.filter((max) => boardWidth > max).length;
  const byBreakpoint = Math.min(9, 6 + breakpoint) + 1;
  const length = vertical
    ? boardHeight - VERTICAL_TOP_RESERVED - BOARD_MARGIN
    : boardWidth - 2 * BOARD_MARGIN;
  const slots = Math.floor((length - BAR_PADDING) / BUTTON_STEP) - fixedButtons;
  // With an overflow, one slot goes to the "more" button.
  const withMore = Math.max(1, Math.min(byBreakpoint, slots - 1));
  // As in tldraw, an overflow of one or two tools is not worth a menu (when they fit).
  const toolsInBar = toolCount <= slots && toolCount - withMore <= 2 ? toolCount : withMore;
  return { vertical, toolsInBar };
}

/**
 * Splits the tools between the bar and the "more" menu. The bar keeps the first tools; its last
 * slot shows the active tool when that one is in the menu, else the last one picked from the menu.
 */
export function splitTools<T extends string>(tools: T[], inBar: number, active: T | null, recent: T | null): {
  bar: T[]; more: T[]; promoted?: T;
} {
  if (inBar >= tools.length) return { bar: tools, more: [] };
  const head = tools.slice(0, inBar - 1);
  const rest = tools.slice(inBar - 1);
  const promoted = [active, recent].find((tool) => tool && rest.includes(tool)) ?? rest[0];
  return { bar: [...head, promoted], more: rest.filter((tool) => tool !== promoted), promoted };
}

/** Size of the board, updated on resize. */
export function useBoardSize(boardRef: React.RefObject<HTMLElement>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const board = boardRef.current;
    if (!board) return undefined;
    const update = () => setSize((old) => (
      old.width === board.clientWidth && old.height === board.clientHeight
        ? old : { width: board.clientWidth, height: board.clientHeight }));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(board);
    return () => observer.disconnect();
  }, [boardRef]);
  return size;
}
