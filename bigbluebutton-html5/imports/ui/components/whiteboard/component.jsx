import * as React from 'react';
import PropTypes from 'prop-types';
import { useRef, useCallback } from 'react';
import { defineMessages } from 'react-intl';
import { isEqual } from 'radash';
import {
  Tldraw,
  DefaultColorStyle,
  DefaultDashStyle,
  DefaultFillStyle,
  DefaultFontStyle,
  DefaultSizeStyle,
  DefaultHorizontalAlignStyle,
  DefaultVerticalAlignStyle,
  InstancePresenceRecordType,
  setDefaultUiAssetUrls,
  setDefaultEditorAssetUrls,
  toolbarItem,
} from '@bigbluebutton/tldraw';
import {
  GeoShapeGeoStyle,
} from '@bigbluebutton/editor';
import '@bigbluebutton/tldraw/tldraw.css';
// eslint-disable-next-line import/no-extraneous-dependencies
import { compressToBase64, decompressFromBase64 } from 'lz-string';
import SlideCalcUtil, { HUNDRED_PERCENT } from '/imports/utils/slideCalcUtils';
import getFromUserSettings from '/imports/ui/services/users-settings';
import KEYS from '/imports/utils/keys';
import CameraController from './camera/controller';
import { ROLES } from './camera/machine';
import logger from '/imports/startup/client/logger';
import Styled from './styles';
import {
  mapLanguage,
  isValidShapeType,
  usePrevious,
} from './utils';
import { useMouseEvents, useCursor } from './hooks';
import {
  notifyShapeNumberExceeded, getCustomEditorAssetUrls, getCustomAssetUrls,
  debouncedUpdateShapes, sanitizeShape, setupColorThemePaletteOverrides,
} from './service';
import NoopTool from './custom-tools/noop-tool/component';
import DeleteSelectedItemsTool from './custom-tools/delete-selected-items/component';
import selectInitialTool from './initial-tool';
import SessionStorage from '/imports/ui/services/storage/session';

setupColorThemePaletteOverrides();

// Fallback upper bound (ms) for waiting on the new slide's background image to decode
// before swapping the visible page, used when meetingClientSettings does not provide
// public.whiteboard.slideSwapDecodeTimeoutMs. Kept short: a warm/near cache decodes in
// sub-frame time and wins the race, while a cold or slow asset falls through fast to the
// old (un-gated) behavior rather than pinning the toolbar/zoom UI - which are NOT gated -
// on a stale slide for long. Above this bound the original white flash still shows; the
// gate mitigates the common near-cache case, it does not eliminate the worst (slow) case.
const SLIDE_SWAP_DECODE_TIMEOUT_DEFAULT = 250;
const colorStyles = [
  'black',
  'blue',
  'green',
  'grey',
  'light-blue',
  'light-green',
  'light-red',
  'light-violet',
  'orange',
  'red',
  'violet',
  'yellow',
];
const dashStyles = ['dashed', 'dotted', 'draw', 'solid'];
const fillStyles = ['none', 'pattern', 'semi', 'solid'];
const fontStyles = ['draw', 'mono', 'sans', 'serif'];
const sizeStyles = ['l', 'm', 's', 'xl'];

// Helper functions
const deleteLocalStorageItemsWithPrefix = (prefix) => {
  const keysToRemove = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
  keysToRemove.forEach((key) => localStorage.removeItem(key));
};

// Example of typical LocalStorage entry tldraw creates:
// `{ TLDRAW_USER_DATA_v3: '{"version":2,"user":{"id":"epDk1 ...`
const clearTldrawCache = () => {
  deleteLocalStorageItemsWithPrefix('TLDRAW');
};

const createLookup = (arr) => arr.reduce((acc, entry) => {
  acc[entry.id] = entry;
  return acc;
}, {});

const defaultUser = {
  userId: '',
};

const customTools = [NoopTool, DeleteSelectedItemsTool];

const intlMessages = defineMessages({
  yes: {
    id: 'app.poll.y',
    description: 'Poll option for affirmative response',
  },
  no: {
    id: 'app.poll.n',
    description: 'Poll option for negative response',
  },
  abstention: {
    id: 'app.poll.abstention',
    description: 'Poll option for abstaining from vote',
  },
  true: {
    id: 'app.poll.answer.true',
    description: 'Poll option for true/correct answer',
  },
  false: {
    id: 'app.poll.answer.false',
    description: 'Poll option for false/incorrect answer',
  },
});

// Persists the presenter's actual zoom ratio across React unmount/remount cycles
// (e.g. minimize → restore presentation). A plain module-level object outlives
// any individual component instance without serialization overhead.
let _rememberedZooms = {};

// tldraw portals its menus and pickers inside #whiteboard-element, so the capture-phase
// key handlers of the whiteboard also receive the keys typed while one of them has focus.
const TLDRAW_UI_SELECTOR = [
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[data-radix-popper-content-wrapper]',
  '.tlui-menu',
  '.tlui-popover__content',
].join(', ');

const isEventInsideTldrawUi = (event) => event.target instanceof Element
  && !!event.target.closest(TLDRAW_UI_SELECTOR);

const STYLE_GRID_ARROW_STEP = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

// The style picker grids (color, fill, dash, size) are plain buttons with no key handling in
// tldraw. Grids inside a Radix menu ("More" shapes) already move the focus with the arrows.
// The focus stops at the first and last button, like in the tldraw menus.
const focusStyleGridButton = (event) => {
  const step = STYLE_GRID_ARROW_STEP[event.key];
  if (!step || !(event.target instanceof Element)) return false;

  const button = event.target.closest('.tlui-button-grid__button');
  const grid = button?.closest('.tlui-buttons__grid');
  if (!grid || grid.closest('[role="menu"]')) return false;

  const buttons = Array.from(grid.querySelectorAll('.tlui-button-grid__button'));
  const nextIndex = Math.min(Math.max(buttons.indexOf(button) + step, 0), buttons.length - 1);
  event.preventDefault();
  event.stopPropagation();
  buttons[nextIndex].focus();
  return true;
};

