import React, {
  memo,
  useEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
} from 'react';
import PropTypes from 'prop-types';
import { useMutation, useReactiveVar } from '@apollo/client';
import {
  AssetRecordType,
} from '@bigbluebutton/tldraw';
import { throttle } from 'radash';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  CURRENT_PAGE_WRITERS_SUBSCRIPTION,
} from './queries';
import {
  persistShape,
  notifyNotAllowedChange,
  toggleToolsAnimations,
} from './service';
import {
  usePrevious,
} from './utils';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import Auth from '/imports/ui/services/auth';
import {
  layoutSelect,
  layoutDispatch,
} from '/imports/ui/components/layout/context';
import logger from '/imports/startup/client/logger';
import deviceInfo from '/imports/utils/deviceInfo';
import Whiteboard from './component';
import ErrorBoundaryWithReload from '../common/error-boundary/error-boundary-with-reload/component';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import {
  PRESENTATION_SET_ZOOM,
  PRES_ANNOTATION_DELETE,
  PRES_ANNOTATION_SUBMIT,
  PRESENTATION_SET_PAGE_BY_NUM,
  PRESENTATION_PUBLISH_CURSOR,
} from '../presentation/mutations';
import { useMergedCursorData } from './hooks.ts';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import MediaService from '/imports/ui/components/media/service';
import { debounce } from '/imports/utils/debounce';
import useLockContext from '/imports/ui/components/lock-viewers/hooks/useLockContext';
import connectionStatus from '/imports/ui/core/graphql/singletons/connectionStatus';

const RECONNECT_SYNC_DELAY_MS = 750;
const VISIBILITY_REFETCH_DELAY_MS = 500;
const EMPTY_WRITERS = [];

const projectCurrentUserForWhiteboard = (user) => ({
  presenter: user.presenter,
  isModerator: user.isModerator,
  userId: user.userId,
  whiteboardWriteAccess: user.whiteboardWriteAccess,
});

const throttleWithTrailing = (func, interval) => {
  let pendingArgs = null;
  let trailingTimer = null;
  let lastInvokeTime = 0;

  const throttled = throttle(
    { interval },
    (...args) => {
      lastInvokeTime = performance.now();
      func(...args);
    },
  );

  const scheduleTrailing = () => {
    if (trailingTimer) return;

    const elapsed = performance.now() - lastInvokeTime;
    const delay = Math.max(interval - elapsed, 1);

    trailingTimer = setTimeout(() => {
      trailingTimer = null;
      if (!pendingArgs) return;

      // Radash's internal timer may not have fired yet.
      if (throttled.isThrottled()) {
        scheduleTrailing();
        return;
      }
      const args = pendingArgs;
      pendingArgs = null;
      throttled(...args);
    }, delay);
  };

  const throttledWithTrailing = (...args) => {
    if (!throttled.isThrottled()) {
      pendingArgs = null;
      if (trailingTimer) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      throttled(...args);
      return;
    }
    // Always keep only the latest cursor position.
    pendingArgs = args;
    scheduleTrailing();
  };

  throttledWithTrailing.cancel = () => {
    pendingArgs = null;
    if (trailingTimer) {
      clearTimeout(trailingTimer);
      trailingTimer = null;
    }
  };
  return throttledWithTrailing;
};

