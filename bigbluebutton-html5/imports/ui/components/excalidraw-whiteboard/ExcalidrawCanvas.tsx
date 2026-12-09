import React, { useMemo, useRef } from 'react';
import { Excalidraw } from '@excalidraw/excalidraw';
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { stableSeed } from './scene';

type SceneElement = ExcalidrawElement;

const UI_OPTIONS = {
  tools: { image: false },
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false as const,
    loadScene: false,
    saveToActiveFile: false,
    saveAsImage: false,
    toggleTheme: false,
  },
};

// What a user starts drawing with, before touching the style panel: clean strokes instead of the
// hand-drawn look (sloppiness "Architect"), sharp corners and the Nunito font, the look BBB users
// know from earlier whiteboards. The stroke width depends on the tool (DEFAULT_STROKE_WIDTHS, applied by useTools).
const CLEAN_DEFAULTS = {
  currentItemRoughness: 0,
  currentItemRoundness: 'sharp' as const,
  currentItemFontFamily: 6, // FONT_FAMILY.Nunito
};

// No gridModeEnabled prop: Excalidraw locks the grid to any value given there (its toggle and the
// Ctrl+' shortcut stop working). Without it the grid starts off and each user can turn it on.
const INITIAL_DATA = { appState: { viewBackgroundColor: 'transparent', ...CLEAN_DEFAULTS } };

export interface ExcalidrawCanvasProps {
  onApi: (instance: ExcalidrawImperativeAPI) => void;
  onChange: (elements: readonly SceneElement[], appState: AppState) => void;
  onScrollChange: (x: number, y: number, zoom: { value: number }) => void;
  onPointerUpdate: (payload: {
    pointer: { x: number; y: number; tool?: 'pointer' | 'laser' };
    button?: 'up' | 'down';
  }) => void;
  langCode: string;
  viewMode: boolean;
}

/** The memoized Excalidraw and the bridge that hands its callbacks to the latest handlers of the shell. */
const ExcalidrawCanvas: React.FC<ExcalidrawCanvasProps> = (props) => {
  const {
    onApi, onChange, onScrollChange, onPointerUpdate, langCode, viewMode,
  } = props;

  // Excalidraw is memoized and calls onChange after every update of its own: its props must stay
  // the same between renders of this component, or each state change here would update it again.
  const handlersRef = useRef({
    onApi, onChange, onScrollChange, onPointerUpdate,
  });
  handlersRef.current = {
    onApi, onChange, onScrollChange, onPointerUpdate,
  };
  const excalidrawHandlers = useMemo(() => ({
    excalidrawAPI: (instance: ExcalidrawImperativeAPI) => {
      handlersRef.current.onApi(instance);
    },
    onChange: (elements: readonly SceneElement[], appState: AppState) => {
      handlersRef.current.onChange(elements, appState);
    },
    onScrollChange: (x: number, y: number, zoom: { value: number }) => {
      handlersRef.current.onScrollChange(x, y, zoom);
    },
    onPointerUpdate: (payload: {
      pointer: { x: number; y: number; tool?: 'pointer' | 'laser' };
      button?: 'up' | 'down';
    }) => {
      handlersRef.current.onPointerUpdate(payload);
    },
    // Copies get the stable seed of their own position, like newly drawn elements.
    onDuplicate: (next: readonly SceneElement[], previous: readonly SceneElement[]) => {
      const before = new Set(previous.map((el) => el.id));
      return next.map((el) => (before.has(el.id) ? el : { ...el, seed: stableSeed(el) })) as SceneElement[];
    },
  }), []);

  const excalidraw = useMemo(() => (
    <Excalidraw
      excalidrawAPI={excalidrawHandlers.excalidrawAPI}
      theme="light"
      langCode={langCode}
      viewModeEnabled={viewMode}
      zenModeEnabled={false}
      handleKeyboardGlobally={false}
      autoFocus={false}
      detectScroll={false}
      aiEnabled={false}
      onChange={excalidrawHandlers.onChange as never}
      onScrollChange={excalidrawHandlers.onScrollChange as never}
      onPointerUpdate={excalidrawHandlers.onPointerUpdate as never}
      onDuplicate={excalidrawHandlers.onDuplicate as never}
      validateEmbeddable={false}
      UIOptions={UI_OPTIONS}
      initialData={INITIAL_DATA}
    />
  ), [langCode, viewMode]);

  return excalidraw;
};

export default ExcalidrawCanvas;
