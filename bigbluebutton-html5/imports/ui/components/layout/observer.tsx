import { useEffect, useRef, useState } from 'react';
import { layoutDispatch, layoutSelect, layoutSelectInput } from './context';
import {
  ACTIONS, DEVICE_TYPE, LAYOUT_TYPE, PANELS,
} from './enums';
import {
  getDeviceType,
  getInitialSidebarContentPanel,
} from './utils';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import { getInitialFontSize } from '/imports/ui/components/settings/service';
import { Input, Layout } from './layoutTypes';
import { throttle } from '/imports/utils/throttle';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import getFromUserSettings from '/imports/ui/services/users-settings';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import MediaService from '/imports/ui/components/media/service';
import { useLoadedVideoStreamsCount } from '/imports/ui/components/video-provider/hooks';
import {
  useIsChatEnabled,
  useIsPresentationEnabled,
  useIsScreenSharingEnabled,
  useIsWebcamGridEnabled,
} from '/imports/ui/services/features';
import useUserChangedLocalSettings from '/imports/ui/services/settings/hooks/useUserChangedLocalSettings';
import Session from '/imports/ui/services/storage/in-memory';
import deviceInfo from '/imports/utils/deviceInfo';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import {
  CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  CurrentPresentationPageSubscriptionResponse,
} from '/imports/ui/components/whiteboard/queries';

const MOBILE_MEDIA = 'only screen and (max-width: 40em)';
const ORIENTATION_MEDIA = '(orientation: portrait)';
const ORIENTATION_SETTLE_DELAY = 250;
// Sharing a camera again leaves no camera in the meeting for about 2 s.
const LAST_CAMERA_STOP_DELAY = 3000;

