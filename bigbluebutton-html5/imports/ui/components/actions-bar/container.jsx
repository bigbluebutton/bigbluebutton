import React, {
  useContext,
  useMemo,
  memo,
} from 'react';
import { useIntl } from 'react-intl';
import { useReactiveVar } from '@apollo/client';
import getFromUserSettings from '/imports/ui/services/users-settings';
import Auth from '/imports/ui/services/auth';
import ActionsBar from './component';
import {
  layoutSelectOutput,
  layoutSelectInput,
  layoutDispatch,
  layoutSelect,
} from '/imports/ui/components/layout/context';
import { DEVICE_TYPE, SMALL_VIEWPORT_BREAKPOINT } from '/imports/ui/components/layout/enums';
import {
  useIsExternalVideoEnabled,
  useIsPollingEnabled,
  useIsPresentationEnabled,
  useIsTimerFeatureEnabled,
  useIsRaiseHandEnabled,
  useIsUserReactionsEnabled,
} from '/imports/ui/services/features';

import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
} from '/imports/ui/components/whiteboard/queries';
import MediaService from '../media/service';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import connectionStatus from '../../core/graphql/singletons/connectionStatus';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import deviceInfo from '/imports/utils/deviceInfo';

const EMPTY_ARRAY = [];

const projectMeetingForActionsBar = (m) => ({
  externalVideo: m.externalVideo
    ? { externalVideoUrl: m.externalVideo.externalVideoUrl }
    : m.externalVideo,
  componentsFlags: m.componentsFlags ? {
    isSharedNotesPinned: m.componentsFlags.isSharedNotesPinned,
    hasScreenshare: m.componentsFlags.hasScreenshare,
    hasCameraAsContent: m.componentsFlags.hasCameraAsContent,
    hasTimer: m.componentsFlags.hasTimer,
  } : m.componentsFlags,
});

const projectCurrentUserForActionsBar = (user) => ({
  presenter: user.presenter,
  isModerator: user.isModerator,
});

const isLayeredView = window.matchMedia(`(max-width: ${SMALL_VIEWPORT_BREAKPOINT}px)`);

const ActionsBarContainer = (props) => {
  const { presentationIsOpen } = props;
  const actionsBarStyle = layoutSelectOutput((i) => i.actionBar);
  const layoutContextDispatch = layoutDispatch();
  const sidebarNavigationIsOpen = layoutSelectInput((i) => i.sidebarNavigation.isOpen);
  const sidebarContentIsOpen = layoutSelectInput((i) => i.sidebarContent.isOpen);

  const { data: presentationPageData } = useDeduplicatedSubscription(
    CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  );
  const presentationPage = presentationPageData?.pres_page_curr[0] || {};
  const isThereCurrentPresentation = !!presentationPage?.presentationId;

  const isThereGenericMainContent = layoutSelectInput(
    (i) => !!i.genericMainContent.genericContentId,
  );

  const { data: currentMeeting } = useMeeting(projectMeetingForActionsBar);

  const isSharingVideo = !!currentMeeting?.externalVideo?.externalVideoUrl;

  const {
    pluginsExtensibleAreasAggregatedState,
  } = useContext(PluginsContext);
  const actionBarItems = pluginsExtensibleAreasAggregatedState.actionsBarItems || EMPTY_ARRAY;

  const { data: currentUserData } = useCurrentUser(projectCurrentUserForActionsBar);

  const currentUser = useMemo(() => ({
    userId: Auth.userID,
  }), []);
  const amIPresenter = currentUserData?.presenter;
  const amIModerator = currentUserData?.isModerator;

  const isMobile = layoutSelect((i) => i.deviceType === DEVICE_TYPE.MOBILE);

  const allowExternalVideo = useIsExternalVideoEnabled();
  const connected = useReactiveVar(connectionStatus.getConnectedStatusVar());
  const intl = useIntl();
  const isPresentationEnabled = useIsPresentationEnabled();
  const isTimerFeatureEnabled = useIsTimerFeatureEnabled();
  const isPollingEnabled = useIsPollingEnabled() && isPresentationEnabled;
  const isRaiseHandEnabled = useIsRaiseHandEnabled();
  const isReactionsButtonEnabled = useIsUserReactionsEnabled();
  const layoutSettings = useSettings(SETTINGS.LAYOUT);
  const { selectedLayout } = layoutSettings;
  const ariaHidden = sidebarNavigationIsOpen
    && sidebarContentIsOpen
    && (deviceInfo.isPhone || isLayeredView.matches);

  if (actionsBarStyle.display === false) return null;
  if (!currentMeeting) return null;

  const isSharedNotesPinnedFromGraphql = currentMeeting?.componentsFlags?.isSharedNotesPinned;

  const isSharedNotesPinned = isSharedNotesPinnedFromGraphql;
  return (
    <ActionsBar {
      ...{
        ...props,
        presentationIsOpen,
        enableVideo: getFromUserSettings('bbb_enable_video', window.meetingClientSettings.public.kurento.enableVideo),
        showScreenshareQuickSwapButton: window.meetingClientSettings
          .public.layout.showScreenshareQuickSwapButton,
        multiUserTools: getFromUserSettings('bbb_multi_user_tools', window.meetingClientSettings.public.whiteboard.toolbar.multiUserTools),
        isReactionsButtonEnabled,
        setPresentationIsOpen: MediaService.setPresentationIsOpen,
        hasScreenshare: currentMeeting?.componentsFlags?.hasScreenshare ?? false,
        isConnected: connected,
        hasCameraAsContent: currentMeeting?.componentsFlags?.hasCameraAsContent,
        intl,
        allowExternalVideo,
        isPollingEnabled,
        isPresentationEnabled,
        isRaiseHandEnabled,
        currentUser,
        amIModerator,
        layoutContextDispatch,
        actionsBarStyle,
        amIPresenter,
        actionBarItems,
        isThereCurrentPresentation,
        isSharingVideo,
        isSharedNotesPinned,
        isTimerActive: currentMeeting?.componentsFlags?.hasTimer,
        isTimerEnabled: isTimerFeatureEnabled,
        hasGenericContent: isThereGenericMainContent,
        ariaHidden,
        isMobile,
        selectedLayout,
      }
    }
    />
  );
};

export default memo(ActionsBarContainer);