const WhiteboardContainer = (props) => {
  const {
    zoomChanger,
    fitToWidth,
    initialPageAnnotations,
    refetchInitialPageAnnotations,
    annotationStreamData = [],
    restoreOnUpdate,
    whiteboardId,
    intl,
    zoomValue,
    presentationWidth,
    presentationHeight,
    presentationAreaWidth,
    presentationAreaHeight,
    setTldrawIsMounting,
    setTldrawAPI,
    isToolbarVisible,
    darkTheme: propsDarkTheme,
  } = props;

  const WHITEBOARD_CONFIG = window.meetingClientSettings.public.whiteboard;
  const layoutContextDispatch = layoutDispatch();

  const editorRef = useRef(null);
  const setEditor = useCallback((ed) => {
    editorRef.current = ed;
  }, []);
  const [shapes, setShapes] = useState([]);
  const [removedShapes, setRemovedShapes] = useState([]);
  const [isTabVisible, setIsTabVisible] = useState(document.visibilityState === 'visible');

  const { userLocks } = useLockContext();

  // Buffer queues for shapes and removals
  const shapesQueueRef = useRef([]);
  const removedQueueRef = useRef([]);
  const flushScheduledRef = useRef(false);
  const flushRafIdRef = useRef(null);

  const currentPresentationPageRef = useRef();

  // Aggregates the queues and updates state at once.
  const flushUpdates = useCallback(() => {
    const bufferedShapes = shapesQueueRef.current.flat();
    const bufferedRemovals = new Set(removedQueueRef.current.flat());
    shapesQueueRef.current = [];
    removedQueueRef.current = [];
    flushScheduledRef.current = false;

    setShapes((prevShapes) => {
      const lookup = new Map();
      prevShapes.forEach((shape) => {
        if (!bufferedRemovals.has(shape.id)) {
          lookup.set(shape.id, shape);
        }
      });

      bufferedShapes.forEach((shape) => {
        if (!bufferedRemovals.has(shape.id)) {
          lookup.set(shape.id, shape);
        }
      });
      return Array.from(lookup.values());
    });

    setRemovedShapes(Array.from(bufferedRemovals));
  }, [setShapes, setRemovedShapes]);

  // Schedule a flush only once per animation frame.
  const scheduleFlush = useCallback(() => {
    if (!flushScheduledRef.current) {
      flushScheduledRef.current = true;
      flushRafIdRef.current = requestAnimationFrame(() => {
        flushRafIdRef.current = null;
        flushUpdates();
      });
    }
  }, [flushUpdates]);

  useEffect(() => () => {
    if (flushRafIdRef.current !== null) {
      cancelAnimationFrame(flushRafIdRef.current);
      flushRafIdRef.current = null;
      flushScheduledRef.current = false;
    }
  }, []);

  const { data: currentUser } = useCurrentUser(projectCurrentUserForWhiteboard);
  const isPresenter = currentUser?.presenter;
  const isModerator = currentUser?.isModerator;
  const hasWBAccess = currentUser?.whiteboardWriteAccess;

  const presenterChanged = usePrevious(isPresenter) !== isPresenter;

  const { data: presentationPageData } = useDeduplicatedSubscription(
    CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  );
  const { pres_page_curr: presentationPageArray } = (presentationPageData || {});
  const currentPresentationPage = presentationPageArray && presentationPageArray[0];
  currentPresentationPageRef.current = currentPresentationPage;

  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsTabVisible(document.visibilityState === 'visible');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const curPageId = currentPresentationPage?.pageId;
  const isInfiniteWhiteboard = currentPresentationPage?.infiniteWhiteboard;
  const curPageIdRef = useRef();
  curPageIdRef.current = curPageId;

  const presentationId = currentPresentationPage?.presentationId;
  const presentationIdRef = useRef(presentationId);
  presentationIdRef.current = presentationId;

  const { data: whiteboardWritersData } = useDeduplicatedSubscription(
    CURRENT_PAGE_WRITERS_SUBSCRIPTION,
    {
      skip: !curPageId,
    },
  );

  const whiteboardWriters = whiteboardWritersData?.user_whiteboardWriteAccess || EMPTY_WRITERS;
  const wBAccessChanged = usePrevious(hasWBAccess) !== hasWBAccess;

  const [presentationSetZoom] = useMutation(PRESENTATION_SET_ZOOM);
  const [presentationSetPageByNum] = useMutation(PRESENTATION_SET_PAGE_BY_NUM);
  const [presentationDeleteAnnotations] = useMutation(PRES_ANNOTATION_DELETE);
  const [presentationSubmitAnnotations] = useMutation(PRES_ANNOTATION_SUBMIT);
  const [presentationPublishCursor] = useMutation(PRESENTATION_PUBLISH_CURSOR);

  // Called from a key handler set up once: read the page row at call time, so the number is sent
  // with the total of the same row.
  const skipToSlide = useCallback((slideNum) => {
    const page = currentPresentationPageRef.current;
    if (!page) return;
    presentationSetPageByNum({
      variables: {
        presentationId: page.presentationId,
        pageNum: slideNum,
        seenTotalPages: page.totalPages,
      },
    });
  }, [presentationSetPageByNum]);

  const removeShapes = useCallback((shapeIds) => {
    presentationDeleteAnnotations({
      variables: {
        pageId: curPageIdRef.current,
        annotationsIds: shapeIds,
      },
    });
  }, [presentationDeleteAnnotations]);

  const zoomSlide = useMemo(() => debounce((
    widthRatio, heightRatio, xOffset, yOffset, currPage = currentPresentationPageRef.current,
  ) => {
    if (!currPage) return;
    const { pageId, num, presentationId: pagePresentationId } = currPage;

    presentationSetZoom({
      variables: {
        presentationId: pagePresentationId ?? presentationIdRef.current,
        pageId,
        pageNum: num,
        xOffset,
        yOffset,
        widthRatio,
        heightRatio,
      },
    });
  }, 500), [presentationSetZoom]);

  useEffect(() => () => {
    zoomSlide.cancel?.();
  }, [zoomSlide]);

  const submitAnnotations = useCallback(async (newAnnotations) => {
    if (!curPageIdRef.current) return false;
    const isAnnotationSent = await presentationSubmitAnnotations({
      variables: {
        pageId: curPageIdRef.current,
        annotations: newAnnotations,
      },
    });

    return isAnnotationSent?.data?.presAnnotationSubmit;
  }, [presentationSubmitAnnotations]);

  const persistShapeWrapper = useCallback((shape, shapeWhiteboardId, amIModerator) => {
    persistShape(shape, shapeWhiteboardId, amIModerator, submitAnnotations);
  }, [submitAnnotations]);

  const publishCursorUpdate = useCallback((payload) => {
    const { whiteboardId: targetWhiteboardId, xPercent, yPercent } = payload;
    if (
      !targetWhiteboardId
      || xPercent == null
      || yPercent == null
      || !(hasWBAccess || isPresenter)
    ) return;

    presentationPublishCursor({
      variables: {
        whiteboardId: targetWhiteboardId,
        xPercent,
        yPercent,
      },
    });
  }, [hasWBAccess, isPresenter]);

  const throttledPublishCursorUpdate = useMemo(
    () => throttleWithTrailing(
      publishCursorUpdate,
      WHITEBOARD_CONFIG.cursorInterval,
    ),
    [publishCursorUpdate, WHITEBOARD_CONFIG.cursorInterval, curPageId],
  );

  useEffect(() => () => {
    throttledPublishCursorUpdate.cancel();
  }, [throttledPublishCursorUpdate]);

  const isMultiUserActive = whiteboardWriters.filter((u) => !u.presenter)?.length > 0;
  const cursorArray = useMergedCursorData();

  const connectedStatus = useReactiveVar(connectionStatus.getConnectedStatusVar());

  // Read when the sync runs: isMultiUserActive and hasWBAccess arrive in separate renders.
  const canResyncRef = useRef(false);
  canResyncRef.current = isMultiUserActive && hasWBAccess;

  useEffect(() => {
    const syncTimer = setTimeout(async () => {
      const currentEditor = editorRef.current;
      if (!currentPresentationPageRef.current?.pageId || !currentEditor || !connectedStatus) return;
      try {
        const result = await refetchInitialPageAnnotations();
        const serverAnnotations = result?.data?.pres_annotation_curr || [];
        const serverMap = new Map();
        serverAnnotations.forEach((ann) => {
          const meta = ann.annotationInfo?.meta || {};
          serverMap.set(ann.annotationId, { ...ann, meta });
        });

        const localShapes = currentEditor.getCurrentPageShapes();
        const shapesToRemove = [];
        const shapesToResync = [];

        localShapes.forEach((shape) => {
          if (shape.id.startsWith('shape:BG-')) return;
          const serverAnn = serverMap.get(shape.id);
          if (!serverAnn) {
            if (canResyncRef.current) {
              shapesToResync.push(shape);
            } else {
              shapesToRemove.push(shape.id);
            }
          } else {
            const localMeta = shape.meta || {};
            const serverMeta = serverAnn.meta || {};
            if (
              serverMeta.synced === true
              && serverMeta.version
              && localMeta.version !== serverMeta.version
            ) {
              shapesToRemove.push(shape.id);
            }
          }
        });

        if (shapesToResync.length > 0) {
          const newAnnotations = shapesToResync.map((shape) => ({
            annotationId: shape.id,
            annotationInfo: JSON.stringify(shape),
          }));
          try {
            await submitAnnotations(newAnnotations);
          } catch (err) {
            logger.error(
              { logCode: 'wbShapeSyncSubmit' },
              `Error sending shapes: ${err}`,
            );
          }
        }

        if (shapesToRemove.length > 0) {
          removedQueueRef.current.push(shapesToRemove);
          scheduleFlush();
        }
      } catch (error) {
        logger.error(
          { logCode: 'wbShapeSync' },
          `Error during reconnection sync: ${error}`,
        );
      }
    }, RECONNECT_SYNC_DELAY_MS);
    return () => clearTimeout(syncTimer);
  }, [
    connectedStatus,
    isMultiUserActive,
    hasWBAccess,
    presenterChanged,
    wBAccessChanged,
  ]);

  useEffect(() => {
    const processedAnnotationIds = new Set();
    const validShapes = [];
    const annotationsToBeRemoved = new Set();

    for (let i = annotationStreamData.length - 1; i >= 0; i -= 1) {
      const annotation = annotationStreamData[i];
      const { annotationId, annotationInfo } = annotation;

      // Only process if we haven't seen this annotationId yet.
      if (!processedAnnotationIds.has(annotationId)) {
        processedAnnotationIds.add(annotationId);
        if (!annotationInfo) {
          annotationsToBeRemoved.add(annotationId);
        } else {
          validShapes.push({
            ...annotationInfo,
            id: annotationId,
            meta: { ...annotationInfo.meta },
          });
        }
      }
    }

    // If there are valid shape updates, push them into the queue.
    if (validShapes.length > 0) {
      shapesQueueRef.current.push(validShapes);
    }
    // If there are removals, push them into the removal queue.
    if (annotationsToBeRemoved.size > 0) {
      removedQueueRef.current.push([...annotationsToBeRemoved]);
    }

    // Schedule a flush on the next animation frame. This ensures that all rapid
    // subscription updates are batched together into a single state update,
    // synchronizing updates with the browser's rendering cycle.
    if (validShapes.length > 0 || annotationsToBeRemoved.size > 0) {
      scheduleFlush();
    }
  }, [annotationStreamData]);

  useEffect(() => {
    if (!isTabVisible || !curPageIdRef.current || !connectedStatus) return undefined;

    const timeoutId = setTimeout(() => {
      refetchInitialPageAnnotations();
    }, VISIBILITY_REFETCH_DELAY_MS);
    return () => clearTimeout(timeoutId);
  }, [isTabVisible, connectedStatus, fitToWidth]);

  const processAnnotations = (data) => {
    let annotationsToBeRemoved = [];
    const newAnnotations = [];
    const updatedAnnotations = [];

    data.forEach((item) => {
      if (!item.annotationInfo) {
        annotationsToBeRemoved.push(item.annotationId);
      } else {
        const annotationInfoParsed = JSON.parse(item.annotationInfo);
        const existingShape = editorRef.current?.getCurrentPageShapes().find(
          (s) => s.id === item.annotationId,
        );
        if (existingShape) {
          updatedAnnotations.push({
            ...item,
            annotationInfo: annotationInfoParsed,
          });

          annotationsToBeRemoved = annotationsToBeRemoved.filter(
            (id) => id !== item.annotationId,
          );
        } else {
          newAnnotations.push({
            ...item,
            annotationInfo: annotationInfoParsed,
          });
        }
      }
    });

    setShapes(() => [
      ...updatedAnnotations.map(({ annotationInfo, annotationId }) => ({
        ...annotationInfo,
        id: annotationId,
      })),
      ...newAnnotations.map(({ annotationInfo, annotationId }) => ({
        ...annotationInfo,
        id: annotationId,
      })),
    ]);

    if (updatedAnnotations.length > 0 || newAnnotations.length > 0) {
      if (restoreOnUpdate) {
        MediaService.setPresentationIsOpen(layoutContextDispatch, true);
      }
    }

    setRemovedShapes(annotationsToBeRemoved.length > 0 ? annotationsToBeRemoved : []);
  };

  useEffect(() => {
    if (initialPageAnnotations && initialPageAnnotations.pres_annotation_curr) {
      processAnnotations(initialPageAnnotations.pres_annotation_curr);
    }
  }, [initialPageAnnotations]);

  const { isPhone } = deviceInfo;

  const scaledWidth = currentPresentationPage?.scaledWidth;
  const scaledHeight = currentPresentationPage?.scaledHeight;
  const svgUrl = currentPresentationPage?.svgUrl;

  const { assets, bgShape } = useMemo(() => {
    const assetId = AssetRecordType.createId(curPageId);
    const nextAssets = [{
      id: assetId,
      typeName: 'asset',
      type: 'image',
      meta: {},
      props: {
        w: scaledWidth,
        h: scaledHeight,
        src: svgUrl ? Auth.authenticateURL(svgUrl) : undefined,
        name: '',
        isAnimated: false,
        mimeType: null,
      },
    }];

    // use -0.5 offset to avoid white borders rounding erros
    const nextBgShape = [{
      x: -0.5,
      y: -0.5,
      rotation: 0,
      isLocked: true,
      opacity: 1,
      meta: {},
      id: `shape:BG-${curPageId}`,
      type: 'image',
      props: {
        w: scaledWidth + 1.5 || 1,
        h: scaledHeight + 1.5 || 1,
        assetId,
        playing: true,
        url: '',
        crop: null,
      },
      parentId: `page:${curPageId}`,
      index: 'a0',
      typeName: 'shape',
    }];

    return { assets: nextAssets, bgShape: nextBgShape };
  }, [curPageId, scaledWidth, scaledHeight, svgUrl]);

  const Settings = getSettingsSingletonInstance();
  const { isRTL } = Settings.application;
  const layoutType = layoutSelect((i) => i?.layoutType);
  const layoutChanged = usePrevious(layoutType) !== layoutType;

  const { maxNumberOfAnnotations, lockToolbarTools, pointerDiameter } = WHITEBOARD_CONFIG;
  const {
    colorStyle, dashStyle, fillStyle, fontStyle, sizeStyle,
  } = WHITEBOARD_CONFIG.styles;

  if (!currentPresentationPage) return null;

  return (
    <ErrorBoundaryWithReload>
      <Whiteboard
        key={presentationId}
        isPresenter={isPresenter}
        isModerator={isModerator}
        currentUser={currentUser}
        isRTL={isRTL}
        maxNumberOfAnnotations={maxNumberOfAnnotations}
        lockToolbarTools={lockToolbarTools}
        pointerDiameter={pointerDiameter}
        colorStyle={colorStyle}
        dashStyle={dashStyle}
        fillStyle={fillStyle}
        fontStyle={fontStyle}
        sizeStyle={sizeStyle}
        persistShapeWrapper={persistShapeWrapper}
        isMultiUserActive={isMultiUserActive}
        shapes={shapes}
        removedShapes={removedShapes}
        bgShape={bgShape}
        assets={assets}
        removeShapes={removeShapes}
        zoomSlide={zoomSlide}
        notifyNotAllowedChange={notifyNotAllowedChange}
        whiteboardToolbarAutoHide={Settings?.application?.whiteboardToolbarAutoHide}
        animations={Settings?.application?.animations}
        toggleToolsAnimations={toggleToolsAnimations}
        isPhone={isPhone}
        currentPresentationPage={currentPresentationPage}
        presentationId={presentationId}
        hasWBAccess={hasWBAccess}
        whiteboardWriters={whiteboardWriters}
        zoomChanger={zoomChanger}
        skipToSlide={skipToSlide}
        locale={Settings?.application?.locale}
        darkTheme={propsDarkTheme ?? Settings?.application?.darkTheme}
        isInfiniteWhiteboard={isInfiniteWhiteboard}
        curPageId={curPageId}
        setEditor={setEditor}
        layoutChanged={layoutChanged}
        whiteboardId={whiteboardId}
        fitToWidth={fitToWidth}
        zoomValue={zoomValue}
        presentationAreaHeight={presentationAreaHeight}
        presentationAreaWidth={presentationAreaWidth}
        setTldrawIsMounting={setTldrawIsMounting}
        setTldrawAPI={setTldrawAPI}
        isToolbarVisible={isToolbarVisible}
        presentationWidth={presentationWidth}
        presentationHeight={presentationHeight}
        intl={intl}
        publishCursorUpdate={throttledPublishCursorUpdate}
        otherCursors={cursorArray}
        hideViewersCursor={userLocks?.hideViewersCursor}
      />
    </ErrorBoundaryWithReload>
  );
};

WhiteboardContainer.propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  zoomChanger: PropTypes.func.isRequired,
  fitToWidth: PropTypes.bool.isRequired,
  whiteboardId: PropTypes.string,
  zoomValue: PropTypes.number,
  presentationWidth: PropTypes.number,
  presentationHeight: PropTypes.number,
  presentationAreaWidth: PropTypes.number,
  presentationAreaHeight: PropTypes.number,
  setTldrawIsMounting: PropTypes.func,
  setTldrawAPI: PropTypes.func,
  isToolbarVisible: PropTypes.bool,
  darkTheme: PropTypes.bool,
};

export default memo(WhiteboardContainer);
