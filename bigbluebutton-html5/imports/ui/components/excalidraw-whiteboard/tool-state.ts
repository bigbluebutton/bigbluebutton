// Tool policy enforcement of the Excalidraw whiteboard: hidden tools can still be picked with their
// keyboard shortcut, so onChange checks the active tool against the policy. Pure: no DOM, no Excalidraw.
import { CUSTOM_TRIANGLE, toolIdFromExcalidraw, type BbbToolId } from './tools';

/** The tool policy's tools; the hand tool only for users who may move their view. */
export function usableTools(tools: readonly BbbToolId[], mayMoveView: boolean): BbbToolId[] {
  // The policy's own list is returned as it is, as before the move.
  return mayMoveView ? (tools as BbbToolId[]) : tools.filter((tool) => tool !== 'hand');
}

/** The BBB tool Excalidraw's active tool stands for, if the policy allows it; `current` is the BBB tool in use. */
export function allowedTool(
  type: string,
  customType: string | undefined,
  current: BbbToolId | null,
  usable: readonly BbbToolId[],
): BbbToolId | null {
  let id: BbbToolId | undefined;
  if (type === 'custom') id = customType === CUSTOM_TRIANGLE ? 'triangle' : 'note';
  else if (type === 'freedraw' && current === 'highlight') id = 'highlight';
  else id = toolIdFromExcalidraw(type);
  return id && usable.includes(id) ? id : null;
}

export function fallbackTool(usable: readonly BbbToolId[]): BbbToolId | null {
  const tools = usable;
  if (tools.includes('select')) return 'select';
  return tools[0] ?? null;
}

export interface ToolAppState {
  activeTool: { type: string; customType?: string | null };
  viewModeEnabled: boolean;
}

export type ToolDecision =
  /** onChange selects `tool` if not null and returns. */
  | { kind: 'fallback'; tool: BbbToolId | null }
  /** restoreStyle() when restoreHighlight, then the tool becomes current. */
  | { kind: 'switch'; tool: BbbToolId; restoreHighlight: boolean }
  | { kind: 'keep' };

/** What onChange does about the active tool: `current` is the BBB tool in use, `usable` the policy's tools. */
export function toolDecision(
  appState: ToolAppState,
  current: BbbToolId | null,
  usable: readonly BbbToolId[],
): ToolDecision {
  // Tool policy: hidden tools can still be picked with their keyboard shortcut.
  const tool = appState.activeTool;
  const customType = tool.type === 'custom' ? tool.customType ?? undefined : undefined;
  const toolId = allowedTool(tool.type, customType, current, usable);
  if (!toolId && !appState.viewModeEnabled) {
    return { kind: 'fallback', tool: fallbackTool(usable) };
  }
  if (toolId && toolId !== current && !(toolId === 'draw' && current === 'highlight')) {
    return { kind: 'switch', tool: toolId, restoreHighlight: current === 'highlight' };
  }
  return { kind: 'keep' };
}

/**
 * Stroke width families: the pen draws a freedraw outline 4.25 times its stroke width, so it keeps
 * a thinner width than the shapes, lines and arrows, which start at the BBB medium size.
 * Each family keeps the width last used with it (picked in the style panel or not).
 */
export type WidthFamily = 'pen' | 'shape';

export const DEFAULT_STROKE_WIDTHS: Readonly<Record<WidthFamily, number>> = { pen: 2, shape: 4 };

const SHAPE_TOOLS: readonly BbbToolId[] = ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow', 'note'];

/** The width family of a tool; null for tools without a stroke of their own and for the highlighter. */
export function widthFamily(tool: BbbToolId): WidthFamily | null {
  if (tool === 'draw') return 'pen';
  return SHAPE_TOOLS.includes(tool) ? 'shape' : null;
}

export interface StrokeWidthState {
  /** The family of the last tool that had one (null before the first). */
  family: WidthFamily | null;
  widths: Readonly<Record<WidthFamily, number>>;
}

/**
 * Switching to `next`: the family left keeps `currentWidth` (the width in use), and the width of the
 * family entered is returned to apply. A tool of the same family, or without one, changes nothing.
 */
export function strokeWidthOnSwitch(
  state: StrokeWidthState,
  next: BbbToolId,
  currentWidth: number,
): { state: StrokeWidthState; apply: number | null } {
  const family = widthFamily(next);
  if (!family || family === state.family) return { state, apply: null };
  const widths = state.family ? { ...state.widths, [state.family]: currentWidth } : state.widths;
  return { state: { family, widths }, apply: widths[family] };
}