const LayoutObserver: React.FC = () => {
  const layoutType = useRef<string | null>(null);
  const checkedUserSettings = useRef(false);
  const layoutContextDispatch = layoutDispatch();
  const deviceType = layoutSelect((i: Layout) => i.deviceType);
  const cameraDockInput = layoutSelectInput((i: Input) => i.cameraDock);
  const sidebarContentInput = layoutSelectInput((i: Input) => i.sidebarContent);
  const presentationInput = layoutSelectInput((i: Input) => i.presentation);
  const sharedNotesInput = layoutSelectInput((i: Input) => i.sharedNotes);

  const [layoutIsReady, setLayoutIsReady] = useState(false);
  const [, setEnableResize] = useState(!window.matchMedia(MOBILE_MEDIA).matches);
  const layoutSettings = useSettings(SETTINGS.LAYOUT) as { selectedLayout: string };
  const { selectedLayout } = layoutSettings;
  const {
    data: currentMeeting,
    loading: loadingMeeting,
  } = useMeeting((m) => ({
    layout: m.layout,
    componentsFlags: m.componentsFlags,
    isBreakout: m.isBreakout,
  }));

  const {
    data: presentationPageData,
    loading: loadingPresentationPageData,
  } = useDeduplicatedSubscription<CurrentPresentationPageSubscriptionResponse>(
    CURRENT_PRESENTATION_PAGE_SUBSCRIPTION,
  );

  const presentationPageArray = presentationPageData?.pres_page_curr ?? [];
  const currentPresentationPage = presentationPageArray[0];
  const currentPageId = currentPresentationPage?.pageId;
  const LAYOUT_CONFIG = window.meetingClientSettings.public.layout;
  const hidePresentationOnJoin = getFromUserSettings(
    'bbb_hide_presentation_on_join',
    LAYOUT_CONFIG.hidePresentationOnJoin,
  );

  // Track whether the presentation was closed by this effect (no page available),
  // so it can be re-opened when a page becomes available again (e.g. after a
  // pre-uploaded presentation finishes converting on slow CI machines).
  const closedDueToAbsentPresentation = useRef(false);

  useEffect(() => {
    if (hidePresentationOnJoin) return;
    // close presentation if there isn't any
    // case when the presentation has been manually removed in the media area drop up
    // or when defaultUploadedPresentation is null in bigbluebutton.properties
    if (loadingPresentationPageData || loadingMeeting) return;
    // presentationLastState is what the presentation-area pile restores to when a
    // screen share or external video ends; keep it in step with the automatic
    // close/reopen so that ending a share does not reopen an empty media area.
    if (!currentPageId && !currentMeeting?.isBreakout) {
      closedDueToAbsentPresentation.current = true;
      Session.setItem('presentationLastState', false);
      layoutContextDispatch({
        type: ACTIONS.SET_PRESENTATION_IS_OPEN,
        value: false,
      });
    } else if (currentPageId && closedDueToAbsentPresentation.current) {
      // restore presentation when a page becomes available after having been absent
      // (e.g. preUploadedPresentationOverrideDefault=true on a slow server)
      closedDueToAbsentPresentation.current = false;
      Session.setItem('presentationLastState', true);
      layoutContextDispatch({
        type: ACTIONS.SET_PRESENTATION_IS_OPEN,
        value: true,
      });
    }
  }, [currentPageId, loadingPresentationPageData, loadingMeeting, currentMeeting?.isBreakout]);

  const videoStreamsCount = useLoadedVideoStreamsCount();
  const isThereWebcam = (videoStreamsCount ?? 0) > 0;
  const isScreenSharingEnabled = useIsScreenSharingEnabled();
  const isPresentationEnabled = useIsPresentationEnabled();
  const isChatEnabled = useIsChatEnabled();
  const initialSidebarContentPanel = getInitialSidebarContentPanel(isChatEnabled);
  // On phones the sidebar content covers the whole screen, so no panel is opened
  // automatically on join. Tablets keep the regular behavior.
  const shouldOpenChatPanel = initialSidebarContentPanel === PANELS.CHAT && !deviceInfo.isPhone;
  const shouldOpenUserListPanel = initialSidebarContentPanel === PANELS.USERLIST && !deviceInfo.isPhone;

  const setLocalSettings = useUserChangedLocalSettings();

  const { numCameras } = cameraDockInput;
  const { isOpen: sidebarContentIsOpen } = sidebarContentInput;
  const { isOpen: presentationIsOpen } = presentationInput;

  const { currentLayoutType } = currentMeeting?.layout || {};
  const meetingLayout = currentLayoutType && LAYOUT_TYPE[currentLayoutType as keyof typeof LAYOUT_TYPE];
  const isSharingVideo = currentMeeting?.componentsFlags?.hasExternalVideo;

  const appliedLayoutType = layoutSelect((i: Layout) => i.layoutType);
  const genericMainContent = layoutSelectInput((i: Input) => i.genericMainContent);
  // From this component's meeting data, so it is never read before loadingMeeting settles.
  const hideUsersWithoutCamera = !!currentMeeting?.layout?.hideUsersWithoutCamera;
  const componentsFlags = currentMeeting?.componentsFlags;
  const hasCurrentPresentation = !!componentsFlags?.hasCurrentPresentation;
  // Same content the restore presentation button offers.
  const hasMainContent = hasCurrentPresentation
    || !!componentsFlags?.hasScreenshare
    || !!componentsFlags?.hasExternalVideo
    || !!componentsFlags?.isSharedNotesPinned
    || !!componentsFlags?.hasCameraAsContent
    || !!genericMainContent?.genericContentId;
  const isVideoStreamsLoaded = videoStreamsCount !== undefined;
  const isNoCameraShared = videoStreamsCount === 0;
  const isWebcamGridEnabled = useIsWebcamGridEnabled();
  // Unset until the first loaded sample, which only sets the baseline: a joining user
  // keeps the presentation state the layout settings give them.
  const lastGridSample = useRef<{ hideUsersWithoutCamera: boolean; isNoCameraShared: boolean }>();
  // Read when the restore runs, which can be after the delay below.
  const restoreConditions = useRef({
    appliedLayoutType, hasMainContent, hasCurrentPresentation, presentationIsOpen,
  });
  restoreConditions.current = {
    appliedLayoutType, hasMainContent, hasCurrentPresentation, presentationIsOpen,
  };

  // With participants without camera hidden and no camera shared, the grid has no tiles,
  // so a minimized presentation leaves the stage empty. Restore it only when that starts,
  // so a later minimize is respected.
  useEffect(() => {
    if (loadingMeeting || !isVideoStreamsLoaded) return undefined;
    const before = lastGridSample.current;
    lastGridSample.current = { hideUsersWithoutCamera, isNoCameraShared };
    const wasGridEmptied = before?.hideUsersWithoutCamera && before.isNoCameraShared;
    if (!before || wasGridEmptied || !hideUsersWithoutCamera || !isNoCameraShared) return undefined;
    // With the grid disabled there are no avatar tiles to hide, so the option isn't what
    // empties the stage.
    if (!isWebcamGridEnabled) return undefined;

    const wasPresentationOpen = presentationIsOpen;
    const restorePresentation = () => {
      const now = restoreConditions.current;
      // Opened or minimized in the meantime: keep that choice.
      if (now.presentationIsOpen !== wasPresentationOpen) return;
      if (now.appliedLayoutType !== LAYOUT_TYPE.UNIFIED_LAYOUT || !now.hasMainContent) return;
      // Ending a screen share or external video goes back to this state.
      if (now.hasCurrentPresentation) Session.setItem('presentationLastState', true);
      if (!now.presentationIsOpen) {
        layoutContextDispatch({
          type: ACTIONS.SET_PRESENTATION_IS_OPEN,
          value: true,
        });
      }
    };

    // The option was already on, so the last camera stopped and may be shared again.
    if (before.hideUsersWithoutCamera) {
      const timeout = setTimeout(restorePresentation, LAST_CAMERA_STOP_DELAY);
      return () => clearTimeout(timeout);
    }
    restorePresentation();
    return undefined;
  }, [hideUsersWithoutCamera, isNoCameraShared, loadingMeeting, isVideoStreamsLoaded]);

  // Not compared to `deviceType`: the resize listener captures it on mount, and the
  // reducer already bails out when the value has not changed.
  const setDeviceType = () => {
    layoutContextDispatch({
      type: ACTIONS.SET_DEVICE_TYPE,
      value: getDeviceType(),
    });
  };

  // Duplicates each layout manager's own `resize` dispatch, for the sake of the
  // orientation resamples, which no `resize` event follows.
  const setBrowserSize = () => {
    layoutContextDispatch({
      type: ACTIONS.SET_BROWSER_SIZE,
      value: {
        width: window.document.documentElement.clientWidth,
        height: window.document.documentElement.clientHeight,
      },
    });
  };

  const throttledDeviceType = throttle(
    () => setDeviceType(),
    50, { trailing: true, leading: true },
  );

  useEffect(() => {
    const Settings = getSettingsSingletonInstance();

    layoutContextDispatch({
      type: ACTIONS.SET_IS_RTL,
      value: document.documentElement.getAttribute('dir') === 'rtl',
    });

    const fontSize = getInitialFontSize();
    document.getElementsByTagName('html')[0].style.fontSize = fontSize;

    layoutContextDispatch({
      type: ACTIONS.SET_FONT_SIZE,
      value: parseInt(fontSize.slice(0, -2), 10),
    });

    layoutContextDispatch({
      type: ACTIONS.SET_HAS_ACTIONBAR,
      value: !(getFromUserSettings('bbb_hide_actions_bar', false)
        || getFromUserSettings('bbb_hide_controls', false)),
    });

    layoutContextDispatch({
      type: ACTIONS.SET_HIDE_NAVBAR_TOP_ROW,
      value: getFromUserSettings('bbb_hide_controls', false),
    });

    layoutContextDispatch({
      type: ACTIONS.SET_HAS_NAVBAR,
      value: !getFromUserSettings('bbb_hide_nav_bar', false),
    });

    layoutContextDispatch({
      type: ACTIONS.SET_HIDE_NOTIFICATION_TOASTS,
      value: getFromUserSettings('bbb_hide_notifications', false),
    });

    window.addEventListener('localeChanged', () => {
      layoutContextDispatch({
        type: ACTIONS.SET_IS_RTL,
        value: Settings.application.isRTL,
      });
    });

    const handleWindowResize = throttle(() => {
      setEnableResize((enableResize) => {
        const shouldEnableResize = !window.matchMedia(MOBILE_MEDIA).matches;
        if (enableResize === shouldEnableResize) return enableResize;
        return shouldEnableResize;
      });
      throttledDeviceType();
      setBrowserSize();
    });

    let orientationSettleTimeout: ReturnType<typeof setTimeout> | undefined;

    const handleOrientationChange = () => {
      handleWindowResize();
      window.requestAnimationFrame(handleWindowResize);
      clearTimeout(orientationSettleTimeout);
      orientationSettleTimeout = setTimeout(handleWindowResize, ORIENTATION_SETTLE_DELAY);
    };

    const orientationQuery = window.matchMedia(ORIENTATION_MEDIA);
    // Unsupported on the very engines the deprecated event below covers, and a throw
    // here would take that fallback and the cleanup down with it.
    const supportsQueryListener = typeof orientationQuery.addEventListener === 'function';

    handleWindowResize();
    window.addEventListener('resize', handleWindowResize, false);
    window.addEventListener('orientationchange', handleOrientationChange, false);
    if (supportsQueryListener) {
      orientationQuery.addEventListener('change', handleOrientationChange);
    }

    return () => {
      clearTimeout(orientationSettleTimeout);
      window.removeEventListener('resize', handleWindowResize, false);
      window.removeEventListener('orientationchange', handleOrientationChange, false);
      if (supportsQueryListener) {
        orientationQuery.removeEventListener('change', handleOrientationChange);
      }
    };
  }, []);

  useEffect(() => {
    const CHAT_CONFIG = window.meetingClientSettings.public.chat;
    const PUBLIC_GROUP_CHAT_ID = CHAT_CONFIG.public_group_id;

    if (
      selectedLayout?.toLowerCase?.()?.includes?.('focus')
      && !sidebarContentIsOpen
      && deviceType !== DEVICE_TYPE.MOBILE && deviceType !== DEVICE_TYPE.TABLET_LANDSCAPE
      && numCameras > 0
      && presentationIsOpen
      && !getFromUserSettings('bbb_hide_sidebar_navigation', false)
    ) {
      setTimeout(() => {
        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
          value: true,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_ID_CHAT_OPEN,
          value: PUBLIC_GROUP_CHAT_ID,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
          value: PANELS.CHAT,
        });
      }, 0);
    }
  }, [selectedLayout]);

  useEffect(() => {
    throttledDeviceType();
  }, [deviceType]);

  useEffect(() => {
    if (
      layoutContextDispatch
      && (typeof meetingLayout !== 'undefined')
      && (layoutType.current !== meetingLayout)
      && sharedNotesInput?.isPinned
    ) {
      layoutType.current = meetingLayout;
      layoutContextDispatch({
        type: ACTIONS.SET_PRESENTATION_IS_OPEN,
        value: true,
      });
    }
  }, [meetingLayout, layoutContextDispatch, layoutType]);

  useEffect(() => {
    MediaService.buildLayoutWhenPresentationAreaIsDisabled(
      layoutContextDispatch,
      isSharingVideo,
      sharedNotesInput?.isPinned,
      isThereWebcam,
      isScreenSharingEnabled,
      isPresentationEnabled,
    );
  });

  useEffect(() => {
    if (layoutIsReady) {
      if (shouldOpenChatPanel) {
        const PUBLIC_CHAT_ID = window.meetingClientSettings.public.chat.public_group_id;
        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
          value: true,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
          value: PANELS.CHAT,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_ID_CHAT_OPEN,
          value: PUBLIC_CHAT_ID,
        });
      } else if (!shouldOpenUserListPanel) {
        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
          value: false,
        });
      }
    }
  }, [initialSidebarContentPanel, layoutIsReady]);

  useEffect(() => {
    if (Session.equals('layoutReady', true)) {
      if (!checkedUserSettings.current) {
        const Settings = getSettingsSingletonInstance();
        Settings.save(setLocalSettings);

        layoutContextDispatch({
          type: ACTIONS.SET_SIDEBAR_NAVIGATION_IS_OPEN,
          value: true,
        });

        if (shouldOpenUserListPanel) {
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
            value: true,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
            value: PANELS.USERLIST,
          });
        }

        if (shouldOpenChatPanel) {
          const PUBLIC_GROUP_CHAT_ID = window.meetingClientSettings.public.chat.public_group_id;

          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
            value: true,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
            value: PANELS.CHAT,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_ID_CHAT_OPEN,
            value: PUBLIC_GROUP_CHAT_ID,
          });
        }

        if (getFromUserSettings('bbb_hide_sidebar_navigation', false)) {
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_NAVIGATION_IS_OPEN,
            value: false,
          });
        }

        checkedUserSettings.current = true;
      }

      if (!layoutIsReady) {
        setLayoutIsReady(true);
      }
    }
  });

  return null;
};

export default LayoutObserver;
