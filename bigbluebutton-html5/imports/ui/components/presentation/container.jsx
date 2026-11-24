import React, { memo } from 'react';
import PropTypes from 'prop-types';
import { notify } from '/imports/ui/services/notification';
import Presentation from '/imports/ui/components/presentation/component';
import getFromUserSettings from '/imports/ui/services/users-settings';
import Auth from '/imports/ui/services/auth';
import logger from '/imports/startup/client/logger';
import { useMutation } from '@apollo/client';
import {
  layoutSelect,
  layoutSelectInput,
  layoutSelectOutput,
  layoutDispatch,
} from '../layout/context';
import { DEVICE_TYPE } from '/imports/ui/components/layout/enums';
import MediaService from '../media/service';
import useBoardActivity from '/imports/ui/components/excalidraw-whiteboard/useBoardActivity';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  CURRENT_PAGE_WRITERS_SUBSCRIPTION,
} from '/imports/ui/components/presentation/queries';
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
}) => {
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
    usersPolicies: m.usersPolicies,
  }));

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

  // The whiteboard keeps its drawings off GraphQL: while the presentation is hidden, a small
  // watcher on the whiteboard socket restores it on new drawings (presentation.restoreOnUpdate).
  useBoardActivity(
    restoreOnUpdate && !presentationIsOpen,
    currentPageId,
    () => MediaService.setPresentationIsOpen(layoutContextDispatch, true),
  );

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

  const multiUserData = {
    active: whiteboardWritersData?.user_whiteboardWriteAccess?.filter(
      (u) => !u.presenter,
    ).length > 0,
    size: whiteboardWritersData?.user_whiteboardWriteAccess?.length || 0,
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

  const { data: currentUser } = useCurrentUser((user) => ({
    presenter: user.presenter,
    userId: user.userId,
    isModerator: user.isModerator,
    whiteboardWriteAccess: user.whiteboardWriteAccess,
  }));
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
          setPresentationIsOpen: MediaService.setPresentationIsOpen,
          isDefaultPresentation: currentPresentationPage?.isDefaultPresentation,
          presentationAreaSize,
          currentUser,
          currentPresentationPage,
          layoutType: selectedLayout || '',
        }
      }
    />
  );
};

export default memo(PresentationContainer);

PresentationContainer.propTypes = {
  presentationIsOpen: PropTypes.bool,
};
