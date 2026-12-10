import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  memo,
} from 'react';
import PropTypes from 'prop-types';
import { notify } from '/imports/ui/services/notification';
import Presentation from '/imports/ui/components/presentation/component';
import getFromUserSettings from '/imports/ui/services/users-settings';
import Auth from '/imports/ui/services/auth';
import logger from '/imports/startup/client/logger';
import {
  useMutation, useSubscription, useQuery,
} from '@apollo/client';
import {
  layoutSelect,
  layoutSelectInput,
  layoutDispatch,
} from '../layout/context';
import { useMediaBoxCollapse } from '../layout/shell/context';
import MediaService from '../media/service';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  CURRENT_PAGE_WRITERS_SUBSCRIPTION,
  ANNOTATION_HISTORY_STREAM,
  CURRENT_PAGE_ANNOTATIONS_QUERY,
} from '/imports/ui/components/whiteboard/queries';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { USER_SET_WHITEBOARD_WRITE_ACCESS } from './mutations';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import usePresentationFitToWidth from '/imports/ui/components/presentation/hooks/usePresentationFitToWidth';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';
import useElementSize from '/imports/ui/core/hooks/useElementSize';

const fetchedpresentation = {};
const FORCE_RESTORE_PRESENTATION_ON_NEW_EVENTS = 'bbb_force_restore_presentation_on_new_events';
const FULLSCREEN_ELEMENT_ID = 'Presentation';

const projectMeetingForPresentation = (m) => ({
  createdTime: m.createdTime,
  usersPolicies: m.usersPolicies
    ? { multiUserWhiteboardEnabled: m.usersPolicies.multiUserWhiteboardEnabled }
    : m.usersPolicies,
  lockSettings: m.lockSettings
    ? { hideViewersAnnotation: m.lockSettings.hideViewersAnnotation }
    : m.lockSettings,
});

const projectCurrentUserForPresentation = (user) => ({
  presenter: user.presenter,
  userId: user.userId,
  isModerator: user.isModerator,
  whiteboardWriteAccess: user.whiteboardWriteAccess,
});

