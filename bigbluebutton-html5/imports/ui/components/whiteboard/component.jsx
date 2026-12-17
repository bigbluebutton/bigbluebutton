import * as React from 'react';
import PropTypes from 'prop-types';
import { useRef, useCallback, useState } from 'react';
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
  copyAs,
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
import { debounce } from '/imports/utils/debounce';
import logger from '/imports/startup/client/logger';
import Styled from './styles';
import {
  mapLanguage,
  isValidShapeType,
  usePrevious,
  getDifferences,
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
import { notify } from '/imports/ui/services/notification';
import {
  FILE_TYPES,
  FileUploadError,
  uploadErrorMessage,
  uploadImage,
} from '/imports/ui/services/file-upload';
import {
  createImageShape,
  ensureImageAsset,
  ensureImageAssets,
  hasValidImageShape,
  IMAGE_MIME_TYPES,
  isImageFile,
  isValidImageShape,
  withEmbeddedImageAssets,
} from './image-utils';

setupColorThemePaletteOverrides();

const CAMERA_TYPE = 'camera';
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

const createCamera = (pageId, zoomLevel) => ({
  id: `camera:page:${pageId}`,
  meta: {},
  typeName: CAMERA_TYPE,
  x: 0,
  y: 0,
  z: zoomLevel,
});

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
const _pageZoomRatioCache = {};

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

const getCopyAsSvgShapes = (editor) => {
  const selectedShapes = editor?.getSelectedShapes() ?? [];
  return selectedShapes.length > 0 ? selectedShapes : editor?.getCurrentPageShapes() ?? [];
};

const copySelectionAsSvg = async (editor, shapes = getCopyAsSvgShapes(editor)) => {
  const copySelected = () => copyAs(editor, shapes.map(({ id }) => id), 'svg');
  try {
    await withEmbeddedImageAssets(editor, shapes, copySelected);
  } catch (error) {
    logger.warn({ logCode: 'whiteboard_copy_image_as_svg_error' }, error?.message || error);
  }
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
    presentationWidth,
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
    layoutChanged,
    pointerDiameter = 5,
    insertImagesEnabled = false,
  } = props;

  const allowInfiniteWhiteboardPanForViewers = window.meetingClientSettings?.public?.whiteboard?.allowInfiniteWhiteboardPanForViewers;

  const viewerCanPan = allowInfiniteWhiteboardPanForViewers
    && isInfiniteWhiteboard
    && !isPresenter
    && !isModerator
    && hasWBAccess;

  clearTldrawCache();

  const [isMounting, setIsMounting] = React.useState(true);
  const [cursorType, setCursorType] = React.useState('');
  const [cursorZoom, setCursorZoom] = React.useState({ slideZoom: 1, containerZoom: 1 });
  // Re-surfaces a deferred slide-swap failure into render so ErrorBoundaryWithReload can
  // catch it (see the decode-gate effect). Setting state with a function that throws makes
  // the throw happen during render, where the boundary sees it - a bare .catch could not.
  const [, setSwapError] = React.useState();
  const updateCursorZoomRef = React.useRef(null);

  if (isMounting) {
    setDefaultEditorAssetUrls(getCustomEditorAssetUrls());
    setDefaultUiAssetUrls(getCustomAssetUrls());
  }

  const whiteboardRef = React.useRef(null);
  const zoomValueRef = React.useRef(null);
  const prevShapesRef = React.useRef(shapes);
  const tlEditorRef = React.useRef(null);

  React.useEffect(() => {
    tlEditorRef.current?.user?.updateUserPreferences({ isDarkMode: Boolean(darkTheme) });
  }, [darkTheme]);
  const slideChanged = React.useRef(false);
  const slideNext = React.useRef(null);
  const prevZoomValueRef = React.useRef(null);
  const initialZoomRef = useRef(null);
  const isMouseDownRef = useRef(false);
  const shapeBatchRef = useRef({});
  const insertedImageIdsRef = useRef(new Set());
  const isMountedRef = useRef(false);
  const isWheelZoomRef = useRef(false);
  const isTouchZoomRef = useRef(false);
  const pageJustChangedRef = useRef(false);
  const incomingPageZoomRef = useRef(null);
  const suppressNextZoomSyncRef = useRef(false);
  const pendingPageRestoreRef = useRef(null);
  const isPresenterRef = useRef(isPresenter);
  const viewerCanPanRef = useRef(viewerCanPan);
  const pageActualZoomRatioRef = useRef(_pageZoomRatioCache);
  const calculateZoomValueRef = useRef(null);
  const calculateZoomWithGapValueRef = useRef(null);
  const fitToWidthRef = useRef(fitToWidth);
  const whiteboardIdRef = React.useRef(whiteboardId);
  const curPageIdRef = React.useRef(curPageId);
  const hasWBAccessRef = React.useRef(hasWBAccess);
  const isModeratorRef = React.useRef(isModerator);
  const currentPresentationPageRef = React.useRef(currentPresentationPage);
  const initialViewBoxWidthRef = React.useRef(null);
  const initialViewBoxHeightRef = React.useRef(null);
  const previousTool = React.useRef(null);
  const bgSelectedRef = React.useRef(false);
  const lastVisibilityStateRef = React.useRef('');
  const mountedTimeoutIdRef = useRef(null);
  const presentationIdRef = React.useRef(presentationId);
  const innerWrapperPollingFrameRef = React.useRef(null);
  const isMountedPollingFrameRef = React.useRef(null);
  const hasZoomSyncedRef = useRef(false);
  const lastForcedViewRef = useRef(null);
  const currentUserRef = useRef(currentUser);
  const insertImagesEnabledRef = useRef(insertImagesEnabled);
  const pasteEventFilesRef = useRef([]);
  const pasteEventTextRef = useRef('');
  const clipboardWriteSucceededRef = useRef(Promise.resolve(true));

  currentUserRef.current = currentUser;
  insertImagesEnabledRef.current = insertImagesEnabled;

  const [pageZoomMap, setPageZoomMap] = useState(() => {
    try {
      const saved = localStorage.getItem('pageZoomMap');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const [imageSelected, setImageSelected] = useState(false);

  const customUiOverrides = React.useMemo(() => ({
    actions: (editor, actions) => ({
      ...actions,
      'edit-link': {
        ...actions['edit-link'],
        onSelect: (source) => {
          const selectedShapes = editor.getSelectedShapes();
          if (
            hasValidImageShape(editor, selectedShapes)
            || selectedShapes.some((shape) => shape.type === 'image')
          ) return undefined;
          return actions['edit-link'].onSelect(source);
        },
      },
      'copy-as-svg': {
        ...actions['copy-as-svg'],
        onSelect: (source) => {
          const copyShapes = getCopyAsSvgShapes(editor);
          if (!hasValidImageShape(editor, copyShapes)) {
            return actions['copy-as-svg'].onSelect(source);
          }
          return copySelectionAsSvg(editor, copyShapes);
        },
      },
      'flip-horizontal': {
        ...actions['flip-horizontal'],
        onSelect: (source) => {
          const selectedShapes = editor.getSelectedShapes();
          if (!hasValidImageShape(editor, selectedShapes)) {
            return actions['flip-horizontal'].onSelect(source);
          }
          const ids = selectedShapes
            .filter((shape) => !hasValidImageShape(editor, [shape]))
            .map(({ id }) => id);
          if (ids.length > 0) {
            editor.mark('flip horizontal');
            editor.flipShapes(ids, 'horizontal');
          }
          return undefined;
        },
      },
      'flip-vertical': {
        ...actions['flip-vertical'],
        onSelect: (source) => {
          const selectedShapes = editor.getSelectedShapes();
          if (!hasValidImageShape(editor, selectedShapes)) {
            return actions['flip-vertical'].onSelect(source);
          }
          const ids = selectedShapes
            .filter((shape) => !hasValidImageShape(editor, [shape]))
            .map(({ id }) => id);
          if (ids.length > 0) {
            editor.mark('flip vertical');
            editor.flipShapes(ids, 'vertical');
          }
          return undefined;
        },
      },
    }),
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
    translations: ['en', intl.locale, intl.locale.split('-')[0]].reduce((acc, locale) => {
      acc[locale] = {
        'app.poll.t': intl.formatMessage(intlMessages.true),
        'app.poll.f': intl.formatMessage(intlMessages.false),
        'app.poll.y': intl.formatMessage(intlMessages.yes),
        'app.poll.n': intl.formatMessage(intlMessages.no),
        'app.poll.abstention': intl.formatMessage(intlMessages.abstention),
      };
      return acc;
    }, {}),
  }), [intl, currentUser?.presenter, currentUser?.userId, isModerator, viewerCanPan]);

  const presenterChanged = usePrevious(isPresenter) !== isPresenter;
  const prevCurPageId = usePrevious(curPageId);
  const pageChanged = prevCurPageId !== curPageId;

  const clipboardContentRef = useRef(null);
  const isPastingRef = useRef(false);
  const pasteTimeoutRef = useRef(null);

  const setIsMouseDown = (val) => {
    isMouseDownRef.current = val;
  };

  const setIsWheelZoom = (val) => {
    isWheelZoomRef.current = val;
  };

  const setWheelZoomTimeout = () => {
    isWheelZoomRef.currentTimeout = setTimeout(() => {
      setIsWheelZoom(false);
    }, 300);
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

  const debouncedSetInitialZoom = debounce(() => {
    if (
      currentPresentationPageRef.current
      && currentPresentationPageRef.current.scaledWidth > 0
      && currentPresentationPageRef.current.scaledHeight > 0
      && presentationAreaWidth > 0
      && presentationAreaHeight > 0
    ) {
      const slideAspectRatio = currentPresentationPageRef.current.scaledWidth
        / currentPresentationPageRef.current.scaledHeight;

      const presentationAreaAspectRatio = presentationAreaWidth / presentationAreaHeight;

      let initialZoom;

      if (
        slideAspectRatio > presentationAreaAspectRatio
        || (fitToWidthRef.current && isPresenterRef.current)
      ) {
        initialZoom = presentationAreaWidth
          / currentPresentationPageRef.current.scaledWidth;
      } else {
        initialZoom = presentationAreaHeight
          / currentPresentationPageRef.current.scaledHeight;
      }

      initialZoomRef.current = initialZoom;
      // Read the ref: this debounced closure can hold a zoomValue older than the one the
      // zoom effect has already handled.
      prevZoomValueRef.current = zoomValueRef.current;
    }
  }, 200);

  React.useEffect(() => {
    localStorage.setItem('pageZoomMap', JSON.stringify(pageZoomMap));
  }, [pageZoomMap]);

  React.useEffect(() => {
    currentPresentationPageRef.current = currentPresentationPage;
  }, [currentPresentationPage]);

  React.useEffect(() => {
    updateCursorZoomRef.current?.();
  }, [currentPresentationPage, presentationAreaWidth, presentationAreaHeight]);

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
    fitToWidthRef.current = fitToWidth;
  }, [fitToWidth]);

  React.useEffect(() => {
    if (shapes && Object.keys(shapes).length > 0) {
      prevShapesRef.current = shapes;
    }
    debouncedUpdateShapes(
      shapes, tlEditorRef, presentationIdRef, pageChanged, assets, bgShape,
      currentUser?.userId, insertImagesEnabled,
    );
    if (insertImagesEnabled && shapes && tlEditorRef.current) {
      Object.values(shapes).forEach((shape) => {
        if (shape?.type === 'image') ensureImageAsset(tlEditorRef.current, shape);
      });
    }
  }, [shapes, currentUser?.userId, insertImagesEnabled]);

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
      clipboardContentRef.current = content;
      const stringifiedClipboard = compressToBase64(
        JSON.stringify({
          type: 'application/tldraw',
          kind: 'content',
          data: content,
        }),
      );

      clipboardWriteSucceededRef.current = (async () => {
        try {
          if (navigator.clipboard?.write) {
            const htmlBlob = new Blob([`<tldraw>${stringifiedClipboard}</tldraw>`], {
              type: 'text/html',
            });

            await navigator.clipboard.write([
              new ClipboardItem({
                'text/html': htmlBlob,
                'text/plain': new Blob([''], { type: 'text/plain' }),
              }),
            ]);
            return true;
          }
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(`<tldraw>${stringifiedClipboard}</tldraw>`);
            return true;
          }
        } catch {
          return false;
        }
        return false;
      })();
    }
  }, [tlEditorRef]);

  const handleKeybindZoom = useCallback((operation) => {
    if (
      !tlEditorRef.current
      || !initialZoomRef.current
      || !whiteboardRef.current
    ) {
      return;
    }

    const MAX_ZOOM_FACTOR = 4; // Represents 400%
    const MIN_ZOOM_FACTOR = isInfiniteWhiteboard ? 0.25 : 1;
    const ZOOM_IN_FACTOR = 0.25;
    const ZOOM_OUT_FACTOR = 0.25;

    // Get the current camera position and zoom level
    const { x: cx, y: cy, z: cz } = tlEditorRef.current.getCamera();

    let currentZoomLevel = cz / initialZoomRef.current;
    if (operation === 'zoomIn') {
      currentZoomLevel = Math.min(currentZoomLevel + ZOOM_IN_FACTOR, MAX_ZOOM_FACTOR);
    } else {
      currentZoomLevel = Math.max(currentZoomLevel - ZOOM_OUT_FACTOR, MIN_ZOOM_FACTOR);
    }

    // Convert zoom level to a percentage for backend
    const zoomPercentage = currentZoomLevel * 100;
    zoomChanger(zoomPercentage);

    // Calculate the new camera zoom factor
    const newCameraZoomFactor = currentZoomLevel * initialZoomRef.current;

    // Calculate the mouse position in canvas space using whiteboardRef
    const rect = whiteboardRef.current?.getBoundingClientRect();
    const centerX = (rect?.width || 0) / 2;
    const centerY = (rect?.height || 0) / 2;
    const canvasMouseX = centerX / cz + cx;
    const canvasMouseY = centerY / cz + cy;

    // Calculate the new camera position to keep the mouse position under the cursor
    const nextCamera = {
      x: cx + (canvasMouseX - cx) * (cz / newCameraZoomFactor - 1),
      y: cy + (canvasMouseY - cy) * (cz / newCameraZoomFactor - 1),
      z: newCameraZoomFactor,
    };

    tlEditorRef.current.setCamera(nextCamera, { duration: 175 });
  }, [isInfiniteWhiteboard, zoomChanger]);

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
    ensureImageAssets(editor, editor.getCurrentPageShapes());
  };

  const showImageUploadError = useCallback((error, fileName) => {
    const uploadError = error instanceof FileUploadError
      ? error : new FileUploadError('unsupported-type');
    notify(uploadErrorMessage(intl, uploadError, fileName), 'warning', 'whiteboard');
  }, [intl]);

  const insertImageFiles = useCallback(async (editor, files, point) => {
    await Promise.all(files.map(async (file) => {
      let insertedImageId;
      let creationFailed = true;
      try {
        const fileType = FILE_TYPES.find(({ mime, extensions }) => (
          file.type ? mime === file.type : extensions.some(
            (extension) => file.name.toLowerCase().endsWith(`.${extension}`),
          )
        ));
        if ((file.type && !isImageFile(file)) || !fileType) {
          throw new FileUploadError('unsupported-type');
        }
        const hasMatchingExtension = fileType.extensions.some(
          (extension) => file.name.toLowerCase().endsWith(`.${extension}`),
        );
        const imageFile = hasMatchingExtension ? file : new File(
          [file],
          `${file.name}.${fileType.extensions[0]}`,
          { type: file.type, lastModified: file.lastModified },
        );
        await createImageShape(
          editor,
          imageFile,
          (image) => uploadImage(image, 'whiteboard'),
          point,
          (shapeId) => {
            insertedImageId = shapeId;
            insertedImageIdsRef.current.add(shapeId);
          },
        );
        creationFailed = false;
      } catch (error) {
        showImageUploadError(error, file.name);
      } finally {
        if (creationFailed && insertedImageId) {
          insertedImageIdsRef.current.delete(insertedImageId);
        }
      }
    }));
  }, [showImageUploadError]);

  const readClipboardContent = async () => {
    if (!navigator.clipboard?.read) return null;
    const items = await navigator.clipboard.read();
    const containsTldraw = await Promise.all(items.map(async (item) => {
      if (!item.types.includes('text/html')) return false;
      return (await (await item.getType('text/html')).text()).includes('<tldraw>');
    }));
    const imageFiles = await Promise.all(items.map(async (item) => {
      const imageType = item.types.find((type) => IMAGE_MIME_TYPES.has(type));
      if (!imageType) return null;
      const extension = FILE_TYPES.find(({ mime }) => mime === imageType)?.extensions[0];
      if (!extension) return null;
      const blob = await item.getType(imageType);
      return new File([blob], `clipboard.${extension}`, { type: imageType });
    }));
    return {
      containsTldraw: containsTldraw.some(Boolean),
      imageFiles: imageFiles.filter(Boolean),
    };
  };

  const handlePaste = useCallback(() => {
    if (isPastingRef.current) {
      return;
    }
    isPastingRef.current = true;

    clearTimeout(pasteTimeoutRef.current);
    pasteTimeoutRef.current = setTimeout(async () => {
      try {
        if (
          insertImagesEnabledRef.current
          && (isPresenterRef.current || hasWBAccessRef.current)
        ) {
          if (pasteEventTextRef.current.includes('<tldraw>') && clipboardContentRef.current) {
            pasteTldrawContent(tlEditorRef.current, clipboardContentRef.current);
            return;
          }

          let clipboardContent = null;
          try {
            clipboardContent = await readClipboardContent();
          } catch {
            // Use the paste event below when clipboard.read is denied.
          }

          if (clipboardContent?.containsTldraw && clipboardContentRef.current) {
            pasteTldrawContent(tlEditorRef.current, clipboardContentRef.current);
            return;
          }

          const imageFiles = clipboardContent?.imageFiles.length > 0
            ? clipboardContent.imageFiles : pasteEventFilesRef.current;
          if (imageFiles.length > 0) {
            await insertImageFiles(tlEditorRef.current, imageFiles);
            return;
          }

          if (!(await clipboardWriteSucceededRef.current) && clipboardContentRef.current) {
            pasteTldrawContent(tlEditorRef.current, clipboardContentRef.current);
            return;
          }
        } else if (clipboardContentRef.current) {
          pasteTldrawContent(tlEditorRef.current, clipboardContentRef.current);
          return;
        }

        const text = pasteEventTextRef.current || await navigator.clipboard.readText();
        const match = text.match(/<tldraw>(.*)<\/tldraw>/);
        if (match && match[1]) {
          const content = JSON.parse(decompressFromBase64(match[1]));
          pasteTldrawContent(tlEditorRef.current, content);
        }
      } catch {
        // The clipboard may contain content unsupported by the whiteboard.
      } finally {
        pasteEventFilesRef.current = [];
        pasteEventTextRef.current = '';
        isPastingRef.current = false;
      }
    }, 100);
  }, [insertImageFiles, tlEditorRef]);

  const capturePasteEvent = useCallback((event) => {
    if (!isPastingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    pasteEventFilesRef.current = [...(event.clipboardData?.files || [])].filter(
      (file) => !file.type || isImageFile(file),
    );
    pasteEventTextRef.current = event.clipboardData?.getData('text/html')
      || event.clipboardData?.getData('text/plain');
  }, []);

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
          const editor = tlEditorRef.current;
          tlEditorRef.current?.flipShapes(
            editor?.getSelectedShapes().filter((shape) => !hasValidImageShape(editor, [shape])),
            'horizontal',
          );
        },
        v: () => {
          const editor = tlEditorRef.current;
          tlEditorRef.current?.flipShapes(
            editor?.getSelectedShapes().filter((shape) => !hasValidImageShape(editor, [shape])),
            'vertical',
          );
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
          const selectionBounds = tlEditorRef.current?.getSelectionPageBounds();
          const selectionAspectRatio = selectionBounds.w / selectionBounds.h;
          const presentationAreaAspectRatio = presentationWidth / presentationHeight;

          let baseZoomToFitIn;

          if (
            selectionAspectRatio > presentationAreaAspectRatio
            || (fitToWidthRef.current && isPresenterRef.current)
          ) {
            baseZoomToFitIn = presentationWidth / selectionBounds.w;
          } else {
            baseZoomToFitIn = presentationHeight / selectionBounds.h;
          }

          const adjustedBaseZoomToFitIn = (Math.max(baseZoomToFitIn, initialZoomRef.current)) / initialZoomRef.current;
          const zoomPercentage = adjustedBaseZoomToFitIn * 100;
          zoomChanger(zoomPercentage);

          const nextCamera = {
            x: selectionBounds.x,
            y: selectionBounds.y,
            z: adjustedBaseZoomToFitIn,
          };

          tlEditorRef.current.setCamera(nextCamera, { duration: 175 });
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

      if (event.shiftKey && key.toLowerCase() === 'c' && insertImagesEnabledRef.current) {
        const copyShapes = getCopyAsSvgShapes(tlEditorRef.current);
        if (hasValidImageShape(tlEditorRef.current, copyShapes)) {
          event.preventDefault();
          event.stopPropagation();
          copySelectionAsSvg(tlEditorRef.current, copyShapes);
          return;
        }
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
          if (!isPastingRef.current) {
            handlePaste();
          }
        },
        '+': handleKeybindZoom.bind(null, 'zoomIn'),
        '-': handleKeybindZoom.bind(null, 'zoomOut'),
        '=': handleKeybindZoom.bind(null, 'zoomIn'),
        add: handleKeybindZoom.bind(null, 'zoomIn'),
        subtract: handleKeybindZoom.bind(null, 'zoomOut'),
      };

      if (ctrlKeyMap[key]) {
        if (
          key !== 'v'
          || !insertImagesEnabledRef.current
          || (!isPresenterRef.current && !hasWBAccessRef.current)
        ) {
          event.preventDefault();
          event.stopPropagation();
        }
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
    isInfiniteWhiteboard, zoomChanger, presentationHeight, presentationWidth,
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
      whiteboardRef.current.addEventListener('paste', capturePasteEvent, {
        capture: true,
      });
    }

    return () => {
      whiteboardRef.current?.removeEventListener('keydown', handleKeyDown, {
        capture: true,
      });
      whiteboardRef.current?.removeEventListener('paste', capturePasteEvent, {
        capture: true,
      });
    };
  }, [whiteboardRef.current, handleKeyDown, capturePasteEvent]);

  const language = React.useMemo(() => mapLanguage(locale?.toLowerCase() || 'en'), [locale]);

  const updateCursorPosition = useCursor(
    publishCursorUpdate,
    whiteboardIdRef.current,
  );

  const setCamera = (zoom, x = 0, y = 0) => {
    if (tlEditorRef.current) {
      tlEditorRef.current.setCamera({ x, y, z: zoom }, { duration: 175 });
    }
  };

  const setPageCamera = (pageId, camera) => {
    const editor = tlEditorRef.current;
    const cameraId = `camera:${pageId}`;
    const currentCamera = editor?.store.get(cameraId);
    if (!editor || !currentCamera) return;

    editor.store.mergeRemoteChanges(() => {
      // Apply the target zoom before the offsets. The pan-bound hook calculates
      // its limits from the current zoom, so a single write can clamp valid
      // offsets using the previous page's viewport.
      editor.store.put([{ ...currentCamera, z: camera.z }]);
      editor.store.put([{ ...currentCamera, ...camera }]);
    });
  };

  const getPendingPageRestore = () => {
    const pending = pendingPageRestoreRef.current;
    return pending && pending.pageId === String(curPageIdRef.current) ? pending : null;
  };

  const calculateZoomValue = (localWidth, localHeight) => {
    const calcedZoom = fitToWidth
      ? presentationAreaWidth / localWidth
      : Math.min(
        presentationAreaWidth / localWidth,
        presentationAreaHeight / localHeight,
      );

    return calcedZoom === 0 || calcedZoom === Infinity || Number.isNaN(calcedZoom)
      ? HUNDRED_PERCENT
      : calcedZoom;
  };

  // Ref keeps store listeners and RAF callbacks pointing at the latest closure (avoids stale presentationAreaWidth/Height).
  calculateZoomValueRef.current = calculateZoomValue;

  const getContainerDimensions = () => {
    const container = document.querySelector('[data-test="presentationContainer"]');
    const innerWrapper = document.getElementById('presentationInnerWrapper');
    const containerWidth = container ? container.offsetWidth : 0;
    const innerWrapperWidth = innerWrapper ? innerWrapper.offsetWidth : 0;
    const widthGap = Math.max(containerWidth - innerWrapperWidth, 0);
    return { containerWidth, innerWrapperWidth, widthGap };
  };

  const coreCameraLogic = ({
    baseZoom,
    xOffset,
    yOffset,
    description,
  }) => {
    const throwIfInvalid = (value, desc) => {
      if (!Number.isFinite(value)) {
        throw new Error(`Invalid ${desc}: ${value}`);
      }
    };

    throwIfInvalid(baseZoom, `baseZoom ${description}`);
    throwIfInvalid(xOffset, `camera.x ${description}`);
    throwIfInvalid(yOffset, `camera.y ${description}`);

    const camera = tlEditorRef.current.getCamera();
    if (!curPageIdRef.current) {
      throw new Error(`No current page ${description}`);
    }

    const updatedCurrentCam = {
      ...camera,
      x: xOffset,
      y: yOffset,
      z: baseZoom,
    };

    tlEditorRef.current.store.put([updatedCurrentCam]);
  };

  const calculateZoomWithGapValue = (
    localWidth,
    localHeight,
    widthAdjustment = 0,
  ) => {
    const presentationWidthLocal = Math.max(presentationAreaWidth - widthAdjustment, 0);
    const calcedZoom = (fitToWidth
      ? presentationWidthLocal / localWidth
      : Math.min(
        presentationWidthLocal / localWidth,
        presentationAreaHeight / localHeight,
      ));
    return calcedZoom === 0 || calcedZoom === Infinity || Number.isNaN(calcedZoom)
      ? calculateZoomValue(localWidth, localHeight) // Fallback to no gap base zoom
      : calcedZoom;
  };

  calculateZoomWithGapValueRef.current = calculateZoomWithGapValue;

  // updateCursorZoom is a plain function (not useCallback) so it always closes
  // over fresh presentationAreaWidth/presentationAreaHeight/fitToWidth each render.
  // updateCursorZoomRef.current keeps the store.listen closure pointed at the latest version.
  const updateCursorZoom = () => {
    const page = currentPresentationPageRef.current;
    const editor = tlEditorRef.current;

    if (!page || !(page.scaledWidth > 0) || !(page.scaledHeight > 0)) return;

    const rawInitialZoom = initialZoomRef.current;
    if (!(rawInitialZoom > 0)) return;

    const rawCameraZ = editor?.getCamera()?.z;
    if (!Number.isFinite(rawCameraZ) || rawCameraZ <= 0) return;

    const newSlideZoom = rawCameraZ / rawInitialZoom;
    const newContainerZoom = calculateZoomValue(page.scaledWidth, page.scaledHeight);

    if (!Number.isFinite(newSlideZoom) || !Number.isFinite(newContainerZoom)) return;

    setCursorZoom((prev) =>
      prev.slideZoom === newSlideZoom && prev.containerZoom === newContainerZoom
        ? prev
        : { slideZoom: newSlideZoom, containerZoom: newContainerZoom },
    );
  };
  updateCursorZoomRef.current = updateCursorZoom;

  const adjustCameraOnMount = (includeViewerLogic = true) => {
    try {
      if (presenterChanged) {
        localStorage.removeItem('initialViewBoxWidth');
        localStorage.removeItem('initialViewBoxHeight');
      }

      const storedWidth = localStorage.getItem('initialViewBoxWidth');
      const storedHeight = localStorage.getItem('initialViewBoxHeight');

      const throwIfInvalid = (val, desc) => {
        if (!Number.isFinite(val)) {
          throw new Error(`Invalid ${desc}: ${val}`);
        }
      };

      if (storedWidth && storedHeight) {
        const parsedWidth = parseFloat(storedWidth);
        const parsedHeight = parseFloat(storedHeight);
        throwIfInvalid(parsedWidth, 'stored initialViewBoxWidth');
        throwIfInvalid(parsedHeight, 'stored initialViewBoxHeight');

        initialViewBoxWidthRef.current = parsedWidth;
        initialViewBoxHeightRef.current = parsedHeight;
      } else {
        const currentPage = currentPresentationPageRef.current || {};
        const {
          scaledWidth, scaledHeight, scaledViewBoxWidth, scaledViewBoxHeight,
        } = currentPage;

        if (scaledViewBoxWidth === 0 || scaledViewBoxHeight === 0) {
          throw new Error(
            `scaledViewBoxWidth or scaledViewBoxHeight is zero:
            ${scaledViewBoxWidth}, ${scaledViewBoxHeight}`,
          );
        }

        const currentZoomLevel = scaledWidth / scaledViewBoxWidth;
        throwIfInvalid(currentZoomLevel, 'currentZoomLevel');

        const calculatedWidth = currentZoomLevel !== 1
          ? scaledWidth / currentZoomLevel
          : scaledWidth;
        const calculatedHeight = currentZoomLevel !== 1
          ? scaledHeight / currentZoomLevel
          : scaledHeight;

        throwIfInvalid(calculatedWidth, 'calculatedWidth');
        throwIfInvalid(calculatedHeight, 'calculatedHeight');

        initialViewBoxWidthRef.current = calculatedWidth;
        initialViewBoxHeightRef.current = calculatedHeight;

        try {
          localStorage.setItem('initialViewBoxWidth', calculatedWidth.toString());
          localStorage.setItem('initialViewBoxHeight', calculatedHeight.toString());
        } catch (error) {
          logger.warn(
            { logCode: 'InitialViewBoxStorage' },
            `Failed to store viewbox dimensions: ${error}`,
          );
        }
      }

      const {
        scaledWidth,
        scaledHeight,
        scaledViewBoxWidth,
        scaledViewBoxHeight,
        xOffset,
        yOffset,
      } = currentPresentationPageRef.current || {};

      if (
        presentationAreaHeight > 0
        && presentationAreaWidth > 0
        && scaledWidth > 0
        && scaledHeight > 0
        && tlEditorRef.current
      ) {
        // A wheel pan still animating would overwrite the camera written below.
        tlEditorRef.current.stopCameraAnimation();
        let baseZoom = calculateZoomValueRef.current(scaledWidth, scaledHeight);
        throwIfInvalid(baseZoom, 'baseZoom');

        if (isPresenterRef.current) {
          const { widthGap } = getContainerDimensions();

          if (widthGap > 0) {
            const zoomWithGap = calculateZoomWithGapValueRef.current(scaledWidth, scaledHeight, widthGap);
            throwIfInvalid(zoomWithGap, 'zoomWithGap');
            baseZoom = zoomWithGap;
          }

          // The server offsets belong to the page's zoomed view, so pair them with its
          // toolbar zoom. A mount can run more than once for the same editor; every run
          // must write the same camera.
          const pendingRestore = getPendingPageRestore();
          const pageZoom = pendingRestore?.zoom ?? (zoomValueRef.current || HUNDRED_PERCENT);
          // At 100% keep baseZoom as is: the multiplication can move it by one ulp, which
          // is enough to fire a camera change the mount never used to produce.
          const presenterZoom = pageZoom === HUNDRED_PERCENT
            ? baseZoom
            : (baseZoom * pageZoom) / HUNDRED_PERCENT;
          if (pendingRestore) {
            setPageCamera(`page:${curPageIdRef.current}`, {
              x: pendingRestore.x,
              y: pendingRestore.y,
              z: presenterZoom,
            });
          } else {
            coreCameraLogic({
              baseZoom: presenterZoom,
              xOffset,
              yOffset,
              description: '(presenter)',
            });
          }
        } else if (includeViewerLogic) {
          // Viewer logic
          baseZoom = calculateZoomValueRef.current(scaledViewBoxWidth, scaledViewBoxHeight);
          coreCameraLogic({
            baseZoom,
            xOffset,
            yOffset,
            description: '(viewer)',
          });
        }

        // coreCameraLogic calls store.put which schedules _flushHistory via
        // throttledRaf — the user-source listener fires ASYNCHRONOUSLY in the
        // next animation frame, AFTER this function returns. If we set
        // isMountedRef.current = true here, the async listener sees it as true
        // and overwrites the stored zoom ratio with fit-zoom (ratio=1.0).
        // Double-rAF guarantees we only become "mounted" after that flush fires.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            isMountedRef.current = true;
          });
        });
      }
    } catch (error) {
      logger.error({ logCode: 'AdjustCameraOnMount' }, `Failed to store viewbox: ${error}`);
      throw error;
    } finally {
      pendingPageRestoreRef.current = null;
    }
  };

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

  const pollUntilMounted = (
    onReady,
    onFail,
    ref = null,
    options = { maxTries: 240 },
    currentTry = 0,
  ) => {
    const _ref = ref;
    if (isMountedRef.current) {
      onReady();
    } else if (currentTry <= options.maxTries) {
      const frameId = requestAnimationFrame(() => {
        pollUntilMounted(onReady, onFail, ref, options, currentTry + 1);
      });
      if (_ref) {
        _ref.current = frameId;
      }
    } else {
      onFail();
    }
  };

  const handleTldrawMount = (editor) => {
    if (typeof editor.history.setMaxStackSize === 'function') {
      editor.history.setMaxStackSize(window.meetingClientSettings.public.whiteboard.maxHistoryStackSize);
    } else {
      logger.warn({ logCode: 'SetMaxStackSize' }, 'Failed to set max history stack size - feature not available');
    }

    tlEditorRef.current = editor;
    setTldrawAPI(editor);
    setEditor(editor);

    const imageShapeUtil = editor.getShapeUtil('image');
    imageShapeUtil.canCrop = () => false;

    const defaultFilesHandler = editor.externalContentHandlers.files;
    editor.registerExternalContentHandler('files', async ({ point, files, ...content }) => {
      if (
        insertImagesEnabledRef.current
        && (isPresenterRef.current || hasWBAccessRef.current)
      ) {
        await insertImageFiles(editor, files, point);
      } else if (!insertImagesEnabledRef.current) {
        await defaultFilesHandler?.({
          ...content,
          type: 'files',
          point,
          files,
        });
      } else {
        notifyNotAllowedChange(intl);
      }
    });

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
      const { presenter, isModerator, userId } = currentUserRef.current;
      const isOwn = userId && shape.meta?.createdBy === userId;
      const hasPermission = isOwn || presenter || isModerator;
      return source === 'user' ? hasPermission : true;
    });

    editor.store.listen(
      (entry) => {
        const { changes } = entry;
        const added = Object.fromEntries(
          Object.entries(changes.added).filter(([, record]) => record.typeName === 'shape'),
        );
        const updated = Object.fromEntries(
          Object.entries(changes.updated).filter(([, pair]) => pair[1].typeName === 'shape'),
        );
        const removed = Object.fromEntries(
          Object.entries(changes.removed).filter(([, record]) => record.typeName === 'shape'),
        );

        const addedCount = Object.keys(added).length;
        const localShapes = editor.getCurrentPageShapes();
        const filteredShapes = localShapes?.filter((item) => item?.index !== 'a0') || [];
        const shapeNumberExceeded = filteredShapes
          .length + addedCount - 1 > maxNumberOfAnnotations;
        const invalidShapeType = Object.keys(added).find((id) => {
          const shape = added[id];
          return !isValidShapeType(shape, insertImagesEnabledRef.current)
            || (shape.type === 'image' && !isValidImageShape(shape));
        });

        if (addedCount > 0 && (shapeNumberExceeded || invalidShapeType)) {
          Object.keys(added).forEach((id) => insertedImageIdsRef.current.delete(id));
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
            if (insertedImageIdsRef.current.delete(updatedRecord.id)) {
              persistShapeWrapper(
                updatedRecord,
                whiteboardIdRef.current,
                isModeratorRef.current,
              );
            } else {
              shapeBatchRef.current[updatedRecord.id] = updatedRecord;
            }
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

          const diff = getDifferences(prevShapesRef.current[record?.id], updatedRecord);
          if (diff) {
            diff.id = record.id;
            shapeBatchRef.current[updatedRecord.id] = diff;
          } else {
            shapeBatchRef.current[updatedRecord.id] = updatedRecord;
          }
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

        const camKey = `camera:page:${curPageIdRef.current}`;
        const { [camKey]: cameras } = updated;

        if (cameras) {
          const [prevCam, nextCam] = cameras;
          const panned = prevCam.x !== nextCam.x || prevCam.y !== nextCam.y;

          const zoomed = prevCam.z !== nextCam.z;
          if (isPresenterRef.current && (panned || zoomed) && isMountedRef.current) {
            let baseZ = calculateZoomValueRef.current?.(
              currentPresentationPageRef.current?.scaledWidth,
              currentPresentationPageRef.current?.scaledHeight,
            );
            // nextCam belongs to tldraw's canvas, which follows a layout change later than these
            // props: while the two are more than a pixel apart, use that canvas's fit zoom.
            const slideWidth = currentPresentationPageRef.current?.scaledWidth;
            const canvasWidth = editor.getViewportScreenBounds().width;
            if (slideWidth > 0 && Math.abs(canvasWidth - baseZ * slideWidth) > 1) {
              baseZ = canvasWidth / slideWidth;
            }
            if (baseZ > 0) {
              const pageKey = `${presentationIdRef.current}_${curPageIdRef.current}`;
              pageActualZoomRatioRef.current[pageKey] = nextCam.z / baseZ;
            }
          }

          if ((panned || (zoomed || fitToWidthRef.current)) && isPresenterRef.current) {
            const viewedRegionW = SlideCalcUtil.calcViewedRegionWidth(
              editor?.getViewportPageBounds()?.w,
              currentPresentationPageRef.current?.scaledWidth,
            );
            const viewedRegionH = SlideCalcUtil.calcViewedRegionHeight(
              editor?.getViewportPageBounds()?.h,
              currentPresentationPageRef.current?.scaledHeight,
            );
            const tlCamPercent = Math.round(
              (nextCam.z / (initialZoomRef.current || 1)) * 100,
            );

            if (tlCamPercent !== zoomValueRef.current) {
              hasZoomSyncedRef.current = false;
            }

            // Wheel and touch gestures move the camera directly; zoomChanger follows it.
            if (isWheelZoomRef.current || isTouchZoomRef.current) {
              zoomSlide(
                viewedRegionW, viewedRegionH, nextCam.x, nextCam.y,
                currentPresentationPageRef.current,
              );
              return;
            }

            if (
              tlCamPercent === zoomValueRef.current
              && (!hasZoomSyncedRef.current || (hasZoomSyncedRef.current && panned))
              && isMountedRef.current
            ) {
              hasZoomSyncedRef.current = true;

              zoomSlide(
                viewedRegionW, viewedRegionH, nextCam.x, nextCam.y,
                currentPresentationPageRef.current,
              );
            }
          }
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

    // Capture camera changes from ALL sources (incl. 'api' from setCamera calls
    // that sync the viewer's camera to the presenter's zoom level).
    // No scope filter: camera records may not be in the 'document' scope in this
    // tldraw version, so omitting scope ensures the listener always fires.
    editor.store.listen(
      ({ changes, source }) => {
        const camKey = `camera:page:${curPageIdRef.current}`;
        if (changes?.updated?.[camKey]) {
          if (source === 'api' && isPresenterRef.current && isMountedRef.current) {
            const [, nextCam] = changes.updated[camKey];
            const baseZ = calculateZoomValueRef.current?.(
              currentPresentationPageRef.current?.scaledWidth,
              currentPresentationPageRef.current?.scaledHeight,
            );
            if (baseZ > 0) {
              const pKey = `${presentationIdRef.current}_${curPageIdRef.current}`;
              pageActualZoomRatioRef.current[pKey] = nextCam.z / baseZ;
            }
          }
          updateCursorZoomRef.current?.();
        }
      },
    );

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
              && isValidShapeType(shape, insertImagesEnabledRef.current)
              && (shape.type !== 'image' || isValidImageShape(shape));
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
      ensureImageAssets(editor, remoteShapesArray);

      // eslint-disable-next-line no-param-reassign
      editor.store.onBeforeChange = (prev, next, source) => {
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

        // Get viewport dimensions and bounds
        let viewportWidth;
        let viewportHeight;

        if (isPresenterRef.current) {
          // The viewport of the camera being written, not of the current one: with the
          // current zoom, a zoom step that starts at 100% would be pushed back to (0, 0).
          const { w, h } = editor.getViewportScreenBounds();
          const zoom = next?.typeName === CAMERA_TYPE && next.z > 0 ? next.z : editor.getCamera().z;
          viewportWidth = w / zoom;
          viewportHeight = h / zoom;
        } else {
          viewportWidth = currentPresentationPageRef.current?.scaledViewBoxWidth;
          viewportHeight = currentPresentationPageRef.current?.scaledViewBoxHeight;
        }

        const zoomed = next?.id?.includes('camera') && prev.z !== next.z;
        const currentPage = currentPresentationPageRef.current;

        // Prevent pinch zoom outside allowed range
        if (
          zoomed
          && source === 'user'
          && isPresenterRef.current
          && isTouchZoomRef.current
          && currentPage
          && Number.isFinite(currentPage.scaledWidth)
          && currentPage.scaledWidth > 0
          && Number.isFinite(currentPage.scaledHeight)
          && currentPage.scaledHeight > 0
        ) {
          // The same 100 % as the touch handler and the wheel, or the gate would reject
          // their writes at the bounds.
          let baseZoom = initialZoomRef.current;

          if (!(baseZoom > 0)) {
            const { widthGap } = getContainerDimensions();

            baseZoom = calculateZoomValueRef.current(
              currentPage.scaledWidth,
              currentPage.scaledHeight,
            );

            if (widthGap > 0) {
              baseZoom = calculateZoomWithGapValueRef.current(
                currentPage.scaledWidth,
                currentPage.scaledHeight,
                widthGap,
              );
            }
          }

          if (Number.isFinite(baseZoom) && baseZoom > 0) {
            const minimumZoom = currentPage.infiniteWhiteboard
              ? baseZoom * 0.25
              : baseZoom;

            const maximumZoom = baseZoom * 4;

            if (next.z < minimumZoom || next.z > maximumZoom) {
              return prev;
            }
          }
        }

        const presentationWidthLocal = currentPresentationPageRef.current?.scaledWidth || 0;
        const presentationHeightLocal = currentPresentationPageRef.current?.scaledHeight || 0;

        // Adjust camera position to ensure it stays within bounds
        const panned = next?.id?.includes('camera') && (prev.x !== next.x || prev.y !== next.y);
        if (panned && !currentPresentationPageRef.current?.infiniteWhiteboard) {
          // Horizontal bounds check
          if (next.x > 0) {
            newNext.x = 0;
          } else if (next.x < -(presentationWidthLocal - viewportWidth)) {
            newNext.x = -(presentationWidthLocal - viewportWidth);
          }

          // Vertical bounds check
          if (next.y > 0) {
            newNext.y = 0;
          } else if (next.y < -(presentationHeightLocal - viewportHeight)) {
            newNext.y = -(presentationHeightLocal - viewportHeight);
          }
        }

        return newNext;
      };

      // eslint-disable-next-line no-param-reassign
      editor.store.onAfterChange = (prev, next) => {
        if (next.selectedShapeIds) {
          const selectedShapes = editor.getSelectedShapes();
          setImageSelected(
            hasValidImageShape(editor, selectedShapes)
            || selectedShapes.some((shape) => shape.type === 'image'),
          );
        }
        if (next.selectedShapeIds && next.selectedShapeIds?.some((id) => id.includes('shape:BG'))) {
          bgSelectedRef.current = true;
        } else if ((next.selectedShapeIds && !next.selectedShapeIds?.some((id) => id.includes('shape:BG')))) {
          bgSelectedRef.current = false;
        }
      };

      setInitialWhiteboardTool(editor, toolbarSavedState);
    }

    pollInnerWrapperDimensionsUntilStable(() => {
      adjustCameraOnMount(!isPresenterRef.current);
    });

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

  const syncCameraOnPresenterZoom = (pageZoom = zoomValueRef.current) => {
    if (
      !tlEditorRef.current
      || !curPageIdRef.current
      || !currentPresentationPageRef.current
    ) {
      return;
    }

    let zoomLevelForReset;
    if (fitToWidthRef.current || !initialZoomRef.current) {
      zoomLevelForReset = calculateZoomValue(
        currentPresentationPageRef.current.scaledWidth,
        currentPresentationPageRef.current.scaledHeight,
      );
    } else {
      zoomLevelForReset = initialZoomRef.current;
    }

    const { widthGap } = getContainerDimensions();

    if (widthGap > 0) {
      zoomLevelForReset = calculateZoomWithGapValue(
        currentPresentationPageRef.current.scaledWidth,
        currentPresentationPageRef.current.scaledHeight,
        widthGap,
      );
    }

    const zoomCamera = (zoomLevelForReset * pageZoom) / HUNDRED_PERCENT;
    const slideShape = tlEditorRef.current.getShape(`shape:BG-${curPageIdRef.current}`);
    const camera = tlEditorRef.current.getCamera();
    const viewportScreenBounds = tlEditorRef.current.getViewportScreenBounds();
    const viewportWidth = viewportScreenBounds.width;
    const viewportHeight = viewportScreenBounds.height;
    let newCamera;
    const pageJustChanged = pageJustChangedRef.current;
    if (pageJustChanged) pageJustChangedRef.current = false;

    if (slideShape) {
      const prevZoomCamera = camera.z;
      const prevCenteredCameraX = -slideShape.x
        + (viewportWidth - slideShape.props.w * prevZoomCamera) / (2 * prevZoomCamera);
      const prevCenteredCameraY = -slideShape.y
        + (viewportHeight - slideShape.props.h * prevZoomCamera) / (2 * prevZoomCamera);

      const panningOffsetX = pageJustChanged ? 0 : (camera.x - prevCenteredCameraX);
      const panningOffsetY = pageJustChanged ? 0 : (camera.y - prevCenteredCameraY);

      const centeredCameraX = -slideShape.x
        + (viewportWidth - slideShape.props.w * zoomCamera) / (2 * zoomCamera);
      const centeredCameraY = -slideShape.y
        + (viewportHeight - slideShape.props.h * zoomCamera) / (2 * zoomCamera);

      // A page change always restores that page's server-backed position. This
      // includes fit-to-width, whose toolbar zoom is intentionally 100%.
      if (pageJustChanged) {
        newCamera = {
          x: currentPresentationPageRef.current.xOffset,
          y: currentPresentationPageRef.current.yOffset,
          z: zoomCamera,
        };
      } else {
        newCamera = {
          x: centeredCameraX + panningOffsetX,
          y: centeredCameraY + panningOffsetY,
          z: zoomCamera,
        };
      }
    } else {
      newCamera = {
        x: camera.x + ((viewportWidth / 2) / camera.z - (viewportWidth / 2) / zoomCamera),
        y: camera.y + ((viewportHeight / 2) / camera.z - (viewportHeight / 2) / zoomCamera),
        z: zoomCamera,
      };
    }

    if (newCamera) {
      if (pageJustChanged) {
        setPageCamera(`page:${curPageIdRef.current}`, newCamera);
      } else {
        tlEditorRef.current.setCamera(newCamera, { duration: 175 });
      }
    }
  };

  const syncCameraWithPresentationArea = () => {
    if (
      !tlEditorRef.current
      || !currentPresentationPageRef.current
      || presentationAreaWidth <= 0
      || presentationAreaHeight <= 0
      // The remounted editor's mount restores this page; a sync now would write and
      // publish a camera that the restore replaces.
      || getPendingPageRestore()
    ) {
      return;
    }

    const currentZoom = zoomValueRef.current || HUNDRED_PERCENT;
    const {
      scaledWidth,
      scaledHeight,
      scaledViewBoxWidth,
      scaledViewBoxHeight,
    } = currentPresentationPageRef.current || {};

    if (scaledWidth <= 0 || scaledHeight <= 0) {
      return;
    }

    const baseZoom = calculateZoomValue(scaledWidth, scaledHeight);

    // Use the actual stored zoom ratio for this page if available (preserves wheel zoom
    // across slide switches). The ratio is zoom-level-independent so it scales correctly
    // on resize. Fall back to toolbar zoom for first-visit or untracked pages.
    const pageKey = `${presentationIdRef.current}_${curPageIdRef.current}`;
    const storedZoomRatio = pageActualZoomRatioRef.current[pageKey];
    let adjustedZoom = storedZoomRatio !== undefined
      ? storedZoomRatio * baseZoom
      : (baseZoom * currentZoom) / HUNDRED_PERCENT;

    if (isPresenter) {
      const {
        widthGap,
      } = getContainerDimensions();

      if (widthGap > 0 && storedZoomRatio === undefined) {
        const gapZoom = (
          calculateZoomWithGapValue(
            scaledWidth,
            scaledHeight,
            widthGap,
          ) || HUNDRED_PERCENT
        );
        adjustedZoom = (gapZoom * currentZoom) / HUNDRED_PERCENT;
      }

      const camera = tlEditorRef.current.getCamera();
      const newZ = adjustedZoom;

      const updatedCurrentCam = {
        ...camera,
        z: newZ,
      };
      tlEditorRef.current.store.mergeRemoteChanges(() => {
        tlEditorRef.current.store.put([updatedCurrentCam]);
      });

      // Remote camera updates do not trigger the user-source listener,
      // so publish the final settled presenter view explicitly.
      if (fitToWidthRef.current) {
        requestAnimationFrame(() => {
          const viewportPageBounds = tlEditorRef.current?.getViewportPageBounds();
          if (!viewportPageBounds?.w || !viewportPageBounds?.h) {
            return;
          }

          const settledCamera = tlEditorRef.current?.getCamera();
          if (!settledCamera) {
            return;
          }
          const settledX = settledCamera.x;
          const settledY = settledCamera.y;

          const viewedRegionW = SlideCalcUtil.calcViewedRegionWidth(
            viewportPageBounds.w,
            currentPresentationPageRef.current?.scaledWidth,
          );
          const viewedRegionH = SlideCalcUtil.calcViewedRegionHeight(
            viewportPageBounds.h,
            currentPresentationPageRef.current?.scaledHeight,
          );

          const forcedView = {
            pageId: curPageIdRef.current,
            w: Number(viewedRegionW.toFixed(6)),
            h: Number(viewedRegionH.toFixed(6)),
            x: Number(settledX.toFixed(6)),
            y: Number(settledY.toFixed(6)),
          };

          if (isEqual(lastForcedViewRef.current, forcedView)) {
            return;
          }

          lastForcedViewRef.current = forcedView;
          zoomSlide(
            viewedRegionW,
            viewedRegionH,
            settledX,
            settledY,
            currentPresentationPageRef.current,
          );
        });
      }
    } else {
      const newZoom = calculateZoomValue(
        scaledViewBoxWidth,
        scaledViewBoxHeight,
      );
      const camera = tlEditorRef.current.getCamera();
      const updatedCurrentCam = {
        ...camera,
        z: newZoom,
      };
      tlEditorRef.current.store.put([updatedCurrentCam]);
    }
  };

  useMouseEvents(
    {
      whiteboardRef, tlEditorRef, isWheelZoomRef, isTouchZoomRef, initialZoomRef, isPresenterRef,
    },
    {
      hasWBAccess: hasWBAccessRef.current,
      whiteboardToolbarAutoHide,
      animations,
      updateCursorPosition,
      toggleToolsAnimations,
      currentPresentationPage,
      zoomChanger,
      setIsMouseDown,
      setIsWheelZoom,
      setWheelZoomTimeout,
      isInfiniteWhiteboard,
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
        zoomChanger(HUNDRED_PERCENT);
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

  React.useEffect(() => {
    pendingPageRestoreRef.current = null;
  }, [isPresenter]);

  React.useEffect(() => {
    zoomValueRef.current = zoomValue;
    setPageZoomMap((prev) => ({
      ...prev,
      [`${presentationIdRef.current}_${curPageIdRef.current}`]: zoomValue,
    }));

    if (pageChanged) {
      // On first mount, usePrevious returns undefined, causing a false-positive
      // pageChanged that would call zoomChanger(100) from an empty pageZoomMap
      // (cleared on unmount). Guard against it to preserve the toolbar zoom value
      // after a minimize → restore cycle.
      if (prevCurPageId === undefined) {
        pendingPageRestoreRef.current = null;
        prevZoomValueRef.current = zoomValue;
        return;
      }
      const storedZoom = pageZoomMap[`${presentationIdRef.current}_${curPageIdRef.current}`] || HUNDRED_PERCENT;
      incomingPageZoomRef.current = storedZoom;
      // The editor is keyed by fitToWidth, so a page change that flips it mounts a new
      // editor and the restore in applyPageSwap lands on the discarded one. The new
      // editor's mount (adjustCameraOnMount) restores the page instead.
      const remountsEditor = isPresenter
        && prevFitToWidth !== undefined
        && prevFitToWidth !== fitToWidth;
      pendingPageRestoreRef.current = remountsEditor
        ? {
          pageId: String(curPageId),
          zoom: storedZoom,
          x: currentPresentationPage?.xOffset ?? 0,
          y: currentPresentationPage?.yOffset ?? 0,
        }
        : null;
      zoomChanger(storedZoom);
      pageJustChangedRef.current = true;
      // Keep the outgoing page's value: the incoming zoom arrives through zoomChanger and
      // must still count as a change.
      prevZoomValueRef.current = zoomValue;
      return;
    }

    if (
      tlEditorRef.current
      && curPageIdRef.current
      && currentPresentationPage
      && isPresenter
      && !isWheelZoomRef.current
      && !isTouchZoomRef.current
    ) {
      if (!isMounting && prevZoomValueRef.current !== zoomValue) {
        // The presenter zoomed before the remounted editor restored the page: that zoom
        // wins, so the regular sync and mount take over from the restore.
        if (getPendingPageRestore() && getPendingPageRestore().zoom !== zoomValue) {
          pendingPageRestoreRef.current = null;
        }
        // A page restore owns this zoom change: either the swap already applied it, or a
        // remounted editor will apply it on mount.
        if (suppressNextZoomSyncRef.current || getPendingPageRestore()) {
          suppressNextZoomSyncRef.current = false;
        } else {
          syncCameraOnPresenterZoom();
        }
      }
    }
    prevZoomValueRef.current = zoomValue;
  }, [zoomValue, pageChanged, tlEditorRef.current]);

  React.useEffect(() => {
    if (prevFitToWidth !== undefined
      && prevFitToWidth !== fitToWidth
      && isPresenter
      && !pageChanged) {
      zoomChanger(HUNDRED_PERCENT);
      zoomSlide(HUNDRED_PERCENT, HUNDRED_PERCENT, 0, 0);
    }
  }, [fitToWidth, prevFitToWidth, isPresenter, zoomChanger, zoomSlide]);

  React.useEffect(() => {
    debouncedSetInitialZoom();
  }, [
    presentationAreaWidth,
    presentationAreaHeight,
    presentationWidth,
    presentationHeight,
    isPresenter,
    presentationId,
    fitToWidth,
    layoutChanged,
    pageChanged,
  ]);

  React.useEffect(() => {
    if (isMountedPollingFrameRef.current !== null) {
      cancelAnimationFrame(isMountedPollingFrameRef.current);
    }
    isMountedPollingFrameRef.current = requestAnimationFrame(() => {
      pollUntilMounted(() => {
        if (innerWrapperPollingFrameRef.current !== null) {
          cancelAnimationFrame(innerWrapperPollingFrameRef.current);
        }
        innerWrapperPollingFrameRef.current = requestAnimationFrame(() => {
          pollInnerWrapperDimensionsUntilStable(() => {
            syncCameraWithPresentationArea();
          }, {
            maxTries: 120,
            stabilityFrames: 35,
          }, innerWrapperPollingFrameRef);
        });
      }, () => {
        logger.warn(
          { logCode: 'pollUntilMounted' },
          'Failed to wait for component to be mounted',
        );
      }, isMountedPollingFrameRef);
    });
  }, [presentationHeight, presentationWidth, presentationAreaHeight, presentationAreaWidth, curPageId, presentationId]);

  React.useEffect(() => {
    if (!isPresenter
      && !viewerCanPan
      && tlEditorRef.current
      && initialViewBoxWidthRef.current
      && initialViewBoxHeightRef.current
      && currentPresentationPage
      && !pageChanged
    ) {
      const newZoom = calculateZoomValue(
        currentPresentationPage.scaledViewBoxWidth,
        currentPresentationPage.scaledViewBoxHeight,
      );

      const adjustedXPos = currentPresentationPage.xOffset;
      const adjustedYPos = currentPresentationPage.yOffset;

      setCamera(
        newZoom,
        adjustedXPos,
        adjustedYPos,
      );
    }
  }, [currentPresentationPage, isPresenter, viewerCanPan]);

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
          userId, xPercent, yPercent, presenter, name, isModerator,
        }) => {
          const id = InstancePresenceRecordType.createId(userId);
          const active = xPercent !== -1 && yPercent !== -1;
          // if cursor is not active remove it from tldraw store
          if (
            !active
            || (hideViewersCursor
              && !isModerator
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
      tlEditorRef.current.stopCameraAnimation();
      tlEditorRef.current.store.mergeRemoteChanges(() => {
        tlEditorRef.current.batch(() => {
          const pages = [];
          const cameras = [];
          if (!tlEditorRef.current.getPage(currentPageId)) {
            pages.push(...createPage(currentPageId));
          }
          const cameraExists = tlEditorRef.current.store.allRecords().some(
            (record) => record.typeName === 'camera' && record.id === `camera:${currentPageId}`,
          );
          if (!cameraExists) {
            cameras.push(createCamera(swapPageId, tlEditorRef.current.getCamera()?.z));
          }
          if (pages.length) tlEditorRef.current.store.put(pages);
          if (cameras.length) tlEditorRef.current.store.put(cameras);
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

      if (isPresenterRef.current) {
        const incomingPageZoom = incomingPageZoomRef.current ?? zoomValueRef.current;
        suppressNextZoomSyncRef.current = incomingPageZoom !== zoomValueRef.current;
        pageJustChangedRef.current = true;
        syncCameraOnPresenterZoom(incomingPageZoom);
        incomingPageZoomRef.current = null;
      } else {
        pollInnerWrapperDimensionsUntilStable(() => {
          adjustCameraOnMount(true);
        });
      }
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
      isMountedRef.current = false;
      localStorage.removeItem('initialViewBoxWidth');
      localStorage.removeItem('initialViewBoxHeight');
      localStorage.removeItem('pageZoomMap');
      localStorage.removeItem('pageActualZoomRatioMap');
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
          imageSelected,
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
  presentationWidth: PropTypes.number.isRequired,
  presentationHeight: PropTypes.number.isRequired,
  zoomChanger: PropTypes.func.isRequired,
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
  insertImagesEnabled: PropTypes.bool,
};
