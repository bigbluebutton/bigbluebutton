import React, {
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
  layoutSelectOutput,
  layoutDispatch,
} from '../layout/context';
import { DEVICE_TYPE } from '/imports/ui/components/layout/enums';
import MediaService from '../media/service';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  ANNOTATION_HISTORY_STREAM,
  OWN_AND_VISIBLE_ANNOTATIONS_STREAM,
  CURRENT_PAGE_ANNOTATIONS_QUERY,
} from '/imports/ui/components/whiteboard/queries';
import { useWhiteboardWriters } from '../whiteboard/hooks.ts';
import useLockContext from '/imports/ui/components/lock-viewers/hooks/useLockContext';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { USER_SET_WHITEBOARD_WRITE_ACCESS } from './mutations';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import usePresentationFitToWidth from '/imports/ui/components/presentation/hooks/usePresentationFitToWidth';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';

const fetchedpresentation = {};
const FORCE_RESTORE_PRESENTATION_ON_NEW_EVENTS = 'bbb_force_restore_presentation_on_new_events';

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
  } = useMeeting((m) => ({
    createdTime: m.createdTime,
    usersPolicies: m.usersPolicies,
  }));

  const whiteboardWriters = useWhiteboardWriters(!currentPresentationPage?.pageId);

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

  const { data: currentUser } = useCurrentUser((user) => ({
    presenter: user.presenter,
    userId: user.userId,
    isModerator: user.isModerator,
    whiteboardWriteAccess: user.whiteboardWriteAccess,
  }));

  const { userLocks } = useLockContext();
  // The shared stream would not echo the shapes of a locked viewer back to them while the viewers'
  // annotations are hidden, so the ones who can draw use a per-user stream.
  const needsOwnAnnotationsStream = userLocks.hideViewersAnnotation
    && !!(currentUser?.whiteboardWriteAccess || currentUser?.presenter);

  const canStream = !!lastUpdatedAt;
  const lastSeenEventAt = useRef(0);
  // Where the stream got to since the annotations were last fetched
  const streamPosition = useRef({ annotations: null, updatedAt: null });
  // The shared stream may have skipped a shape of the current user when the lock was turned on, so
  // the per-user one starts from the fetched annotations: it brings only the last state of each
  // shape, and what is already on the whiteboard does not change. The way back continues from the
  // last event received.
  const streamStartAt = useMemo(() => (
    !needsOwnAnnotationsStream && streamPosition.current.annotations === initialPageAnnotations
      ? streamPosition.current.updatedAt ?? lastUpdatedAt
      : lastUpdatedAt
  ), [initialPageAnnotations, lastUpdatedAt, needsOwnAnnotationsStream]);

  useSubscription(needsOwnAnnotationsStream
    ? OWN_AND_VISIBLE_ANNOTATIONS_STREAM
    : ANNOTATION_HISTORY_STREAM, {
    variables: { pageId: currentPageId, updatedAt: streamStartAt },
    skip: !currentPageId || !canStream,
    onData: ({ data: subscriptionData }) => {
      const annotationStream = subscriptionData.data?.pres_annotation_history_curr_stream
        ?? subscriptionData.data?.pres_annotation_curr_stream?.map((row) => ({
          ...row,
          updatedAt: row.lastUpdatedAt,
          annotationInfo: row.annotationInfo ? JSON.parse(row.annotationInfo) : null,
        }))
        ?? [];
      if (annotationStream.length > 0) {
        streamPosition.current = {
          annotations: initialPageAnnotations,
          // ordered by the server: the last row is the newest one
          updatedAt: annotationStream[annotationStream.length - 1].updatedAt,
        };
      }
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

  const setMultiUserWhiteboardEnabled = () => {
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
  };

  const setMultiUserWhiteboardDisabled = () => {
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
  };

  const meeting = useMeeting((m) => ({
    lockSettings: m?.lockSettings,
  }));

  const isViewersAnnotationsLocked = meeting ? meeting.lockSettings?.hideViewersAnnotation : true;

  const multiUserData = {
    active: whiteboardWriters.some((u) => !u.presenter),
    size: whiteboardWriters.length,
  };

  const currentSlide = currentPresentationPage ? {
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
  } : null;

  let slidePosition;
  if (currentSlide) {
    const { presentationId } = currentSlide;

    slidePosition = {
      height: currentPresentationPage.scaledHeight,
      id: currentPresentationPage.pageId,
      presentationId: currentPresentationPage.presentationId,
      viewBoxHeight: currentPresentationPage.scaledViewBoxHeight,
      viewBoxWidth: currentPresentationPage.scaledViewBoxWidth,
      width: currentPresentationPage.scaledWidth,
      x: currentPresentationPage.xOffset,
      y: currentPresentationPage.yOffset,
    };

    if (PRELOAD_NEXT_SLIDE && !fetchedpresentation[presentationId]) {
      fetchedpresentation[presentationId] = {
        canFetch: true,
        fetchedSlide: {},
      };
    }
    const presentation = fetchedpresentation[presentationId];

    if (PRELOAD_NEXT_SLIDE
      && !presentation.fetchedSlide[currentSlide.num + PRELOAD_NEXT_SLIDE]
      && presentation.canFetch) {
      const nextSlidesSvgUrl = (currentPresentationPage.nextPagesSvg || [])
        .map((url) => ({ svgUrl: Auth.authenticateURL(url) }));
      const slidesToFetch = nextSlidesSvgUrl;

      const promiseImageGet = slidesToFetch
        .filter((s) => !fetchedpresentation[presentationId].fetchedSlide[s.svgUrl])
        .map(async (slide) => {
          if (presentation.canFetch) presentation.canFetch = false;
          const image = await fetch(slide.svgUrl, { credentials: 'include' });
          if (image.ok) {
            presentation.fetchedSlide[slide.svgUrl] = true;
          }
        });
      Promise.all(promiseImageGet).then(() => {
        presentation.canFetch = true;
      });
    }
  }

  const cameraDock = layoutSelectInput((i) => i.cameraDock);
  const isRTL = layoutSelect((i) => i.isRTL);
  const presentation = layoutSelectOutput((i) => i.presentation);
  const fullscreen = layoutSelect((i) => i.fullscreen);
  const deviceType = layoutSelect((i) => i.deviceType);
  const layoutType = layoutSelect((i) => i.layoutType);

  const { numCameras } = cameraDock;
  const { element } = fullscreen;
  const fullscreenElementId = 'Presentation';
  const fullscreenContext = (element === fullscreenElementId);

  const isIphone = !!(navigator.userAgent.match(/iPhone/i));

  const userIsPresenter = currentUser?.presenter;

  const presentationAreaSize = {
    presentationAreaWidth: presentation?.width,
    presentationAreaHeight: presentation?.height,
  };

  const shouldRestoreOnUpdate = userIsPresenter
    && currentPresentationId === prevPresentationId ? false : restoreOnUpdate;

  if (layoutType === 'videoFocus' && presentation?.width === 0) return null;

  const multiUserWhiteboardEnabled = currentMeeting?.usersPolicies?.multiUserWhiteboardEnabled
    ?? false;

  return (
    <Presentation
      {
        ...{
          layoutContextDispatch,
          numCameras,
          presentationIsOpen,
          setPresentationFitToWidth,
          fitToWidth,
          darkTheme,
          userIsPresenter,
          isRTL,
          presentationBounds: presentation,
          fullscreenContext,
          fullscreenElementId,
          isTabledLandscape: deviceType === DEVICE_TYPE.TABLET_LANDSCAPE,
          isIphone,
          currentSlide,
          slidePosition,
          hasWBAccess: currentUser?.whiteboardWriteAccess,
          downloadPresentationUri: currentPresentationPage?.downloadFileUri
            ? Auth.authenticateURL(`${APP_CONFIG.bbbWebBase}/${currentPresentationPage.downloadFileUri}`)
            : undefined,
          multiUser: (multiUserWhiteboardEnabled || multiUserData.active) && presentationIsOpen,
          presentationIsDownloadable: currentPresentationPage?.downloadable,
          mountPresentation: !!currentSlide,
          currentPresentationId: currentPresentationPage?.presentationId,
          totalPages: currentPresentationPage?.totalPages || 0,
          notify,
          restoreOnUpdate: shouldRestoreOnUpdate,
          setMultiUserWhiteboardEnabled,
          setMultiUserWhiteboardDisabled,
          multiUserSize: multiUserData.size,
          isViewersAnnotationsLocked,
          reopenPresentation: MediaService.reopenPresentation,
          isDefaultPresentation: currentPresentationPage?.isDefaultPresentation,
          presentationAreaSize,
          currentUser,
          currentPresentationPage,
          layoutType: selectedLayout || '',
          annotationStreamData,
          initialPageAnnotations,
          refetchInitialPageAnnotations,
        }
      }
    />
  );
};

export default memo(PresentationContainer);

PresentationContainer.propTypes = {
  presentationIsOpen: PropTypes.bool,
  darkTheme: PropTypes.bool.isRequired,
};