const PresentationContainer = ({
  presentationIsOpen = true,
  darkTheme,
}) => {
  const [annotationStreamData, setAnnotationStreamData] = useState([]);
  const layoutContextDispatch = layoutDispatch();
  const { selectedLayout } = useSettings(SETTINGS.LAYOUT);

  const {
    data: presentationPageData,
  } = useDeduplicatedSubscription(
    CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  );

  const { pres_page_curr: presentationPageArray } = (presentationPageData || {});
  const currentPresentationPage = presentationPageArray?.[0];
  const slideSvgUrl = currentPresentationPage?.svgUrl
    ? Auth.authenticateURL(currentPresentationPage.svgUrl) : undefined;
  const currentPageId = currentPresentationPage?.pageId;
  const currentPresentationId = currentPresentationPage?.presentationId;
  const prevPresentationId = usePreviousValue(currentPresentationId);

  const {
    data: currentMeeting,
  } = useMeeting(projectMeetingForPresentation);

  const { data: whiteboardWritersData } = useDeduplicatedSubscription(
    CURRENT_PAGE_WRITERS_SUBSCRIPTION,
    {
      skip: !currentPresentationPage?.pageId,
    },
  );

  const restoreOnUpdate = getFromUserSettings(
    FORCE_RESTORE_PRESENTATION_ON_NEW_EVENTS,
    window.meetingClientSettings.public.presentation.restoreOnUpdate,
  );

  const { data: initialPageAnnotations, refetch: refetchInitialPageAnnotations } = useQuery(
    CURRENT_PAGE_ANNOTATIONS_QUERY,
    {
      variables: { pageId: currentPageId },
      skip: !currentPageId,
      // Fetched on every mount: the container is unmounted while a screen share
      // or external video is displayed, and the history stream below must start
      // from the page state at remount, not from a cached snapshot taken at join.
      fetchPolicy: 'network-only',
    },
  );

  // Erased annotations keep their row, with the time they were erased, so this
  // is the time of the newest annotation event on the page, deletions included.
  const lastUpdatedAt = useMemo(() => {
    if (!initialPageAnnotations) return null;

    if (!initialPageAnnotations?.pres_annotation_curr?.length) {
      return currentMeeting?.createdTime
        ? new Date(currentMeeting.createdTime).toISOString()
        : null;
    }
    return initialPageAnnotations.pres_annotation_curr.reduce((latest, annotation) => {
      const updatedAt = new Date(annotation.lastUpdatedAt);
      return updatedAt > latest ? updatedAt : latest;
    }, new Date(0)).toISOString();
  }, [initialPageAnnotations, currentMeeting?.createdTime]);

  const canStream = !!lastUpdatedAt;
  const lastSeenEventAt = useRef(0);

  useSubscription(ANNOTATION_HISTORY_STREAM, {
    variables: { pageId: currentPageId, updatedAt: lastUpdatedAt },
    skip: !currentPageId || !canStream,
    onData: ({ data: subscriptionData }) => {
      const annotationStream = subscriptionData.data?.pres_annotation_history_curr_stream || [];
      // A batch with nothing newer than where the stream started, or than what
      // it already delivered, is a replay and must not restore the presentation.
      const newestInBatch = annotationStream.reduce(
        (latest, row) => Math.max(latest, new Date(row.updatedAt).getTime()),
        0,
      );
      const streamStartedAt = new Date(lastUpdatedAt).getTime();
      const hasNewEvent = newestInBatch > Math.max(streamStartedAt, lastSeenEventAt.current);
      lastSeenEventAt.current = Math.max(lastSeenEventAt.current, newestInBatch);
      if (restoreOnUpdate && !presentationIsOpen && hasNewEvent) {
        MediaService.reopenPresentation(layoutContextDispatch);
      }
      setAnnotationStreamData(annotationStream);
    },
  });

  const [fitToWidth, setPresentationFitToWidth] = usePresentationFitToWidth();
  const [userSetWhiteboardWriteAccess] = useMutation(USER_SET_WHITEBOARD_WRITE_ACCESS);

  const APP_CONFIG = window.meetingClientSettings.public.app;
  const PRELOAD_NEXT_SLIDE = APP_CONFIG.preloadNextSlides;

  const setMultiUserWhiteboardEnabled = useCallback(() => {
    logger.info({
      logCode: 'whiteboard_multi_user_toggle',
      extraInfo: { logType: 'presenter_action', enabled: true },
    }, 'presenter enabled multi-user whiteboard for the meeting');
    userSetWhiteboardWriteAccess({
      variables: {
        userIds: [],
        allUsers: true,
        whiteboardWriteAccess: true,
      },
    });
  }, [userSetWhiteboardWriteAccess]);

  const setMultiUserWhiteboardDisabled = useCallback(() => {
    logger.info({
      logCode: 'whiteboard_multi_user_toggle',
      extraInfo: { logType: 'presenter_action', enabled: false },
    }, 'presenter disabled multi-user whiteboard for the meeting');
    userSetWhiteboardWriteAccess({
      variables: {
        userIds: [],
        allUsers: true,
        whiteboardWriteAccess: false,
      },
    });
  }, [userSetWhiteboardWriteAccess]);

  const isViewersAnnotationsLocked = currentMeeting
    ? currentMeeting.lockSettings?.hideViewersAnnotation : true;

  const multiUserData = useMemo(() => ({
    active: whiteboardWritersData?.user_whiteboardWriteAccess?.filter(
      (u) => !u.presenter,
    ).length > 0,
    size: whiteboardWritersData?.user_whiteboardWriteAccess?.length || 0,
  }), [whiteboardWritersData?.user_whiteboardWriteAccess]);

  const currentSlide = useMemo(() => (currentPresentationPage ? {
    content: currentPresentationPage.content,
    current: currentPresentationPage.isCurrentPage,
    height: currentPresentationPage.height,
    width: currentPresentationPage.width,
    id: currentPresentationPage.pageId,
    imageUri: slideSvgUrl,
    num: currentPresentationPage?.num,
    presentationId: currentPresentationPage?.presentationId,
    svgUri: slideSvgUrl,
    infiniteWhiteboard: currentPresentationPage.infiniteWhiteboard,
  } : null), [
    currentPresentationPage?.content,
    currentPresentationPage?.isCurrentPage,
    currentPresentationPage?.height,
    currentPresentationPage?.width,
    currentPresentationPage?.pageId,
    slideSvgUrl,
    currentPresentationPage?.num,
    currentPresentationPage?.presentationId,
    currentPresentationPage?.infiniteWhiteboard,
  ]);

  const slidePosition = useMemo(() => (currentPresentationPage ? {
    height: currentPresentationPage.scaledHeight,
    id: currentPresentationPage.pageId,
    presentationId: currentPresentationPage.presentationId,
    viewBoxHeight: currentPresentationPage.scaledViewBoxHeight,
    viewBoxWidth: currentPresentationPage.scaledViewBoxWidth,
    width: currentPresentationPage.scaledWidth,
    x: currentPresentationPage.xOffset,
    y: currentPresentationPage.yOffset,
  } : undefined), [
    currentPresentationPage?.scaledHeight,
    currentPresentationPage?.pageId,
    currentPresentationPage?.presentationId,
    currentPresentationPage?.scaledViewBoxHeight,
    currentPresentationPage?.scaledViewBoxWidth,
    currentPresentationPage?.scaledWidth,
    currentPresentationPage?.xOffset,
    currentPresentationPage?.yOffset,
  ]);

  useEffect(() => {
    if (!currentSlide || !currentPresentationPage || !PRELOAD_NEXT_SLIDE) return;
    const { presentationId } = currentSlide;

    if (!fetchedpresentation[presentationId]) {
      fetchedpresentation[presentationId] = {
        canFetch: true,
        fetchedSlide: {},
      };
    }
    const presCache = fetchedpresentation[presentationId];

    if (!presCache.fetchedSlide[currentSlide.num + PRELOAD_NEXT_SLIDE] && presCache.canFetch) {
      const nextSlidesSvgUrl = (currentPresentationPage.nextPagesSvg || [])
        .map((url) => ({ svgUrl: Auth.authenticateURL(url) }));

      const promiseImageGet = nextSlidesSvgUrl
        .filter((s) => !fetchedpresentation[presentationId].fetchedSlide[s.svgUrl])
        .map(async (slide) => {
          if (presCache.canFetch) presCache.canFetch = false;
          const image = await fetch(slide.svgUrl, { credentials: 'include' });
          if (image.ok) {
            presCache.fetchedSlide[slide.svgUrl] = true;
          }
        });
      Promise.all(promiseImageGet).finally(() => {
        presCache.canFetch = true;
      });
    }
  }, [currentSlide, currentPresentationPage, PRELOAD_NEXT_SLIDE]);

  const numCameras = layoutSelectInput((i) => i.cameraDock.numCameras);
  const isRTL = layoutSelect((i) => i.isRTL);
  const [presentationRef, presentationSize] = useElementSize();
  const mediaBoxCollapse = useMediaBoxCollapse();
  const fullscreenContext = layoutSelect((i) => i.fullscreen.element === FULLSCREEN_ELEMENT_ID);

  const isIphone = !!(navigator.userAgent.match(/iPhone/i));

  const { data: currentUser } = useCurrentUser(projectCurrentUserForPresentation);
  const userIsPresenter = currentUser?.presenter;

  // the area the slide fits in is the presentation's own measured box
  // (a new object only on a new size)
  const presentationAreaSize = useMemo(() => (presentationSize ? {
    presentationAreaWidth: presentationSize.width,
    presentationAreaHeight: presentationSize.height,
  } : undefined), [presentationSize]);

  const downloadPresentationUri = useMemo(() => (
    currentPresentationPage?.downloadFileUri
      ? Auth.authenticateURL(`${APP_CONFIG.bbbWebBase}/${currentPresentationPage.downloadFileUri}`)
      : undefined
  ), [APP_CONFIG.bbbWebBase, currentPresentationPage?.downloadFileUri]);

  const shouldRestoreOnUpdate = userIsPresenter
    && currentPresentationId === prevPresentationId ? false : restoreOnUpdate;

  const multiUserWhiteboardEnabled = currentMeeting?.usersPolicies?.multiUserWhiteboardEnabled
    ?? false;

  return (
    <Presentation
      layoutContextDispatch={layoutContextDispatch}
      numCameras={numCameras}
      presentationIsOpen={presentationIsOpen}
      setPresentationFitToWidth={setPresentationFitToWidth}
      fitToWidth={fitToWidth}
      darkTheme={darkTheme}
      userIsPresenter={userIsPresenter}
      isRTL={isRTL}
      mediaBoxCollapse={mediaBoxCollapse}
      fullscreenContext={fullscreenContext}
      fullscreenElementId={FULLSCREEN_ELEMENT_ID}
      isIphone={isIphone}
      currentSlide={currentSlide}
      slidePosition={slidePosition}
      hasWBAccess={currentUser?.whiteboardWriteAccess}
      downloadPresentationUri={downloadPresentationUri}
      multiUser={(multiUserWhiteboardEnabled || multiUserData.active) && presentationIsOpen}
      presentationIsDownloadable={currentPresentationPage?.downloadable}
      mountPresentation={!!currentSlide}
      currentPresentationId={currentPresentationPage?.presentationId}
      totalPages={currentPresentationPage?.totalPages || 0}
      notify={notify}
      restoreOnUpdate={shouldRestoreOnUpdate}
      setMultiUserWhiteboardEnabled={setMultiUserWhiteboardEnabled}
      setMultiUserWhiteboardDisabled={setMultiUserWhiteboardDisabled}
      multiUserSize={multiUserData.size}
      isViewersAnnotationsLocked={isViewersAnnotationsLocked}
      reopenPresentation={MediaService.reopenPresentation}
      isDefaultPresentation={currentPresentationPage?.isDefaultPresentation}
      presentationAreaSize={presentationAreaSize}
      presentationRef={presentationRef}
      currentUser={currentUser}
      currentPresentationPage={currentPresentationPage}
      layoutType={selectedLayout || ''}
      annotationStreamData={annotationStreamData}
      initialPageAnnotations={initialPageAnnotations}
      refetchInitialPageAnnotations={refetchInitialPageAnnotations}
    />
  );
};

export default memo(PresentationContainer);

PresentationContainer.propTypes = {
  presentationIsOpen: PropTypes.bool,
  darkTheme: PropTypes.bool.isRequired,
};
