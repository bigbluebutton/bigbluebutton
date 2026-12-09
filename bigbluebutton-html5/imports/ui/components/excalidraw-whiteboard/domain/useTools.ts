import React, {
  useCallback, useEffect, useRef, useState,
} from 'react';
import { CaptureUpdateAction, newElementWith } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { platformModifier, sendKey } from '../dom/send-key';
import { HIGHLIGHT_STYLE } from '../scene';
import { isSlideElement } from '../slide';
import { rotateSelected, selectionKey } from '../selection-keys';
import {
  DEFAULT_STROKE_WIDTHS, StrokeWidthState, fallbackTool as firstUsableTool, strokeWidthOnSwitch, toolDecision,
  usableTools as policyTools,
} from '../tool-state';
import type { SelectionAction } from '../toolbar/component';
import {
  BbbToolId, CUSTOM_NOTE, CUSTOM_TRIANGLE, TOOLS, ToolPolicy,
} from '../tools';
import useLatest from './useLatest';

type SceneElement = ExcalidrawElement;

export interface Tools {
  activeTool: BbbToolId | null;
  stylesOpen: boolean;
  toggleStyles(): void;
  usableTools(): BbbToolId[];
  selectTool(tool: BbbToolId): void;
  /** The BBB tool chosen (null before the first, and without write access). */
  current(): BbbToolId | null;
  /** The tool part of onChange: 'stop' where onChange returns there. */
  onToolChange(appState: AppState): 'stop' | 'continue';
  isHighlight(): boolean;
  /** onChange: the style sheet of the compact layout stays open while the Styles button is on. */
  syncStyleSheet(appState: AppState): void;
  /** Selection actions (BBB toolbar and actions menu). */
  onAction(action: SelectionAction): void;
}

