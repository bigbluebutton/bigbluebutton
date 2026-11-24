// Tools of the Excalidraw whiteboard and how the BBB whiteboard tool names of the tool settings
// (public.excalidrawWhiteboard.toolbar and the bbb_*_tools user settings) map to them.

export type BbbToolId =
  | 'select' | 'hand' | 'draw' | 'highlight' | 'eraser' | 'rectangle' | 'ellipse' | 'diamond' | 'triangle'
  | 'line' | 'arrow' | 'text' | 'note' | 'frame' | 'laser';

export interface ToolDef {
  id: BbbToolId;
  /** Excalidraw tool type; `custom` tools are drawn by the whiteboard itself. */
  excalidraw: string;
}

export const TOOLS: ToolDef[] = [
  { id: 'select', excalidraw: 'selection' },
  { id: 'hand', excalidraw: 'hand' },
  { id: 'draw', excalidraw: 'freedraw' },
  { id: 'highlight', excalidraw: 'freedraw' },
  { id: 'eraser', excalidraw: 'eraser' },
  { id: 'rectangle', excalidraw: 'rectangle' },
  { id: 'ellipse', excalidraw: 'ellipse' },
  { id: 'diamond', excalidraw: 'diamond' },
  { id: 'triangle', excalidraw: 'custom' },
  { id: 'line', excalidraw: 'line' },
  { id: 'arrow', excalidraw: 'arrow' },
  { id: 'text', excalidraw: 'text' },
  { id: 'note', excalidraw: 'custom' },
  { id: 'frame', excalidraw: 'frame' },
  { id: 'laser', excalidraw: 'laser' },
];

export const CUSTOM_TRIANGLE = 'bbb-triangle';
export const CUSTOM_NOTE = 'bbb-note';

/** Excalidraw tool type -> BBB tool id, for the tools Excalidraw can select by itself (shortcuts). */
const BY_EXCALIDRAW: Record<string, BbbToolId> = {
  selection: 'select',
  hand: 'hand',
  freedraw: 'draw',
  eraser: 'eraser',
  rectangle: 'rectangle',
  ellipse: 'ellipse',
  diamond: 'diamond',
  line: 'line',
  arrow: 'arrow',
  text: 'text',
  frame: 'frame',
  laser: 'laser',
};

export const toolIdFromExcalidraw = (type: string): BbbToolId | undefined => BY_EXCALIDRAW[type];

/** Items of the whiteboard settings toolbar lists that are actions, not drawing tools. */
export const ACTION_DELETE = 'delete-selected-items';
export const ACTION_MENU = 'actions';

export interface ToolPolicyInput {
  isPresenter: boolean;
  isModerator: boolean;
  multiUserPenOnly: boolean;
  presenterTools: string[];
  multiUserTools: string[];
  /** A viewer may pan the slide (infinite whiteboard with pan for viewers allowed). */
  viewerCanPan: boolean;
  /** Automated test browsers get every tool unless a restriction is configured. */
  isTestEnv: boolean;
}

export interface ToolPolicy {
  tools: BbbToolId[];
  canDeleteSelected: boolean;
  hasActionsMenu: boolean;
}

const ALL: ToolPolicy = {
  tools: TOOLS.map((t) => t.id),
  canDeleteSelected: true,
  hasActionsMenu: true,
};

const fromList = (list: string[]): ToolPolicy => {
  const allowed = new Set(list);
  return {
    tools: TOOLS.map((t) => t.id).filter((id) => allowed.has(id)),
    canDeleteSelected: allowed.has(ACTION_DELETE),
    hasActionsMenu: allowed.has(ACTION_MENU),
  };
};

/**
 * The tools a user may use, with the rules of the BBB whiteboard toolbar: pencil only for
 * users who are neither moderator nor presenter when multiUserPenOnly is on, the presenter list
 * for the presenter, the multi-user list for non-moderators, everything otherwise. The laser
 * pointer exists only on this whiteboard and follows the same lists.
 */
export function toolPolicy(input: ToolPolicyInput): ToolPolicy {
  const hasRestrictions = input.multiUserPenOnly
    || input.presenterTools.length > 0
    || input.multiUserTools.length > 0;
  if (input.isTestEnv && !hasRestrictions) return ALL;

  if (input.multiUserPenOnly && !input.isModerator && !input.isPresenter) {
    const tools: BbbToolId[] = input.viewerCanPan ? ['hand', 'draw'] : ['draw'];
    return { tools, canDeleteSelected: false, hasActionsMenu: false };
  }
  if (input.isPresenter && input.presenterTools.length > 0) return fromList(input.presenterTools);
  if (!input.isModerator && input.multiUserTools.length > 0) {
    const policy = fromList(input.multiUserTools);
    if (input.viewerCanPan && !policy.tools.includes('hand')) policy.tools.unshift('hand');
    return policy;
  }
  return ALL;
}