const Whiteboard = React.memo((props) => {
  const {
    isPresenter = false,
    removeShapes,
    persistShapeWrapper,
    shapes,
    removedShapes,
    assets,
    currentUser = defaultUser,
    whiteboardId = undefined,
    zoomSlide,
    curPageId,
    zoomChanger,
    showZoom,
    isMultiUserActive,
    isRTL,
    fitToWidth,
    zoomValue,
    colorStyle,
    dashStyle,
    fillStyle,
    fontStyle,
    sizeStyle,
    presentationAreaHeight,
    presentationAreaWidth,
    setTldrawIsMounting,
    setTldrawAPI,
    whiteboardToolbarAutoHide,
    toggleToolsAnimations,
    animations,
    isToolbarVisible,
    isModerator,
    currentPresentationPage,
    presentationId = undefined,
    hasWBAccess,
    bgShape,
    publishCursorUpdate,
    otherCursors,
    hideViewersCursor,
    presentationHeight,
    skipToSlide,
    intl,
    maxNumberOfAnnotations,
    notifyNotAllowedChange,
    locale,
    isInfiniteWhiteboard,
    whiteboardWriters,
    isPhone,
    setEditor,
    lockToolbarTools,
    darkTheme,
    pointerDiameter = 5,
  } = props;

  const allowInfiniteWhiteboardPanForViewers = window.meetingClientSettings?.public
    ?.whiteboard?.allowInfiniteWhiteboardPanForViewers;

  const viewerCanPan = allowInfiniteWhiteboardPanForViewers
    && isInfiniteWhiteboard
    && !isPresenter
    && !isModerator
    && hasWBAccess;

  clearTldrawCache();

  const [isMounting, setIsMounting] = React.useState(true);
  const [cursorType, setCursorType] = React.useState('');
  // Re-surfaces a deferred slide-swap failure into render so ErrorBoundaryWithReload can
  // catch it (see the decode-gate effect). Setting state with a function that throws makes
  // the throw happen during render, where the boundary sees it - a bare .catch could not.
  const [, setSwapError] = React.useState();

  if (isMounting) {
    setDefaultEditorAssetUrls(getCustomEditorAssetUrls());
    setDefaultUiAssetUrls(getCustomAssetUrls());
  }

  const whiteboardRef = React.useRef(null);
  const tlEditorRef = React.useRef(null);

  React.useEffect(() => {
    tlEditorRef.current?.user?.updateUserPreferences({ isDarkMode: Boolean(darkTheme) });
  }, [darkTheme]);
  const slideChanged = React.useRef(false);
  const slideNext = React.useRef(null);
  const isMouseDownRef = useRef(false);
  const shapeBatchRef = useRef({});
  const isTouchZoomRef = useRef(false);
  const isPresenterRef = useRef(isPresenter);
  const viewerCanPanRef = useRef(viewerCanPan);
  const whiteboardIdRef = React.useRef(whiteboardId);
  const curPageIdRef = React.useRef(curPageId);
  const hasWBAccessRef = React.useRef(hasWBAccess);
  const isModeratorRef = React.useRef(isModerator);
  const currentPresentationPageRef = React.useRef(currentPresentationPage);
  const previousTool = React.useRef(null);
  const bgSelectedRef = React.useRef(false);
  const lastVisibilityStateRef = React.useRef('');
  const mountedTimeoutIdRef = useRef(null);
  const presentationIdRef = React.useRef(presentationId);
  const innerWrapperPollingFrameRef = React.useRef(null);
  const currentUserRef = useRef(currentUser);

  currentUserRef.current = currentUser;

  const pageKey = `${presentationId}_${curPageId}`;
  let cameraRole = ROLES.PRESENTER;
  if (!isPresenter) cameraRole = viewerCanPan ? ROLES.FREE_VIEWER : ROLES.VIEWER;
  // The page the camera is on. After a change of page that is the old one until the swap.
  const cameraPageRef = useRef(null);
  const cameraCallbacksRef = useRef({});
  cameraCallbacksRef.current = { zoomSlide, showZoom };
  const cameraRef = useRef(null);
  if (!cameraRef.current) {
    cameraRef.current = new CameraController({
      role: cameraRole,
      remembered: _rememberedZooms,
      publish: (view) => cameraCallbacksRef.current.zoomSlide(
        SlideCalcUtil.calcViewedRegionWidth(view.w, HUNDRED_PERCENT),
        SlideCalcUtil.calcViewedRegionHeight(view.h, HUNDRED_PERCENT),
        view.x,
        view.y,
        cameraPageRef.current,
      ),
      setToolbarZoom: (percent) => cameraCallbacksRef.current.showZoom(percent),
    });
  }

  const showPageRef = useRef(null);
  showPageRef.current = () => {
    const page = currentPresentationPage;
    if (!page) return;
    cameraPageRef.current = page;
    cameraRef.current.dispatch({
      type: 'page',
      key: pageKey,
      slide: { w: page.scaledWidth, h: page.scaledHeight },
      isInfinite: Boolean(page.infiniteWhiteboard),
      view: {
        x: page.xOffset, y: page.yOffset, w: page.scaledViewBoxWidth, h: page.scaledViewBoxHeight,
      },
    });
  };

  const customUiOverrides = React.useMemo(() => ({
    tools: (editor, tools) => {
      const updatedTools = {
        ...tools,
        deleteSelectedItems: {
          id: 'delete-selected-items',
          label: intl?.messages['app.whiteboard.toolbar.delete'],
          readonlyOk: false,
          icon: 'tool-delete-selected-items',
          onSelect() {
            editor.deleteShapes(editor.getSelectedShapes().map((shape) => {
              if (currentUser?.presenter || (shape?.meta?.createdBy === currentUser?.userId)) {
                return shape.id;
              }
              return '';
            })?.filter((s) => s?.length > 0));
          },
        },
      };
      return updatedTools;
    },
    toolbar: (_editor, toolbarItems, { tools }) => {
      const isTestEnv = typeof navigator !== 'undefined' && navigator.webdriver;
      const bbbMultiUserPenOnly = getFromUserSettings(
        'bbb_multi_user_pen_only',
        window.meetingClientSettings.public.whiteboard.toolbar.multiUserPenOnly,
      );
      const bbbPresenterTools = getFromUserSettings(
        'bbb_presenter_tools',
        window.meetingClientSettings.public.whiteboard.toolbar.presenterTools,
      );
      const bbbMultiUserTools = getFromUserSettings(
        'bbb_multi_user_tools',
        window.meetingClientSettings.public.whiteboard.toolbar.multiUserTools,
      );
      if (tools.deleteAll) {
        toolbarItems.splice(7, 0, toolbarItem(tools.deleteAll));
      }
      const hasRestrictions = bbbMultiUserPenOnly
      || (Array.isArray(bbbPresenterTools) && bbbPresenterTools.length > 0)
      || (Array.isArray(bbbMultiUserTools) && bbbMultiUserTools.length > 0);
      const shouldBypassFiltering = isTestEnv && !hasRestrictions;

      if (shouldBypassFiltering) {
        return toolbarItems;
      }

      // PEN-ONLY for everyone who's NOT mod or presenter
      if (bbbMultiUserPenOnly && !isModerator && !isPresenter) {
        const items = toolbarItems.filter((item) => item.id === 'draw');
        if (viewerCanPan) {
          const handItem = toolbarItems.find((item) => item.id === 'hand');
          if (handItem) items.unshift(handItem);
        }
        return items;
      }

      // PRESENTER-TOOLS mode for presenters
      if (bbbPresenterTools.length >= 1 && isPresenter) {
        return toolbarItems.filter((item) => bbbPresenterTools.includes(item.id));
      }

      // MULTI-USER-TOOLS for anyone who's NOT a moderator
      if (bbbMultiUserTools.length >= 1 && !isModerator) {
        const items = toolbarItems.filter((item) => bbbMultiUserTools.includes(item.id));
        if (viewerCanPan && !items.some((item) => item.id === 'hand')) {
          const handItem = toolbarItems.find((item) => item.id === 'hand');
          if (handItem) items.push(handItem);
        }
        return items;
      }
      // full toolbar
      return toolbarItems;
    },
    // Add locale translations for poll options
    // this way is adding support to regional and non regional languages
    // "en" is a fallback for not supported languages
    // TLdraw is only supporting 35 while bbb supports 63
    translations: ['en', intl.locale, intl.locale.split('-')[0]].reduce((acc, language) => {
      acc[language] = {
        'app.poll.t': intl.formatMessage(intlMessages.true),
        'app.poll.f': intl.formatMessage(intlMessages.false),
        'app.poll.y': intl.formatMessage(intlMessages.yes),
        'app.poll.n': intl.formatMessage(intlMessages.no),
        'app.poll.abstention': intl.formatMessage(intlMessages.abstention),
      };
      return acc;
    }, {}),
  }), [intl, currentUser?.presenter, currentUser?.userId, isModerator, viewerCanPan]);

  const prevCurPageId = usePrevious(curPageId);
  const pageChanged = prevCurPageId !== curPageId;

  let clipboardContent = null;
  let isPasting = false;
  let pasteTimeout = null;

  const setIsMouseDown = (val) => {
    isMouseDownRef.current = val;
  };

  const cleanupStore = (cpid) => {
    const allRecords = tlEditorRef.current.store.allRecords();
    const shapeIdsToRemove = allRecords
      .filter((record) => record.typeName === 'shape' && record.parentId)
      .filter((record) => (
        record?.meta?.presentationId !== presentationIdRef.current
          || !record?.meta?.presentationId || record.parentId !== cpid
      ))
      .map((shape) => shape.id);

    if (shapeIdsToRemove.length > 0) {
      tlEditorRef.current?.store.remove([...shapeIdsToRemove]);
    }
  };

  React.useEffect(() => {
    currentPresentationPageRef.current = currentPresentationPage;
  }, [currentPresentationPage]);

  React.useEffect(() => {
    curPageIdRef.current = curPageId;
  }, [curPageId]);

  React.useEffect(() => {
    isModeratorRef.current = isModerator;
  }, [isModerator]);

  React.useEffect(() => {
    whiteboardIdRef.current = whiteboardId;
  }, [whiteboardId]);

  React.useEffect(() => {
    presentationIdRef.current = presentationId;
  }, [presentationId]);

  const setInitialWhiteboardTool = (editor, toolbarSavedState) => {
    if (!editor) return;
    if (!isPresenterRef.current && !hasWBAccessRef.current) {
      editor.setCurrentTool('noop');
      return;
    }
    if (!isPresenterRef.current
      && allowInfiniteWhiteboardPanForViewers
      && currentPresentationPageRef.current?.infiniteWhiteboard
      && !isModeratorRef.current) {
      editor.setCurrentTool('hand');
      return;
    }

    const { toolbar } = window.meetingClientSettings.public.whiteboard;
    let allowedTools = [];
    if (isPresenterRef.current) {
      allowedTools = getFromUserSettings('bbb_presenter_tools', toolbar.presenterTools);
    } else if (!isModeratorRef.current) {
      if (getFromUserSettings('bbb_multi_user_pen_only', toolbar.multiUserPenOnly)) {
        allowedTools = viewerCanPanRef.current ? ['draw', 'hand'] : ['draw'];
      } else {
        allowedTools = getFromUserSettings('bbb_multi_user_tools', toolbar.multiUserTools);
        if (viewerCanPanRef.current && Array.isArray(allowedTools) && allowedTools.length > 0) {
          allowedTools = [...allowedTools, 'hand'];
        }
      }
    }

    selectInitialTool(editor, {
      savedTool: toolbarSavedState?.selectedTool,
      initialTool: getFromUserSettings('bbb_initial_selected_tool', toolbar.initialSelectedTool),
      defaultTool: toolbar.initialSelectedTool,
      allowedTools,
    });
  };

  React.useEffect(() => {
    hasWBAccessRef.current = hasWBAccess;
    if (!isPresenter) {
      setInitialWhiteboardTool(
        tlEditorRef.current,
        SessionStorage.getItem('whiteboardToolbarSavedState'),
      );
    }
  }, [hasWBAccess]);

  React.useEffect(() => {
    viewerCanPanRef.current = viewerCanPan;
  }, [viewerCanPan]);

  React.useEffect(() => {
    isPresenterRef.current = isPresenter;

    if (!hasWBAccessRef.current && !isPresenter) {
      tlEditorRef?.current?.setCurrentTool('noop');
    }
  }, [isPresenter]);

  React.useEffect(() => {
    if (allowInfiniteWhiteboardPanForViewers
      && !isPresenterRef.current
      && !isModeratorRef.current
      && hasWBAccessRef.current) {
      tlEditorRef?.current?.setCurrentTool(isInfiniteWhiteboard ? 'hand' : 'noop');
    }
  }, [isInfiniteWhiteboard]);

  React.useEffect(() => {
    debouncedUpdateShapes(
      shapes, tlEditorRef, presentationIdRef, pageChanged, assets, bgShape,
      currentUser?.userId,
    );
  }, [shapes, currentUser?.userId]);

  React.useEffect(() => {
    if (removedShapes && removedShapes.length > 0) {
      tlEditorRef.current?.store.mergeRemoteChanges(() => {
        tlEditorRef.current?.store.remove([...removedShapes]);
      });
      // Removing the shape being edited leaves tldraw in select.editing_shape with no
      // editing shape, and its next pointer-down throws "Expected an editing shape!".
      if (
        tlEditorRef.current?.getPath() === 'select.editing_shape'
        && !tlEditorRef.current.getEditingShape()
      ) {
        tlEditorRef.current.cancel();
      }
    }
  }, [removedShapes]);

  const handleCopy = useCallback(() => {
    const selectedShapes = tlEditorRef.current?.getSelectedShapes();
    if (!selectedShapes || selectedShapes.length === 0) {
      return;
    }
    const content = tlEditorRef.current?.getContentFromCurrentPage(
      selectedShapes.map((shape) => shape.id),
    );
    if (content) {
      clipboardContent = content;
      const stringifiedClipboard = compressToBase64(
        JSON.stringify({
          type: 'application/tldraw',
          kind: 'content',
          data: content,
        }),
      );

      if (navigator.clipboard?.write) {
        const htmlBlob = new Blob([`<tldraw>${stringifiedClipboard}</tldraw>`], {
          type: 'text/html',
        });

        navigator.clipboard.write([
          new ClipboardItem({
            'text/html': htmlBlob,
            'text/plain': new Blob([''], { type: 'text/plain' }),
          }),
        ]);
      } else if (navigator.clipboard.writeText) {
        navigator.clipboard.writeText(`<tldraw>${stringifiedClipboard}</tldraw>`);
      }
    }
  }, [tlEditorRef]);

  const handleKeybindZoom = useCallback((direction) => {
    cameraRef.current.dispatch({ type: 'step', direction });
  }, []);

  const handleCut = useCallback((shouldCopy) => {
    const selectedShapes = tlEditorRef.current?.getSelectedShapes();
    if (!selectedShapes || selectedShapes.length === 0) {
      return;
    }
    if (shouldCopy) {
      handleCopy();
    }
    tlEditorRef.current?.deleteShapes(selectedShapes.map((shape) => shape.id));
  }, [tlEditorRef]);

  const pasteTldrawContent = (editor, clipboard, point) => {
    const p = point ?? (editor.inputs.shiftKey ? editor.inputs.currentPagePoint : undefined);
    editor.mark('paste');
    editor.putContentOntoCurrentPage(clipboard, {
      point: p,
      select: true,
    });
  };

  const handlePaste = useCallback(() => {
    if (isPasting) {
      return;
    }
    isPasting = true;

    clearTimeout(pasteTimeout);
    pasteTimeout = setTimeout(() => {
      if (clipboardContent) {
        pasteTldrawContent(tlEditorRef.current, clipboardContent);
        isPasting = false;
      } else {
        navigator.clipboard.readText().then((text) => {
          const match = text.match(/<tldraw>(.*)<\/tldraw>/);
          if (match && match[1]) {
            const content = JSON.parse(decompressFromBase64(match[1]));
            pasteTldrawContent(tlEditorRef.current, content);
          }
          isPasting = false;
        }).catch(() => {
          isPasting = false;
        });
      }
    }, 100);
  }, [tlEditorRef]);

  const handleKeyDown = useCallback((event) => {
    if (focusStyleGridButton(event)) return;
    // keys typed in an open tldraw menu or picker belong to it, not to the canvas.
    // Escape still clears the selection below; it does not stop the menu from closing.
    if (event.key !== KEYS.ESCAPE && isEventInsideTldrawUi(event)) return;

    if (event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // ignore if the edit link dialog is open
    if (event.target.tagName === 'INPUT') {
      return;
    }

    const { key } = event;
    if (key === KEYS.ESCAPE) {
      tlEditorRef.current?.deselect(...tlEditorRef.current?.getSelectedShapes());
      return;
    }

    const editingShape = tlEditorRef.current?.getEditingShape();
    if (editingShape && (isPresenterRef.current || hasWBAccessRef.current)) {
      return;
    }

    if (['delete', 'backspace'].includes(key.toLowerCase())) {
      handleCut(false);
      return;
    }

    if ((isPresenterRef.current || viewerCanPanRef.current) && event.keyCode === KEYS.SPACE && tlEditorRef.current?.getCurrentToolId() !== 'hand') {
      event.preventDefault();
      event.stopPropagation();
      previousTool.current = tlEditorRef.current?.getCurrentToolId();
      tlEditorRef.current?.setCurrentTool('hand');
      return;
    }

    // Mapping of simple key shortcuts to tldraw functions
    const simpleKeyMap = {
      // Combos
      1: () => tlEditorRef.current?.setCurrentTool('select'),
      2: () => tlEditorRef.current?.setCurrentTool('draw'),
      3: () => tlEditorRef.current?.setCurrentTool('eraser'),
      4: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'rectangle');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      5: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'ellipse');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      6: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'triangle');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      7: () => tlEditorRef.current?.setCurrentTool('line'),
      8: () => tlEditorRef.current?.setCurrentTool('arrow'),
      9: () => tlEditorRef.current?.setCurrentTool('text'),
      0: () => tlEditorRef.current?.setCurrentTool('note'),

      // Alternatives
      v: () => tlEditorRef.current?.setCurrentTool('select'),
      d: () => tlEditorRef.current?.setCurrentTool('draw'),
      p: () => tlEditorRef.current?.setCurrentTool('draw'),
      g: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'triangle');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      '[': () => {
        tlEditorRef.current?.sendBackward(tlEditorRef.current?.getSelectedShapes());
      },
      ']': () => {
        tlEditorRef.current?.bringForward(tlEditorRef.current?.getSelectedShapes());
      },
      e: () => tlEditorRef.current?.setCurrentTool('eraser'),
      h: () => {
        if (isPresenterRef.current || viewerCanPanRef.current) {
          tlEditorRef.current?.setCurrentTool('hand');
        }
      },
      r: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'rectangle');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      o: () => {
        tlEditorRef.current?.setStyleForNextShapes(GeoShapeGeoStyle, 'ellipse');
        tlEditorRef.current?.setCurrentTool('geo');
      },
      a: () => tlEditorRef.current?.setCurrentTool('arrow'),
      l: () => tlEditorRef.current?.setCurrentTool('line'),
      t: () => tlEditorRef.current?.setCurrentTool('text'),
      f: () => tlEditorRef.current?.setCurrentTool('frame'),
      n: () => tlEditorRef.current?.setCurrentTool('note'),
      s: () => tlEditorRef.current?.setCurrentTool('note'),
    };

    if (
      event.shiftKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
    ) {
      const shiftKeyMap = {
        d: () => {
          tlEditorRef.current?.setCurrentTool('highlight');
        },
        h: () => {
          tlEditorRef.current?.flipShapes(tlEditorRef.current?.getSelectedShapes(), 'horizontal');
        },
        v: () => {
          tlEditorRef.current?.flipShapes(tlEditorRef.current?.getSelectedShapes(), 'vertical');
        },
        '}': () => {
          tlEditorRef.current?.bringToFront(tlEditorRef.current?.getSelectedShapes());
        },
        '{': () => {
          tlEditorRef.current?.sendToBack(tlEditorRef.current?.getSelectedShapes());
        },
        '!': () => {
          zoomChanger(HUNDRED_PERCENT);
        },
        '@': () => {
          const bounds = tlEditorRef.current?.getSelectionPageBounds();
          if (bounds) cameraRef.current.dispatch({ type: 'region', bounds });
        },
      };

      if (shiftKeyMap[key]) {
        event.preventDefault();
        event.stopPropagation();
        shiftKeyMap[key]();
        return;
      }
    }

    if (event.ctrlKey || event.metaKey) {
      if (key === KEYS.z || key === KEYS.Z) {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) {
          // Redo (Ctrl + Shift + z)
          tlEditorRef.current?.redo();
        } else {
          // Undo (Ctrl + z)
          tlEditorRef.current?.undo();
        }
        return;
      }

      if (key === KEYS.L && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        tlEditorRef.current?.toggleLock(tlEditorRef.current?.getSelectedShapes());
        return;
      }

      const ctrlKeyMap = {
        a: () => {
          tlEditorRef.current?.selectAll();
          tlEditorRef.current?.setCurrentTool('select');
        },
        d: () => {
          tlEditorRef.current
            ?.duplicateShapes(tlEditorRef.current?.getSelectedShapes(), { x: 35, y: 35 });
        },
        x: () => {
          handleCut(true);
        },
        c: () => {
          handleCopy();
        },
        v: () => {
          if (!isPasting) {
            handlePaste();
          }
        },
        '+': () => handleKeybindZoom(1),
        '-': () => handleKeybindZoom(-1),
        '=': () => handleKeybindZoom(1),
        add: () => handleKeybindZoom(1),
        subtract: () => handleKeybindZoom(-1),
      };

      if (ctrlKeyMap[key]) {
        event.preventDefault();
        event.stopPropagation();
        ctrlKeyMap[key]();
        return;
      }
    }

    if (
      !event.altKey
      && !event.ctrlKey
      && !event.shiftKey
      && simpleKeyMap[key]
      && (isPresenterRef.current || hasWBAccessRef.current)
    ) {
      event.preventDefault();
      event.stopPropagation();
      simpleKeyMap[key]();
      return;
    }

    const moveDistance = 10;
    const selectedShapes = tlEditorRef.current?.getSelectedShapes().map((shape) => shape.id);

    const arrowKeyMap = {
      ArrowUp: { x: 0, y: -moveDistance },
      ArrowDown: { x: 0, y: moveDistance },
      ArrowLeft: { x: -moveDistance, y: 0 },
      ArrowRight: { x: moveDistance, y: 0 },
    };

    if (arrowKeyMap[key]) {
      event.preventDefault();
      event.stopPropagation();
      tlEditorRef.current?.nudgeShapes(selectedShapes, arrowKeyMap[key], { squashing: true });
    }
  }, [
    tlEditorRef, isPresenterRef, hasWBAccessRef, previousTool, handleCut, handleCopy, handlePaste,
    zoomChanger,
  ]);

  const createPage = (currentPageId) => [
    {
      meta: {},
      id: currentPageId,
      name: `Slide ${currentPageId?.split(':')[1]}`,
      index: 'a1',
      typeName: 'page',
    },
  ];

  React.useEffect(() => {
    if (whiteboardRef.current) {
      whiteboardRef.current.addEventListener('keydown', handleKeyDown, {
        capture: true,
      });
    }

    return () => {
      whiteboardRef.current?.removeEventListener('keydown', handleKeyDown, {
        capture: true,
      });
    };
  }, [whiteboardRef.current, handleKeyDown]);

  const language = React.useMemo(() => mapLanguage(locale?.toLowerCase() || 'en'), [locale]);

  const updateCursorPosition = useCursor(
    publishCursorUpdate,
    whiteboardIdRef.current,
  );

  const pollInnerWrapperDimensionsUntilStable = (
    onReady,
    options = {
      maxTries: 120,
      stabilityFrames: 50,
    },
    frameIdRef = null,
    currentTry = 0,
    stableCount = 0,
    lastDimensions = { width: 0, height: 0 },
  ) => {
    const container = document.querySelector('[data-test="presentationContainer"]');
    const innerWrapper = document.getElementById('presentationInnerWrapper');

    const containerWidth = container ? container.offsetWidth : 0;
    const containerHeight = container ? container.offsetHeight : 0;
    const innerWrapperWidth = innerWrapper ? innerWrapper.offsetWidth : 0;
    const innerWrapperHeight = innerWrapper ? innerWrapper.offsetHeight : 0;

    let _stableCount = stableCount;
    let _lastDimensions = lastDimensions;
    const _frameIdRef = frameIdRef;

    if (innerWrapperWidth <= 0 || innerWrapperHeight <= 0) {
      _stableCount = 0;
    } else if (
      innerWrapperWidth === lastDimensions.width
        && innerWrapperHeight === lastDimensions.height
    ) {
      _stableCount += 1;
    } else {
      _stableCount = 0;
      _lastDimensions = { width: innerWrapperWidth, height: innerWrapperHeight };
    }

    if (_stableCount >= options.stabilityFrames) {
      onReady({
        containerWidth, containerHeight, innerWrapperWidth, innerWrapperHeight,
      });
      return;
    }

    if (currentTry < options.maxTries) {
      const frameId = requestAnimationFrame(() => {
        pollInnerWrapperDimensionsUntilStable(
          onReady,
          options,
          _frameIdRef,
          currentTry + 1,
          _stableCount,
          _lastDimensions,
        );
      });
      if (_frameIdRef) {
        _frameIdRef.current = frameId;
      }
    } else {
      logger.warn(
        { logCode: 'pollInnerWrapperDimensionsUntilStable' },
        'Failed to store viewbox dimensions',
      );
      onReady({
        containerWidth, containerHeight, innerWrapperWidth, innerWrapperHeight,
      });
    }
  };

  const handleTldrawMount = (editor) => {
    if (typeof editor.history.setMaxStackSize === 'function') {
      editor.history.setMaxStackSize(
        window.meetingClientSettings.public.whiteboard.maxHistoryStackSize,
      );
    } else {
      logger.warn({ logCode: 'SetMaxStackSize' }, 'Failed to set max history stack size - feature not available');
    }

    tlEditorRef.current = editor;
    cameraRef.current.attach(editor);
    setTldrawAPI(editor);
    setEditor(editor);

    let initialColorStyle = colorStyle;
    let initialDashStyle = dashStyle;
    let initialFillStyle = fillStyle;
    let initialFontStyle = fontStyle;
    let initialSizeStyle = sizeStyle;

    const toolbarSavedState = SessionStorage.getItem('whiteboardToolbarSavedState');

    if (toolbarSavedState) {
      const {
        colorStyle: savedColorStyle,
        dashStyle: savedDashStyle,
        fillStyle: savedFillStyle,
        fontStyle: savedFontStyle,
        sizeStyle: savedSizeStyle,
      } = toolbarSavedState;

      if (savedColorStyle) {
        if (colorStyles.includes(savedColorStyle)) {
          initialColorStyle = savedColorStyle;
        }
      }
      if (savedDashStyle) {
        if (dashStyles.includes(savedDashStyle)) {
          initialDashStyle = savedDashStyle;
        }
      }
      if (savedFillStyle) {
        if (fillStyles.includes(savedFillStyle)) {
          initialFillStyle = savedFillStyle;
        }
      }
      if (savedFontStyle) {
        if (fontStyles.includes(savedFontStyle)) {
          initialFontStyle = savedFontStyle;
        }
      }
      if (savedSizeStyle) {
        if (sizeStyles.includes(savedSizeStyle)) {
          initialSizeStyle = savedSizeStyle;
        }
      }
    }

    DefaultHorizontalAlignStyle.defaultValue = isRTL ? 'end' : 'start';
    DefaultVerticalAlignStyle.defaultValue = 'start';

    editor?.user?.updateUserPreferences({ locale: language, isDarkMode: Boolean(darkTheme) });
    if (lockToolbarTools) {
      editor?.updateInstanceState({ isToolLocked: true });
    }

    if (colorStyles.includes(initialColorStyle)) {
      editor.setStyleForNextShapes(DefaultColorStyle, initialColorStyle);
    }
    if (dashStyles.includes(initialDashStyle)) {
      editor.setStyleForNextShapes(DefaultDashStyle, initialDashStyle);
    }
    if (fillStyles.includes(initialFillStyle)) {
      editor.setStyleForNextShapes(DefaultFillStyle, initialFillStyle);
    }
    if (fontStyles.includes(initialFontStyle)) {
      editor.setStyleForNextShapes(DefaultFontStyle, initialFontStyle);
    }
    if (sizeStyles.includes(initialSizeStyle)) {
      editor.setStyleForNextShapes(DefaultSizeStyle, initialSizeStyle);
    }

    editor.sideEffects.registerBeforeCreateHandler('shape', (shape, source) => {
      const userId = currentUserRef.current?.userId;
      if (source !== 'user' || !userId || shape.meta?.createdBy) return shape;
      return { ...shape, meta: { ...shape.meta, createdBy: userId } };
    });

    editor.sideEffects.registerBeforeDeleteHandler('shape', (shape, source) => {
      const { presenter, isModerator: amIModerator, userId } = currentUserRef.current;
      const isOwn = userId && shape.meta?.createdBy === userId;
      const hasPermission = isOwn || presenter || amIModerator;
      return source === 'user' ? hasPermission : true;
    });

    editor.store.listen(
      (entry) => {
        const { changes } = entry;
        const { added, updated, removed } = changes;

        const addedCount = Object.keys(added).length;
        const localShapes = editor.getCurrentPageShapes();
        const filteredShapes = localShapes?.filter((item) => item?.index !== 'a0') || [];
        const shapeNumberExceeded = filteredShapes
          .length + addedCount - 1 > maxNumberOfAnnotations;
        const invalidShapeType = Object.keys(added).find((id) => !isValidShapeType(added[id]));

        if (addedCount > 0 && (shapeNumberExceeded || invalidShapeType)) {
          // notify and undo last command without persisting
          // to not generate the onUndo/onRedo callback
          if (shapeNumberExceeded) {
            notifyShapeNumberExceeded(intl, maxNumberOfAnnotations);
          } else {
            notifyNotAllowedChange(intl);
          }
          // use remote to not trigger unwanted updates
          editor.store.mergeRemoteChanges(() => {
            editor.history.undo({ persist: false });
            const tool = editor.getCurrentToolId();
            editor.setCurrentTool('noop');
            editor.setCurrentTool(tool);
          });
        } else {
          // Add new shapes to the batch
          Object.values(added).forEach((record) => {
            const updatedRecord = {
              ...record,
              meta: {
                ...record.meta,
                createdBy: currentUser?.userId,
                presentationId: presentationIdRef.current,
              },
            };
            shapeBatchRef.current[updatedRecord.id] = updatedRecord;
          });
        }

        // Update existing shapes and add them to the batch
        Object.values(updated).forEach(([, record]) => {
          const formattedLookup = createLookup(editor.getCurrentPageShapes());
          const createdBy = formattedLookup[record?.id]?.meta?.createdBy || currentUser?.userId;
          const updatedRecord = {
            ...record,
            meta: {
              ...record.meta,
              createdBy,
              updatedBy: currentUser?.userId,
              presentationId: presentationIdRef.current,
            },
          };

          shapeBatchRef.current[updatedRecord.id] = updatedRecord;
        });

        // Handle removed shapes immediately (not batched)
        const idsToRemove = Object.keys(removed);
        if (idsToRemove.length > 0) {
          // A shape removed before it was persisted (e.g. a dot bailed by a second finger)
          // must not be sent afterwards.
          idsToRemove.forEach((id) => {
            delete shapeBatchRef.current[id];
          });
          removeShapes(idsToRemove);
        }
      },
      { source: 'user', scope: 'document' },
    );

    editor.store.listen(
      (entry) => {
        const { changes } = entry;
        const { updated } = changes;
        const { 'pointer:pointer': pointers } = updated;

        const path = editor.getPath();

        // During a two-finger touch the handler publishes the point between the fingers.
        if (
          (isPresenterRef.current || hasWBAccessRef.current)
          && pointers
          && !isTouchZoomRef.current
        ) {
          const [, nextPointer] = pointers;
          updateCursorPosition(nextPointer?.x, nextPointer?.y);
        }

        // Check for idle states and persist the batch if there are shapes
        if (
          path === 'note.idle'
          || path === 'frame.idle'
          || path === 'line.idle'
          || path === 'arrow.idle'
          || path === 'geo.idle'
          || path === 'select.idle'
          || path === 'draw.idle'
          || path === 'select.editing_shape'
          || path === 'highlight.idle'
          || path === 'eraser.idle'
        ) {
          if (Object.keys(shapeBatchRef.current).length > 0) {
            const shapesToPersist = Object.values(shapeBatchRef.current);
            shapesToPersist.forEach((shape) => {
              persistShapeWrapper(
                shape,
                whiteboardIdRef.current,
                isModeratorRef.current,
              );
            });

            shapeBatchRef.current = {};
          }
        }
      },
      { source: 'user' },
    );

    // From all sources: the hand tool, dragging to an edge, and tldraw's canvas changing size.
    editor.store.listen(({ changes: { updated } }) => {
      if (tlEditorRef.current !== editor) return;
      const [before, after] = updated['instance:instance'] ?? [];
      if (before?.screenBounds !== after?.screenBounds) cameraRef.current.layout();
      if (updated[`camera:${editor.getCurrentPageId()}`]) cameraRef.current.cameraChanged();
    });

    if (editor && curPageIdRef.current) {
      const page = [];
      const currentPageId = `page:${curPageIdRef.current}`;
      const currPageExists = tlEditorRef.current?.getPage(currentPageId);

      if (!currPageExists) {
        const currentPage = createPage(currentPageId);
        page.push(...currentPage);
      }

      const hasShapes = shapes && Object.keys(shapes).length > 0;
      // Filter shapes to only include those belonging to the current presentation
      const currentPresId = presentationIdRef.current;
      const remoteShapesArray = hasShapes
        ? Object.values(shapes)
          .filter((shape) => {
            const shapePresId = shape.meta?.presentationId;
            return (!shapePresId || shapePresId === currentPresId)
              && isValidShapeType(shape);
          })
          .map((shape) => sanitizeShape(shape))
        : [];

      editor.store.mergeRemoteChanges(() => {
        editor.batch(() => {
          editor.store.put(page);
          editor.store.put(assets);
          editor.setCurrentPage(`page:${curPageIdRef.current}`);
          editor.store.put(bgShape);
          if (remoteShapesArray.length > 0) {
            editor.store.put(remoteShapesArray);
          }
          editor.history.clear();
        });
      });

      // eslint-disable-next-line no-param-reassign
      editor.store.onBeforeChange = (prev, next) => {
        if (isPhone) {
          const path = editor.getPath();
          const activePaths = [
            'draw.drawing',
            'eraser.erasing',
            'select.dragging_handle',
            'select.resizing',
            'select.translating',
            'select.rotating',
            'select.editing_shape',
            'hand.pointing',
            'hand.dragging',
            'geo.pointing',
            'line.pointing',
            'highlight.drawing',
          ];
          const idlePaths = [
            'draw.idle',
            'eraser.idle',
            'select.idle',
            'hand.idle',
            'highlight.idle',
          ];

          let visibilityState = null;
          if (activePaths.includes(path)) {
            visibilityState = 'visible';
          } else if (idlePaths.includes(path)) {
            visibilityState = 'hidden';
          }

          if (visibilityState && visibilityState !== lastVisibilityStateRef.current) {
            if (visibilityState === 'visible') {
              toggleToolsAnimations(
                'fade-in',
                'fade-out',
                '0s',
                hasWBAccessRef.current || isPresenterRef.current,
              );
            } else if (visibilityState === 'hidden') {
              toggleToolsAnimations(
                'fade-out',
                'fade-in',
                '0s',
                hasWBAccessRef.current || isPresenterRef.current,
              );
            }
            lastVisibilityStateRef.current = visibilityState;
          }
        }

        const newNext = next;
        if (next?.typeName === 'instance_page_state') {
          if (isPresenterRef.current || isModeratorRef.current) return next;
          const formattedLookup = createLookup(editor.getCurrentPageShapes());

          // Filter selectedShapeIds based on shape owner
          if (next.selectedShapeIds.length > 0) {
            newNext.selectedShapeIds = next.selectedShapeIds.filter((shapeId) => {
              const shapeOwner = formattedLookup[shapeId]?.meta?.createdBy;
              return !shapeOwner || shapeOwner === currentUser?.userId;
            });
          }

          if (!isEqual(prev.hoveredShapeId, next.hoveredShapeId)) {
            const hoveredShapeOwner = formattedLookup[next.hoveredShapeId]?.meta?.createdBy;
            if (hoveredShapeOwner !== currentUser?.userId || next.hoveredShapeId?.includes('shape:BG-')) {
              newNext.hoveredShapeId = null;
            }
          }

          return newNext;
        }

        if (next && next?.typeName === 'shape') {
          const newVersion = next.meta?.version ? next.meta?.version + 1 : 1;
          return {
            ...next,
            meta: {
              ...next?.meta,
              version: newVersion,
            },
          };
        }

        if (next?.id === `camera:${editor.getCurrentPageId()}`) return cameraRef.current.limit(next);

        return newNext;
      };

      // eslint-disable-next-line no-param-reassign
      editor.store.onAfterChange = (prev, next) => {
        if (next.selectedShapeIds && next.selectedShapeIds?.some((id) => id.includes('shape:BG'))) {
          bgSelectedRef.current = true;
        } else if ((next.selectedShapeIds && !next.selectedShapeIds?.some((id) => id.includes('shape:BG')))) {
          bgSelectedRef.current = false;
        }
      };

      setInitialWhiteboardTool(editor, toolbarSavedState);
    }

    showPageRef.current();
    if (innerWrapperPollingFrameRef.current) {
      cancelAnimationFrame(innerWrapperPollingFrameRef.current);
    }
    pollInnerWrapperDimensionsUntilStable(() => {
      if (tlEditorRef.current === editor) cameraRef.current.ready();
    }, undefined, innerWrapperPollingFrameRef);

    // New cursor hint shape: circle scaled by pointerDiameter, centered at (0,0)
    // so that useTransform's translate(x,y) places the circle center exactly on
    // the cursor's page coordinate (no additional CSS offset needed).
    const hintRadius = 3 * (pointerDiameter / 5);
    const newD = `M ${hintRadius},0 A ${hintRadius},${hintRadius} 0 1,0 ${-hintRadius},0 A ${hintRadius},${hintRadius} 0 1,0 ${hintRadius},0`;
    // Fetch the cursor hint element and update its path
    const cursorHint = document.getElementById('cursor_hint');
    if (cursorHint) {
      cursorHint.setAttribute('d', newD);
    }
  };

  useMouseEvents(
    {
      whiteboardRef, tlEditorRef, cameraRef, isTouchZoomRef, isPresenterRef,
    },
    {
      hasWBAccess: hasWBAccessRef.current,
      whiteboardToolbarAutoHide,
      animations,
      updateCursorPosition,
      toggleToolsAnimations,
      currentPresentationPage,
      setIsMouseDown,
    },
  );

  React.useEffect(() => {
    const handleArrowPress = (event) => {
      // This handler is set up once: read the current page row at key press time.
      const page = currentPresentationPageRef.current;
      const shapeSelected = tlEditorRef.current.getSelectedShapes()?.length > 0;
      const changeSlide = (direction) => {
        if (!page) return;
        const newSlideNum = page.num + direction;
        const outOfBounds = direction > 0
          ? newSlideNum > page.totalPages
          : newSlideNum < 1;

        if (outOfBounds) return;

        skipToSlide(newSlideNum);
        cameraRef.current.dispatch({ type: 'forget' });
        zoomSlide(HUNDRED_PERCENT, HUNDRED_PERCENT, 0, 0);
      };

      if (!shapeSelected) {
        if (event.key === KEYS.ARROW_RIGHT) {
          changeSlide(1); // Move to the next slide
        } else if (event.key === KEYS.ARROW_LEFT) {
          changeSlide(-1); // Move to the previous slide
        }
      }
    };

    const handleKeyDown2 = (event) => {
      if (isEventInsideTldrawUi(event)) return;

      if (
        (event.key === KEYS.ARROW_RIGHT
          || event.key === KEYS.ARROW_LEFT)
        && isPresenterRef.current
      ) {
        handleArrowPress(event);
      }

      if (
        event.key === KEYS.ENTER
        && event.target.classList.contains('tl-frame-name-input')
      ) {
        tlEditorRef.current?.selectNone();
        tlEditorRef.current?.complete();
      }
    };

    const handleKeyUp = (event) => {
      if (isEventInsideTldrawUi(event)) return;

      if (event.key === KEYS.SPACE) {
        event.preventDefault();
        event.stopPropagation();
        if (previousTool.current) {
          tlEditorRef.current?.setCurrentTool(previousTool.current);
          previousTool.current = null;
        }
      }
    };

    whiteboardRef.current?.addEventListener('keydown', handleKeyDown2, {
      capture: true,
    });
    whiteboardRef.current?.addEventListener('keyup', handleKeyUp, {
      capture: true,
    });
    return () => {
      whiteboardRef.current?.removeEventListener('keydown', handleKeyDown2, {
        capture: true,
      });
      whiteboardRef.current?.removeEventListener('keyup', handleKeyUp, {
        capture: true,
      });
    };
  }, [whiteboardRef.current]);

  const prevFitToWidth = usePrevious(fitToWidth);

  // The order matters: who has the camera, then the room for it, then what it shows.
  React.useEffect(() => {
    cameraRef.current.dispatch({ type: 'role', role: cameraRole });
  }, [cameraRole]);

  React.useEffect(() => {
    cameraRef.current.layout({
      area: { w: presentationAreaWidth, h: presentationAreaHeight }, isFitToWidth: fitToWidth,
    });
    if (prevFitToWidth !== undefined
      && prevFitToWidth !== fitToWidth
      && isPresenter
      && !pageChanged) {
      cameraRef.current.dispatch({ type: 'home' });
    }
  }, [presentationAreaWidth, presentationAreaHeight, fitToWidth]);

  React.useEffect(() => {
    // Another page is shown when the swap below is done, or tldraw is mounted anew.
    if (cameraRef.current.state.key === pageKey) showPageRef.current();
  }, [currentPresentationPage, cameraRole, pageKey]);

  React.useEffect(() => {
    if (isPresenter) cameraRef.current.toolbarZoom(zoomValue);
  }, [zoomValue, isPresenter]);

  React.useEffect(() => {
    if (tlEditorRef.current) {
      const useElement = document.querySelector('.tl-cursor use');
      if (useElement && !isMultiUserActive && !isPresenter) {
        useElement.setAttribute('href', '#redPointer');
      } else if (useElement) {
        useElement.setAttribute('href', '#cursor');
      }

      const idsToRemove = [];

      // Get all presence records from the store
      const allRecords = tlEditorRef.current.store.allRecords();
      const presenceRecords = allRecords.filter((record) => record.id.startsWith('instance_presence:'));

      // Check if any presence records correspond to users not in whiteboardWriters
      presenceRecords.forEach((record) => {
        const userId = record.userId.split('instance_presence:')[1];
        const hasAccessToWhiteboard = whiteboardWriters.some((writer) => writer.userId === userId);

        if (!hasAccessToWhiteboard) {
          idsToRemove.push(record.id);
        }
      });

      const updatedPresences = otherCursors
        .map(({
          userId, xPercent, yPercent, presenter, name, isModerator: isCursorModerator,
        }) => {
          const id = InstancePresenceRecordType.createId(userId);
          const active = xPercent !== -1 && yPercent !== -1;
          // if cursor is not active remove it from tldraw store
          if (
            !active
            || (hideViewersCursor
              && !isCursorModerator
              && !currentUser?.presenter)
            || (!presenter && !isMultiUserActive)
          ) {
            idsToRemove.push(id);
            return null;
          }

          const cursor = {
            x: xPercent,
            y: yPercent,
            type: 'default',
            rotation: 0,
          };
          const color = presenter ? '#FF0000' : '#70DB70';
          const c = {
            ...InstancePresenceRecordType.create({
              id,
              currentPageId: `page:${curPageIdRef.current}`,
              userId,
              userName: name,
              cursor,
              color,
            }),
            lastActivityTimestamp: Date.now(),
          };
          return c;
        })
        .filter((cursor) => cursor && cursor.userId !== currentUser?.userId);

      if (idsToRemove.length) {
        tlEditorRef.current?.store.remove(idsToRemove);
      }

      // If there are any updated presences, put them all in the store
      if (updatedPresences.length) {
        tlEditorRef.current?.store.put(updatedPresences);
      }
    }
  }, [otherCursors, whiteboardWriters]);

  const finalizeStore = () => {
    tlEditorRef.current.history.clear();
  };

  const toggleToolbarIfNeeded = () => {
    if (whiteboardToolbarAutoHide && toggleToolsAnimations) {
      toggleToolsAnimations('fade-in', 'fade-out', '0s', hasWBAccessRef.current || isPresenterRef.current);
    }
  };

  const resetSlideState = () => {
    slideChanged.current = false;
    slideNext.current = null;
  };

  React.useEffect(() => {
    const swapPageId = curPageIdRef.current;
    if (!tlEditorRef.current || !swapPageId) return undefined;

    // The new page's background image-shape used to be mounted here synchronously, before
    // its SVG had been fetched/decoded, leaving the presentation area blank until the asset
    // arrived (issue 25397). We defer only the VISIBLE part of the swap (cleanupStore +
    // background + setCurrentPage) behind a decode-gate so the page becomes visible once it
    // is paintable, double-buffering the change instead of flashing white.
    let cancelled = false;
    const currentPageId = `page:${swapPageId}`;

    // A viewer mid-edit must leave select.editing_shape before anything prunes the old
    // page's shapes. The same check inside applyPageSwap runs too late now that the swap
    // is decode-gated: the shapes-sync removal effects are unguarded and run during the
    // decode wait (issue 25332).
    if (tlEditorRef.current.getEditingShape()) {
      tlEditorRef.current.complete();
    }

    // Create the new page + its camera record synchronously, before the gate. These records
    // are invisible (nothing renders until setCurrentPage runs in applyPageSwap), but remote
    // annotations for the new page arrive via debouncedUpdateShapes (service.js, 175ms)
    // parented to `page:<pageId>`. With the visible swap now deferred behind the decode - commonly
    // past 175ms on the cold-cache path this fix targets - that debounce would otherwise put
    // page-parented shapes before the page exists, and tldraw drops them or throws in
    // ensureStoreIsUsable (inside a debounce callback, no error boundary). Creating the page
    // up front keeps the parent present regardless of gate timing.
    const ensurePageAndCamera = () => {
      cameraRef.current.stopAnimation();
      tlEditorRef.current.store.mergeRemoteChanges(() => {
        tlEditorRef.current.batch(() => {
          const pages = [];
          if (!tlEditorRef.current.getPage(currentPageId)) {
            pages.push(...createPage(currentPageId));
          }
          if (pages.length) tlEditorRef.current.store.put(pages);
          cameraRef.current.addPage(currentPageId);
        });
      });
    };

    const applyPageSwap = () => {
      // Rapid-navigation / unmount guard: while awaiting the decode the user may have
      // navigated on, or the effect may have been cleaned up (React runs the cleanup below
      // on unmount and before re-running the effect). The `cancelled` flag - set in that
      // cleanup - covers both, so a late decode for an abandoned page can't clobber the
      // current one; re-check tlEditorRef too since the editor can be torn down mid-decode.
      if (cancelled) return;
      if (!tlEditorRef.current) return;
      if (curPageIdRef.current !== swapPageId) return;

      // If a viewer is mid-edit (select.editing_shape) when the slide changes, the store
      // mutation below removes the shape being edited out from under tldraw, leaving a
      // dangling editingShapeId; the next pointer-down then trips EditingShape's `Expected
      // an editing shape!` assertion and crashes the client (issue 25332). Commit the
      // in-progress edit first so tldraw exits editing_shape while the shape still exists.
      // Guarded so a normal slide change never resets the presenter's current tool.
      if (tlEditorRef.current.getEditingShape()) {
        tlEditorRef.current.complete();
      }
      tlEditorRef.current.store.mergeRemoteChanges(() => {
        tlEditorRef.current.batch(() => {
          // Page + camera already exist (ensurePageAndCamera ran synchronously above).
          cleanupStore(currentPageId);
          tlEditorRef.current.store.put(assets);
          tlEditorRef.current.store.put(bgShape);
          tlEditorRef.current.setCurrentPage(currentPageId);
          finalizeStore();
        });
      });

      toggleToolbarIfNeeded();
      resetSlideState();

      showPageRef.current();
    };

    ensurePageAndCamera();

    // `assets` is derived from the same currentPresentationPage as curPageId in the same
    // render (container.jsx:439-453), so assets[0].props.src is the background for THIS
    // page and is never stale relative to it. A stale src would silently disable the gate
    // (the swap just returns), so keep that derivation in lock-step with curPageId.
    const bgShapeSrc = assets?.[0]?.props?.src;
    if (!bgShapeSrc) {
      // No background URL to gate on (currentPresentationPage has no svgUrl): nothing to
      // decode, so swap now.
      applyPageSwap();
      return undefined;
    }

    // Prime a detached Image so the visible swap only happens once the new slide's
    // background is decodable. When the SVG is browser-cacheable (see the sibling
    // Cache-Control PR) this prime also warms the cache tldraw's later same-origin no-cors
    // load reuses; on cluster-proxy/cross-origin setups the entries may not be shared, in
    // which case the gate still works but without the cache-hit saving.
    const img = new Image();
    img.src = bgShapeSrc;
    let fallbackTimer;
    const decodeTimeout = window.meetingClientSettings?.public?.whiteboard?.slideSwapDecodeTimeoutMs
      ?? SLIDE_SWAP_DECODE_TIMEOUT_DEFAULT;
    Promise.race([
      // decode() rejects on a broken/401/malformed asset; swallow it so a bad asset degrades
      // to "apply the swap anyway" (the pre-fix behavior) and never wedges navigation.
      img.decode().catch(() => {}),
      new Promise((resolve) => {
        fallbackTimer = setTimeout(resolve, decodeTimeout);
      }),
    ])
      .then(applyPageSwap)
      .catch((error) => {
        // The synchronous swap used to throw straight into ErrorBoundaryWithReload, which
        // recovered with a reload. Inside this async chain a throw would escape as an
        // unhandled rejection - no boundary, no reload. Log it, then re-surface it into
        // render via setSwapError so the boundary still sees it.
        logger.error({ logCode: 'SlideSwapDecodeGate' }, `Deferred page swap failed: ${error}`);
        setSwapError(() => { throw error; });
      })
      .finally(() => {
        // Clear the fallback timer on the decode-wins path too: the cleanup below only runs
        // on unmount / effect re-run, not when the race resolves normally.
        if (fallbackTimer) clearTimeout(fallbackTimer);
      });

    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      // Release the detached decode Image so a burst of rapid navigation doesn't pin a queue
      // of half-decoded SVGs in flight.
      img.removeAttribute('src');
    };
  }, [curPageId]);

  React.useEffect(() => {
    setTldrawIsMounting(true);
    return () => {
      _rememberedZooms = isPresenterRef.current ? cameraRef.current.state.remembered : {};
      cameraRef.current.detach();
      if (mountedTimeoutIdRef.current) {
        clearTimeout(mountedTimeoutIdRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    if (isMounting) {
      setIsMounting(false);
      /// brings presentation toolbar back
      setTldrawIsMounting(false);
    }
  }, [tlEditorRef?.current?.camera, presentationAreaWidth, presentationAreaHeight, presentationId]);

  React.useEffect(() => {
    const baseName = window.meetingClientSettings.public.app.cdn
      + window.meetingClientSettings.public.app.basename;
    const makeCursorUrl = (filename) => `${baseName}/resources/images/whiteboard-cursor/${filename}`;

    const TOOL_CURSORS = {
      draw: `url('${makeCursorUrl('pencil.png')}') 2 22, default`,
      line: `url('${makeCursorUrl('line.png')}'), default`,
      text: `url('${makeCursorUrl('text.png')}'), default`,
      note: `url('${makeCursorUrl('square.png')}'), default`,
      pan: `url('${makeCursorUrl('pan.png')}'), default`,
    };

    const currentTool = tlEditorRef.current?.getCurrentToolId();
    const newCursor = hasWBAccessRef.current || currentUser?.presenter ? TOOL_CURSORS[currentTool] || '' : 'inherit';
    setCursorType(newCursor);
  }, [tlEditorRef.current?.getCurrentToolId()]);

  const getToolbarCurrentState = useCallback(() => ({
    colorStyle: tlEditorRef.current?.getInstanceState().stylesForNextShape[DefaultColorStyle.id],
    dashStyle: tlEditorRef.current?.getInstanceState().stylesForNextShape[DefaultDashStyle.id],
    fillStyle: tlEditorRef.current?.getInstanceState().stylesForNextShape[DefaultFillStyle.id],
    fontStyle: tlEditorRef.current?.getInstanceState().stylesForNextShape[DefaultFontStyle.id],
    sizeStyle: tlEditorRef.current?.getInstanceState().stylesForNextShape[DefaultSizeStyle.id],
    selectedTool: tlEditorRef.current?.getCurrentToolId() === 'geo'
      ? tlEditorRef.current.getStyleForNextShape(GeoShapeGeoStyle)
      : tlEditorRef.current?.getCurrentToolId(),
  }), [
    tlEditorRef.current?.getInstanceState().stylesForNextShape,
    tlEditorRef.current?.getCurrentToolId(),
  ]);

  React.useEffect(() => () => {
    SessionStorage.setItem('whiteboardToolbarSavedState', getToolbarCurrentState());
  }, [getToolbarCurrentState]);

  React.useEffect(() => {
    if (!whiteboardToolbarAutoHide) {
      const optionsDropdown = document.getElementById('WhiteboardOptionButton');
      if (optionsDropdown?.classList.contains('fade-in')) {
        optionsDropdown.classList.remove('fade-in');
      }
    }
  }, [whiteboardToolbarAutoHide]);

  const hiddenGeoShapes = React.useMemo(() => {
    const bbbMultiUserPenOnly = getFromUserSettings(
      'bbb_multi_user_pen_only',
      window.meetingClientSettings.public.whiteboard.toolbar.multiUserPenOnly,
    );
    const bbbPresenterTools = getFromUserSettings(
      'bbb_presenter_tools',
      window.meetingClientSettings.public.whiteboard.toolbar.presenterTools,
    );
    const bbbMultiUserTools = getFromUserSettings(
      'bbb_multi_user_tools',
      window.meetingClientSettings.public.whiteboard.toolbar.multiUserTools,
    );

    const allGeoShapes = [...GeoShapeGeoStyle.values];
    if (bbbMultiUserPenOnly && !isModerator && !isPresenter) {
      return allGeoShapes;
    }
    if (bbbPresenterTools.length >= 1 && isPresenter) {
      return allGeoShapes.filter((shape) => !bbbPresenterTools.includes(shape));
    }
    if (bbbMultiUserTools.length >= 1) {
      return allGeoShapes.filter((shape) => !bbbMultiUserTools.includes(shape));
    }
    return [];
  }, [isPresenter, isModerator]);

  return (
    <div
      ref={whiteboardRef}
      id="whiteboard-element"
      key={`animations=-${animations}-${whiteboardToolbarAutoHide}-${language}-${presentationId}-${fitToWidth}`}
    >
      <Tldraw
        autoFocus={false}
        key={`tldrawv2-${presentationId}-${animations}`}
        forceMobile
        hideUi={!(hasWBAccess || isPresenter)}
        onMount={handleTldrawMount}
        tools={customTools}
        overrides={customUiOverrides}
      />
      {!isPresenter && !hasWBAccess && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 300,
            touchAction: 'none',
          }}
        />
      )}
      <Styled.TldrawV2GlobalStyle
        {...{
          hasWBAccess,
          bgSelected: bgSelectedRef.current,
          isPresenter,
          isRTL,
          isMultiUserActive,
          isToolbarVisible,
          presentationHeight,
          cursorType,
          pointerDiameter,
          hiddenGeoShapes,
          viewerCanPan,
        }}
      />
    </div>
  );
});

