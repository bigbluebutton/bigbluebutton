import React, { useEffect, useMemo, useRef } from 'react';
import { useMutation } from '@apollo/client';
import Auth from '/imports/ui/services/auth';
import getFromUserSettings from '/imports/ui/services/users-settings';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import useLockContext from '/imports/ui/components/lock-viewers/hooks/useLockContext';
import ErrorBoundaryWithReload from '/imports/ui/components/common/error-boundary/error-boundary-with-reload/component';
import {
  PRESENTATION_PUBLISH_CURSOR,
  PRESENTATION_SET_PAGE_BY_NUM,
  PRESENTATION_SET_ZOOM,
} from '/imports/ui/components/presentation/mutations';
import { debounce } from '/imports/utils/debounce';
import ExcalidrawWhiteboard, { WhiteboardEngine } from './component';
import { useRemoteCursors } from './hooks';
import {
  CurrentPage,
  WRITERS_SUBSCRIPTION,
  WritersResponse,
} from './queries';
import { toolPolicy } from './tools';

export type { WhiteboardEngine };

interface ExcalidrawWhiteboardContainerProps {
  /**
   * The current page as the presentation area has it: the board and the presentation toolbar
   * then always agree on the page shown.
   */
  currentPage?: CurrentPage;
  zoomValue: number;
  zoomChanger: (percent: number) => void;
  zoomChangerNow: (percent: number) => void;
  isPanning: boolean;
  /** The presentation menu can hide the whiteboard toolbar. */
  isToolbarVisible: boolean;
  setWhiteboardIsMounting: (value: boolean) => void;
  setEngine: (engine: WhiteboardEngine | null) => void;
}

/** Last call wins, at most one call per `interval` ms, and the last one is never lost. */
function throttleLatest<A extends unknown[]>(fn: (...args: A) => void, interval: number) {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: A | null = null;
  const run = () => {
    timer = null;
    if (!pending) return;
    const args = pending;
    pending = null;
    last = Date.now();
    fn(...args);
  };
  const throttled = (...args: A) => {
    pending = args;
    if (timer) return;
    timer = setTimeout(run, Math.max(0, last + interval - Date.now()));
  };
  throttled.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  return throttled;
}