/** The tools of the Excalidraw whiteboard: the BBB tool chosen, the highlight style, the style sheet, the actions. */
export default function useTools(o: {
  api: ExcalidrawImperativeAPI | null;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  container: React.RefObject<HTMLDivElement>;
  toolPolicy: ToolPolicy;
  isPresenter: boolean;
  initialTool: string;
  isPanning: boolean;
  canWrite: boolean;
  camera: { viewerMayPan(): boolean };
}): Tools {
  const {
    api, apiRef, container: containerRef, toolPolicy, isPresenter, initialTool, isPanning, canWrite,
    camera: cameraControl,
  } = o;
  const latest = useLatest({ toolPolicy, isPresenter });

  const [activeTool, setActiveTool] = useState<BbbToolId | null>(null);
  const [stylesOpen, setStylesOpen] = useState(false);

  // Tool state: the BBB tool chosen.
  const bbbToolRef = useRef<BbbToolId | null>(null);
  const savedStyleRef = useRef<Record<string, unknown> | null>(null);
  // The stroke width of each width family (pen, shapes), kept across tool switches.
  const strokeWidthsRef = useRef<StrokeWidthState>({ family: null, widths: DEFAULT_STROKE_WIDTHS });

  const stylesOpenRef = useRef(stylesOpen);
  stylesOpenRef.current = stylesOpen;

  /** The tool policy's tools; the hand tool only for users who may move their view. */
  const usableTools = (): BbbToolId[] => policyTools(
    latest.current.toolPolicy.tools,
    latest.current.isPresenter || cameraControl.viewerMayPan(),
  );

  const fallbackTool = (): BbbToolId | null => firstUsableTool(usableTools());

  const restoreStyle = () => {
    if (!savedStyleRef.current) return;
    apiRef.current?.updateScene({
      appState: savedStyleRef.current as unknown as AppState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    savedStyleRef.current = null;
  };

  /**
   * The width of the family `tool` belongs to, when it changes family. `widthInUse` is the width of
   * the family left: read before restoring the highlighter style, the restored one when leaving it.
   */
  const applyFamilyWidth = (tool: BbbToolId, widthInUse: number) => {
    const { state, apply } = strokeWidthOnSwitch(strokeWidthsRef.current, tool, widthInUse);
    strokeWidthsRef.current = state;
    if (apply === null) return;
    apiRef.current?.updateScene({
      appState: { currentItemStrokeWidth: apply } as unknown as AppState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  /** The stroke width in use: the one the highlighter saved while it is current. */
  const widthInUse = (appState: AppState) => (
    (savedStyleRef.current?.currentItemStrokeWidth as number | undefined) ?? appState.currentItemStrokeWidth
  );

  const selectTool = useCallback((tool: BbbToolId) => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const def = TOOLS.find((t) => t.id === tool)!;
    const width = widthInUse(excalidraw.getAppState());
    if (bbbToolRef.current === 'highlight' && tool !== 'highlight') restoreStyle();
    applyFamilyWidth(tool, width);
    if (tool === 'highlight' && bbbToolRef.current !== 'highlight') {
      const appState = excalidraw.getAppState();
      savedStyleRef.current = {
        currentItemStrokeColor: appState.currentItemStrokeColor,
        currentItemStrokeWidth: appState.currentItemStrokeWidth,
        currentItemOpacity: appState.currentItemOpacity,
      };
      excalidraw.updateScene({
        appState: HIGHLIGHT_STYLE as unknown as AppState,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
    bbbToolRef.current = tool;
    setActiveTool(tool);
    if (def.excalidraw === 'custom') {
      excalidraw.setActiveTool({ type: 'custom', customType: tool === 'triangle' ? CUSTOM_TRIANGLE : CUSTOM_NOTE });
    } else {
      excalidraw.setActiveTool({ type: def.excalidraw } as Parameters<ExcalidrawImperativeAPI['setActiveTool']>[0]);
    }
  }, []);

  /**
   * Excalidraw's compact layout (an editor narrower than 730 px, or lower than 500 px and narrower
   * than 1000 px; it cannot be chosen) shows the style panel as a bottom sheet while `openMenu` is
   * "shape". The desktop layout does not use that value, so it follows the Styles button always.
   */
  const showStyleSheet = (open: boolean) => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const { openMenu } = excalidraw.getAppState();
    if (open ? openMenu === 'shape' : openMenu !== 'shape') return;
    excalidraw.updateScene({
      appState: { openMenu: open ? 'shape' : null },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const onToolChange = (appState: AppState): 'stop' | 'continue' => {
    // Tool policy: hidden tools can still be picked with their keyboard shortcut.
    const decision = toolDecision(appState, bbbToolRef.current, usableTools());
    if (decision.kind === 'fallback') {
      if (decision.tool) selectTool(decision.tool);
      return 'stop';
    }
    if (decision.kind === 'switch') {
      const width = widthInUse(appState);
      if (decision.restoreHighlight) restoreStyle();
      applyFamilyWidth(decision.tool, width);
      bbbToolRef.current = decision.tool;
      setActiveTool(decision.tool);
    }
    return 'continue';
  };

  const syncStyleSheet = (appState: AppState) => {
    if (stylesOpenRef.current && appState.openMenu !== 'shape' && !appState.openDialog) showStyleSheet(true);
  };

  // ---------------------------------------------------------------------------------------------
  // Selection actions (BBB toolbar and actions menu)

  const onAction = (action: SelectionAction) => {
    const excalidraw = apiRef.current;
    const target = containerRef.current?.querySelector('.excalidraw');
    if (!excalidraw) return;
    if (action === 'rotate') {
      const selected = excalidraw.getAppState().selectedElementIds;
      const elements = rotateSelected(excalidraw.getSceneElementsIncludingDeleted(), selected, isSlideElement,
        (el, angle) => newElementWith(el, { angle: angle as SceneElement['angle'] }));
      excalidraw.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      return;
    }
    const key = selectionKey(action, platformModifier());
    if (key) sendKey(target, key);
  };

  useEffect(() => showStyleSheet(stylesOpen), [api, stylesOpen]);

  // Hand tool from the presentation toolbar.
  useEffect(() => {
    if (!api) return;
    if (isPanning) selectTool('hand');
    else if (bbbToolRef.current === 'hand') {
      const fallback = fallbackTool();
      if (fallback) selectTool(fallback);
    }
  }, [api, isPanning]);

  // Initial tool the first time the user can draw (Excalidraw starts on selection, and that
  // must not count as the user's choice).
  const initialToolSetRef = useRef(false);
  useEffect(() => {
    if (!api || !canWrite || initialToolSetRef.current) return;
    initialToolSetRef.current = true;
    const wanted = usableTools().includes(initialTool as BbbToolId) ? initialTool as BbbToolId : fallbackTool();
    if (wanted) selectTool(wanted);
  }, [api, canWrite]);

  // A tool taken away (presenter change, settings) falls back to an allowed one.
  useEffect(() => {
    if (!api || !bbbToolRef.current || usableTools().includes(bbbToolRef.current)) return;
    const fallback = fallbackTool();
    if (fallback) selectTool(fallback);
  }, [toolPolicy, isPresenter]);

  // Losing write access: no tool chosen (the shell's effect on the same change ends the edit).
  useEffect(() => {
    if (!api) return;
    if (!canWrite) {
      bbbToolRef.current = null;
      setActiveTool(null);
    }
  }, [canWrite]);

  return {
    activeTool,
    stylesOpen,
    toggleStyles: () => setStylesOpen((open) => !open),
    usableTools,
    selectTool,
    current: () => bbbToolRef.current,
    onToolChange,
    isHighlight: () => bbbToolRef.current === 'highlight',
    syncStyleSheet,
    onAction,
  };
}