export default Whiteboard;

Whiteboard.propTypes = {
  isPresenter: PropTypes.bool,
  isPhone: PropTypes.bool,
  removeShapes: PropTypes.func.isRequired,
  persistShapeWrapper: PropTypes.func.isRequired,
  notifyNotAllowedChange: PropTypes.func.isRequired,
  shapes: PropTypes.arrayOf(PropTypes.shape).isRequired,
  assets: PropTypes.arrayOf(PropTypes.shape).isRequired,
  currentUser: PropTypes.shape({
    userId: PropTypes.string.isRequired,
  }),
  whiteboardId: PropTypes.string,
  zoomSlide: PropTypes.func.isRequired,
  curPageId: PropTypes.string.isRequired,
  presentationHeight: PropTypes.number.isRequired,
  zoomChanger: PropTypes.func.isRequired,
  showZoom: PropTypes.func.isRequired,
  isRTL: PropTypes.bool.isRequired,
  fitToWidth: PropTypes.bool.isRequired,
  zoomValue: PropTypes.number.isRequired,
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  colorStyle: PropTypes.string.isRequired,
  dashStyle: PropTypes.string.isRequired,
  fillStyle: PropTypes.string.isRequired,
  fontStyle: PropTypes.string.isRequired,
  sizeStyle: PropTypes.string.isRequired,
  presentationAreaHeight: PropTypes.number.isRequired,
  presentationAreaWidth: PropTypes.number.isRequired,
  maxNumberOfAnnotations: PropTypes.number.isRequired,
  pointerDiameter: PropTypes.number,
  setTldrawIsMounting: PropTypes.func.isRequired,
  presentationId: PropTypes.string,
  setTldrawAPI: PropTypes.func.isRequired,
  isMultiUserActive: PropTypes.bool,
  whiteboardToolbarAutoHide: PropTypes.bool,
  toggleToolsAnimations: PropTypes.func.isRequired,
  animations: PropTypes.bool,
  isToolbarVisible: PropTypes.bool,
  isModerator: PropTypes.bool,
  currentPresentationPage: PropTypes.shape(),
  hasWBAccess: PropTypes.bool,
  bgShape: PropTypes.arrayOf(PropTypes.shape).isRequired,
  publishCursorUpdate: PropTypes.func.isRequired,
  otherCursors: PropTypes.arrayOf(PropTypes.shape).isRequired,
  hideViewersCursor: PropTypes.bool,
  skipToSlide: PropTypes.func.isRequired,
  locale: PropTypes.string.isRequired,
  isInfiniteWhiteboard: PropTypes.bool,
  whiteboardWriters: PropTypes.arrayOf(PropTypes.shape).isRequired,
};