const ExcalidrawWhiteboardContainer: React.FC<ExcalidrawWhiteboardContainerProps> = ({
  currentPage: rawPage,
  zoomValue,
  zoomChanger,
  zoomChangerNow,
  isPanning,
  isToolbarVisible,
  setWhiteboardIsMounting,
  setEngine,
}) => {
  const WHITEBOARD = window.meetingClientSettings.public.whiteboard;
  const EXCALIDRAW = window.meetingClientSettings.public.excalidrawWhiteboard;
  const Settings = getSettingsSingletonInstance();

  const { data: currentUser } = useCurrentUser((u) => ({
    userId: u.userId,
    presenter: u.presenter,
    isModerator: u.isModerator,
    whiteboardWriteAccess: u.whiteboardWriteAccess,
  }));
  const isPresenter = !!currentUser?.presenter;
  const isModerator = !!currentUser?.isModerator;
  const hasWBAccess = !!currentUser?.whiteboardWriteAccess;

  // The slide SVG is served only to the session that owns it.
  const page: CurrentPage | undefined = useMemo(() => (rawPage ? {
    ...rawPage,
    svgUrl: rawPage.svgUrl ? Auth.authenticateURL(rawPage.svgUrl) : rawPage.svgUrl,
  } : undefined), [rawPage]);

  const { data: writersData } = useDeduplicatedSubscription<WritersResponse>(WRITERS_SUBSCRIPTION, {
    skip: !page?.pageId,
  });
  const writers = writersData?.user_whiteboardWriteAccess || [];
  const isMultiUserActive = writers.some((w) => !w.presenter);
  const cursors = useRemoteCursors();
  const { userLocks } = useLockContext();

  const [presentationSetZoom] = useMutation(PRESENTATION_SET_ZOOM);
  const [presentationSetPageByNum] = useMutation(PRESENTATION_SET_PAGE_BY_NUM);
  const [presentationPublishCursor] = useMutation(PRESENTATION_PUBLISH_CURSOR);

  // Debounced: the presenter's camera settles before viewers move.
  const publishViewport = useMemo(() => debounce((
    target: CurrentPage,
    viewport: { xOffset: number; yOffset: number; widthRatio: number; heightRatio: number },
  ) => {
    presentationSetZoom({
      variables: {
        presentationId: target.presentationId,
        pageId: target.pageId,
        pageNum: target.num,
        ...viewport,
      },
    });
  }, 500) as (
    target: CurrentPage,
    viewport: { xOffset: number; yOffset: number; widthRatio: number; heightRatio: number },
  ) => void, []);

  const publishCursor = useMemo(() => throttleLatest((whiteboardId: string, x: number, y: number) => {
    presentationPublishCursor({ variables: { whiteboardId, xPercent: x, yPercent: y } });
  }, WHITEBOARD.cursorInterval), []);
  useEffect(() => () => publishCursor.cancel(), [publishCursor]);

  const presentationIdRef = useRef(page?.presentationId);
  presentationIdRef.current = page?.presentationId;
  // Page ids are opaque: the page is asked for by position, with the total number of pages read
  // from the same page row, so the server follows it if pages were inserted in between.
  const skipToSlide = (num: number, seenTotalPages: number) => {
    const presentationId = presentationIdRef.current;
    if (!presentationId) return;
    presentationSetPageByNum({ variables: { presentationId, pageNum: num, seenTotalPages } });
  };

  const policy = useMemo(() => toolPolicy({
    isPresenter,
    isModerator,
    multiUserPenOnly: getFromUserSettings('bbb_multi_user_pen_only', EXCALIDRAW.toolbar.multiUserPenOnly),
    presenterTools: getFromUserSettings('bbb_presenter_tools', EXCALIDRAW.toolbar.presenterTools),
    multiUserTools: getFromUserSettings('bbb_multi_user_tools', EXCALIDRAW.toolbar.multiUserTools),
    viewerCanPan: !!(WHITEBOARD.allowInfiniteWhiteboardPanForViewers && page?.infiniteWhiteboard),
    isTestEnv: typeof navigator !== 'undefined' && !!navigator.webdriver,
  }), [isPresenter, isModerator, page?.infiniteWhiteboard]);

  const viewerCanPan = !!(WHITEBOARD.allowInfiniteWhiteboardPanForViewers
    && page?.infiniteWhiteboard && !isPresenter && !isModerator && hasWBAccess);

  if (!page || !currentUser?.userId) return null;

  return (
    <ErrorBoundaryWithReload>
      <ExcalidrawWhiteboard
        key={page.presentationId}
        page={page}
        userId={currentUser.userId}
        meetingId={String(Auth.meetingID)}
        sessionToken={String(Auth.sessionToken)}
        isPresenter={isPresenter}
        isModerator={isModerator}
        hasWBAccess={hasWBAccess}
        isMultiUserActive={isMultiUserActive}
        writers={writers}
        cursors={cursors}
        hideViewersCursor={!!userLocks?.hideViewersCursor}
        toolPolicy={policy}
        initialTool={getFromUserSettings('bbb_initial_selected_tool', EXCALIDRAW.toolbar.initialSelectedTool)}
        // From the same page record as the page id, so a page change never looks like a fit-to-width
        // toggle; viewers always fit the presenter's view box.
        fitToWidth={isPresenter && !!page.fitToWidth}
        zoomValue={zoomValue}
        zoomChanger={zoomChanger}
        zoomChangerNow={zoomChangerNow}
        isPanning={isPanning}
        isToolbarVisible={isToolbarVisible}
        viewerCanPan={viewerCanPan}
        wheelZoomRequiresCtrl={WHITEBOARD.wheelZoomRequiresCtrl}
        slideSwapDecodeTimeoutMs={WHITEBOARD.slideSwapDecodeTimeoutMs}
        maxNumberOfAnnotations={WHITEBOARD.maxNumberOfAnnotations}
        locale={Settings?.application?.locale}
        isRTL={!!Settings?.application?.isRTL}
        settings={EXCALIDRAW}
        publishViewport={publishViewport}
        publishCursor={publishCursor}
        skipToSlide={skipToSlide}
        onMounted={() => setWhiteboardIsMounting(false)}
        setEngine={setEngine}
      />
    </ErrorBoundaryWithReload>
  );
};

export default ExcalidrawWhiteboardContainer;
